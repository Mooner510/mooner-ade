// A chat that goes on with another AI tool ("여러 계정 돌려쓰기" across Claude and Codex, account-rotation.js). The chat keeps its id, its record, its name and its
// folder; the session of the tool it leaves is parked, and the other tool gets a session of its own that starts with the conversation so far.
//   divider { reason: 'swap', agent, from, slot, left, text, resumed?, previousCostUsd? }   where it happened in the record: `agent` runs what follows, `from` ran what
//                             came before (`slot`, `left`: their places in meta.tools); `resumed`: a parked session goes on
//   meta.tools   { <slot>: parked session }   the sessions of the tools it left, to go back to (slotOf: one for Claude, whose accounts share a history; one per Codex account)
//   meta.carry   { since, until }             what of the record the session about to start has not heard yet; gone once it has (chat.js startNow)
// What is carried is the conversation as the record has it: what was said, what the tools were asked and what they answered. A model's own reasoning is not: it belongs
// to that model (and is signed for it). Long tool output is shortened, the oldest first.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const NAMES = { claude: 'Claude Code', codex: 'Codex' };
export const toolName = agent => NAMES[agent] ?? agent;
export const isCrossing = event => event?.kind === 'divider' && event.reason === 'swap' && typeof event.agent === 'string';
export const lastCrossing = events => events.findLastIndex(isCrossing);
export const slotOf = (agent, account) => agent === 'claude' ? 'claude' : `${agent}:${account ?? ''}`;

// ── the parked sessions ──
// What belongs to one tool's session and is put away with it. Everything else in the meta is the chat's and goes on as it is.
const PARKED = ['sessionId', 'configDir', 'model', 'lastModel', 'effort', 'sessionAllow', 'allowTools', 'costBase', 'cliCompact', 'compactWindow', 'sandbox', 'network', 'tagSent'];
// A session that would start more than this full of its window is not gone back to: a fresh one gets the shortened conversation instead.
const RESUME_SHARE = 0.75;
export const TALK_TOKENS = 120_000;

/** The meta the chat goes on with as `agent` on `account`. `seq`: the last event the session it leaves knows; `reading`: how full that session is; `added(since)`: the tokens said since. */
export function crossMeta(meta, { agent, account, auth, seq, mode, reading = {}, added = () => 0 }) {
  const from = meta.agent ?? 'claude', parked = Object.fromEntries(PARKED.map(key => [key, meta[key]]).filter(([, value]) => value !== undefined));
  const tools = { ...meta.tools };
  // A rewind that has not reached the session yet (resumeAt), or no session at all: nothing to go back to but the picks (model, effort).
  if (!parked.sessionId || meta.resumeAt) { delete parked.sessionId; delete parked.costBase; }
  tools[slotOf(from, meta.account)] = { ...parked, seq, tokens: reading.tokens || 0, window: reading.window || 0 };
  const slot = slotOf(agent, account), back = tools[slot]; delete tools[slot];
  const resumed = Boolean(back?.sessionId) && !(back.window > 0 && back.tokens + added(back.seq) > back.window * RESUME_SHARE);
  const own = back ? Object.fromEntries(PARKED.filter(key => resumed || !['sessionId', 'costBase', 'sessionAllow', 'tagSent'].includes(key)).map(key => [key, back[key]])) : {};
  // The model and the effort a tool ran with before are its picks; without any it starts on its own default.
  const model = own.model ?? own.lastModel;
  const next = { ...meta, ...Object.fromEntries(PARKED.map(key => [key, undefined])), ...own, model, costBase: own.costBase ?? 0, agent, account, auth, lastAccount: account, lastAuth: auth, accountPick: undefined,
    resumeAt: undefined, fork: undefined, limitWait: undefined, tools: Object.keys(tools).length ? tools : undefined, carry: { since: resumed ? back.seq : 0 } };
  if (!meta.permissionMode && mode) next.permissionMode = mode; // the mode it ran in without a pick: the other tool has no such default
  if (next.limit) { next.limit = { ...next.limit }; delete next.limit.base; delete next.limit.stop; } // what a share is counted from, and the stop, were the other account's
  return { meta: next, resumed };
}
const text = value => typeof value === 'string' && value !== '';
export const cleanCarry = value => value && Number.isSafeInteger(value.since) && value.since >= 0 ? { since: value.since, ...(Number.isSafeInteger(value.until) && { until: value.until }) } : undefined;
export const cleanTools = value => value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
/**
 * Takes a chat to another tool: the open one hands over, and `open(agent)` opens the stored chat again with that tool. When that one does not start, everything is put
 * back and the chat goes on as it was, saying `sorry(error)`. `told(event)`: the line of the move, for whoever has the chat on screen. Resolves with the chat that is open.
 */
