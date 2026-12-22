// What the window knows about the scheduler (docs/SCHEDULER.md): the workflows, what runs now, the schedules, the buttons and the issue DBs.
// One copy for the whole window; the server says `sched/changed` when it is stale (main.tsx useHub), and a burst of those is one reload.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { api } from '../api';
import { can, isRemote } from '../transport';

// A saved node may still name 'cursor' (support ended): it loads, the editor offers a switch, and it fails when it runs.
export type SchedAgent = 'claude' | 'codex';
export type SchedMode = 'plan' | 'ask' | 'auto' | 'bypass';
// Conditions (server conditions.js): what a branch, a loop or a wait checks.
export type CondItem = { subject: string; op: string; node?: string; text?: string; path?: string; var?: string; port?: number; host?: string; file?: string; value?: string };
export type Condition = { mode: 'and' | 'or'; items: (CondItem | Condition)[] };
export type AssignOp = 'set' | 'add' | 'append' | 'remove';
export type WfType =
  | 'start' | 'failure'
  | 'ai' | 'shell' | 'ade' | 'session'
  | 'branch' | 'loop' | 'wait' | 'ask' | 'notify' | 'set' | 'join' | 'finish'
  | 'issue.find' | 'issue.save' | 'issue.remove' | 'issue.note' | 'issue.ask' | 'issue.draft';
export type DraftChannel = 'mail' | 'teams' | 'jira-comment' | 'jira-issue' | 'other';
// A node of a workflow (server model.js cleanNode): each type uses its own part of these.
export type WfNode = {
  id: string; type: WfType; x: number; y: number; label: string; memo?: string;
  name?: string; retry?: { count: number; delaySec: number };
  // ai, session
  target?: string; tag?: string; agent?: SchedAgent; model?: string; effort?: string; mode?: string; account?: string; folder?: string; worktree?: boolean;
  prompt?: string; timeoutMin?: number; waitMin?: number; noSubagents?: boolean; keep?: boolean;
  // shell
  shell?: string; script?: string; cwd?: string; env?: Record<string, string>; timeoutSec?: number; terminal?: boolean;
  // ade
  server?: string; tool?: string; args?: Record<string, unknown>; project?: string;
  // branch, loop, wait
  branches?: { id: string; label: string; condition: Condition }[]; condition?: Condition; list?: string; count?: string; max?: number;
  delaySec?: number; at?: string; intervalSec?: number;
  // ask, notify, set, join, finish
  text?: string; options?: { id: string; label: string }[]; input?: boolean; phone?: boolean; title?: string;
  assign?: { var: string; op: AssignOp; value: string }[]; status?: 'success' | 'failure'; message?: string;
  // issue nodes
  db?: string; issue?: string; query?: { status: string[]; mine?: boolean; open?: boolean; text: string; key: string }; sort?: { field: string; dir: 'asc' | 'desc' }; limit?: number;
  match?: 'issue' | 'key' | 'new'; key?: string; set?: Record<string, unknown> & { fields?: Record<string, string> };
  channel?: DraftChannel; to?: string; subject?: string; body?: string;
};
export type WfEdge = { id: string; from: string; handle: string; to: string; max?: number };
export type IssueTrigger = { db: string; on: 'created' | 'status' | 'answered'; status?: string };
export type Scope = { type: 'global' } | { type: 'project'; root: string };
export type Workflow = {
  id: string; name: string; scope: Scope; icon?: string; color?: string; description: string; notes?: string;
  settings: { concurrent: boolean; cooldownSec: number; timeoutSec: number; notifyFailure: boolean; issueCooldownMin?: number };
  triggers: { issue: IssueTrigger[] };
  nodes: WfNode[]; edges: WfEdge[]; vars: { name: string; value: string }[];
  createdBy: 'user' | 'agent'; createdAt: number; updatedAt: number; order: number;
};
export type RunStatus = 'running' | 'done' | 'failed' | 'timeout' | 'stopped' | 'skipped' | 'interrupted';
export type ChatRef = { projectId: string; chatId: string; root: string };
export type Asking = { text: string; options: { id: string; label: string }[]; input: boolean; until: number; at: number };
export type NodeRun = {
  status?: string; startedAt?: number; endedAt?: number | null; count?: number; attempts?: number; output?: string; exit?: number | null; error?: string | null;
  waiting?: Asking | null; answer?: { option?: string; label?: string; text?: string; timeout?: boolean; at: number }; turn?: number;
  chat?: ChatRef; pid?: number; terminal?: { projectId: string; id: string }; failure?: Failure;
};
export type Failure = { node: string; nodeId: string; type: string; error: string; output?: string; at: number };
export type IssueRef = { db: string; id: string; title?: string };
export type Run = {
  id: string; workflowId: string; trigger: string; status: RunStatus; startedAt: number; endedAt?: number; error?: string; reason?: string; message?: string;
  lastLine?: string; scheduleId?: string; note?: string; nodes?: Record<string, NodeRun>; vars?: Record<string, string>; failure?: Failure;
  issue?: IssueRef; artifacts?: Artifact[]; seen?: number; resumable?: boolean; resumedFrom?: string;
};
// A file a run made (server artifacts.js) and what the window is shown of it (`sched/artifact`).
export type Artifact = { path: string; name: string; size: number; kind: 'image' | 'markdown' | 'html' | 'zip' | 'text' | 'other' | 'dir'; mime: string; copy?: string; mtime?: number };
// A file linked to an issue (server issues.js attach, a run's files, a DB's folder rule): who linked it and from where.
export type IssueFile = Artifact & { at?: number; by?: string; from?: { workflowId?: string; runId?: string; rule?: boolean } };
// Where the server finds a kept file: a run's ({ id, runId }) or an issue's ({ db, issue }).
export type FileSource = { id: string; runId: string } | { db: string; issue: string } | { projectId: string; chat: string; messages: string[]; paths?: string[] };
export type Preview = (
  | { type: 'image'; name: string; mime: string; data: string } | { type: 'markdown' | 'text'; name: string; text: string } | { type: 'page'; name: string; html: string }
  | { type: 'zip'; name: string; entries: { name: string; size: number }[]; total: number; page: string | null } | { type: 'dir'; name: string; entries: { name: string; size: number; at?: number }[]; total: number; page: string | null } | { type: 'none'; name: string; size?: number; reason?: string } ) & { snapshot?: 'same' | 'changed' | 'gone' };
