// What the window knows about the orchestration mode (docs/ORCHESTRATOR.md): the orchestrators and the internal project their chats live in.
// One copy for the whole window; the server says `orch/changed` when it is stale (main.tsx useHub), and a burst of those is one reload.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../api';
import type { FinishPolicy, OrchAgent, OrchestrationSettings } from './settings';
import { isOrchEvent, type OrchEvent } from './notify';

export type OrchConfig = {
  access: 'auto' | 'manual'; projects: string[]; adeChats: 'coordinate' | 'delegate';
  commit?: { policy: FinishPolicy; prBase: string; note: string }; model?: OrchestrationSettings['model']; runners?: OrchestrationSettings['runners']; compact?: OrchestrationSettings['compact']; limit?: GroupLimit;
};
// What an orchestrator and its runners may spend (orchestration/limits.js): the kinds of rule a single chat has, for everything and per account ('<agent>:<account>').
export type WindowRule = { window: 'session' | 'weekly'; percent: number };
export type SpendRules = { cost?: number; share?: WindowRule; usage?: WindowRule };
export type GroupLimit = SpendRules & { accounts?: Record<string, SpendRules> };
export type Orchestrator = {
  id: string; chatId: string; title: string; agent: OrchAgent; createdAt: number; order: number; archivedAt?: number;
  config: OrchConfig; rev: number; needs: number; active: number; status?: 'idle' | 'working' | 'attention'; model?: string | null; effort?: string | null;
};
export type OrchState = { homeId: string; orchestrators: Orchestrator[]; settings: OrchestrationSettings };
type Snapshot = { state: OrchState | null; error: string };

let snapshot: Snapshot = { state: null, error: '' }, pending: Promise<void> | null = null, again = false;
const listeners = new Set<() => void>();
const publish = (next: Snapshot) => { snapshot = next; for (const listener of listeners) listener(); };

export function refreshOrchestration(): Promise<void> {
  if (pending) { again = true; return pending; }
  pending = api<OrchState>('orch/state').then(state => publish({ state, error: '' }), cause => publish({ state: snapshot.state, error: cause instanceof Error ? cause.message : String(cause) }))
    .finally(() => { pending = null; if (again) { again = false; void refreshOrchestration(); } });
  return pending;
}
// `enabled`: nothing is asked of the server (and no internal project is opened there) until the mode is first shown.
export function useOrchestration(enabled: boolean): Snapshot {
  const value = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot);
  useEffect(() => { if (enabled && !snapshot.state) void refreshOrchestration(); }, [enabled]);
  return value;
}
// What waits on the user across every orchestrator: the number on the mode switch.
export const needsCount = (state: OrchState | null) => (state?.orchestrators ?? []).reduce((sum, item) => sum + (item.archivedAt ? 0 : item.needs + (item.status === 'attention' ? 1 : 0)), 0);
// A change the user made: the answer is applied by the reload the server's `orch/changed` triggers; this reload covers a window that missed it.
export const orchCall = <T = any>(action: string, input: object = {}) => api<T>(action, input).finally(() => { void refreshOrchestration(); });

// The board of one orchestrator (orchestration/ledger.js `board`): its tasks, its runners as they stand, what was asked and decided.
export type TaskStep = { text: string; state: 'todo' | 'doing' | 'done' | 'skipped' };
export type OrchTask = { id: string; title: string; status: 'active' | 'waiting' | 'done' | 'failed' | 'cancelled'; steps: TaskStep[]; runnerIds: string[]; reportIds: string[]; summary?: string; createdAt: number; updatedAt: number; closedAt?: number };
export type BoardRunner = {
  id: string; title: string; task: string; state: 'live' | 'parked' | 'archived'; status: string; agent: 'claude' | 'codex' | 'cursor'; model: string | null; effort: string | null;
  projectId: string; chatId: string; root: string; cwd: string; turns: number; costUsd: number; startedAt: number; lastTurnAt?: number; taskId?: string; contextTokens?: number; lastLine?: string; asked?: string; approvals?: number;
  report?: { status: 'done' | 'blocked' | 'failed'; summary: string; at: number };
  // Its auto compact window as set (0: off), where its context is compacted by itself right now, and what its compactions did.
  compactWindow?: number; compactAt?: number; compactions?: number; lastCompact?: { at: number; trigger: string; pre: number | null; post: number | null };
};
// A report (docs/ORCHESTRATOR.md, "보고서"): the board carries one line per report, the blocks are read when it is shown.
export type ReportBy = { kind: 'orchestrator' } | { kind: 'runner'; id: string; title: string };
export type ReportHead = { id: string; taskId: string; title: string; by: ReportBy; createdAt: number; updatedAt: number; blocks: number };
export type ReportBlock =
  | { type: 'text'; text: string } | { type: 'html'; html: string } | { type: 'ui'; code: string }
  | { type: 'metrics'; items: { label: string; value: string; sub?: string; tone?: string }[] }
  | { type: 'app'; url: string; title?: string }
  | { type: 'media'; kind: 'image' | 'video'; asset?: string; url?: string; name?: string; alt?: string }
  | { type: 'diff'; path: string; original: string; modified: string; added?: number; removed?: number };
export type Report = Omit<ReportHead, 'blocks'> & { blocks: ReportBlock[] };
// A project the orchestrator works in (its own list and where its runners are) with what ADE keeps about it, and a line of the claim table.
export type BoardProject = { root: string; listed: boolean; worktree: 'auto' | 'always' | 'never'; notes: number };
export type BoardClaim = { id: string; folder: string; path: string; kind: 'file' | 'dir'; runnerId: string; runner: string; mine: boolean; orchestrator?: string; at: number; note?: string };
// A spending rule that holds right now (the runners of `scope` take no work), and a job that was put off (orchestration/queue.js).
export type BoardStop = { id: string; scope: string; label: string; rule: string; at: number; resetsAt?: number; agent?: 'claude' | 'codex' | 'cursor'; name?: string };
export type BoardJob = { id: string; status: 'waiting' | 'failed'; dueAt: number; tool: 'runner_start' | 'runner_send'; target: string; note: string; cond?: { agent: string; account: string; window: string }; ranAt?: number; error?: string };
export type Board = { id: string; rev: number; tasks: OrchTask[]; runners: BoardRunner[]; reports: ReportHead[]; projects: BoardProject[]; claims: BoardClaim[]; stops: BoardStop[]; queue: BoardJob[]; decisions: { at: number; text: string; task?: string }[]; totals: { costUsd: number; turns: number } };
// Read again whenever the orchestration state is (the server says `orch/changed` for every change a board shows).
export function useBoard(orchId: string | undefined, state: OrchState | null, enabled: boolean): Board | null {
  const [board, setBoard] = useState<Board | null>(null), turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    if (!orchId || !enabled) return;
    void api<Board>('orch/board', { id: orchId }).then(next => { if (turn.current === mine) setBoard({ ...next, projects: next.projects ?? [], claims: next.claims ?? [], stops: next.stops ?? [], queue: next.queue ?? [] }); }, () => {});
  }, [orchId, state, enabled]);
  return board && board.id === orchId ? board : null;
}

// What the server says a window may notify about, with its `orch/changed` (main.tsx useHub passes them on; the shell decides by the user's switches).
const watchers = new Set<(event: OrchEvent) => void>();
export const onOrchEvent = (watcher: (event: OrchEvent) => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; };
export function tellOrchEvents(events: unknown) { if (Array.isArray(events)) for (const event of events) if (isOrchEvent(event)) for (const watcher of watchers) watcher(event); }
