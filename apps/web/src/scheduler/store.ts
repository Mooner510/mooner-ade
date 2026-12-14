// What the window knows about the scheduler (docs/SCHEDULER.md): the Commands, what runs now, the schedules. One copy for the whole window; the
// server says `sched/changed` when it is stale (main.tsx useHub), and a burst of those is one reload.
import { createContext, useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { api } from '../api';
import { can, isRemote } from '../transport';

// The cache settings of the chat window, for the answer bar of a run (Inbox.tsx): its cache timer and the question before an answer reaches a cold cache.
// main.tsx provides the real values; these are the app's defaults.
export type CacheSettings = { timer: boolean; warn: number; coldWarn: boolean; sendWarn: boolean; sendWarnMinutes: number };
export const SchedCacheSettings = createContext<CacheSettings>({ timer: true, warn: 20, coldWarn: true, sendWarn: false, sendWarnMinutes: 10 });

export type SchedKind = 'shell' | 'service' | 'ade' | 'chat' | 'workflow';
export type SchedAgent = 'claude' | 'codex' | 'cursor';
export type SchedMode = 'plan' | 'ask' | 'auto' | 'bypass';
export type Script = { source: 'inline' | 'file'; script?: string; file?: string; args?: string[]; shell: string; cwd: string; env: Record<string, string>; timeoutSec: number; terminal: boolean };
export type Notice = { confirm: boolean; confirmText: string; notify: boolean; notifyText: string };
export type AdeStep = { server: string; tool: string; args: Record<string, unknown>; waitMs: number; onFail: 'stop' | 'continue' };
export type ChatSpec = { agent: SchedAgent; model: string; effort: string; mode: SchedMode; account: string; folder: string; worktree: boolean; prompt: string; session: 'new' | 'reuse'; noSubagents?: boolean; waitMin: number; timeoutMin: number };
// A workflow (server workflow.js, conditions.js).
export type CondItem = { subject: string; op: string; step?: string; path?: string; var?: string; commandId?: string; port?: number; host?: string; file?: string; value?: string };
export type Condition = { mode: 'and' | 'or'; items: (CondItem | Condition)[] };
export type WfType = 'start' | 'failure' | 'finally' | 'command' | 'wait' | 'branch' | 'parallel' | 'join' | 'notify' | 'set' | 'end' | 'confirm' | 'check';
export type AssignOp = 'set' | 'add' | 'append' | 'remove';
export type WfNode = {
  id: string; type: WfType; x: number; y: number; label: string;
  name?: string; commandId?: string; action?: 'on' | 'off'; retry?: { count: number; delaySec: number };
  mode?: string; delaySec?: number; at?: string; condition?: Condition; intervalSec?: number; timeoutSec?: number;
  branches?: { id: string; label: string; condition: Condition }[];
  onTimeout?: 'skip' | 'fail'; server?: string; tools?: string[];
  text?: string; phone?: boolean; assign?: { var: string; op: AssignOp; value: string }[]; status?: 'success' | 'failure';
};
export type WfEdge = { id: string; from: string; handle: string; to: string; max?: number };
export type Workflow = { nodes: WfNode[]; edges: WfEdge[]; vars: { name: string; value: string }[]; timeoutSec: number };
export type NodeRun = { status?: string; startedAt?: number; endedAt?: number; count?: number; attempts?: number; runId?: string; commandId?: string; error?: string; waiting?: { text: string; until: number; onTimeout: 'skip' | 'fail' } | null; decision?: string };
export type ResultRule = { id: string; match?: string; exit?: number[]; outcome: 'done' | 'failed' | 'attention'; title?: string; ask?: string; actions?: { label: string; commandId: string }[] };
export type Command = {
  id: string; name: string; kind: SchedKind; scope: { type: 'global' } | { type: 'project'; root: string }; icon?: string; color?: string; description: string; notes?: string;
  notify: { success: boolean; failure: boolean; attention?: boolean }; createdBy: 'user' | 'agent'; createdAt: number; updatedAt: number; order: number;
  once?: { concurrent: boolean; cooldownSec: number };
  // A Job card naming this Command starts it by itself (server executor.js queueJobs), for tasks first reported after `autoSince`.
  job?: { auto: boolean; autoSince: number };
  // Set by an AI agent (MCP), shown read-only in the editor: how the Job cards of this Command's tasks read, and a script's own result rules.
  jobs?: { done: string[]; doing: string[]; handlers?: Record<string, string> };
  result?: { rules: ResultRule[] };
  shell?: Script;
  service?: Script & { multi: boolean; restart: { on: boolean; delaySec: number; max: number }; on: Notice; off: Notice };
  ade?: { project: string; steps: AdeStep[] };
  chat?: ChatSpec;
  workflow?: Workflow;
  // Commands kept inside this one (server tree.js). The top list is depth 0; these are the next depth.
  children?: Command[];
};
// What an AI chat run reported (the server's result.js): what it asks, the options a press sends on in the same chat (sched/decide), and actions
// that run a Command, or a script or a prompt the AI wrote, once a person presses one.
export type Outcome = 'done' | 'failed' | 'attention';
export type RunAction = { label: string; commandId?: string; shell?: string; prompt?: string };
export type RunOption = { label: string; reply?: string; recommended?: boolean; dismiss?: boolean };
export type RunResult = { outcome: Outcome; title?: string; summary?: string; ask?: string; options?: RunOption[]; actions?: RunAction[] };
export type Decided = { at: number; runId?: string; option?: number; label?: string; text?: string; images?: number; dismissed?: boolean };
export type RunStatus = 'running' | 'done' | 'failed' | 'timeout' | 'stopped' | 'skipped' | 'interrupted';
export type Run = {
  id: string; commandId: string; kind: SchedKind; trigger: string; status: RunStatus; startedAt: number; endedAt?: number; exitCode?: number | null; error?: string; reason?: string;
  lastLine?: string; pid?: number; restarts?: number; scheduleId?: string; action?: 'on' | 'off'; note?: string; missed?: number; chat?: { projectId: string; chatId: string; root: string };
  steps?: { server: string; tool: string; status: string; text?: string }[];
  nodes?: Record<string, NodeRun>; vars?: Record<string, string>; answer?: string; parent?: { commandId: string; runId: string };
  result?: RunResult; seen?: number; acted?: Record<number, { commandId: string; runId: string }>; from?: string; decided?: Decided;
  artifacts?: Artifact[]; job?: { commandId: string; taskId: string };
};
// A file a run made (server artifacts.js) and what the window is shown of it (`sched/artifact`).
export type Artifact = { path: string; name: string; size: number; kind: 'image' | 'markdown' | 'html' | 'zip' | 'text' | 'other' | 'dir'; mime: string };
export type Preview =
  | { type: 'image'; name: string; mime: string; data: string } | { type: 'markdown' | 'text'; name: string; text: string } | { type: 'page'; name: string; html: string }
  | { type: 'zip'; name: string; entries: { name: string; size: number }[]; total: number; page: string | null } | { type: 'dir' | 'none'; name: string; size?: number; reason?: string };
// A Job card (server jobs.js): a task a run reported, where it stands, the Command that takes it, the runs started for it.
export type JobTask = { id: string; status: string; title: string; action: string; due: string; priority: string; jobType?: string; sources?: { label: string; url?: string }[]; blockedBy?: string[] };
export type JobStatus = 'new' | 'progress' | 'done' | 'failed';
export type Job = { sourceId: string; id: string; task: JobTask; status: JobStatus; current: boolean; mark?: 'done' | 'hidden'; firstSeen: number; lastSeen: number; blocked: string[]; handler?: { id: string; name: string }; runs: { commandId: string; runId: string; status: RunStatus; startedAt: number; endedAt?: number; artifacts?: number }[] };
export type Instance = { id: string; startedAt: number; trigger: string; pid?: number; restarts?: number; cwd?: string; lastLine: string; chat?: Run['chat']; terminal?: { projectId: string; id: string } };
export type Summary = { running: number; last?: { id: string; status: RunStatus; startedAt: number; endedAt?: number; outcome?: Outcome; title?: string; ask?: string; pending?: boolean }; cooldownUntil?: number; unseen?: number };
// What waits for the person to decide, across every Command (sched/inbox).
export type InboxItem = { commandId: string; name: string; icon?: string; kind: SchedKind; run: Run };
// A report of the list (sched/reports): the run that began the conversation, and `last`, where it stands now.
export type ReportItem = InboxItem & { last: Run };
export type LimitWindow = { count: number; unit: 'minute' | 'hour' | 'day' | 'week' | 'month'; mode: 'calendar' | 'sliding'; size?: number };
export type Schedule = {
  id: string; commandId: string; name: string; enabled: boolean; cron: string; zone: string; start: number | null; end: number | null; missed: 'skip' | 'once' | 'all'; action?: 'on' | 'off';
  limits: { total: number; windows: LimitWindow[]; count: RunStatus[] }; createdBy: 'user' | 'agent'; createdAt: number; updatedAt: number;
};
export type ScheduleStatus = { next: number | null; text: string; used: number; ended: { at: number; reason: string } | null; limited?: string | null; backlog: number; lastRun: { id: string; at: number; status: RunStatus } | null };
export type Where = 'top' | 'status' | 'sidebar' | 'composer' | 'pane' | 'board' | 'widget';
// Where a quick-run control sits (server placements.js): a widget has its spot and size in pixels, a board tile its size in grid cells.
export type Corner = 'tl' | 'tr' | 'bl' | 'br';
export type Placement = { id: string; kind: 'command' | 'inline'; ref: string; where: Where; order: number; corner?: Corner; x?: number; y?: number; w?: number; h?: number; folded?: boolean };
// An inline plugin (server inline.js): a page the user wrote, kept as a file; its HTML is read on its own (`sched/inline/get`).
export type InlinePlugin = { id: string; name: string; size: number; createdAt: number; updatedAt: number };
export type SchedState = { commands: Command[]; summary: Record<string, Summary>; schedules: Schedule[]; scheduleStatus: Record<string, ScheduleStatus>; placements: Placement[]; inline: InlinePlugin[]; zone: string };
type Snapshot = { state: SchedState | null; error: string; rev: number };

// Two groups, as the remote plugin keeps them: a device paired for viewing reads (the list says so), one that may change things does everything
// else (the plugin lets any other sched/ action through for control). One check per group, so a new button needs no new name in the list.
export const schedHere = !isRemote || can('sched/list');
const schedControl = !isRemote || can('sched/run');
export const schedEditable = schedControl;
export const schedRunnable = schedControl;
export const schedActable = schedControl;
export const schedConfirmable = schedControl;
export const schedJobStartable = schedControl;
export const schedJobEditable = schedControl;
export const schedSessionResettable = schedControl;
export const schedDecidable = schedControl;
export const schedInboxable = schedHere;
const schedSeeable = schedControl;
// Runs whose AI asked the person something nobody answered yet (server result.js waitsDecision): the red marks (the mode tab's count, a Command's
// dot, a run's dot) and the inbox. A block that said "attention" without asking anything reads as a plain success.
export const unseenOf = (state: SchedState | null) => state ? Object.values(state.summary).reduce((sum, item) => sum + (item.unseen ?? 0), 0) : 0;
export const asks = (run: Run) => run.status === 'done' && run.result?.outcome === 'attention' && Boolean(run.result.ask || run.result.options?.length || run.result.actions?.length);
export const isUnseen = (run: Run) => asks(run) && !run.decided && !Object.keys(run.acted ?? {}).length;
// What a run asks in a line: its question, else its title (a block of the first form, with actions only).
export const askOf = (run: Run) => run.result?.ask || run.result?.title || '';
// Opening such a run is kept (when it was first read); only an answer clears its mark.
export const markSeen = (commandId: string, runId?: string) => { if (schedSeeable) void schedCall('sched/seen', { id: commandId, ...(runId && { runId }) }).catch(() => {}); };

let snapshot: Snapshot = { state: null, error: '', rev: 0 }, pending: Promise<void> | null = null, again = false;
const listeners = new Set<() => void>();
const publish = (next: Snapshot) => { snapshot = next; for (const listener of listeners) listener(); };

export function refreshScheduler(): Promise<void> {
  if (pending) { again = true; return pending; }
  pending = api<SchedState>('sched/list').then(state => publish({ state, error: '', rev: snapshot.rev + 1 }), cause => publish({ ...snapshot, error: cause instanceof Error ? cause.message : String(cause) }))
    .finally(() => { pending = null; if (again) { again = false; void refreshScheduler(); } });
  return pending;
}
// `enabled`: nothing is asked of the server until the scheduler is first shown (or a button needs it).
export function useScheduler(enabled = true): Snapshot {
  const value = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot);
  useEffect(() => { if (enabled && schedHere && !snapshot.state && !pending) void refreshScheduler(); }, [enabled]);
  return value;
}
// What is known now, for code outside React (the command palette).
export const schedSnapshot = () => snapshot.state;
// A change the user made: the server's `sched/changed` reloads it too; this covers a window that missed it.
export const schedCall = <T = any>(action: string, input: object = {}) => api<T>(action, input).finally(() => { void refreshScheduler(); });

