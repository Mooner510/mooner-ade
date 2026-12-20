// Statistics of one Claude conversation, read from its transcript (<config>/projects/<cwd>/<session>.jsonl and its sub-agent files).
// Same counting rules as ccusage: one request is one `message.id:requestId` (a request is written once per content block, the last/largest usage wins),
// sub-agent requests are included, 5-hour billing blocks start at the hour of their first request. Nothing is sent anywhere and no model is called.
// Money: the CLI records its own running totals per model (`cost-state`); those are used as is. Only the split of a model's cost over its requests is an
// estimate: every request is weighed with the usual price ratios (output 5x input, cache read 0.1x, cache write 1.25x / 2x) and scaled to that model's real cost.
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const HOUR = 3_600_000, BLOCK = 5 * HOUR, MAX_LINE = 16 * 1024 * 1024, MAX_POINTS = 240, MAX_TURNS = 200;
const weight = u => u.input + u.output * 5 + u.read * 0.1 + u.w5 * 1.25 + u.w1 * 2;
// One number for a cumulative token snapshot (Codex thread totals, Grok Build session totals). Same ratios as Claude's live cost estimate.
// Keep in step with tokenWeight in apps/web/src/usage-share.ts.
export const tokenWeight = tokens => num(tokens?.input) + num(tokens?.output) * 5 + num(tokens?.cacheRead) * 0.1 + num(tokens?.cacheCreate) * 1.25;
const num = value => Number.isFinite(value) ? value : 0;
const usageOf = raw => {
  const created = raw.cache_creation ?? {}, split = num(created.ephemeral_5m_input_tokens) + num(created.ephemeral_1h_input_tokens), total = num(raw.cache_creation_input_tokens);
  return { input: num(raw.input_tokens), output: num(raw.output_tokens), thinking: num(raw.output_tokens_details?.thinking_tokens), read: num(raw.cache_read_input_tokens),
    w1: num(created.ephemeral_1h_input_tokens), w5: split ? num(created.ephemeral_5m_input_tokens) : total };
};
const isPrompt = content => typeof content === 'string' ? content.trim() !== '' : Array.isArray(content) && content.some(part => part?.type === 'text' && String(part.text ?? '').trim() !== '');
const clipText = (text, max) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const promptLabel = content => {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(part => part?.type === 'text' && String(part.text ?? '').trim()).map(part => String(part.text)).join(' ') : '';
  return clipText(text.replace(/\s+/g, ' ').trim(), 160);
};
// One subagent run shares an id wherever the CLI wrote it (the sidechain copy in the main transcript, and subagents/*.jsonl).
const subKeys = (entry, file, fromSubagent) => {
  if (!(fromSubagent || entry.isSidechain === true || entry.parent_tool_use_id)) return [];
  const agentId = typeof entry.agentId === 'string' && entry.agentId ? entry.agentId : typeof entry.agent_id === 'string' ? entry.agent_id : '';
  const keys = [];
  if (agentId) keys.push(agentId);
  if (entry.parent_tool_use_id) keys.push(`parent:${entry.parent_tool_use_id}`);
  if (fromSubagent) keys.push(`file:${path.basename(file, '.jsonl')}`);
  return keys.length ? keys : ['sidechain'];
};
const thinPoints = (points, max) => {
  if (points.length <= max) return points;
  const stride = Math.ceil(points.length / max);
  const kept = points.filter((_, index) => index % stride === 0);
  if (kept.at(-1) !== points.at(-1)) kept.push(points.at(-1));
  return kept;
};

