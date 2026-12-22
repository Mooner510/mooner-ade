// What the window knows about the orchestration mode (docs/ORCHESTRATOR.md): the orchestrators and the internal project their chats live in.
// One copy for the whole window; the server says `orch/changed` when it is stale (main.tsx useHub), and a burst of those is one reload.
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';
import type { FinishPolicy, OrchAgent, OrchestrationSettings } from './settings';
import { isOrchEvent, type OrchEvent } from './notify';
import { orchHere } from './remote';
import type { ChatAgent } from '../api';

export type OrchConfig = {
  access: 'auto' | 'manual'; projects: string[]; adeChats: 'coordinate' | 'delegate';
  commit?: { policy: FinishPolicy; prBase: string; note: string }; model?: OrchestrationSettings['model']; runners?: OrchestrationSettings['runners']; compact?: OrchestrationSettings['compact']; limit?: GroupLimit;
  tasks?: OrchestrationSettings['tasks'];
};
// What an orchestrator and its runners may spend (orchestration/limits.js): the kinds of rule a single chat has, for everything and per account ('<agent>:<account>').
export type WindowRule = { window: 'session' | 'weekly'; percent: number };
export type SpendRules = { cost?: number; share?: WindowRule; usage?: WindowRule };
export type GroupLimit = SpendRules & { accounts?: Record<string, SpendRules> };
export type Orchestrator = {
  id: string; chatId: string; title: string; agent: OrchAgent; createdAt: number; order: number; archivedAt?: number;
  config: OrchConfig; rev: number; needs: number; unread?: { reports: number; tasks: number }; active: number; status?: 'idle' | 'working' | 'attention'; model?: string | null; effort?: string | null;
};
// `off`: the PC's built-in Orchestrator V1 plugin is off (docs/ORCHESTRATOR.md "V1 동결"): the list is empty and nothing of the mode is shown.
export type OrchState = { homeId: string; orchestrators: Orchestrator[]; settings: OrchestrationSettings; off?: boolean };
type Snapshot = { state: OrchState | null; error: string };

let snapshot: Snapshot = { state: null, error: '' }, pending: Promise<void> | null = null, again = false;
const listeners = new Set<() => void>();
const publish = (next: Snapshot) => { snapshot = next; for (const listener of listeners) listener(); };

export function refreshOrchestration(): Promise<void> {
  if (pending) { again = true; return pending; }
  pending = api<OrchState>('orch/state').then(state => { keepOff(state.off === true); publish({ state, error: '' }); }, cause => publish({ state: snapshot.state, error: cause instanceof Error ? cause.message : String(cause) }))
    .finally(() => { pending = null; if (again) { again = false; void refreshOrchestration(); } });
  return pending;
}
// Whether the mode may be shown at all. Until the first answer the device goes by the last one it had (kept here), so a window that starts shows
// nothing of a mode that is off; with no answer yet ever, `unknown` decides (the shell keeps a saved orchestration screen, buttons wait).
const OFF_KEY = 'ade-orch-off';
function keepOff(off: boolean) { try { localStorage.setItem(OFF_KEY, off ? '1' : '0'); } catch { /* private mode: this page only */ } }
function lastOff(): boolean | null { try { const saved = localStorage.getItem(OFF_KEY); return saved === null ? null : saved === '1'; } catch { return null; } }
export function orchAvailable(state: OrchState | null, unknown: boolean): boolean {
  if (state) return state.off !== true;
  const off = lastOff();
  return off === null ? unknown : !off;
}
// For a part of the window outside the shell (a chat's header, the settings window): the shell asks for the state at start (main.tsx).
export function useOrchOn(): boolean {
  const { state } = useOrchestration(false);
  return orchHere && orchAvailable(state, false);
}
// `enabled`: nothing is asked of the server (and no internal project is opened there) until the mode is first shown.
export function useOrchestration(enabled: boolean): Snapshot {
  const value = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot);
  useEffect(() => { if (enabled && !snapshot.state) void refreshOrchestration(); }, [enabled]);
  return value;
}
// What waits on the user across every orchestrator: the number on the mode switch.
// Reports not read yet count too: reading them is what the user is asked to do. A finished task is only marked on its row (not counted).
// "확인 필요" over every orchestrator, for the mode switch's badge: the screen's own count (topic-nav.ts needOf, `built`) where it has built the board,
// else the server's (the questions and approvals waiting). Unread reports are not something to decide: they are not counted.
export const needsCount = (state: OrchState | null, built: Record<string, number> = {}) => (state?.orchestrators ?? []).reduce((sum, item) => sum + (item.archivedAt ? 0 : built[item.id] ?? item.needs + (item.status === 'attention' ? 1 : 0)), 0);
// A change the user made: the answer is applied by the reload the server's `orch/changed` triggers; this reload covers a window that missed it.
export const orchCall = <T = any>(action: string, input: object = {}) => api<T>(action, input).finally(() => { void refreshOrchestration(); });

