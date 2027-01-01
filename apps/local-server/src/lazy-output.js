// Data saving for a remote device (the phone, another PC's window): it gets what is on its screen and the light status of everything else, and
// fetches the rest when the user opens it (docs/REMOTE_UI.md, "데이터 절약"). A plugin session opened with `lazyOutput` can do this; the page turns
// it on with `session/lazy` (on by default on a phone, a setting in a remote PC window). Every other client, and a session that did not turn it on,
// gets everything whole.
//
// One object per session filters every message the server sends it (`message`) and the stored events of a replay (`events`):
// - tool results leave the event (`content: ''`, `lazy: {size, lines}`); the card fetches them with `chat/tool-output` when it is opened. The few
//   results the page reads for what it always shows (artifact links, plan verdicts, answers, agent reports, errors) stay, cut short.
// - tool inputs keep only what the card header shows (`summaryInput`, `lazyInput: true`). In a finished turn the tools under a folded "과정" keep
//   only their name (`lazyInput: 'stub'`): the process header counts them, and opening it asks `chat/blocks`. Thinking is never cut: the PC shows it
//   as it is written, and so does the device (a phone user had to open every "생각" by hand).
// - streamed text and thinking go out in 100 ms batches, and a tool's streamed JSON only as its summary when that changes.
// - a chat or terminal the device does not show sends only its status: `chat/state` with the status keys, `terminal/status` with title and
//   whether its agent asks something. A chat is shown from `chat/open` until `chat/unwatch`; a terminal while `terminal/watch` is on.
// - `chat/state` goes out as the keys that changed since the last one (`patch: true`).
import { isRoleTool, roleTail } from './account-roles.js';
import { artifactToolName } from './artifact-account.js';
import { besideWait, waitTool } from './wait-tools.js';

export const HEAD = 1000;      // what the first step of a text card shows
export const MAX_REPLY = 1_000_000; // the most one reply carries, so a huge file does not fill the link
const KEEP_NAMES = 4000, KEEP_SLOTS = 256, SUMMARY_TEXT = 300, KEPT_RESULT = 2000, BATCH_MS = 100, TERMINAL_MS = 300;
// Results the page reads for what is drawn without opening the card: the turn's artifact links, the plan's verdict, a question's answer, an agent's report,
// how a wait for the user ended and what its server said about it (wait-tools.js).
const keptResult = name => name === 'ExitPlanMode' || name === 'AskUserQuestion' || artifactToolName(name) === 'Artifact' || Boolean(waitTool(name)) || besideWait(name) || /^mcp__.+__(batch|create|update|publish)$/.test(name);
const shortResult = name => name === 'Agent' || name === 'Task';
// Tool cards that are never under a folded process (chat-model.ts processGroups, isJobTool): they keep their summary in a finished turn too.
const alwaysShown = (name, input) => isRoleTool(name) || Boolean(waitTool(name)) || name === 'Agent' || name === 'Task' || name === 'Monitor' || name === 'SendMessage' || name === 'mcp__agent_bus__send_message' || input?.run_in_background === true;
// What the status of a chat not on screen is made of (the sidebar dot, attention, the prompt-cache timer, the tab title): Workspace.tsx onChatState.
export const STATUS_KEYS = ['status', 'pending', 'liveTasks', 'chatTitle', 'cache', 'error', 'recoverable', 'handoff'];
// Same count the cards show: lines of the text without its trailing newlines.
const linesOf = text => { const body = text.replace(/\n+$/, ''); return body ? body.split('\n').length : 0; };

// The first `limit` characters, not cutting a surrogate pair in half.
export function head(text, limit) {
  if (!(limit < text.length)) return text;
  const end = /[\ud800-\udbff]/.test(text[limit - 1] ?? '') ? limit - 1 : limit;
  return text.slice(0, end);
}