export async function crossOver(chat, target, { open, told = () => {}, sorry }) {
  const handed = await chat.crossOut(target);
  let next = null;
  try {
    if (handed.error) throw handed.error;
    if (handed.divider) told(handed.divider);
    next = await open(target.agent);
    await next.begin();
    next.adopt(handed);
  } catch (error) {
    await next?.close().catch(() => {});
    await handed.undo();
    next = await open(chat.agent);
    next.adopt({ ...handed, failed: sorry(error) });
  }
  return next;
}
/** The sessions a chat keeps parked: they are the chat's too, not conversations of their own (chat-search.js). */
export const parkedSessions = meta => Object.entries(cleanTools(meta?.tools) ?? {}).filter(([, item]) => text(item?.sessionId)).map(([slot, item]) => ({ agent: slot.split(':')[0], sessionId: item.sessionId }));

/**
 * The part of a record that `agent`'s own sessions wrote, for what counts that agent's usage. A session that was gone back to goes on where it stopped, so nothing marks the
 * break; before a fresh one the divider stays, with what the one before had cost.
 */
export function toolSegments(events, agent) {
  const first = events.find(isCrossing);
  if (!first) return events;
  const out = [];
  let on = first.from === agent, left = null;
  for (const event of events) {
    if (!isCrossing(event)) { if (on) out.push(event); continue; }
    const next = event.agent === agent;
    if (on && !next) left = event;
    else if (!on && next) { if (left && !event.resumed) out.push(left); left = null; }
    on = next;
  }
  return out;
}

// ── the conversation as it is told to the other tool ──
const TEXT_MAX = 30_000, NEW_RESULT = 8000, OLD_RESULT = 600, NEW_INPUT = 4000, OLD_INPUT = 600, NEW_CALLS = 20;
/** An estimate on the high side: about four letters a token, or one and a half of anything that is not ASCII. */
export const talkTokens = value => { let ascii = 0, other = 0; for (let at = 0; at < value.length; at++) if (value.charCodeAt(at) < 128) ascii++; else other++; return Math.ceil(ascii / 4 + other / 1.5); };
const cut = (value, max) => { const all = String(value ?? ''); if (all.length <= max) return all; const head = Math.ceil(max * 2 / 3); return `${all.slice(0, head)}\n…[${all.length - max} characters left out]…\n${all.slice(all.length - (max - head))}`; };
const plain = content => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content);
  return content.map(part => typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : part?.type === 'image' ? '[image]' : JSON.stringify(part)).join('\n');
};
function shorter(input, max) {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : { value: input };
  if (JSON.stringify(value).length <= max) return value;
  const walk = item => typeof item === 'string' ? cut(item, Math.ceil(max / 2)) : Array.isArray(item) ? item.map(walk) : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).map(([key, part]) => [key, walk(part)])) : item;
  const short = walk(value), json = JSON.stringify(short);
  return json.length <= max * 2 ? short : { shortened: cut(json, max) };
}
const callName = name => String(name ?? '').replace(/[^\w-]/g, '_').slice(0, 64) || 'tool';
const withImages = (said, images) => images > 0 ? `${said}\n[${images} image(s) were attached here]` : said;

