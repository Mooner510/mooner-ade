// Which reports the user has read, and what the board says about the reports of a task (docs/ORCHESTRATOR.md, "보고서").
// "Read" is kept per device (localStorage), not on the server: a report opened on the phone still shows as unread on the PC. A report counts as read
// until it changes: the time it was read at is its `updatedAt`, so an update of the report makes it unread again.
import { useSyncExternalStore } from 'react';
import type { Board, OrchTask, ReportHead } from './store';

const KEY = 'ade.orch.reportsRead', MAX = 500;
type Read = Record<string, number>;
const keyOf = (orchId: string, id: string) => `${orchId}:${id}`;

let read: Read | null = null;
const listeners = new Set<() => void>();
function load(): Read {
  if (read) return read;
  try { const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}'); read = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}; } catch { read = {}; }
  return read!;
}
export const isUnread = (map: Read, orchId: string, head: ReportHead) => (map[keyOf(orchId, head.id)] ?? 0) < head.updatedAt;
export function markRead(orchId: string, head: ReportHead) {
  const map = load();
  if (!isUnread(map, orchId, head)) return;
  const next: Read = { ...map, [keyOf(orchId, head.id)]: head.updatedAt };
  const keys = Object.keys(next);
  if (keys.length > MAX) for (const key of keys.slice(0, keys.length - MAX)) delete next[key];
  read = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private mode: this page only */ }
  for (const listener of listeners) listener();
}
export const markAllRead = (orchId: string, heads: ReportHead[]) => { for (const head of heads) markRead(orchId, head); };
export const useReadMap = (): Read => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, load);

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