export type Summary = { running: number; last?: { id: string; status: RunStatus; startedAt: number; endedAt?: number; error?: string }; asking?: number; procs?: number; cooldownUntil?: number };
export type Proc = { id: string; workflowId: string; runId: string; nodeId: string; name: string; pid?: number; startedAt: number; cwd?: string; lastLine: string };
export type LimitWindow = { count: number; unit: 'minute' | 'hour' | 'day' | 'week' | 'month'; mode: 'calendar' | 'sliding'; size?: number };
export type Schedule = {
  id: string; workflowId: string; name: string; enabled: boolean; cron: string; zone: string; start: number | null; end: number | null; missed: 'skip' | 'once' | 'all';
  limits: { total: number; windows: LimitWindow[]; count: RunStatus[] }; createdBy: 'user' | 'agent'; createdAt: number; updatedAt: number;
};
export type ScheduleStatus = { next: number | null; text: string; used: number; ended: { at: number; reason: string } | null; limited?: string | null; backlog: number; lastRun: { id: string; at: number; status: RunStatus } | null };
export type Where = 'top' | 'status' | 'sidebar' | 'composer' | 'pane' | 'board' | 'widget';
// Where a quick-run button sits (server placements.js): a widget has its spot and size in pixels, a board tile its size in grid cells.
export type Corner = 'tl' | 'tr' | 'bl' | 'br';
export type Placement = { id: string; kind: 'workflow'; ref: string; where: Where; order: number; corner?: Corner; x?: number; y?: number; w?: number; h?: number; folded?: boolean };