// Runs and logs change while they run: who shows them hears every `sched/changed` with its Command and, when a run changed, that run as it is now
// (a running workflow sends one about every 250 ms). Only a change that can move the list (a run that starts or ends, an edit) asks for it again.
const runListeners = new Set<(commandId: string, run?: Run) => void>();
export function onSchedChanged(message: { commandId?: string; run?: Run }) {
  const run = message.run, known = run && message.commandId ? snapshot.state?.summary[message.commandId] : undefined;
  if (!(run?.status === 'running' && known?.running)) void refreshScheduler();
  for (const listener of runListeners) listener(message.commandId ?? '', run);
}
export function useRunChanges(listener: (commandId: string, run?: Run) => void) {
  useEffect(() => { runListeners.add(listener); return () => { runListeners.delete(listener); }; }, [listener]);
}
// A load that many changes ask for at once runs once, after they stop coming for `ms` (and at least every `ms` * 4 while they keep coming).
export function useCoalesced(load: () => unknown, ms = 400) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), first = useRef(0), latest = useRef(load);
  latest.current = load;
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return useCallback(() => {
    const at = Date.now();
    if (!timer.current) first.current = at;
    if (timer.current) clearTimeout(timer.current);
    const fire = () => { timer.current = null; void latest.current(); };
    if (at - first.current >= ms * 4) { fire(); return; }
    timer.current = setTimeout(fire, ms);
  }, [ms]);
}
// A run that only moved on (still running, as before) changes no Job card and no inbox line.
export const movesLists = (run?: Run) => !run || run.status !== 'running' || Boolean(run.decided);