// ADE events report completed turns, not individual model requests. Cumulative token snapshots are differenced once per turn.
export function chatEventStats(events) {
  const start = events.findLastIndex(event => event.kind === 'divider');
  const kept = events.slice(start + 1), tools = new Map(), calls = new Map(), failed = new Set(), models = new Map(), timeline = [], turnSeries = [], compactionAt = [];
  let previous = {}, current = {}, context = 0, model = 'unknown', turn = 0, tokensAvailable = false, cost = null;
  const outcomes = { success: 0, failed: 0, interrupted: 0 };
  const tokens = { input: 0, output: 0, thinking: 0, read: 0, write5m: 0, write1h: 0 };
  for (const event of kept) {
    if (event.model) model = event.model;
    if (event.kind === 'user') turn++;
    if (event.kind === 'compact') compactionAt.push(event.at);
    if (event.kind === 'usage') {
      if (event.tokens) { current = event.tokens; tokensAvailable = true; }
      context = event.contextTokens ?? context;
      if (Number.isFinite(event.costUsd)) cost = event.costUsd;
    }
    if (event.kind === 'message') for (const block of event.blocks ?? []) {
      if (block.type !== 'tool_use' || calls.has(block.id)) continue;
      calls.set(block.id, block.name);
      const row = tools.get(block.name) ?? { name: block.name, count: 0, errors: 0 };
      row.count++; tools.set(block.name, row);
    }
    if (event.kind === 'tool_result' && event.isError && calls.has(event.toolUseId) && !failed.has(event.toolUseId)) {
      tools.get(calls.get(event.toolUseId)).errors++;
      failed.add(event.toolUseId);
    }
    if (event.kind !== 'result') continue;
    if (Object.hasOwn(outcomes, event.status)) outcomes[event.status]++;
    const delta = key => Math.max(0, num(current[key]) - num(previous[key]));
    const input = delta('input'), output = delta('output'), read = delta('cacheRead'), write = delta('cacheCreate'), thinking = delta('thinking');
    tokens.input += input; tokens.output += output; tokens.read += read; tokens.write5m += write; tokens.thinking += thinking;
    previous = { ...current };
    if (Number.isFinite(event.costUsd)) cost = event.costUsd;
    const row = models.get(model) ?? { model, requests: 0, input: 0, output: 0, read: 0, write: 0, costUsd: null };
    row.requests++; row.input += input; row.output += output; row.read += read; row.write += write; models.set(model, row);
    timeline.push({ at: event.at, ctx: context, output, costUsd: event.turnCostUsd ?? null, turn, sub: false });
    turnSeries.push({ index: turn, at: event.at, requests: 1, output, ctx: context, costUsd: event.turnCostUsd ?? null, ms: event.durationMs ?? 0, subRequests: 0, subPeak: 0, subCostUsd: null });
  }
  tokens.input = Math.max(tokens.input, num(current.input)); tokens.output = Math.max(tokens.output, num(current.output));
  tokens.read = Math.max(tokens.read, num(current.cacheRead)); tokens.write5m = Math.max(tokens.write5m, num(current.cacheCreate));
  // Subagent messages carry their own usage. Cumulative snapshots above are the main thread (Claude's result usage omits subagents), so these are added, not differenced.
  const subs = new Map();
  for (const event of kept) if (event.kind === 'message' && event.parentToolUseId && event.usage && event.id) subs.set(event.id, event.usage);
  for (const usage of subs.values()) { tokens.input += num(usage.input); tokens.output += num(usage.output); tokens.read += num(usage.cacheRead); tokens.write5m += num(usage.cacheCreate); tokensAvailable = true; }
  const input = tokens.input + tokens.read + tokens.write5m;
  return { source: 'ade', tokensAvailable, contextAvailable: kept.some(event => event.kind === 'usage' && Number.isFinite(event.contextTokens)), requests: turnSeries.length, subRequests: subs.size, turns: turn, outcomes, compactions: compactionAt.length, compactionAt,
    startedAt: kept[0]?.at ?? null, endedAt: kept.at(-1)?.at ?? null, activeMs: turnSeries.reduce((sum, row) => sum + row.ms, 0), tokens,
    cacheHitRate: tokensAvailable && input > 0 ? tokens.read / input : null, peakContext: Math.max(0, ...timeline.map(row => row.ctx)),
    cost: cost === null ? null : { totalUsd: cost, toolMs: 0, linesAdded: 0, linesRemoved: 0 }, models: [...models.values()],
    tools: [...tools.values()].sort((a, b) => b.count - a.count), toolCalls: [...tools.values()].reduce((sum, row) => sum + row.count, 0), timeline, turnSeries, subagents: [], blocks: [] };
}