// The board of one orchestrator (orchestration/ledger.js `board`): its tasks, its runners as they stand, what was asked and decided.
// by: the runner that marked it last; owner: who it is given to (a runner id, or 'user' for the user's review of a result); note: one line on what is done in it;
// kind 'review': the user's check of the task's result (task.check), open until the user answers it (seen.js, ledger.js reviewStep).
export type TaskStep = { text: string; state: 'todo' | 'doing' | 'done' | 'skipped'; at?: number; by?: string; owner?: string; note?: string; kind?: 'review'; unmarked?: boolean;
  // The board's view (ledger.js shownTasks): its runner marked it doing and no longer works, so it is shown as not started.
  stopped?: boolean };
export type TaskResult = { at: number; status: OrchTask['status']; summary?: string; outcome?: string; check?: string[]; unverified?: string[]; evidence?: { report: string; blocks: number[] }; links?: Link[]; upTo?: number; runnerIds?: string[]; report?: string; asked?: string };
// Why a task waits (orchestration/ledger.js blockedOn): the user's decision, something the user does, a time, someone else, an error.
// What a card or a line of work points to: another page, a report or a task of the board (orchestration/rich.js links).
export type Link = { label: string; url?: string; report?: string; task?: string };
export type Fact = { label: string; value: string; sub?: string; tone?: string };
export type BlockedOn = { kind: 'user_decision' | 'user_action' | 'until_time' | 'external' | 'error'; what: string; who?: string; since: number; recheckAt?: number; checks?: number;
  // A thing the user does, told in parts (rich.js): why in a line, what to do (a command in a box), what follows, anything else.
  summary?: string; steps?: { text: string; command?: string }[]; then?: string[]; note?: string; links?: Link[] };
// `following`: the orchestrator is still taking up what the user said about it (an answer to its question, a word about its result): in progress, whatever its status.
// `idle`: an open task nothing moves, which its orchestrator left that way (no runner at work, nothing queued, planned or asked: blocked.js left). It is stopped, not
// in progress, whatever its status or its runners' last reports say; the orchestrator is told, and when it stays so the user is asked.
export type OrchTask = { following?: boolean; idle?: boolean; id: string; title: string; status: 'active' | 'waiting' | 'done' | 'failed' | 'cancelled'; steps: TaskStep[]; runnerIds: string[]; reportIds: string[]; summary?: string; links?: Link[]; createdAt: number; updatedAt: number; closedAt?: number;
  // Why it waits, and that nobody has looked at it for a long time though it waits for nothing (blocked.js sweep).
  blockedOn?: BlockedOn; neglectedAt?: number;
  // 지금 일이 끝나면 이 작업을 맡을 러너(오케스트레이터가 정한 계획). 러너를 붙이지는 않는다.
  nextRunner?: string;
  // What its result tells the user beside the summary (rich.js outcome): what to check ([] for nothing), what was not verified, the report blocks that show it.
  check?: string[]; unverified?: string[]; evidence?: { report: string; blocks: number[] };
  // What is in place now that it is done, in one line (rich.js outcome): the headline of its result.
  outcome?: string;
  // The commits each runner made for it (ledger.js report): read as files and diffs with `orch/task/changes` (Changes.tsx).
  changes?: { runner: string; branch: string; from: string; to: string }[];
  // Its earlier results, oldest first: a task that opened again keeps what it had answered (ledger.js archiveResult).
  results?: TaskResult[];
  // Pages published on claude.ai for it, newest last (orchestration/artifacts.js): `by` is 'orchestrator' or the runner's id.
  artifacts?: TaskPage[] };