// A tool input as the card header needs it: short values whole, long text cut, big objects and arrays left out. A Codex patch keeps its paths.
// The second value says whether anything was left out (the card then fetches the whole input when it is opened).
export function summaryInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [{}, false];
  const out = {}; let cut = false;
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string') { out[key] = head(value, SUMMARY_TEXT); cut ||= out[key] !== value; }
    else if (value === null || typeof value !== 'object') out[key] = value;
    else if (key === 'changes' && Array.isArray(value)) { out.changes = value.map(change => ({ path: typeof change?.path === 'string' ? change.path : '' })); cut = true; }
    else if (JSON.stringify(value).length <= SUMMARY_TEXT) out[key] = value;
    // A long list keeps its length and its first entry (the header says "3개 항목", a question's first line), the rest are empty.
    else if (Array.isArray(value)) { out[key] = value.map((item, at) => at === 0 && item && typeof item === 'object' && !Array.isArray(item) ? summaryInput(item)[0] : {}); cut = true; }
    else cut = true;
  }
  return [out, cut];
}

// What a tool's input says so far while its JSON is still arriving: the same reading as the page's partialToolInput (web/src/chat-model.ts).
const PARTIAL_KEYS = /"(command|description|file_path|notebook_path|pattern|url|query|path|prompt|subagent_type)"\s*:\s*"((?:[^"\\]|\\.)*)/g;
export function partialToolInput(json) {
  try { const value = JSON.parse(json); if (value && typeof value === 'object' && !Array.isArray(value)) return value; } catch { /* still arriving */ }
  const out = {};
  for (const match of json.matchAll(PARTIAL_KEYS)) {
    if (match[1] in out) continue;
    const raw = match[2].replace(/\\(u[0-9a-fA-F]{0,3})?$/, '');
    try { out[match[1]] = JSON.parse(`"${raw}"`); } catch { out[match[1]] = raw; }
  }
  return out;
}

function slimToolUse(block, stub) {
  const name = String(block.name ?? ''), input = block.input && typeof block.input === 'object' ? block.input : {};
  if (stub && !alwaysShown(name, input)) return { ...block, input: {}, lazyInput: 'stub' };
  const [summary, cut] = summaryInput(input);
  return cut ? { ...block, input: summary, lazyInput: true } : block;
}
const slimBlock = (block, stub) => block?.type === 'tool_use' ? slimToolUse(block, stub) : block;
// A message event as the device gets it (stub: its turn is over, so its process is folded).
export const slimMessage = (event, stub) => Array.isArray(event.blocks) ? { ...event, blocks: event.blocks.map(block => slimBlock(block, stub)) } : event;
// A message of an opened process (`chat/blocks`): its tools with their summaries, its text and thinking whole.
export const filledMessage = event => Array.isArray(event.blocks) ? { ...event, blocks: event.blocks.map(block => block?.type === 'tool_use' ? slimToolUse(block, false) : block) } : event;

function slimResult(event, name) {
  if (typeof event.content !== 'string' || !event.content) return event;
  const content = event.content, keep = event.isError ? SUMMARY_TEXT : keptResult(name) ? KEPT_RESULT : shortResult(name) ? SUMMARY_TEXT : 0;
  let shown = head(content, keep);
  // The card of work handed to a role shows its pictures and opens its chat: both stand at the end of the answer.
  if (isRoleTool(name) && content.length > KEPT_RESULT) shown = `${head(content, SUMMARY_TEXT)}\n…\n${roleTail(content)}`;
  else if (isRoleTool(name)) return event;
  return shown === content ? event : { ...event, content: shown, lazy: { size: content.length, lines: linesOf(content) } };
}

