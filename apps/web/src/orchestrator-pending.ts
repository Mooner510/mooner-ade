// Requests the orchestrator panel's buttons just sent (보고/커밋/푸시/PR 요청, 상태 묻기). The send itself returns only once the chat's agent has
// started and taken the message, which can take seconds, so the card shows the request at once and stops showing it when the server's overview
// has caught up (the chat is working, or its turn or events moved on from what the card showed at the click), the send failed, or after PENDING_KEEP.
// The server's times are never compared with this device's clock: a phone's clock may be off from the PC's.
export type PendingKind = 'finish' | 'status';
type Seen = { id: string; status: string; turnAt: number; lastEventAt: number };
export type PendingEntry = { at: number; kind: PendingKind; turnAt: number; lastEventAt: number };
export type Pending = Record<string, PendingEntry>;

export const PENDING_KEEP = 30_000;

export const pendingEntry = (agent: Seen, kind: PendingKind, now: number): PendingEntry => ({ at: now, kind, turnAt: agent.turnAt, lastEventAt: agent.lastEventAt });

// The entries still waiting for the server. The same object back when nothing ended, so a state update with it changes nothing.
export function settle(pending: Pending, agents: readonly Seen[], now: number): Pending {
  let next: Pending | null = null;
  for (const [id, entry] of Object.entries(pending)) {
    const agent = agents.find(item => item.id === id);
    const caught = !agent || agent.status !== 'idle' || agent.turnAt > entry.turnAt || agent.lastEventAt > entry.lastEventAt || now - entry.at > PENDING_KEEP;
    if (caught) { next ??= { ...pending }; delete next[id]; }
  }
  return next ?? pending;
}

// A card as it will look once the request is taken: working, nothing left to flag or finish.
export function withPending<T extends { status: string; flags: readonly string[]; finish?: string }>(agent: T, entry: PendingEntry | undefined): T & { pending?: PendingKind } {
  if (!entry) return agent;
  const { finish: _finish, ...rest } = agent;
  return { ...(rest as T), status: 'working', flags: [], pending: entry.kind };
}
