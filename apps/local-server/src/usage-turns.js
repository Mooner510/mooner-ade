// Every chat's turns on this server, per agent. A learned usage pair (one turn's cost against the plan's change between two readings) is only
// clean when that turn was the only use in between: with another chat working too, the plan's change holds both chats' use, k comes out too
// small, and every chat's share looks bigger than it is.
// ponytail: keyed by agent, not login, so chats on two different accounts also count as overlapping (a pair is skipped, never wrong).
// An agent run in a terminal is not seen here.
const KEEP = 15 * 60_000, STUCK = 3 * 3_600_000, SLACK = 3_000;
const turns = new Map(); // agent -> [{ chat, start, end }]

export function noteBusy(agent, chat, busy, now = Date.now()) {
  const list = turns.get(agent) ?? [];
  turns.set(agent, list);
  const open = list.find(turn => turn.chat === chat && turn.end === null);
  if (busy && !open) list.push({ chat, start: now, end: null });
  if (!busy && open) open.end = now;
  for (let index = list.length - 1; index >= 0; index--) {
    const turn = list[index];
    if (turn.end === null ? now - turn.start > STUCK : now - turn.end > KEEP) list.splice(index, 1);
  }
}

// from, to: when the readings before and after the chat's last finished turn were taken (server time). The before reading may be a few
// seconds into the turn (nothing is billed that early); the after one must come after the turn ended, not a cached one from inside it.
export function soloTurn(agent, chat, from, to, now = Date.now()) {
  const list = turns.get(agent) ?? [];
  const own = list.filter(turn => turn.chat === chat && turn.end !== null).at(-1);
  if (!own || !Number.isFinite(from) || !Number.isFinite(to) || now - from > KEEP || from > own.start + SLACK || to < own.end) return false;
  return list.every(turn => turn === own || turn.start > to || (turn.end !== null && turn.end < from));
}

export const resetTurns = () => turns.clear(); // tests