export type TaskPage = { url: string; title?: string; by: string; at: number };
export type BoardRunner = {
  id: string; title: string; task: string; state: 'live' | 'parked' | 'archived'; status: string; agent: ChatAgent; account?: string; model: string | null; effort: string | null;
  projectId: string; chatId: string; root: string; cwd: string; project?: string; worktree?: boolean; turns: number; costUsd: number; startedAt: number; lastTurnAt?: number; closedAt?: number; adopted?: boolean; detached?: boolean; taskId?: string;
  // 고정(다시 쓰려고 남겨 둠): 일을 끝내도 종료되지 않고 쉰다. worktreeKept: 종료된 러너의 작업 폴더를 지우지 않은 까닭(커밋 안 된 변경, 푸시 안 된 커밋).
  keep?: boolean; worktreeKept?: { why: string; path?: string; branch?: string }; contextTokens?: number; tokens?: { input: number; output: number; cacheRead: number; cacheCreate: number }; lastLine?: string; loginRequired?: boolean; asked?: string; approvals?: number;
  // How many of its own subagents (the agent's Task/Agent calls) run right now.
  subagents?: number;
  // 일하는 동안 지금 하는 일 한 줄(도구 호출이나 쓰는 중인 글). 턴이 끝나면 없다.
  liveLine?: string;
  report?: { status: 'done' | 'blocked' | 'failed'; summary: string; at: number };
  // Its auto compact window as set (0: off), where its context is compacted by itself right now, and what its compactions did.
  compactWindow?: number; compactAt?: number; compactions?: number; swaps?: number; lastSwap?: { at: number; tokens?: number }; swapLog?: { at: number; why: 'size' | 'idle'; tokens?: number }[]; lastCompact?: { at: number; trigger: string; pre: number | null; post: number | null };
  // The subagents it runs right now (orchestration/subagents.js): what each was given, its kind, the model its call named, what it does now.
  agents?: { id: string; text: string; type?: string; model?: string; now?: string }[];
};
// A report (docs/ORCHESTRATOR.md, "보고서"): the board carries one line per report, the blocks are read when it is shown.
export type ReportBy = { kind: 'orchestrator' } | { kind: 'runner'; id: string; title: string };
export type ReportHead = { id: string; taskId: string; title: string; verdict?: string; by: ReportBy; createdAt: number; updatedAt: number; blocks: number };
// Any block may name a `fold`: blocks that follow one another with the same one are shown behind one line the user opens.
export type ReportBlock = (
  | { type: 'text'; text: string } | { type: 'html'; html: string } | { type: 'ui'; code: string }
  | { type: 'metrics'; items: { label: string; value: string; sub?: string; tone?: string }[] }
  | { type: 'app'; url: string; title?: string }
  | { type: 'media'; kind: 'image' | 'video'; asset?: string; url?: string; name?: string; alt?: string }
  | { type: 'link'; label: string; url?: string; report?: string; task?: string; note?: string }
  | { type: 'diff'; path: string; original: string; modified: string; added?: number; removed?: number }
) & { fold?: string };
export type Report = Omit<ReportHead, 'blocks'> & { blocks: ReportBlock[] };
// A project the orchestrator works in (its own list and where its runners are) with what ADE keeps about it, and a line of the claim table.
export type BoardProject = { root: string; listed: boolean; worktree: 'auto' | 'always' | 'never'; notes: number };
export type BoardClaim = { id: string; folder: string; path: string; kind: 'file' | 'dir'; runnerId: string; runner: string; mine: boolean; orchestrator?: string; at: number; note?: string };
// A spending rule that holds right now (the runners of `scope` take no work), and a job that was put off (orchestration/queue.js).
export type BoardStop = { id: string; scope: string; label: string; rule: string; at: number; resetsAt?: number; agent?: ChatAgent; name?: string };
export type BoardJob = { id: string; status: 'waiting' | 'failed'; dueAt: number; tool: 'runner_start' | 'runner_send' | 'task_recheck'; target: string; taskId?: string; note: string; cond?: { agent: string; account: string; window: string }; ranAt?: number; error?: string;
  // A runner_start that found every runner place taken: it runs as soon as one comes free (orchestration/queue.js waitForSlot).
  slot?: boolean };
