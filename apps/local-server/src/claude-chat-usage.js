import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { transcriptOf } from './claude-cache.js';

const emptyTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheCreate: 0 });
const keys = Object.keys(emptyTokens());
const combine = (left, right, op) => Object.fromEntries(keys.map(key => [key, op(left?.[key] ?? 0, right?.[key] ?? 0)]));
const addTokens = (left, right) => combine(left, right, (a, b) => a + b);
const maxTokens = (left, right) => combine(left, right, Math.max);
const tokenDelta = (next, previous) => combine(next, previous, (a, b) => Math.max(0, a - b));

export function claudeModelTokens(models) {
  let tokens = null;
  for (const row of Object.values(models ?? {})) {
    if (!row || !['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'].some(key => Number.isFinite(row[key]))) continue;
    tokens = addTokens(tokens, { input: row.inputTokens, output: row.outputTokens, cacheRead: row.cacheReadInputTokens, cacheCreate: row.cacheCreationInputTokens });
  }
  return tokens;
}
export const claudeCounterReset = (next, previous) => next && previous && keys.some(key => next[key] < previous[key]);

const usageEvent = event => event.kind === 'result' || event.kind === 'request_usage' || event.kind === 'side_usage' || event.kind === 'divider' || event.kind === 'session' || event.kind === 'rewind' || event.kind === 'user' || (event.kind === 'message' && event.usage);

// Read the accounting fields from the whole log, independently of the bounded transcript sent to the UI.
export async function readClaudeUsageEvents(file) {
  const events = [];
  try {
    const lines = readline.createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!/"kind"\s*:\s*"(?:result|message|request_usage|side_usage|divider|session|rewind|user)"/.test(line)) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (!usageEvent(event)) continue;
      const { blocks, text, images, previews, shells, ...reading } = event;
      events.push(reading);
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return events;
}

// Older stream logs contain early assistant snapshots. The CLI keeps final request usage in its transcript and sidechain files.
// `since`: a side chat's session is a copy of another chat's up to this moment; what was spent before it is that chat's (chat-side.js).
export async function recoverClaudeUsage(events, { configDir, cwd, sessionId, since = 0 }) {
  const sessions = new Map(), requests = new Map(), snapshots = new Map(), costs = new Map(), results = new Map();
  for (const event of events) if (event.sessionId && (event.kind === 'session' || event.kind === 'result')) {
    if (event.usageInherited) continue;
    const id = event.sessionId;
    if (!sessions.has(id) || event.cwd) sessions.set(id, event.cwd || cwd);
    if (event.kind === 'result' && Number.isFinite(event.costUsd)) {
      if (!costs.has(id)) costs.set(id, new Map());
      costs.get(id).set(event.cliCostUsd ?? event.costUsd, event.seq);
    }
    if (event.kind === 'result') {
      if (!results.has(id)) results.set(id, []);
      results.get(id).push(event);
    }
  }
  if (sessionId && !sessions.has(sessionId)) sessions.set(sessionId, cwd);
  for (const [id, folder] of sessions) {
    if (!/^[\da-f-]{8,64}$/i.test(id)) continue;
    const main = await transcriptOf(configDir, { sessionId: id, cwd: folder });
    if (!main) continue;
    const subdir = path.join(path.dirname(main), id, 'subagents');
    const subs = await fs.readdir(subdir).catch(() => []);
    for (const file of [main, ...subs.filter(name => name.endsWith('.jsonl')).map(name => path.join(subdir, name))]) {
      try {
        const lines = readline.createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
        for await (const line of lines) {
          if (!line.includes('"usage"') && !line.includes('"cost-state"')) continue;
          let entry;
          try { entry = JSON.parse(line); } catch { continue; }
          if (entry.type === 'cost-state' && file === main) {
            const seq = costs.get(id)?.get(entry.totalCostUSD);
            const tokens = claudeModelTokens(entry.modelUsage);
            if (seq !== undefined && tokens) snapshots.set(seq, tokens);
          }
          const message = entry.type === 'assistant' && entry.message;
          if (!message?.id || !message.usage || message.model === '<synthetic>' || Date.parse(entry.timestamp) < since) continue;
          const usage = message.usage;
          const tokens = { input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens, cacheCreate: usage.cache_creation_input_tokens };
          const previous = requests.get(message.id);
          requests.set(message.id, { tokens: maxTokens(previous?.tokens, tokens), sessionId: id,
            sub: Boolean(previous?.sub || file !== main || entry.isSidechain || entry.parent_tool_use_id), at: previous?.at ?? Date.parse(entry.timestamp) });
        }
      } catch (error) { if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error; }
    }
  }
  // A sidechain can finish without sending its assistant messages to ADE. Place it before the
  // first result that could cover it, or keep it pending after the last result.
  const known = new Set(events.filter(event => event.kind === 'message' || event.kind === 'request_usage').map(event => event.id));
  const imported = events.some(event => event.kind === 'message' && !event.usageInherited) &&
    !events.some(event => event.kind === 'divider' || event.kind === 'rewind' || event.kind === 'result' || event.usageInherited);
  const missing = new Map();
  for (const [id, request] of requests) {
    if ((!request.sub && !imported) || known.has(id) || !Number.isFinite(request.at)) continue;
    const matches = results.get(request.sessionId) ?? [];
    if (!matches.length && !(imported && request.sessionId === sessionId)) continue;
    const anchor = matches.find(event => event.at >= request.at);
    const after = matches.at(-1);
    const seq = anchor?.seq ?? (after && events.find(event => event.seq > after.seq && (event.kind === 'divider' || event.kind === 'rewind'))?.seq) ?? Infinity;
    const list = missing.get(seq) ?? [];
    list.push({ kind: 'request_usage', id, ...(request.sub && { parentToolUseId: 'sidechain' }), usage: request.tokens });
    missing.set(seq, list);
  }
  return { requests, snapshots, missing };
}

