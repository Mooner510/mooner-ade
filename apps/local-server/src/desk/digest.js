// What the desk knows of a chat (docs/DESK.md): its first and latest requests, how its last answer began and ended, and when the user last spoke in it.
// Read from the chat's own events, newest first, so a long conversation costs no more than a short one.
import { userSaid } from '../user-words.js';

const flat = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const clip = (value, max) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
export const answerOf = event => event.kind === 'message' && event.role !== 'user' && !event.parentToolUseId ? (event.blocks ?? []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n').trim() : '';
// A line that names a file the chat made for the user (chat-prompt, scheduler/artifacts.js).
export const namesFiles = text => /^[ \t>*-]*ADE_ARTIFACT[:=]/m.test(text);
const FORM = /```ui\s[\s\S]*?\[\s*"form"/;
// An answer that ends by asking the user to choose (a form card): the next request waits for that answer. A closing "~할까요?" is an offer, not a stop.
export const asksBack = text => FORM.test(String(text ?? ''));

// How the turn that a message sent at `since` started or joined came out, from what the chat stored: null when no end of it is there (it was cut off).
export function outcomeOf(events, since) {
  const at = events.findLastIndex(event => event.kind === 'result' && event.at >= since);
  if (at < 0) return null;
  const end = events[at]; let text = end.status === 'success' ? String(end.text ?? '').trim() : '';
  for (let i = at - 1; !text && i >= 0 && events[i].kind !== 'result' && events[i].kind !== 'user'; i--) text = answerOf(events[i]);
  const files = [];
  for (let i = at - 1; i >= 0 && events[i].kind !== 'result' && events[i].kind !== 'user'; i--) if (events[i].id && namesFiles(answerOf(events[i]))) files.unshift(events[i].id);
  return { status: end.status, text, ...(files.length && { files }) };
}

export function digestChat(events, { recent = 3 } = {}) {
  const last = []; let reply = '', at = 0, first = '';
  for (let i = events.length - 1; i >= 0 && (last.length < recent || !reply); i--) {
    if (!reply) reply = answerOf(events[i]);
    const said = userSaid(events[i], 1000);
    if (said && last.length < recent) { last.unshift(said.text); at ||= said.at; }
  }
  for (const event of events) { const said = userSaid(event, 400); if (said) { first = said.text; break; } }
  const whole = flat(reply);
  return { first: flat(first), last: last.map(flat), at, asked: asksBack(reply), reply: whole.length > 330 ? `${clip(whole.slice(0, 150), 150)} … ${whole.slice(-170)}` : whole };
}
