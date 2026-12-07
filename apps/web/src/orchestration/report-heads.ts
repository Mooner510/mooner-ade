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