/** The record as items in order: { role, text } or { call: { name, input }, result: { text, isError } }. Only the main conversation: a subagent's steps ended up in its report. */
export function talkItems(events, { since = 0, until = Infinity } = {}) {
  const from = events.findLastIndex(event => event.kind === 'divider' && event.reason !== 'swap') + 1;
  const items = [], messages = new Map(), calls = new Map(), shells = new Map();
  for (const event of events.slice(from)) {
    const early = event.seq <= since;
    if (event.seq > until) break;
    if (event.kind === 'shell' && event.phase === 'start') shells.set(event.id, event);
    if (early || event.parentToolUseId) continue;
    if (event.kind === 'user' || (event.kind === 'steer' && event.phase === 'applied')) {
      const said = String(event.text ?? '');
      if (said.trim() && !/^\/(?:compact|clear)(?:\s|$)/.test(said)) items.push({ role: 'user', text: withImages(cut(said, TEXT_MAX), event.images) });
      else if (event.images > 0) items.push({ role: 'user', text: withImages('', event.images).trim() });
    } else if (event.kind === 'peer_message') items.push({ role: 'user', text: cut(`[Message from ${event.sender ?? 'another agent'}]\n${event.text ?? ''}`, TEXT_MAX) });
    else if (event.kind === 'shell' && event.phase === 'end') {
      const run = shells.get(event.id);
      if (run && !run.setup) items.push({ role: 'user', text: `[The user ran a shell command in ${run.cwd ?? 'the work folder'}]\n$ ${cut(run.command, 2000)}\n(exit code ${event.exitCode ?? event.status ?? 'unknown'})\n${cut([event.stdout, event.stderr].filter(Boolean).join('\n'), NEW_RESULT)}`.trim(), shell: true });
    } else if (event.kind === 'message' && event.role !== 'user') {
      const id = event.id ?? `#${event.seq}`, said = messages.get(id) ?? messages.set(id, []).get(id);
      for (const block of event.blocks ?? []) {
        if (block?.type === 'text' && String(block.text ?? '').trim()) {
          // A message can be reported again, longer or the same: the newest wording counts.
          const again = said.find(item => block.text.startsWith(item.raw) || item.raw.startsWith(block.text));
          if (again) { if (block.text.length > again.raw.length) { again.raw = block.text; again.item.text = cut(block.text, TEXT_MAX); } continue; }
          const item = { role: 'assistant', text: cut(block.text, TEXT_MAX) }; said.push({ raw: block.text, item }); items.push(item);
        } else if (block?.type === 'tool_use' && block.id) {
          if (calls.has(block.id)) { calls.get(block.id).call.input = block.input; continue; }
          const item = { call: { name: callName(block.name), input: block.input }, result: null }; calls.set(block.id, item); items.push(item);
        }
      }
    } else if (event.kind === 'tool_result' && calls.has(event.toolUseId)) calls.get(event.toolUseId).result = { text: plain(event.content), isError: event.isError === true };
  }
  return items;
}

const costOf = item => item.call ? talkTokens(item.call.name + JSON.stringify(item.call.input) + item.result.text) + 20 : talkTokens(item.text) + 6;
/** The items within `budget` tokens. The newest tool calls keep more of their output; what does not fit is left out from the oldest on, but never the first request. */
export function fitTalk(items, budget = TALK_TOKENS) {
  const calls = items.filter(item => item.call), fresh = new Set(calls.slice(-NEW_CALLS));
  const list = items.map(item => !item.call ? item : { call: { name: item.call.name, input: shorter(item.call.input, fresh.has(item) ? NEW_INPUT : OLD_INPUT) },
    result: item.result ? { ...item.result, text: cut(item.result.text, fresh.has(item) ? NEW_RESULT : OLD_RESULT) || '(no output)' } : { text: '(no result: it was cut off)', isError: true } });
  const costs = list.map(costOf), first = list.findIndex(item => item.role === 'user' && !item.shell);
  let total = costs.reduce((a, b) => a + b, 0);
  if (total <= budget) return { items: list, dropped: 0, tokens: total };
  const gone = new Set();
  for (let at = 0; at < list.length - 1 && total > budget; at++) if (at !== first) { gone.add(at); total -= costs[at]; }
  return { items: list.filter((_, at) => !gone.has(at)), dropped: gone.size, droppedAfterFirst: first >= 0, tokens: total };
}

/**
 * What the next session is told: a note, then the conversation. Null when there is nothing to tell. `from` ran it so far; `resumed`: the session knows everything up to `since`.
 * `record`: the file with the whole of it.
 */
export function buildTalk(events, { since = 0, until, from, resumed = false, record, budget = TALK_TOKENS } = {}) {
  const items = talkItems(events, { since, until });
  if (!items.length) return null;
  const fit = fitTalk(items, budget), other = toolName(from);
  const note = [
    resumed ? `[ADE] While this session was paused, the same conversation went on in ${other}. What was said and done there since follows.`
      : `[ADE] This conversation ran in ${other} so far and goes on here from now on: the same chat, the same user, the same work folder. What was said and done so far follows.`,
    `Everything below already happened. The tool calls were made with ${other}'s tools: use your own tools from here on, and read a file again before you change it.`,
    fit.dropped ? `${fit.dropped} older entries were left out for length and long tool output is shortened.${record ? ` The whole record is in ${record} (one JSON event a line).` : ''}` : ''
  ].filter(Boolean).join('\n');
  return { note, items: fit.items, tokens: fit.tokens + talkTokens(note) };
}