// ---- issue DBs (server issues.js, drafts.js) ----
export type DbColor = 'gray' | 'blue' | 'teal' | 'green' | 'amber' | 'orange' | 'red' | 'violet' | 'pink';
export type DbStatus = { id: string; name: string; color: DbColor; mine?: boolean; done?: boolean };
export type FieldType = 'text' | 'number' | 'date' | 'select' | 'multi' | 'link' | 'bool' | 'json';
export type DbField = { id: string; name: string; type: FieldType; options?: string[] };
export type IssueFilter = { status?: string[]; mine?: boolean; open?: boolean; priority?: string[]; due?: 'overdue' | 'today' | 'week' | 'none'; source?: string[]; failed?: boolean; asked?: boolean; moved?: boolean; fields?: Record<string, string> };
export type IssueSort = { field: string; dir: 'asc' | 'desc' };
export type DbView = { id: string; name: string; kind: 'list' | 'board'; filter: IssueFilter; search: string; sort: IssueSort; group: string };
// `collection`: a table of records shaped only by its fields (no statuses, questions or drafts), made by an agent or a plugin.
export type DbKind = 'issue' | 'collection';
export type IssueDb = {
  id: string; kind?: DbKind; name: string; icon: string; description: string; statuses: DbStatus[]; fields: DbField[]; views: DbView[]; workflows: { id: string; label: string }[];
  askStatus?: string; sentStatus?: string; folders?: string[]; order: number; createdBy: 'user' | 'agent'; createdAt: number; updatedAt: number;
};
// What the list (`sched/list`, `sched/db/list`) says of each DB: how many issues, how many are the person's turn, asked or failed.
export type DbBrief = { id: string; name: string; icon: string; order: number; kind?: DbKind; count: number; mine: number; asked: number; failed: number };
export type SourceType = 'mail' | 'teams' | 'jira' | 'confluence' | 'calendar' | 'link';
export type Source = { type: SourceType; label: string; url?: string; ref?: string };
export type Priority = 'none' | 'low' | 'normal' | 'high' | 'urgent';
export type IssueFailed = { workflowId: string; runId: string; name?: string; error?: string; at: number };
// What a list shows of an issue (brief); the detail (`sched/issue/get`) has the rest.
export type IssueBrief = {
  id: string; db: string; key?: string; title: string; status: string; statusName: string; priority: Priority; due?: string; next?: string;
  sources: Source[]; fields: Record<string, unknown>; ask?: { text: string }; failed?: IssueFailed; moved?: boolean; drafts: number; allowAi?: boolean; createdAt: number; updatedAt: number;
  working?: WorkingRun[]; userConfirmations?: UserConfirmation[];
};
export type UserConfirmation = { id: string; at: number; status: string; reason: string; source: 'user-confirmed-in-chat' | 'user-confirmed-in-issue'; chatId?: string; confirmedAt?: string; askId?: string; protected?: boolean };
// A run that works on an issue right now (server executor.js runsOfIssue).
export type WorkingRun = { workflowId: string; runId: string; name: string; startedAt: number };
export type DraftMeta = {
  id: string; channel: DraftChannel; title: string; to?: string; subject?: string; target?: { server?: string; tool?: string; args?: Record<string, unknown>; bodyArg?: string; replyTo?: string; messageId?: string };
  outlook?: { messageId?: string; webLink?: string; syncedAt?: number; modifiedAt?: string; conflict?: { at: number; outlookText: string } | null; error?: string | null; sentInOutlook?: number };
  versions: { n: number; at: number; by: string }[]; blanks?: string[]; checks?: number; filledAt?: number; editedAt?: number; aiNewer?: number; sentAt?: number; sent?: { at: number; by: string; how: string; link?: string; result?: string };
  // A send that is out now (server drafts.js exec; another window's too) and the last send that did not go.
  sending?: number; failed?: { at: number; by: string; error: string };
};
export type HistoryItem = { at: number; by: string; who?: string; kind: string; text?: string; from?: string; to?: string; why?: string; question?: string; draft?: string; workflowId?: string; runId?: string; status?: string; allow?: boolean; confirmation?: UserConfirmation };
export type Issue = Omit<IssueBrief, 'ask' | 'moved' | 'drafts'> & {
  body: string; ask?: { id: string; text: string; options: { id: string; label: string }[]; input: boolean; at: number; by: string }; drafts: DraftMeta[]; artifacts: IssueFile[]; result?: IssueResult;
  history: HistoryItem[]; moves: { at: number; from: string; to: string; acked?: boolean }[]; tells?: { id: string; at: number; text: string }[]; createdBy: string;
};
// What an AI concluded about an issue (sched_issue_result): read first, with the buttons of the moment and the blanks the drafts wait on.
export type ResultAction = { kind: 'open'; label: string; url: string } | { kind: 'draft'; label: string; draft: string } | { kind: 'ask'; label: string; text: string } | { kind: 'status'; label: string; to: string } | { kind: 'run'; label: string; workflow: string; note?: string };
export type Blank = { id: string; question: string; options?: string[]; suggest?: string; why?: string; answer?: { text: string; at: number } };
export type IssueResult = { checked?: number[]; summary: string; todo: string[]; done: string[]; actions: ResultAction[]; blanks: Blank[]; at: number; by: string };
// The AI conversation of an issue (the newest run about it that kept one), read and continued in the issue's detail.
export type IssueChat = { creator?: boolean; at: { id: string; runId: string; node: string }; chat: ChatRef; agent: string; folder: string; workflowName: string; running: boolean };
export type HomeAsk = { workflowId: string; name: string; runId: string; nodeId: string; label: string; issue?: IssueRef } & Asking;
export type HomeAsked = IssueBrief & { dbName: string; ask: { id: string; text: string; options: { id: string; label: string }[]; input: boolean; at: number } };
export type HomeMine = IssueBrief & { dbName: string; statusColor?: DbColor };
export type HomeFailure = { workflowId: string; name: string; run: Run; startedAt: number; issue?: IssueRef; recovered?: boolean };
export type Home = { waiting: HomeAsk[]; asked: HomeAsked[]; mine: HomeMine[]; failures: HomeFailure[] };

