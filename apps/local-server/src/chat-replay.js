import { slimMessage } from './lazy-output.js';

// What a phone gets of a chat's stored events on open: the same events, but without what it cannot show or never reads. Image previews (data URLs of up to
// 150,000 characters, which gzip hardly shrinks) stay on the last few messages; older ones show as a count (UserImages). A tool's output is cut at the
// length the chat shows its text up to (the page clips at 6,000 characters), with some room. The PC's stored events are not touched.
export const KEEP_PREVIEWS = 3, MAX_RESULT = 12_000;
export function slimEvents(events) {
  let keep = KEEP_PREVIEWS;
  const keepers = new Set();
  for (let index = events.length - 1; index >= 0 && keep > 0; index--) {
    const event = events[index];
    if (event.previews?.length && (event.kind === 'user' || event.kind === 'steer')) { keepers.add(index); keep--; }
  }
  return events.map((event, index) => {
    if (event.previews?.length && !keepers.has(index) && (event.kind === 'user' || event.kind === 'steer')) {
      const { previews: _dropped, ...rest } = event; return rest;
    }
    if (event.kind === 'tool_result' && typeof event.content === 'string' && event.content.length > MAX_RESULT) {
      return { ...event, content: `${event.content.slice(0, MAX_RESULT)}\n… (${event.content.length - MAX_RESULT}자 생략)` };
    }
    return event;
  });
}

// One page of a chat for a device that saves data (docs/REMOTE_UI.md, "데이터 절약"): whole turns from the end (or from before `before`, a seq)
// back until their text (the user's and the agent's, not tools) reaches `budget` characters, at least one turn. A /clear ends the history: the
// page stops at it (the chat shows only what came after). `more`: older turns are left. The first page also carries the newest `title` of each
// kind from before it, the chat's name. `list` is the chat's retained events (rewinds applied), so a page never needs an earlier one to make sense.
const turnStart = event => event.kind === 'user' || event.kind === 'peer_message' || event.kind === 'divider';
const textOf = event => event.kind === 'user' || event.kind === 'peer_message' ? String(event.text ?? '').length
  : event.kind === 'message' && Array.isArray(event.blocks) ? event.blocks.reduce((sum, block) => sum + (block?.type === 'text' ? String(block.text ?? '').length : 0), 0) : 0;
export function pageOf(list, { before = null, budget = 1000 } = {}) {
  let end = before === null ? list.length : list.findIndex(event => event.seq >= before);
  if (end < 0) end = list.length;
  let cut = 0, more = false, size = 0;
  for (let at = end - 1; at >= 0; at--) {
    const event = list[at];
    size += textOf(event);
    if (event.kind === 'divider') { cut = at; break; }
    if (turnStart(event) && size >= budget) { cut = at; more = list.slice(0, at).some(turnStart); break; }
  }
  const titles = [];
  if (before === null && list[cut]?.kind !== 'divider') {
    const seen = new Set();
    for (let at = cut - 1; at >= 0 && list[at].kind !== 'divider'; at--) {
      const event = list[at];
      if (event.kind === 'title' && !seen.has(event.source)) { seen.add(event.source); titles.unshift(event); }
    }
  }
  return { events: [...titles, ...list.slice(cut, end)], before: cut < end ? list[cut].seq : null, more };
}

// Active tasks may have started before the first page. Keep their call and start time without fetching their original turns.
export function activeTaskEvents(list, before, liveTasks) {
  if (before === null || !liveTasks.length) return [];
  const calls = new Set(liveTasks), starts = new Set(liveTasks), context = [];
  for (let at = list.length - 1; at >= 0 && (calls.size || starts.size); at--) {
    const event = list[at];
    if (event.kind === 'divider') break;
    if (event.kind === 'task' && event.phase === 'background' && starts.has(event.toolUseId) && event.seq < before) context.push(event);
    if (event.kind === 'task' && event.phase === 'start' && starts.delete(event.toolUseId) && event.seq < before) context.push(event);
    if (event.kind !== 'message' || !Array.isArray(event.blocks)) continue;
    const blocks = event.blocks.filter(block => block?.type === 'tool_use' && calls.delete(block.id));
    if (event.seq < before && blocks.length) context.push(slimMessage({ kind: 'message', seq: event.seq, id: event.id, parentToolUseId: event.parentToolUseId, blocks }, false));
  }
  return context.reverse();
}
