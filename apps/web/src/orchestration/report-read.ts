// Which reports and finished tasks the user has not opened (docs/ORCHESTRATOR.md "확인하지 않은 것"). The server keeps it (orchestration/seen.js) and
// sends it with each board (`unread`), so the PC and the phone agree; what is opened here is marked at once and told to the server.
import { useSyncExternalStore } from 'react';
import { api } from '../api';
import { boardOf, useBoardTick, type OrchTask, type ReportHead } from './store';
import type { Read } from './report-heads';
export * from './report-heads';

// Marked here and not yet in a board from the server: report or task ids per orchestrator.
const pending = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
let version = 0;
const bump = () => { version++; for (const listener of listeners) listener(); };
const read: Read = {
  report: (orchId, id) => Boolean(boardOf(orchId)?.unread?.reports.includes(id)) && !pending.get(orchId)?.has(id),
  task: (orchId, id) => Boolean(boardOf(orchId)?.unread?.tasks.includes(id)) && !pending.get(orchId)?.has(id)
};
export function useReadMap(): Read {
  useBoardTick();
  useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => version);
  return read;
}
function markSeen(orchId: string, reports: string[], tasks: string[]) {
  const fresh = [...reports, ...tasks].filter(id => !pending.get(orchId)?.has(id));
  if (!fresh.length) return;
  const set = pending.get(orchId) ?? new Set<string>(); for (const id of fresh) set.add(id); pending.set(orchId, set);
  bump();
  void api('orch/seen', { id: orchId, reports, tasks }).catch(() => { for (const id of fresh) set.delete(id); bump(); });
}
export const markRead = (orchId: string, head: ReportHead) => { if (read.report(orchId, head.id)) markSeen(orchId, [head.id], []); };
export const markAllRead = (orchId: string, heads: ReportHead[]) => markSeen(orchId, heads.filter(head => read.report(orchId, head.id)).map(head => head.id), []);
// A finished task the user opened: its "새로 끝남" mark goes.
export const markTaskSeen = (orchId: string, task: OrchTask) => { if (read.task(orchId, task.id)) markSeen(orchId, [], [task.id]); };