// Turn usage covers the main thread. Model counters cover all calls, including calls the CLI never streams.
// Keep a floor for each run of those counters and reconcile it with observed requests without adding the same calls twice.
export function claudeChatUsage({ requests = new Map(), snapshots = new Map() } = {}) {
  let earlier = emptyTokens(), observed = emptyTokens(), reported = emptyTokens(), side = emptyTokens(), main = emptyTokens(), sub = emptyTokens();
  let earlierCost = 0, segmentCost = 0, lastCost = null, sideCost = 0, scope = null;
  // Where the last /clear cut the running total: what was spent up to it, what the conversation it ended cost, and whether the new one has been used.
  let clearedCost = null, lastCleared = 0, used = false;
  const seen = new Map();
  const roll = () => {
    earlier = addTokens(earlier, maxTokens(observed, reported));
    observed = emptyTokens(); reported = emptyTokens();
  };
  const flush = usage => {
    observed = addTokens(observed, addTokens(maxTokens(main, usage), sub));
    main = emptyTokens(); sub = emptyTokens();
  };
  const note = event => {
    if (event.usageInherited) return;
    if (event.kind === 'divider' || event.kind === 'rewind') {
      flush(); roll();
      if (event.kind === 'divider') {
        earlierCost += Math.max(segmentCost, event.previousCostUsd ?? 0) + sideCost;
        segmentCost = 0; sideCost = 0; lastCost = null; scope = null;
        // A swap is ADE moving the same conversation to a new session, and a /clear on an unused conversation ends nothing.
        if (event.reason !== 'swap' && used) { lastCleared = earlierCost - (clearedCost ?? 0); clearedCost = earlierCost; used = false; }
      }
    } else if ((event.kind === 'message' || event.kind === 'request_usage') && event.id && event.usage) {
      const recorded = requests.get(event.id);
      const usage = maxTokens(seen.get(event.id), maxTokens(event.usage, recorded?.tokens));
      const delta = tokenDelta(usage, seen.get(event.id));
      seen.set(event.id, usage);
      if (event.parentToolUseId || recorded?.sub) sub = addTokens(sub, delta);
      else main = addTokens(main, delta);
    } else if (event.kind === 'user') {
      used = true;
    } else if (event.kind === 'side_usage') {
      side = addTokens(side, event.usage);
      sideCost += event.costUsd ?? 0;
      used ||= event.costUsd > 0;
    } else if (event.kind === 'result') {
      const modelTokens = event.modelTokens ?? snapshots.get(event.seq);
      if (event.costReset || (scope && event.sessionId && event.sessionId !== scope) ||
        claudeCounterReset(modelTokens, reported)) roll();
      flush(event.usage);
      if (modelTokens) {
        reported = modelTokens;
        observed = maxTokens(observed, modelTokens);
      }
      scope = event.sessionId ?? scope;
      if (Number.isFinite(event.costUsd) && event.costUsd >= 0) {
        segmentCost += event.costUsd >= (lastCost ?? 0) ? event.costUsd - (lastCost ?? 0) : (event.turnCostUsd ?? event.costUsd);
        lastCost = event.costUsd;
        used ||= event.costUsd > 0;
      }
    }
  };
  return {
    note,
    tokens: (mainLive, subLive) => {
      let pending = addTokens(maxTokens(main, mainLive), sub);
      for (const [id, usage] of subLive ?? []) pending = addTokens(pending, tokenDelta(usage, seen.get(id)));
      return addTokens(side, addTokens(addTokens(earlier, maxTokens(observed, reported)), pending));
    },
    segmentCost: () => segmentCost,
    previousCost: () => earlierCost,
    sideCost: () => sideCost,
    // The running total as the conversations before and the one since /clear; `fresh` until a message is sent, while the second part is still the one just cleared.
    costSessions: total => {
      if (clearedCost === null) return null;
      return used ? { previous: clearedCost, session: Math.max(0, total - clearedCost), fresh: false }
        : { previous: clearedCost - lastCleared, session: lastCleared, fresh: true };
    },
  };
}