// `out(message)`: hands a message on to the session (after this filter). `terminalInfo(projectId, id)`: {title, asking} of a terminal, read by the server.
export function createLazyOutput({ out = () => {}, terminalInfo = () => ({}) } = {}) {
  let enabled = false;
  const names = new Map(), runs = new Set(), chats = new Set(), terminals = new Set();
  const sentStates = new Map(); // chat id -> {key: JSON of what this session last got}
  const slots = new Map(); // `${chat}\0${message}\0${index}` -> {id, name, json, sent}: a tool whose JSON is streaming
  const batches = new Map(); // chat id -> {value, timer}: streamed text not sent yet
  const terminalWaits = new Map(), terminalSent = new Map(); // terminal id -> {projectId, status, timer} / JSON of the last status sent
  const learn = (id, name) => {
    if (typeof id !== 'string' || typeof name !== 'string') return;
    names.delete(id); names.set(id, name);
    if (names.size > KEEP_NAMES) names.delete(names.keys().next().value);
  };
  const learnBlocks = event => { for (const block of Array.isArray(event.blocks) ? event.blocks : []) if (block?.type === 'tool_use') learn(block.id, block.name); };

  // A stored or replayed event (not a delta). `stub`: it belongs to a finished turn.
  function slimEvent(event, stub) {
    if (!event || typeof event !== 'object') return event;
    if (event.kind === 'message') { learnBlocks(event); return slimMessage(event, stub); }
    if (event.kind === 'tool_result') return slimResult(event, names.get(event.toolUseId) ?? '');
    if (event.kind === 'shell') {
      if (event.phase === 'output') return runs.has(event.id) ? event : null;
      if (event.phase === 'end') {
        // A run watched to its end already has all of it on screen.
        if (runs.delete(event.id)) return event;
        const stdout = String(event.stdout ?? ''), stderr = String(event.stderr ?? '');
        if (stdout || stderr) return { ...event, stdout: '', stderr: '', lazy: { stdout: stdout.length, stderr: stderr.length, stdoutLines: linesOf(stdout), stderrLines: linesOf(stderr) } };
      }
    }
    return event;
  }

  const flush = chatId => {
    const batch = batches.get(chatId);
    if (!batch) return;
    batches.delete(chatId); clearTimeout(batch.timer); out(batch.value);
  };
  function delta(value) {
    const event = value.event, chatId = value.id;
    if (event.phase === 'text' || event.phase === 'thinking') {
      const batch = batches.get(chatId), prev = batch?.value.event;
      if (prev && prev.phase === event.phase && prev.messageId === event.messageId && prev.index === event.index && prev.parentToolUseId === event.parentToolUseId) { batch.value = { ...batch.value, event: { ...prev, text: prev.text + String(event.text ?? '') } }; return; }
      flush(chatId);
      const timer = setTimeout(() => flush(chatId), BATCH_MS); timer.unref?.();
      batches.set(chatId, { value: { ...value, event: { ...event, text: String(event.text ?? '') } }, timer });
      return;
    }
    flush(chatId);
    const key = `${chatId}\0${event.messageId ?? ''}\0${Number(event.index) || 0}`;
    if (event.phase === 'tool') {
      learn(event.id, event.name);
      slots.delete(key); slots.set(key, { id: event.id, name: event.name, json: '', sent: '' });
      if (slots.size > KEEP_SLOTS) slots.delete(slots.keys().next().value);
      if (!event.input || typeof event.input !== 'object') return out(value);
      const [summary, cut] = summaryInput(event.input);
      return out(cut ? { ...value, event: { ...event, input: summary } } : value);
    }
    if (event.phase === 'toolInput') {
      // The tool's own `tool` delta, with the summary of what arrived so far, and only when that summary changed.
      const slot = slots.get(key);
      if (!slot) return;
      slot.json += String(event.text ?? '');
      const [summary] = summaryInput(partialToolInput(slot.json)), sent = JSON.stringify(summary);
      if (sent === slot.sent) return;
      slot.sent = sent;
      return out({ ...value, event: { kind: 'delta', phase: 'tool', messageId: event.messageId, index: event.index, id: slot.id, name: slot.name, input: summary, ...(event.parentToolUseId && { parentToolUseId: event.parentToolUseId }) } });
    }
    out(value);
  }

  // The keys of a chat's state that changed since this session last got it: all of them for a chat on screen, the status keys for another.
  function statePatch(chatId, state, keys) {
    const sent = sentStates.get(chatId) ?? {}, patch = {};
    for (const key of keys) {
      const json = JSON.stringify(state?.[key] ?? null);
      if (sent[key] !== json) { sent[key] = json; patch[key] = state?.[key] ?? null; }
    }
    sentStates.set(chatId, sent);
    return patch;
  }
  const statusOnly = state => Object.fromEntries(STATUS_KEYS.filter(key => state && key in state).map(key => [key, state[key]]));

  function terminalStatus(value) {
    const wait = terminalWaits.get(value.id);
    if (wait) { wait.status = value.status; return; }
    const timer = setTimeout(() => {
      const { projectId, status } = terminalWaits.get(value.id); terminalWaits.delete(value.id);
      if (terminals.has(value.id)) return;
      const info = terminalInfo(projectId, value.id) ?? {};
      const message = { type: 'terminal/status', projectId, id: value.id, status, ...(typeof info.title === 'string' && { title: info.title }), asking: info.asking === true };
      const key = JSON.stringify(message);
      if (terminalSent.get(value.id) !== key) { terminalSent.set(value.id, key); out(message); }
    }, TERMINAL_MS);
    timer.unref?.();
    terminalWaits.set(value.id, { projectId: value.projectId, status: value.status, timer });
  }

  return {
    get enabled() { return enabled; },
    enable(on) { enabled = on === true; if (!enabled) for (const id of [...batches.keys()]) flush(id); },
    // Every message the server sends this session: handed to `out` as the device gets it (possibly later, or not at all).
    message(value) {
      if (!enabled) return out(value);
      const type = value?.type;
      if (type === 'chat/event') {
        if (!chats.has(value.id)) return;
        const event = value.event;
        if (event?.kind === 'delta') return delta(value);
        flush(value.id);
        if (event?.kind === 'message' && event.id !== undefined) for (const key of slots.keys()) if (key.startsWith(`${value.id}\0${event.id}\0`)) slots.delete(key);
        const shown = slimEvent(event, false);
        return shown ? out(shown === event ? value : { ...value, event: shown }) : undefined;
      }
      if (type === 'chat/state') {
        flush(value.id);
        const patch = statePatch(value.id, value.state, chats.has(value.id) ? Object.keys(value.state ?? {}) : STATUS_KEYS);
        return Object.keys(patch).length ? out({ ...value, state: patch, patch: true }) : undefined;
      }
      if (type === 'chat/agent') { flush(value.id); sentStates.delete(value.id); return out({ ...value, state: statePatch(value.id, value.state, Object.keys(value.state ?? {})) }); }
      if (type === 'snapshot' && Array.isArray(value.snapshot?.chats)) {
        const listed = value.snapshot.chats.map(item => { const state = statusOnly(item.state); statePatch(item.id, state, Object.keys(state)); return { ...item, state }; });
        return out({ ...value, snapshot: { ...value.snapshot, chats: listed } });
      }
      if (type === 'terminal' && !terminals.has(value.id)) return terminalStatus(value);
      if (type === 'terminal/replay' && !terminals.has(value.id)) {
        const { append: _append, ...rest } = value, info = terminalInfo(value.projectId, value.id) ?? {};
        terminalSent.delete(value.id);
        return out({ ...rest, data: '', lazy: true, ...(typeof info.title === 'string' && { title: info.title }), asking: info.asking === true });
      }
      if (type === 'terminal/exit') { terminals.delete(value.id); terminalSent.delete(value.id); }
      out(value);
    },
    // The stored events of a replay (`chat/open`, `chat/history`): everything up to the last `result` in it is a finished turn (`stub: false` keeps summaries).
    events(list, { stub = true } = {}) {
      if (!enabled) return list;
      let last = -1;
      if (stub) for (let at = list.length - 1; at >= 0; at--) if (list[at]?.kind === 'result') { last = at; break; }
      return list.map((event, at) => slimEvent(event, at <= last)).filter(Boolean);
    },
    // A chat `chat/open` answered: it is on screen from here on, and the state that came with it is what the next patches build on.
    opened(chatId, state) { chats.add(chatId); if (state) statePatch(chatId, state, Object.keys(state)); },
    unwatch(chatId) { flush(chatId); chats.delete(chatId); },
    statusOnly,
    watch(id, on) { if (typeof id === 'string') { if (on) runs.add(id); else runs.delete(id); } },
    watchTerminal(id, on) { if (typeof id !== 'string') return; if (on) { terminals.add(id); terminalSent.delete(id); } else terminals.delete(id); }
  };
}