// What the transcript lines say so far, built up line by line. Kept per session (`sessionCache`) with how far each file was read, so the next
// read (every status change of a chat asks for its plan share) parses only the lines written since, not the whole multi-MB transcript again.
const parseState = () => ({ requests: new Map(), tools: new Map(), toolName: new Map(), turns: [{ at: null, ms: 0 }], compactions: [], prompts: new Map(), agentCalls: new Map(), costState: null, files: new Map() });
function parseLine(state, line, file, fromSubagent) {
  const { requests, tools, toolName, turns, compactions, prompts, agentCalls } = state;
  if (line.length > MAX_LINE) return;
  const interesting = line.includes('"type":"assistant"') ? 'assistant' : line.includes('"type":"user"') ? 'user' : line.includes('"cost-state"') ? 'cost' : line.includes('turn_duration') ? 'turn' : line.includes('compact_boundary') ? 'compact' : null;
  if (!interesting) return;
  let entry; try { entry = JSON.parse(line); } catch { return; }
  const at = Date.parse(entry.timestamp);
  if (entry.type === 'assistant' && entry.message?.usage) {
    if (entry.message.model === '<synthetic>') return; // the CLI's own error/interrupt notes, not a request
    const message = entry.message, key = `${message.id ?? entry.uuid}:${entry.requestId ?? ''}`, usage = usageOf(message.usage), found = requests.get(key);
    const keys = subKeys(entry, file, fromSubagent);
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type !== 'tool_use' || !block.id || toolName.has(block.id)) continue;
      toolName.set(block.id, block.name);
      const row = tools.get(block.name) ?? { name: block.name, count: 0, errors: 0 }; row.count += 1; tools.set(block.name, row);
      const input = block.input && typeof block.input === 'object' ? block.input : null;
      if (!fromSubagent && input && (block.name === 'Agent' || block.name === 'Task' || input.subagent_type)) {
        const description = clipText(String(input.description || '').replace(/\s+/g, ' ').trim(), 160);
        const type = String(input.subagent_type || '').trim();
        if (description || type) agentCalls.set(block.id, { description, type });
      }
    }
    if (!found) requests.set(key, { at, model: message.model || 'unknown', usage, turn: 0, sub: keys.length > 0, keys });
    else {
      if (keys.length) { found.sub = true; found.keys = [...new Set([...(found.keys ?? []), ...keys])]; }
      if (usage.output >= found.usage.output) { found.usage = usage; if (message.model) found.model = message.model; }
    }
  } else if (entry.type === 'user' && !entry.isMeta) {
    const content = entry.message?.content;
    const keys = subKeys(entry, file, fromSubagent);
    if (keys.length) {
      const text = promptLabel(content);
      if (text) for (const id of keys) if (!prompts.has(id)) prompts.set(id, text);
    } else if (isPrompt(content)) turns.push({ at, ms: 0 });
    // A subagent's tool calls are counted above, so its failed results count too (otherwise errors undercount against calls).
    for (const part of Array.isArray(content) ? content : []) if (part?.type === 'tool_result' && part.is_error === true) { const row = tools.get(toolName.get(part.tool_use_id)); if (row) row.errors += 1; }
  } else if (entry.type === 'cost-state') state.costState = entry;
  else if (entry.subtype === 'turn_duration' && typeof entry.durationMs === 'number') turns[turns.length - 1].ms += entry.durationMs;
  else if (entry.subtype === 'compact_boundary' && !fromSubagent && !entry.isSidechain) compactions.push(at);
}
// Reads what each file gained since the last time (whole lines only: a line still being written waits for its newline). A file that shrank or was
// replaced (another inode) starts the whole session over.
const READ_CHUNK = 4 * 1024 * 1024;
async function catchUp(state, files) {
  for (const file of files) {
    const seen = state.files.get(file) ?? { offset: 0, ino: null };
    const handle = await fs.open(file, 'r').catch(() => null);
    if (!handle) continue;
    try {
      const info = await handle.stat();
      if ((seen.ino !== null && seen.ino !== info.ino) || info.size < seen.offset) return false;
      seen.ino = info.ino;
      const fromSubagent = file.split(path.sep).includes('subagents');
      let rest = Buffer.alloc(0);
      while (seen.offset + rest.length < info.size) {
        const want = Math.min(READ_CHUNK, info.size - seen.offset - rest.length), chunk = Buffer.alloc(want);
        const { bytesRead } = await handle.read(chunk, 0, want, seen.offset + rest.length);
        if (!bytesRead) break;
        const data = rest.length ? Buffer.concat([rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead), end = data.lastIndexOf(10);
        if (end < 0) { rest = data; if (rest.length > MAX_LINE) { seen.offset += rest.length; rest = Buffer.alloc(0); } continue; }
        for (const line of data.subarray(0, end).toString('utf8').split('\n')) parseLine(state, line.endsWith('\r') ? line.slice(0, -1) : line, file, fromSubagent);
        seen.offset += end + 1; rest = data.subarray(end + 1);
      }
      // A last line without its newline counts once it is whole JSON (a line still being written is not).
      if (rest.length && rest.length <= MAX_LINE) {
        const line = rest.toString('utf8');
        try { JSON.parse(line); parseLine(state, line, file, fromSubagent); seen.offset += rest.length; } catch { /* still being written */ }
      }
      state.files.set(file, seen);
    } finally { await handle.close(); }
  }
  return true;
}
const sessionCache = new Map(), SESSIONS_KEPT = 32;
async function parsedSession(files) {
  const key = files.join('\0');
  let entry = sessionCache.get(key);
  if (entry) { sessionCache.delete(key); sessionCache.set(key, entry); }
  else { entry = { state: parseState(), busy: Promise.resolve() }; sessionCache.set(key, entry); if (sessionCache.size > SESSIONS_KEPT) sessionCache.delete(sessionCache.keys().next().value); }
  // One reader at a time per session: a second ask while the first reads waits for it, then finds little or nothing new.
  const run = entry.busy.then(async () => { if (!(await catchUp(entry.state, files))) { entry.state = parseState(); await catchUp(entry.state, files); } return entry.state; });
  entry.busy = run.catch(() => {});
  return run;
}

export async function readSessionStats(files, since = [], total = null) {
  const { requests, tools, turns, compactions, prompts, agentCalls, costState } = await parsedSession(files);
  const list = [...requests.values()].filter(item => Number.isFinite(item.at)).sort((a, b) => a.at - b.at);
  // Subagent files are read after the main transcript, so the turn captured while parsing would be the last one. Place every request in the user turn that was open at its time.
  for (const item of list) {
    let index = 0;
    for (let i = 1; i < turns.length; i++) if (turns[i].at != null && turns[i].at <= item.at) index = i;
    item.turn = index;
  }
  // price per weight unit of each model, from the CLI's own totals
  const unit = new Map(), spend = costState?.modelUsage ?? {};
  for (const [model, row] of Object.entries(spend)) {
    const created5 = num(row.cacheCreationEphemeral5mInputTokens), created1 = num(row.cacheCreationEphemeral1hInputTokens);
    const w = weight({ input: num(row.inputTokens), output: num(row.outputTokens), read: num(row.cacheReadInputTokens), w5: created5 + created1 ? created5 : num(row.cacheCreationInputTokens), w1: created1 });
    if (w > 0 && num(row.costUSD) > 0) unit.set(model, row.costUSD / w);
  }
  const costOf = item => unit.has(item.model) ? unit.get(item.model) * weight(item.usage) : null;
  const sum = (items, pick) => items.reduce((total, item) => total + pick(item), 0);
  // what the requests from each of these times on cost (the usage share's window cost). A live CLI session has no cost-state yet (it is written at exit), so then the
  // chat's total cost is split by token weight. ponytail: one price for all models; a chat that mixes Haiku and Opus is split a little off
  const everything = sum(list, item => weight(item.usage));
  const spentSince = since.map(from => {
    const mine = list.filter(item => item.at >= from);
    if (unit.size) return sum(mine, item => costOf(item) ?? 0);
    return Number.isFinite(total) && total !== null && everything > 0 ? total * sum(mine, item => weight(item.usage)) / everything : null;
  });
  const tokens = { input: 0, output: 0, thinking: 0, read: 0, write5m: 0, write1h: 0 };
  for (const item of list) { tokens.input += item.usage.input; tokens.output += item.usage.output; tokens.thinking += item.usage.thinking; tokens.read += item.usage.read; tokens.write5m += item.usage.w5; tokens.write1h += item.usage.w1; }
  const promptSide = tokens.input + tokens.read + tokens.write5m + tokens.write1h;

  const models = [...new Set(list.map(item => item.model))].map(model => {
    const mine = list.filter(item => item.model === model);
    return { model, requests: mine.length, input: sum(mine, i => i.usage.input), output: sum(mine, i => i.usage.output), read: sum(mine, i => i.usage.read), write: sum(mine, i => i.usage.w5 + i.usage.w1),
      costUsd: spend[model] ? num(spend[model].costUSD) : null };
  }).sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.requests - a.requests);

  // the context size a request saw: everything it sent in (fresh + cached)
  const ctxOf = item => item.usage.input + item.usage.read + item.usage.w5 + item.usage.w1;
  // The chart follows the conversation itself. A subagent has its own context window, so drawing it on the same line makes the curve jump.
  const main = list.filter(item => !item.sub);
  const stride = Math.max(1, Math.ceil(main.length / MAX_POINTS));
  const timeline = main.filter((_, index) => index % stride === 0 || index === main.length - 1).map(item => ({ at: item.at, ctx: ctxOf(item), output: item.usage.output, costUsd: costOf(item), turn: item.turn, sub: false }));
  const subagents = groupSubagents(list.filter(item => item.sub), { costOf, ctxOf, prompts, agentCalls });

  const perTurn = turns.map((turn, index) => {
    const mine = list.filter(item => item.turn === index && !item.sub);
    const extra = list.filter(item => item.turn === index && item.sub);
    return { index, at: turn.at ?? mine[0]?.at ?? null, requests: mine.length, output: sum(mine, i => i.usage.output), ctx: mine.length ? Math.max(...mine.map(ctxOf)) : 0,
      costUsd: mine.some(item => costOf(item) !== null) ? sum(mine, i => costOf(i) ?? 0) : null, ms: turn.ms,
      subRequests: extra.length, subPeak: extra.length ? Math.max(...extra.map(ctxOf)) : 0, subCostUsd: extra.some(item => costOf(item) !== null) ? sum(extra, i => costOf(i) ?? 0) : null };
  }).filter(turn => turn.requests > 0).slice(-MAX_TURNS);

  const blocks = [];
  for (const item of list) {
    const last = blocks.at(-1);
    if (!last || item.at - last.start >= BLOCK || item.at - last.lastAt >= BLOCK) blocks.push({ start: Math.floor(item.at / HOUR) * HOUR, lastAt: item.at, requests: 0, tokens: 0, costUsd: null });
    const block = blocks.at(-1), cost = costOf(item);
    block.lastAt = item.at; block.requests += 1; block.tokens += item.usage.input + item.usage.output + item.usage.read + item.usage.w5 + item.usage.w1;
    if (cost !== null) block.costUsd = (block.costUsd ?? 0) + cost;
  }

  return {
    spentSince, requests: list.length, subRequests: list.filter(item => item.sub).length, turns: perTurn.length, compactions: compactions.length, compactionAt: compactions,
    startedAt: list[0]?.at ?? null, endedAt: list.at(-1)?.at ?? null, activeMs: costState ? num(costState.totalAPIDuration) : sum(turns, turn => turn.ms),
    tokens, cacheHitRate: promptSide ? tokens.read / promptSide : null, peakContext: main.length ? Math.max(...main.map(ctxOf)) : 0,
    cost: costState ? { totalUsd: num(costState.totalCostUSD), toolMs: num(costState.totalToolDuration), linesAdded: num(costState.totalLinesAdded), linesRemoved: num(costState.totalLinesRemoved) } : null,
    models, tools: [...tools.values()].sort((a, b) => b.count - a.count).slice(0, 12).map(row => ({ ...row })), toolCalls: sum([...tools.values()], row => row.count),
    timeline, turnSeries: perTurn, subagents, blocks: blocks.map(({ lastAt, ...rest }) => ({ ...rest, end: rest.start + BLOCK }))
  };
}

