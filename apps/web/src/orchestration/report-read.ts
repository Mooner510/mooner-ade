// Which reports and finished tasks the user has not opened (docs/ORCHESTRATOR.md "확인하지 않은 것"). The server keeps it (orchestration/seen.js) and
// sends it with each board (`unread`), so every window and the phone agree: both the "새로" marks and the 새 결과 list of the topics read this one record.
// What is opened here is marked at once and told to the server; the server's answer puts its own lists into the board.
import { useSyncExternalStore } from 'react';
import { api } from '../api';
import { can, readOnly } from '../transport';
import { boardOf, setUnread, useBoardTick, type Board, type OrchTask, type ReportHead } from './store';
import { deviceMark, withDeviceMarks, type DeviceMarks, type Read } from './report-heads';
export * from './report-heads';

// Marked here and not yet in a board from the server: per orchestrator, an id and whether the user wants it unread (a result opened again) or read.
const pending = new Map<string, Map<string, boolean>>();
const listeners = new Set<() => void>();
let version = 0;
const bump = () => { version++; for (const listener of listeners) listener(); };
// A remote device whose PC's remote-access plugin refuses `orch/seen` (report-heads.ts DeviceMarks) keeps its marks in its own storage.
const onDevice = () => !can('orch/seen');
const deviceKey = (orchId: string) => `ade.orch.seen.device.${orchId}`, deviceMarks = new Map<string, DeviceMarks>();
function marksOf(orchId: string): DeviceMarks {
  if (!deviceMarks.has(orchId)) { let kept: DeviceMarks = {}; try { kept = JSON.parse(localStorage.getItem(deviceKey(orchId)) ?? '{}') ?? {}; } catch { /* unreadable: none */ } deviceMarks.set(orchId, kept); }
  return deviceMarks.get(orchId)!;
}
const unreadOf = (orchId: string, id: string, kind: 'reports' | 'tasks') => pending.get(orchId)?.get(id)
  ?? (onDevice() ? deviceMark(marksOf(orchId), boardOf(orchId), id) : undefined) ?? Boolean(boardOf(orchId)?.unread?.[kind].includes(id));
const read: Read = { report: (orchId, id) => unreadOf(orchId, id, 'reports'), task: (orchId, id) => unreadOf(orchId, id, 'tasks') };
export function useReadMap(): Read {
  useBoardTick();
  useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => version);
  return read;
}
// Whether the server of this window keeps what was read (an older one sends no `unread`: the topics then keep their own record, topics-data.ts).
export const keepsUnread = (orchId: string) => boardOf(orchId)?.unread !== undefined;

// Where a mark that did not reach the server is told: the screen hands in its own error report (OrchestrationView.tsx).
const failed = new Set<(cause: unknown) => void>();
export const watchMarkFailures = (watcher: (cause: unknown) => void) => { failed.add(watcher); return () => { failed.delete(watcher); }; };
const RETRY_MS = 800;
// A mark that did not take is asked once more (a phone's link that was asleep fails the first request), then told to the user: the result goes back among the
// new ones with the failure said, not silently as if nothing had been pressed.
const post = (orchId: string, marks: Marks) => api<{ unread?: NonNullable<Board['unread']> }>('orch/seen', { id: orchId, ...marks }).catch(() => new Promise<{ unread?: NonNullable<Board['unread']> }>((resolve, reject) => setTimeout(() => { api<{ unread?: NonNullable<Board['unread']> }>('orch/seen', { id: orchId, ...marks }).then(resolve, reject); }, RETRY_MS)));