/** For Codex: the items `thread/inject_items` takes. */
export function codexTalk({ note, items }) {
  const said = (role, value) => ({ type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: value }] });
  return [said('user', note), ...items.flatMap(item => {
    if (!item.call) return [said(item.role, item.text)];
    const id = `call_${randomUUID().replaceAll('-', '')}`;
    return [{ type: 'function_call', call_id: id, name: item.call.name, arguments: JSON.stringify(item.call.input) }, { type: 'function_call_output', call_id: id, output: item.result.text }];
  })];
}

// Claude's own mark for a line no model wrote: such a line counts for no cost, no usage and no prompt cache (claude-cache.js, claude-chat-usage.js).
const SYNTHETIC = '<synthetic>';
/** For Claude: the transcript lines `--resume` reads. `parent`: the line they follow, or null for a new session. */
export function claudeTalk({ note, items }, { sessionId, cwd, version = '2.1.0', parent = null, now = Date.now() }) {
  const lines = [];
  let last = parent, at = now - items.length * 2;
  const add = (type, message) => { const uuid = randomUUID(); lines.push({ parentUuid: last, isSidechain: false, type, message, uuid, timestamp: new Date(at++).toISOString(), userType: 'external', cwd, sessionId, version }); last = uuid; };
  const user = content => add('user', { role: 'user', content });
  const assistant = (content, stop) => add('assistant', { id: `msg_${randomUUID().replaceAll('-', '')}`, type: 'message', role: 'assistant', model: SYNTHETIC, content: [content], stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } });
  user(note);
  for (const item of items) {
    if (!item.call) { if (item.role === 'user') user(item.text); else assistant({ type: 'text', text: item.text }, 'end_turn'); continue; }
    const id = `toolu_${randomUUID().replaceAll('-', '')}`;
    assistant({ type: 'tool_use', id, name: item.call.name, input: item.call.input }, 'tool_use');
    user([{ type: 'tool_result', tool_use_id: id, content: item.result.text, ...(item.result.isError && { is_error: true }) }]);
  }
  return lines;
}

// Claude's folder for the sessions of a work folder (the rule of the CLI, as in chat-worktree.js moveClaudeSession).
const sessionFolder = (configDir, cwd) => path.join(configDir, 'projects', String(path.resolve(cwd)).replace(/[^a-zA-Z0-9]/g, '-'));
/**
 * Writes the talk where Claude finds it and returns the session to resume. `file`: the transcript of the session it goes back to; without one a new session is made.
 * A new line follows the last line of the main conversation, whatever its type: the CLI goes on from the newest one, and what hangs on an earlier one is not read.
 */
export async function writeClaudeTalk(talk, { configDir, cwd, sessionId, file }) {
  if (file) {
    let parent = null, version, own = sessionId, ends = true;
    for (const line of (await fs.readFile(file, 'utf8')).split('\n')) {
      if (!line.includes('"uuid"')) continue;
      try { const entry = JSON.parse(line); if (typeof entry.uuid === 'string' && !entry.isSidechain) { parent = entry.uuid; version = entry.version ?? version; own = entry.sessionId ?? own; } } catch { ends = false; }
    }
    if (parent) {
      const { size } = await fs.stat(file), handle = await fs.open(file, 'r');
      try { if (size) { const { buffer } = await handle.read(Buffer.alloc(1), 0, 1, size - 1); ends = buffer[0] === 10; } } finally { await handle.close(); }
      await fs.appendFile(file, (ends ? '' : '\n') + claudeTalk(talk, { sessionId: own, cwd, parent, ...(version && { version }) }).map(line => JSON.stringify(line) + '\n').join(''));
      return { sessionId, resumed: true };
    }
  }
  const id = randomUUID(), folder = sessionFolder(configDir, cwd);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(folder, `${id}.jsonl`), claudeTalk(talk, { sessionId: id, cwd }).map(line => JSON.stringify(line) + '\n').join(''), { mode: 0o600 });
  return { sessionId: id, resumed: false };
}