// Subagent requests that share an agent id or a parent Agent/Task call are one run. The label prefers the description the main agent gave that call.
function groupSubagents(items, { costOf, ctxOf, prompts, agentCalls }) {
  const parent = new Map();
  const runs = items.filter(item => item.keys?.length);
  for (const item of runs) for (const key of item.keys) parent.set(key, key);
  const find = key => {
    let root = key;
    while (parent.get(root) !== root) root = parent.get(root);
    let node = key;
    while (node !== root) { const next = parent.get(node); parent.set(node, root); node = next; }
    return root;
  };
  const union = (a, b) => { const left = find(a), right = find(b); if (left !== right) parent.set(right, left); };
  for (const item of runs) for (let index = 1; index < item.keys.length; index++) union(item.keys[0], item.keys[index]);
  const groups = new Map();
  for (const item of runs) {
    const id = find(item.keys[0]);
    const ctx = ctxOf(item);
    let group = groups.get(id);
    if (!group) groups.set(id, group = { id, keys: new Set(), model: item.model, at: item.at, endedAt: item.at, turn: item.turn, requests: 0, peak: 0, costUsd: null, points: [] });
    group.requests += 1;
    group.peak = Math.max(group.peak, ctx);
    if (item.at < group.at) { group.at = item.at; group.turn = item.turn; }
    if (item.at > group.endedAt) group.endedAt = item.at;
    if (item.model && item.model !== 'unknown') group.model = item.model;
    const cost = costOf(item);
    if (cost !== null) group.costUsd = (group.costUsd ?? 0) + cost;
    group.points.push({ at: item.at, ctx });
    for (const key of item.keys) group.keys.add(key);
  }
  return [...groups.values()].map(group => {
    const parents = [...group.keys].filter(key => key.startsWith('parent:')).map(key => key.slice('parent:'.length));
    const named = parents.map(id => agentCalls.get(id)).find(row => row?.description || row?.type);
    const label = named?.description || [...group.keys].map(key => prompts.get(key)).find(Boolean) || '';
    return { id: group.id, label, type: named?.type || '', model: group.model, at: group.at, endedAt: group.endedAt, turn: group.turn, requests: group.requests, peak: group.peak, costUsd: group.costUsd, points: thinPoints(group.points, 60) };
  }).sort((a, b) => a.at - b.at || b.peak - a.peak);
}

