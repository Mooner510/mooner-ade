// What the user has not looked at yet on an orchestrator's board (docs/ORCHESTRATOR.md "확인하지 않은 것"), kept on the server so every window and the
// phone agree: a report that came or changed since it was opened, and a task that finished since it was opened.
//   o/<id>/seen.json   { since, reports: { <reportId>: updatedAt seen }, tasks: { <taskId>: closedAt seen } }
// `since` is when this was first kept: what was there before counts as seen, so an update does not light up every old report at once.
// Unread reports are counted on the mode switch (reading one is what the user is asked to do); a finished task is only marked on its row.

// Statuses a task finishes with that the user may want to look at (a cancelled one was the user's or a merge's doing).
const FINISHED = ['done', 'failed'];

export function unreadOf(ledger, seen) {
  const since = seen?.since ?? 0;
  const reports = (ledger.reports ?? []).filter(head => head.updatedAt > since && (seen?.reports?.[head.id] ?? 0) < head.updatedAt).map(head => head.id);
  // A finished task is new when it closed after `since`, or when the user opened it again (their mark is kept as 0), and not yet seen at its close.
  // A checked task that was opened again for a follow-up (a merge, a fix) and closed with nothing for the user to look at (`check: []`, a done one) does not come
  // back as new: it kept coming back each time the user told the orchestrator something that went to the same card.
  const nothingNew = task => task.status === 'done' && Array.isArray(task.check) && task.check.length === 0 && (seen?.tasks?.[task.id] ?? 0) > 0;
  const tasks = (ledger.tasks ?? []).filter(task => FINISHED.includes(task.status) && !nothingNew(task) && ((task.closedAt ?? 0) > since || Object.hasOwn(seen?.tasks ?? {}, task.id)) && (seen?.tasks?.[task.id] ?? 0) < (task.closedAt ?? 0)).map(task => task.id);
  return { reports, tasks };
}

// A result whose check the user has not answered (its review step is open, ledger.js reviewStep): only naming it marks it (확인함), never '모두 읽음'.
export const awaitsReview = task => (task?.steps ?? []).some(step => step.kind === 'review' && step.state === 'todo');

// The seen map after the user opened `reports` or checked `tasks` (ids; `all` for everything unread but the results still to check), keeping only what the
// ledger still has. `unseen`: finished tasks the user wants back among the new ones (a checked result opened again).
export function markSeen(ledger, seen, { reports = [], tasks = [], unseen = [], all = false } = {}) {
  const open = unreadOf(ledger, seen), waiting = new Set((ledger.tasks ?? []).filter(awaitsReview).map(task => task.id));
  // '모두 읽음' reads every report and every result that asks nothing of the user; a result to check stays until it is checked (opening it is not checking it).
  const pickReports = new Set(all ? open.reports : reports), pickTasks = new Set(all ? open.tasks.filter(id => !waiting.has(id)) : tasks);
  const heads = new Map((ledger.reports ?? []).map(head => [head.id, head.updatedAt])), closed = new Map((ledger.tasks ?? []).map(task => [task.id, task.closedAt]));
  const keep = (map, live) => Object.fromEntries(Object.entries(map ?? {}).filter(([id]) => live.has(id)));
  const next = { since: seen.since, reports: keep(seen.reports, heads), tasks: keep(seen.tasks, closed) };
  for (const id of pickReports) if (heads.has(id)) next.reports[id] = heads.get(id);
  for (const id of pickTasks) if (closed.get(id)) next.tasks[id] = closed.get(id);
  // A result the user checked has had its reports looked at: the card shows the report's conclusion, so checking it is reading it. Without this the row's
  // count kept the reports of every checked result for good (nothing on the board was left to open and clear them).
  for (const head of ledger.reports ?? []) if (pickTasks.has(head.taskId) && closed.get(head.taskId)) next.reports[head.id] = head.updatedAt;
  for (const id of unseen) if (closed.get(id)) next.tasks[id] = 0;
  return next;
}