export type SchedState = {
  workflows: Workflow[]; summary: Record<string, Summary>; schedules: Schedule[]; scheduleStatus: Record<string, ScheduleStatus>; placements: Placement[];
  dbs: DbBrief[]; procs: Proc[]; zone: string;
};
type Snapshot = { state: SchedState | null; error: string; rev: number };

// Two groups, as the remote plugin keeps them: a device paired for viewing reads (the list says so), one that may change things does everything
// else (the plugin lets any other sched/ action through for control).
export const schedHere = !isRemote || can('sched/list');
export const schedEditable = !isRemote || can('sched/run');
export const schedRunnable = schedEditable;

let snapshot: Snapshot = { state: null, error: '', rev: 0 }, pending: Promise<void> | null = null, again = false;
const listeners = new Set<() => void>();
const publish = (next: Snapshot) => { snapshot = next; for (const listener of listeners) listener(); };

export function refreshScheduler(): Promise<void> {
  if (pending) { again = true; return pending; }
  pending = api<SchedState>('sched/list').then(state => publish({ state: { ...state, dbs: state.dbs ?? [], procs: state.procs ?? [], placements: state.placements ?? [] }, error: '', rev: snapshot.rev + 1 }), cause => publish({ ...snapshot, error: cause instanceof Error ? cause.message : String(cause) }))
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
// A read or an edit that changes nothing the list shows (a draft as it is typed).
export const schedAsk = <T = any>(action: string, input: object = {}) => api<T>(action, input);

// What the server says changed (`sched/changed`): a workflow (and, while it runs, that run as it is now, about every 250 ms), a DB or an issue.
export type SchedChange = { workflowId?: string; run?: Run; removed?: boolean; placements?: boolean; db?: string; issueId?: string; events?: string[]; scheduleId?: string; resync?: boolean };
const changeListeners = new Set<(change: SchedChange) => void>();
export function onSchedChanged(message: SchedChange) {
  const run = message.run, known = run && message.workflowId ? snapshot.state?.summary[message.workflowId] : undefined;
  // A running run that only moved on changes nothing the list shows; an issue changes the DB counts.
  if (!(run?.status === 'running' && known?.running)) void refreshScheduler();
  for (const listener of changeListeners) listener(message);
}
// A run that starts or ends (not one that only moved on): the moments an issue's "working" mark changes.
export const runEdge = (change: SchedChange) => !!change.run && (change.run.status !== 'running' || !change.run.nodes);
export function useSchedChanges(listener: (change: SchedChange) => void) {
  useEffect(() => { changeListeners.add(listener); return () => { changeListeners.delete(listener); }; }, [listener]);
}

// A change told while the link was down (the server restarted, the PC slept, a phone went to the background) is never told again, so what is shown can be
// behind with nothing to say so. When the link is back, or the window comes back after a while away, everything shown is read again: the list, and every
// open screen through a change that names no one (`resync`; each screen's listener reloads on it).
export function schedResync() {
  if (!snapshot.state && !changeListeners.size) return;
  void refreshScheduler();
  for (const listener of changeListeners) listener({ resync: true });
}
const GONE_MS = 30_000, GRACE_MS = 2_000;
let live = true, everOpened = false, goneTimer: ReturnType<typeof setTimeout> | null = null, hiddenAt = 0;
const liveListeners = new Set<() => void>();
const setLive = (next: boolean) => { if (live === next) return; live = next; for (const listener of liveListeners) listener(); };
// The event link's state, from the page's one connection (main.tsx). A drop shorter than the grace shows nothing.
export function setSchedLive(open: boolean) {
  if (!open) { if (!goneTimer) goneTimer = setTimeout(() => { goneTimer = null; setLive(false); }, GRACE_MS); return; }
  if (goneTimer) { clearTimeout(goneTimer); goneTimer = null; }
  setLive(true);
  if (everOpened) schedResync();
  everOpened = true;
}
export const useSchedLive = () => useSyncExternalStore(listener => { liveListeners.add(listener); return () => { liveListeners.delete(listener); }; }, () => live);
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (hiddenAt && Date.now() - hiddenAt > GONE_MS) schedResync();
  hiddenAt = 0;
});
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