// How much token-weight a Codex or Grok Build chat added from each time on. Their CLIs report a running token total (kind `usage`), not a dollar cost.
// A /clear (`divider`) starts a new total from zero. Subagent calls are included only when that running total includes them.
export function weightSince(events, since) {
  let previous = 0;
  const points = [];
  for (const event of [...events].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))) {
    if (event.kind === 'divider') { previous = 0; continue; }
    if (event.kind !== 'usage' || !event.tokens) continue;
    const now = tokenWeight(event.tokens), delta = now - previous;
    if (delta > 0 && Number.isFinite(event.at)) points.push({ at: event.at, weight: delta });
    previous = now;
  }
  return since.map(from => points.reduce((sum, point) => point.at >= from ? sum + point.weight : sum, 0));
}

// The chat's event log plus anything stored in memory but not flushed yet (keyed by seq, so a line read twice counts once).
export async function eventWeightSince(file, pending, since) {
  const bySeq = new Map();
  try {
    const lines = readline.createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of lines) {
      if (line.length > MAX_LINE || (!line.includes('"kind":"usage"') && !line.includes('"kind":"divider"'))) continue;
      let event; try { event = JSON.parse(line); } catch { continue; }
      if (event.seq != null) bySeq.set(event.seq, event);
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const event of pending) if ((event.kind === 'usage' || event.kind === 'divider') && event.seq != null) bySeq.set(event.seq, event);
  return weightSince([...bySeq.values()], since);
}