// What the context work costs and saves (local-server/src/orchestration/stats.js): counts and ids, read from the journal and the topics' counters. Absent where the context rules are off.
export type EfficiencyTopic = { id: string; title: string; version: number; runners: number; costUsd: number; turns: number; startHit: number | null; folds: number; unchanged: number; edits: number; reverts: number; closeouts: number; lookups: number; emptyLookups: number };
export type Efficiency = {
  at: number; mode: string;
  sessions: { sessionHit?: number | null; packed: number; started: number; firstRequests: number; startHit: number | null; startHitMin: number | null; startWrite: number | null; startInstructions: number; startMessage: number };
  gate: { waits: number; avoided: number; timeouts: number; waitMs: number | null; maxWaitMs: number | null };
  choices: { continued: number; fresh: number; againstAdvice: number };
  mail: { amended: number; read: number; viaStep: number; viaTurn: number; viaSteer: number; viaStop: number; steers: number; waitMs: number | null };
  closeouts: { total: number; none: number; auto: number; withDetail: number };
  orchestrator: { swaps: number; bySize: number; byIdle: number; primerChars: number | null; startHit: number | null };
  topics: EfficiencyTopic[];
  signals: { id: string; level: 'warn'; text: string; topic?: string }[];
};
// A card the user was asked (the ledger's ask, inbox.js): what was asked, what they answered, and what the orchestrator says that answer settled (ledger.js decide).
export type BoardAsk = { id: string; kind?: string; state: 'open' | 'queued' | 'answered' | 'dismissed'; taskId?: string; about?: string; question: string; answer?: string[]; at: number; closedAt?: number;
  settled?: { text: string; at: number; picked?: { report: string; blocks: number[] } } };
export type Board = { efficiency?: Efficiency; id: string; rev: number; asks?: BoardAsk[]; topics?: { id: string; title: string; taskIds: string[] }[]; tasks: OrchTask[]; runners: BoardRunner[]; reports: ReportHead[]; unread?: { reports: string[]; tasks: string[] }; projects: BoardProject[]; claims: BoardClaim[]; stops: BoardStop[]; queue: BoardJob[]; decisions: { at: number; text: string; task?: string }[]; totals: { costUsd: number; turns: number } };
// One copy of each board for the whole window: the sidebar (its task rows) and the screen (the selected task) read the same one, and a change
// of the orchestration state is one request for both (the second caller sees the first one's request for that state still on its way).
const boards = new Map<string, Board>(), loading = new Map<string, OrchState>(), boardListeners = new Set<() => void>();
// A busy runner changes the state many times a second: a board is asked for at most once a `BOARD_GAP`, and the last change is always read (trailing).
const BOARD_GAP = 1000, askedAt = new Map<string, number>(), later = new Map<string, ReturnType<typeof setTimeout>>();
let boardVersion = 0;
// What the last read of a board said when it failed (cleared by the next one that works): the screen says so instead of showing an empty board.
const boardErrors = new Map<string, string>();
export const boardFailure = (orchId: string | undefined) => (orchId && boardErrors.get(orchId)) || '';
export function retryBoard(orchId: string) { if (loading.has(orchId)) fetchBoard(orchId); }
const boardChanged = () => { boardVersion++; for (const listener of boardListeners) listener(); };
function loadBoard(orchId: string, state: OrchState | null) {
  if (loading.get(orchId) === state) return;
  loading.set(orchId, state as OrchState);
  const wait = (askedAt.get(orchId) ?? 0) + BOARD_GAP - Date.now();
  if (wait <= 0) fetchBoard(orchId);
  else if (!later.has(orchId)) later.set(orchId, setTimeout(() => { later.delete(orchId); fetchBoard(orchId); }, wait));
}
function fetchBoard(orchId: string) {
  const state = loading.get(orchId);
  askedAt.set(orchId, Date.now());
  void api<Board>('orch/board', { id: orchId }).then(next => {
    if (loading.get(orchId) !== state) return;
    boards.set(orchId, { ...next, projects: next.projects ?? [], claims: next.claims ?? [], stops: next.stops ?? [], queue: next.queue ?? [] });
    boardErrors.delete(orchId);
    boardChanged();
  }, cause => {
    if (loading.get(orchId) !== state) return;
    boardErrors.set(orchId, cause instanceof Error && cause.message ? cause.message : '보드를 불러오지 못했어요');
    boardChanged();
  });
}
// Read again whenever the orchestration state is (the server says `orch/changed` for every change a board shows).
export function useBoard(orchId: string | undefined, state: OrchState | null, enabled: boolean): Board | null {
  useSyncExternalStore(listener => { boardListeners.add(listener); return () => { boardListeners.delete(listener); }; }, () => boardVersion);
  useEffect(() => { if (orchId && enabled) loadBoard(orchId, state); }, [orchId, state, enabled]);
  const board = orchId ? boards.get(orchId) : undefined;
  return board && board.id === orchId ? board : null;
}