// Global Commands everywhere; a project's only where that project is (`roots`: the projects open here, or the one a bar belongs to).
export const visibleIn = (command: Command, roots: readonly string[]) => command.scope.type === 'global' || roots.includes(command.scope.root);

// The tree as a flat index (server tree.js): depth 0 is the top list. A Command may run every depth-0 Command, every
// Command at its own depth, every Command inside itself, and its parent one step up.
export type Placed = { command: Command; parent: Command | null; depth: number };
export function flattenCommands(commands: Command[], parent: Command | null = null, depth = 0, out: Placed[] = []): Placed[] {
  for (const command of commands) {
    out.push({ command, parent, depth });
    if (command.children?.length) flattenCommands(command.children, command, depth + 1, out);
  }
  return out;
}
export function canCallCommand(flat: Placed[], callerId: string, targetId: string) {
  const caller = flat.find(item => item.command.id === callerId), target = flat.find(item => item.command.id === targetId);
  if (!caller || !target) return false;
  if (target.depth === 0 || target.depth === caller.depth) return true;
  for (let above = target.parent; above; above = flat.find(item => item.command.id === above.id)?.parent ?? null) if (above.id === caller.command.id) return true;
  return caller.parent?.id === target.command.id;
}
// What a Command that is being edited (or, with only `parentId`, one that is about to be created there) may run.
export function callableCommands(commands: Command[], self: { id?: string; parentId?: string }) {
  const flat = flattenCommands(commands);
  const node = self.id ? flat.find(item => item.command.id === self.id) : undefined;
  const parentNode = node ? flat.find(item => item.command.id === node.parent?.id) : self.parentId ? flat.find(item => item.command.id === self.parentId) : undefined;
  const depth = node ? node.depth : parentNode ? parentNode.depth + 1 : 0;
  return flat.filter(item => {
    if (self.id && item.command.id === self.id) return false;
    if (item.depth === 0 || item.depth === depth) return true;
    if (node) for (let above = item.parent; above; above = flat.find(entry => entry.command.id === above.id)?.parent ?? null) if (above.id === node.command.id) return true;
    return parentNode?.command.id === item.command.id;
  }).map(item => item.command);
}