// Subagent calls of this chat (Claude streams them with parentToolUseId). `total_cost_usd` already includes the ones that finished before the last result;
// usage that arrived after that result is not in the total yet. The transcript counts a sidechain request once; anything only in the event log is added here.
export function subagentExtra(events, { unitPrice = 0, since = [], transcriptSawSubagents = false, endedAt = null } = {}) {
  const byId = new Map();
  let coveredSeq = -1;
  for (const event of events ?? []) {
    if (event.kind === 'divider') { byId.clear(); coveredSeq = -1; continue; }
    if (event.kind === 'message' && event.parentToolUseId && event.usage && event.id) byId.set(String(event.id), event);
    if (event.kind === 'result' && Number.isFinite(event.costUsd)) coveredSeq = Number.isFinite(event.seq) ? event.seq : coveredSeq;
  }
  let messages = [...byId.values()];
  if (transcriptSawSubagents) messages = messages.filter(message => Number.isFinite(message.at) && endedAt != null && message.at > endedAt);
  const tokens = { input: 0, output: 0, read: 0, cacheCreate: 0 }; // `read` is what the loop below and withSubagents add to
  let cost = 0;
  const spent = since.map(() => 0);
  for (const message of messages) {
    const usage = message.usage;
    tokens.input += num(usage.input); tokens.output += num(usage.output); tokens.read += num(usage.cacheRead); tokens.cacheCreate += num(usage.cacheCreate);
    const uncovered = !Number.isFinite(message.seq) || message.seq > coveredSeq;
    const dollars = uncovered && unitPrice > 0 ? tokenWeight(usage) * unitPrice : 0;
    cost += dollars;
    since.forEach((from, index) => { if (dollars > 0 && Number.isFinite(message.at) && message.at >= from) spent[index] += dollars; });
  }
  return { count: messages.length, tokens, cost, spent };
}