// What waits for the person across the scheduler: questions of ask nodes and issues, and issues that are their turn (the mode tab's count).
export const needsOf = (state: SchedState | null) => state ? Object.values(state.summary).reduce((sum, item) => sum + (item.asking ?? 0), 0) + state.dbs.reduce((sum, db) => sum + db.mine, 0) : 0;

// Global workflows everywhere; a project's only where that project is (`roots`: the projects open here, or the one a bar belongs to).
export const visibleIn = (workflow: Workflow, roots: readonly string[]) => workflow.scope.type === 'global' || roots.includes(workflow.scope.root);

export const STATUS_LABEL: Record<RunStatus, string> = { running: '실행 중', done: '성공', failed: '실패', timeout: '시간 초과', stopped: '중지', skipped: '건너뜀', interrupted: '끊김' };
export const TRIGGER_LABEL: Record<string, string> = { button: '버튼', schedule: '스케줄', agent: 'AI 에이전트', remote: '원격', plugin: '플러그인', event: '이슈 이벤트', resume: '이어서' };
export const WHERE_LABEL: Record<Where, string> = { top: '상단 바', status: '상태 바', sidebar: '사이드바', composer: '채팅 입력부', pane: 'pane 머리', board: '버튼 보드', widget: '떠 있는 위젯' };
export const MODE_LABEL: Record<SchedMode, string> = { plan: '계획', ask: '질문', auto: '자동', bypass: 'Bypass' };
export const AGENT_LABEL: Record<SchedAgent, string> = { claude: 'Claude', codex: 'Codex' };
export const PRIORITY: { id: Priority; name: string }[] = [{ id: 'none', name: '없음' }, { id: 'low', name: '낮음' }, { id: 'normal', name: '보통' }, { id: 'high', name: '높음' }, { id: 'urgent', name: '긴급' }];
export const priorityName = (id: string) => PRIORITY.find(item => item.id === id)?.name ?? id;
export const SOURCE_LABEL: Record<SourceType, string> = { mail: '메일', teams: 'Teams', jira: 'Jira', confluence: 'Confluence', calendar: '일정', link: '링크' };
export const SOURCE_ICON = { mail: 'send', teams: 'chat', jira: 'tag', confluence: 'book', calendar: 'calendar', link: 'link' } as const;
export const CHANNEL_LABEL: Record<DraftChannel, string> = { mail: '메일 회신', teams: 'Teams 답장', 'jira-comment': 'Jira 댓글', 'jira-issue': 'Jira 등록', other: '기타' };
export const FIELD_LABEL: Record<FieldType, string> = { text: '글', number: '숫자', date: '날짜', select: '선택', multi: '여러 선택', link: '링크', bool: '참/거짓', json: 'JSON' };
export const COLORS: DbColor[] = ['gray', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'violet', 'pink'];
export const workflowIcon = (workflow: Workflow) => workflow.icon || 'graph';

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
// A due date (YYYY-MM-DD or a full time) as the list reads it: past ones say so.
export function dueText(due: string, now = Date.now()) {
  const day = due.slice(0, 10), today = new Date(now).toLocaleDateString('sv');
  const [, m, d] = day.split('-').map(Number);
  const text = m && d ? `${m}/${d}` : due;
  // `rel` says how far the day is ("3일 지남", "내일", "5일 뒤") and `full` spells the date out for a tooltip; `text` stays what the other lists read.
  const gap = m && d ? Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : 0;
  const rel = gap === 0 ? '오늘' : gap === 1 ? '내일' : gap > 1 ? `${gap}일 뒤` : `${-gap}일 지남`;
  const weekday = m && d ? ['일', '월', '화', '수', '목', '금', '토'][new Date(`${day}T00:00:00Z`).getUTCDay()] : '';
  return { gap, text: day === today ? '오늘' : text, late: day < today, today: day === today, rel, full: m && d ? `${m}월 ${d}일 ${weekday}요일` : due };
}

// What the scheduler screen shows: home, an issue DB (and an issue in it), a workflow (and a run of it).
export type SchedPage = { kind: 'home' } | { kind: 'db'; id: string; view?: string; issue?: string } | { kind: 'workflow'; id: string; run?: string; tab?: string } | { kind: 'plugin'; id: string };
export function pageOf(selected: string): SchedPage {
  const [kind, id, extra] = selected.split(':');
  if (kind === 'db' && id) return { kind: 'db', id, ...(extra && { issue: extra }) };
  if (kind === 'wf' && id) return { kind: 'workflow', id, ...(extra && { run: extra }) };
  // A plugin's page (API v6 `ui.page`, PluginFrame.tsx).
  if (kind === 'pl' && id) return { kind: 'plugin', id };
  return { kind: 'home' };
}
export const pageId = (page: SchedPage) => page.kind === 'plugin' ? `pl:${page.id}` : page.kind === 'db' ? `db:${page.id}${page.issue ? `:${page.issue}` : ''}` : page.kind === 'workflow' ? `wf:${page.id}${page.run ? `:${page.run}` : ''}` : '';
