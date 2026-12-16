// What the user typed in a chat, read from the chat's own events: the only source of a quote of the user (the agent bus header, orchestration/words.js), so no
// agent can reword, shorten or invent one.

// Not what carries `by` (plugins, ADE) and not another agent's bus message. A queued steer counts (the user typed it already); its later 'applied' event
// repeats the same text and is skipped.
export function userSaid(event, max = 4000) {
  const said = event.kind === 'user' || (event.kind === 'steer' && event.phase === 'queued') ? event.text : null;
  if (typeof said !== 'string' || !said.trim() || event.by || said.startsWith('[ADE agent bus')) return null;
  const text = said.trim();
  return { text: text.slice(0, max), at: event.at, ...(text.length > max && { cut: text.length }) };
}

// The tools that put a question to the user.
const ASKING = /(?:ask_user|AskUserQuestion|project_request|chat_adopt|rule_propose)$/;

// The turns of a chat, newest first (the running one is the first): a turn starts at a 'user' message (the user's or ADE's own), and a steered message belongs
// to the turn it went into. `said`: what the user typed in it, oldest first. `asked`: the agent asked back in it (a card, or a question at the end).
export function userTurnsOf(events, limit = 60) {
  const turns = [];
  let said = [], reply = '', card = false;
  for (let i = events.length - 1; i >= 0 && turns.length < limit; i--) {
    const event = events[i];
    if (event.kind === 'message' && event.role !== 'user' && !event.parentToolUseId) for (const block of [...event.blocks ?? []].reverse()) {
      if (block?.type === 'tool_use' && ASKING.test(block.name ?? '')) card = true;
      else if (block?.type === 'text' && !reply) reply = String(block.text ?? '').trim();
    }
    const own = userSaid(event);
    if (own) said.unshift(own);
    if (event.kind !== 'user') continue;
    turns.push({ at: event.at, said, asked: card || /[?？]$/.test(reply) });
    said = []; reply = ''; card = false;
  }
  return turns;
}