// The cost `subagentExtra` reports, kept up to date as events are appended: a live chat asks on every new event, and a full scan each time
// grew with the conversation. A replaced list (trimmed, reloaded) is scanned again from its start.
export function createSubagentTally() {
  let list = null, scanned = 0, last = null, byId = new Map(), coveredSeq = -1;
  return (events, unitPrice = 0) => {
    if (events !== list || scanned > events.length || (scanned && events[scanned - 1] !== last)) { list = events; scanned = 0; byId = new Map(); coveredSeq = -1; }
    for (; scanned < events.length; scanned++) {
      const event = events[scanned];
      if (event.kind === 'divider') { byId.clear(); coveredSeq = -1; continue; }
      if (event.kind === 'message' && event.parentToolUseId && event.usage && event.id) byId.set(String(event.id), event);
      if (event.kind === 'result' && Number.isFinite(event.costUsd)) coveredSeq = Number.isFinite(event.seq) ? event.seq : coveredSeq;
    }
    last = scanned ? events[scanned - 1] : null;
    let cost = 0;
    if (unitPrice > 0) for (const message of byId.values()) if (!Number.isFinite(message.seq) || message.seq > coveredSeq) cost += tokenWeight(message.usage) * unitPrice;
    return cost;
  };
}

export function withSubagents(stats, events, unitPrice = 0, since = []) {
  const extra = subagentExtra(events, { unitPrice, since, transcriptSawSubagents: stats.subRequests > 0, endedAt: stats.endedAt });
  if (!extra.count) return stats;
  const tokens = { ...stats.tokens, input: stats.tokens.input + extra.tokens.input, output: stats.tokens.output + extra.tokens.output, read: stats.tokens.read + extra.tokens.read, write5m: stats.tokens.write5m + extra.tokens.cacheCreate };
  const spentSince = Array.isArray(stats.spentSince) ? stats.spentSince.map((value, index) => value === null || value === undefined ? value : value + (extra.spent[index] ?? 0)) : stats.spentSince;
  return { ...stats, subRequests: stats.subRequests + extra.count, tokens, ...(spentSince && { spentSince }) };
}

// The transcript files of a session: the main one plus its sub-agents (<session>/subagents/*.jsonl), in the first config dir/cwd that has it.
export async function sessionFiles({ sessionId, configDirs, cwds }) {
  if (!/^[0-9a-f-]{8,64}$/i.test(String(sessionId))) return [];
  for (const dir of configDirs) for (const cwd of cwds) {
    const folder = path.join(dir, 'projects', String(cwd).replace(/[^a-zA-Z0-9]/g, '-')), main = path.join(folder, `${sessionId}.jsonl`);
    if (!(await fs.stat(main).catch(() => null))?.isFile()) continue;
    const subs = (await fs.readdir(path.join(folder, sessionId, 'subagents')).catch(() => [])).filter(name => name.endsWith('.jsonl')).map(name => path.join(folder, sessionId, 'subagents', name));
    return [main, ...subs];
  }
  return [];
}
