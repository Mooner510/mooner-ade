// The reports of a board and what of them the user has not opened, without the window around it (report-read.ts adds that), so tests can read it.
import type { Board, OrchTask, ReportHead } from './store';

// Whether a report or a finished task is unread for the user (the board's `unread`, from the server's seen.js).
export type Read = { report(orchId: string, id: string): boolean; task(orchId: string, id: string): boolean };
export const isUnread = (map: Read, orchId: string, head: ReportHead) => map.report(orchId, head.id);
export const isNewlyFinished = (map: Read, orchId: string, task: OrchTask) => map.task(orchId, task.id);
// A Read made from boards as the server sent them (tests, and report-read.ts with what was marked here on top).
export const readOf = (boards: Pick<Board, 'id' | 'unread'>[]): Read => ({
  report: (orchId, id) => Boolean(boards.find(board => board.id === orchId)?.unread?.reports.includes(id)),
  task: (orchId, id) => Boolean(boards.find(board => board.id === orchId)?.unread?.tasks.includes(id))
});

// What a remote device marked when its PC could not keep it: the PC's remote-access plugin lists no `orch/seen` (one installed before it was added, 2026-12-07,
// refuses it on the device before anything is sent), so 확인함 there used to fold the card, fail and bring it back every time. The device keeps those marks
// itself: per id, whether the user wants it unread and the moment of the report (`updatedAt`) or the finished task (`closedAt`) it was made at. A mark holds
// only while that moment is the board's: a report that changed or a task that finished again is the server's to say again.
export type DeviceMarks = Record<string, { unread: boolean; at: number }>;
const momentOf = (board: Pick<Board, 'tasks' | 'reports'>, id: string) => board.tasks.find(task => task.id === id)?.closedAt ?? board.reports.find(head => head.id === id)?.updatedAt;
export function deviceMark(marks: DeviceMarks | undefined, board: Pick<Board, 'tasks' | 'reports'> | undefined, id: string): boolean | undefined {
  const mark = marks?.[id];
  return mark && board && momentOf(board, id) === mark.at ? mark.unread : undefined;
}
// The marks after `change` (id → unread), keeping only what the board still has at the moment it was marked.
export function withDeviceMarks(marks: DeviceMarks | undefined, board: Pick<Board, 'tasks' | 'reports'>, change: ReadonlyMap<string, boolean>): DeviceMarks {
  const next: DeviceMarks = {};
  for (const [id, mark] of Object.entries(marks ?? {})) if (momentOf(board, id) === mark.at) next[id] = mark;
  for (const [id, unread] of change) { const at = momentOf(board, id); if (at !== undefined) next[id] = { unread, at }; }
  return next;
}

// The reports of one task, the newest first.
export const reportsOf = (board: Board, task: OrchTask) => board.reports.filter(item => item.taskId === task.id).sort((a, b) => b.updatedAt - a.updatedAt);
export const unreadIn = (map: Read, orchId: string, heads: ReportHead[]) => heads.filter(head => isUnread(map, orchId, head)).length;
// A task that is over with nothing reported: told apart from one that has reports (a cancelled task is not expected to report).
export const missingReport = (board: Board, task: OrchTask) => task.status === 'done' && !board.reports.some(item => item.taskId === task.id);

export type ReportRow = { head: ReportHead; task: OrchTask | undefined; unread: boolean };
// Every report of the board, the newest first; `unreadOnly` keeps those not read yet.
export function reportRows(board: Board, map: Read, unreadOnly: boolean): ReportRow[] {
  const tasks = new Map(board.tasks.map(task => [task.id, task]));
  return [...board.reports].sort((a, b) => b.updatedAt - a.updatedAt).map(head => ({ head, task: tasks.get(head.taskId), unread: isUnread(map, board.id, head) })).filter(row => !unreadOnly || row.unread);
}