// What is shown in full on the screen, per orchestrator: the task the user picked, and a project that takes the task's place. The sidebar sets
// them and the screen reads them, so they live here and not in either of the two.
type View = { picked: Record<string, string>; place: Record<string, string>; pick: number };
let view: View = { picked: {}, place: {}, pick: 0 };
const viewListeners = new Set<() => void>();
const setView = (next: View) => { view = next; for (const listener of viewListeners) listener(); };
export const useOrchView = () => useSyncExternalStore(listener => { viewListeners.add(listener); return () => { viewListeners.delete(listener); }; }, () => view);
// `pick` counts the picks, so the row of the task that is already the picked one opens it again after its detail was closed.
export const pickTask = (orchId: string, taskId: string) => setView({ picked: { ...view.picked, [orchId]: taskId }, place: { ...view.place, [orchId]: '' }, pick: view.pick + 1 });
// The same project picked again goes back to the task.
export const pickProject = (orchId: string, root: string) => setView({ ...view, place: { ...view.place, [orchId]: view.place[orchId] === root ? '' : root } });
export const closeProject = (orchId: string) => setView({ ...view, place: { ...view.place, [orchId]: '' } });
// The task shown in full: the one the user picked, else the first that is still open, else the last one closed.
export const shownTask = (board: Board | null, picked: string | undefined) => !board ? undefined
  : board.tasks.find(item => item.id === picked) ?? board.tasks.find(item => item.status === 'active' || item.status === 'waiting') ?? [...board.tasks].sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))[0];

// What the server says a window may notify about, with its `orch/changed` (main.tsx useHub passes them on; the shell decides by the user's switches).
const watchers = new Set<(event: OrchEvent) => void>();
export const onOrchEvent = (watcher: (event: OrchEvent) => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; };
export function tellOrchEvents(events: unknown) { if (Array.isArray(events)) for (const event of events) if (isOrchEvent(event)) for (const watcher of watchers) watcher(event); }

// "보고서 보기" in the orchestrator's conversation: a notice that a task finished (its title is what the notice names) offers its report when the board has one.
// The click is answered by the orchestration screen (OrchestrationView.tsx), which opens that task's reports.
export type ReportLink = { orchId: string; taskId: string; reports: number; unread: boolean };
export const OPEN_REPORT_EVENT = 'ade:orch-open-report';
// A link inside a card or a report to a report or a task of the board (the ids may be the first characters of one): the screen of the orchestrator opens it in place.
export const OPEN_ITEM_EVENT = 'ade:orch-open';
export type OpenItem = { orchId?: string; report?: string; task?: string };
export const openItem = (item: OpenItem) => window.dispatchEvent(new CustomEvent<OpenItem>(OPEN_ITEM_EVENT, { detail: item }));
const byId = <T extends { id: string }>(list: readonly T[], id: string) => list.find(item => item.id === id) ?? (id.length >= 4 ? list.find(item => item.id.startsWith(id)) : undefined);
export const findReport = (board: Pick<Board, 'reports'>, id: string) => byId(board.reports, id);
export const findTask = (board: Pick<Board, 'tasks'>, id: string) => byId(board.tasks, id);
export function reportLink(chatId: string, title: string | undefined, read: { report(orchId: string, id: string): boolean }): ReportLink | null {
  const orch = snapshot.state?.orchestrators.find(item => item.chatId === chatId), board = orch && boards.get(orch.id);
  if (!orch || !board || !title) return null;
  const tasks = board.tasks.filter(item => item.title === title).sort((a, b) => b.updatedAt - a.updatedAt), task = tasks.find(item => board.reports.some(head => head.taskId === item.id));
  if (!task) return null;
  const heads = board.reports.filter(head => head.taskId === task.id);
  return { orchId: orch.id, taskId: task.id, reports: heads.length, unread: heads.some(head => read.report(orch.id, head.id)) };
}
// The board as last read, for what is drawn outside the orchestration screen (report-read.ts).
export const boardOf = (orchId: string) => boards.get(orchId);
// What the server answered to a mark of reports or tasks read (`orch/seen`), put into the board at once: the window need not wait for the next read of the board.
export function setUnread(orchId: string, unread: NonNullable<Board['unread']>) {
  const board = boards.get(orchId);
  if (board) { boards.set(orchId, { ...board, unread }); boardChanged(); }
}
export const useBoardTick = () => useSyncExternalStore(listener => { boardListeners.add(listener); return () => { boardListeners.delete(listener); }; }, () => boardVersion);