type Marks = { reports?: string[]; tasks?: string[]; unseen?: string[]; all?: boolean };
// Said once per page, when the user checks something (opening a report says nothing): the check holds on this device only, and what makes it hold everywhere.
let toldOnDevice = false;
// A device paired for viewing may not change the PC at all; a control device is refused only by an old plugin.
const ON_DEVICE = readOnly ? '보기만 허용한 기기라 확인 표시가 이 기기에만 남아요.' : 'PC의 원격 접속 플러그인이 오래돼 확인 표시가 이 기기에만 남아요. PC에서 원격 접속 플러그인을 업데이트하면 모든 기기에 같이 반영돼요.';
function keepOnDevice(orchId: string, marks: Marks, change: Map<string, boolean>) {
  const board = boardOf(orchId);
  if (!board) return;
  const next = withDeviceMarks(marksOf(orchId), board, change);
  deviceMarks.set(orchId, next);
  try { localStorage.setItem(deviceKey(orchId), JSON.stringify(next)); } catch { /* full or private: kept for this page */ }
  bump();
  if (!toldOnDevice && (marks.tasks?.length || marks.unseen?.length || marks.all)) { toldOnDevice = true; for (const watcher of failed) watcher(new Error(ON_DEVICE)); }
}
function send(orchId: string, marks: Marks, change: Map<string, boolean>) {
  if (!change.size && !marks.all) return;
  if (onDevice()) { keepOnDevice(orchId, marks, change); return; }
  const mine = pending.get(orchId) ?? new Map<string, boolean>(); pending.set(orchId, mine);
  for (const [id, unread] of change) mine.set(id, unread);
  bump();
  const settle = () => { for (const [id, unread] of change) if (mine.get(id) === unread) mine.delete(id); bump(); };
  void post(orchId, marks).then(answer => { if (answer?.unread) setUnread(orchId, answer.unread); settle(); }, cause => { settle(); for (const watcher of failed) watcher(cause); });
}
const readNow = (orchId: string, reports: string[], tasks: string[]) => new Map<string, boolean>([...reports.filter(id => read.report(orchId, id)), ...tasks.filter(id => read.task(orchId, id))].map(id => [id, false]));
export const markRead = (orchId: string, head: ReportHead) => { const reports = [head.id]; send(orchId, { reports }, readNow(orchId, reports, [])); };
export const markAllRead = (orchId: string, heads: ReportHead[]) => { const reports = heads.map(head => head.id); send(orchId, { reports }, readNow(orchId, reports, [])); };
// A result the user has to check (an open review step, ledger.js reviewStep): only the user's answer ends it, never opening it (seen.js awaitsReview).
export const awaitsReview = (task: OrchTask) => task.steps.some(step => step.kind === 'review' && step.state === 'todo');
// A finished task the user opened: its "새로 끝남" mark goes, and so does its place among the new results, unless it waits for the user's check: then only
// its reports are read, and it stays among the new results until it is checked.
export const markTaskSeen = (orchId: string, task: OrchTask) => {
  if (!awaitsReview(task)) { markTasksSeen(orchId, [task.id]); return; }
  const heads = boardOf(orchId)?.reports.filter(head => head.taskId === task.id) ?? [];
  if (heads.length) markAllRead(orchId, heads);
};
// The server reads the reports of a checked result too (seen.js markSeen), so they are marked here at once as well.
export const markTasksSeen = (orchId: string, tasks: string[]) => {
  const heads = boardOf(orchId)?.reports.filter(head => tasks.includes(head.taskId)).map(head => head.id) ?? [];
  send(orchId, { tasks }, readNow(orchId, heads, tasks));
};
// A checked result put back among the new ones.
export const markTaskUnseen = (orchId: string, task: string) => send(orchId, { unseen: [task] }, new Map([[task, true]]));
// Every unread report and finished task of the orchestrator at once, without opening them one by one. A result still to check is left (seen.js markSeen).
export function markEverythingRead(orchId: string) {
  const board = boardOf(orchId), unread = board?.unread, waiting = new Set(board?.tasks.filter(awaitsReview).map(task => task.id));
  send(orchId, { all: true }, new Map([...(unread?.reports ?? []), ...(unread?.tasks ?? []).filter(id => !waiting.has(id))].map(id => [id, false])));
}
// How many of each the user has not opened (what the board shows, with what was just marked here).
export const unreadCounts = (board: Board) => ({ reports: board.reports.filter(head => read.report(board.id, head.id)).length, tasks: board.tasks.filter(task => read.task(board.id, task.id)).length });