export const KIND_LABEL: Record<SchedKind, string> = { shell: '셸 1회', service: '지속 실행', ade: 'ADE 기능', chat: 'AI 채팅', workflow: '워크플로' };
export const KIND_ICON = { shell: 'terminal', service: 'sync', ade: 'tool', chat: 'chat', workflow: 'graph' } as const;
export const STATUS_LABEL: Record<RunStatus, string> = { running: '실행 중', done: '성공', failed: '실패', timeout: '시간 초과', stopped: '중지', skipped: '건너뜀', interrupted: '끊김' };
// A run that ended well but whose AI asks the person something reads as that, not as a plain success; once answered, as answered.
// `outcome` is the server's (an old "attention" block without a question already reads as done in the summary); a run passes its own.
export const outcomeOf = (run: Run): Outcome | undefined => run.result?.outcome === 'attention' && !asks(run) ? 'done' : run.result?.outcome;
export const needsLook = (status: RunStatus, outcome?: Outcome) => status === 'done' && outcome === 'attention';
export const runLabel = (status: RunStatus, outcome?: Outcome, answered = false) => needsLook(status, outcome) ? answered ? '답함' : '확인 필요' : STATUS_LABEL[status];
export const TRIGGER_LABEL: Record<string, string> = { button: '버튼', schedule: '스케줄', agent: 'AI 에이전트', remote: '원격', plugin: '플러그인', workflow: '워크플로', job: '자동 착수', resume: '이어서' };
export const WHERE_LABEL: Record<Where, string> = { top: '상단 바', status: '상태 바', sidebar: '사이드바', composer: '채팅 입력부', pane: 'pane 머리', board: '버튼 보드', widget: '떠 있는 위젯' };
export const MODE_LABEL: Record<SchedMode, string> = { plan: '계획', ask: '질문', auto: '자동', bypass: 'Bypass' };

export function when(at: number, now = Date.now()) {
  const date = new Date(at), today = new Date(now);
  const time = date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (date.toDateString() === today.toDateString()) return time;
  const sameYear = date.getFullYear() === today.getFullYear();
  return `${date.toLocaleDateString('ko-KR', { ...(sameYear ? {} : { year: 'numeric' }), month: 'numeric', day: 'numeric' })} ${time}`;
}
export function took(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}분 ${s % 60}초` : `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

export const reportId = (commandId: string, runId: string) => `report:${commandId}:${runId}`;
// The report is where a run is read and answered, so the rest of the scheduler opens it (a record, a Job card, the inbox). Back goes to where it was opened from
// (`from`: a Command's page), or to the first screen.
export const cameFrom = new Map<string, string>();
export const openReport = (onSelect: (id: string) => void, commandId: string, runId: string, from = '') => { const id = reportId(commandId, runId); if (from) cameFrom.set(id, from); else cameFrom.delete(id); onSelect(id); };
