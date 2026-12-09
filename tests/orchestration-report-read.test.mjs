// What of an orchestrator's board the user has not opened: reports and finished tasks (server orchestration/seen.js, kept for every window and the
// phone), and how the window reads it (apps/web/src/orchestration/report-heads.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { isNewlyFinished, isUnread, missingReport, readOf, reportRows, reportsOf, unreadIn } from '../apps/web/src/orchestration/report-heads.ts';
import { markSeen, unreadOf } from '../apps/local-server/src/orchestration/seen.js';

const head = (id, taskId, updatedAt) => ({ id, taskId, title: id, by: { kind: 'orchestrator' }, createdAt: updatedAt, updatedAt, blocks: 1 });
const task = (id, status, closedAt) => ({ id, title: id, status, steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 1, ...(closedAt && { closedAt }) });
const ledger = { tasks: [task('a', 'done', 150), task('b', 'done', 50), task('c', 'active'), task('d', 'cancelled', 160), task('e', 'failed', 170)], reports: [head('r1', 'a', 100), head('r2', 'a', 300), head('r3', 'c', 200), head('r0', 'b', 40)] };
const board = { id: 'o1', ...ledger };

test('reports of a task come newest first; a done task with none is told apart, an open or cancelled one is not', () => {
  assert.deepEqual(reportsOf(board, board.tasks[0]).map(item => item.id), ['r2', 'r1']);
  assert.equal(missingReport(board, board.tasks[0]), false);
  assert.equal(missingReport(board, task('x', 'done')), true);
  assert.equal(missingReport(board, board.tasks[2]), false);
  assert.equal(missingReport(board, board.tasks[3]), false);
});

test('the server counts what came since it started keeping, and a change of a report makes it unread again', () => {
  const seen = { since: 60, reports: {}, tasks: {} };
  // r0 and task b are older than `since`: they count as seen, so an update does not light up every old report.
  assert.deepEqual(unreadOf(ledger, seen), { reports: ['r1', 'r2', 'r3'], tasks: ['a', 'e'] }, 'a cancelled task is not "new"');
  const after = markSeen(ledger, seen, { reports: ['r2', 'nope'], tasks: ['a'] });
  // Checking task a reads its other report (r1) with it.
  assert.deepEqual(unreadOf(ledger, after), { reports: ['r3'], tasks: ['e'] });
  const changed = { ...ledger, reports: ledger.reports.map(item => item.id === 'r2' ? { ...item, updatedAt: 400 } : item) };
  assert.deepEqual(unreadOf(changed, after).reports, ['r2', 'r3'], 'an updated report is unread again');
  const all = markSeen(ledger, after, { all: true });
  assert.deepEqual(unreadOf(ledger, all), { reports: [], tasks: [] });
  assert.equal(all.since, 60);
  // What the ledger no longer has is dropped from the map.
  assert.deepEqual(Object.keys(markSeen({ tasks: [], reports: [head('r1', 'a', 100)] }, all, {}).reports), ['r1']);
});

test('the window reads the board\'s unread lists', () => {
  const read = readOf([{ id: 'o1', unread: { reports: ['r2', 'r3'], tasks: ['e'] } }]);
  assert.deepEqual(reportRows(board, read, false).map(row => row.head.id), ['r2', 'r3', 'r1', 'r0'], 'the collection is newest first');
  assert.deepEqual(reportRows(board, read, true).map(row => row.head.id), ['r2', 'r3']);
  assert.equal(isUnread(read, 'o1', board.reports[1]), true);
  assert.equal(isUnread(read, 'other', board.reports[1]), false, 'per orchestrator');
  assert.equal(unreadIn(read, 'o1', reportsOf(board, board.tasks[0])), 1);
  assert.equal(isNewlyFinished(read, 'o1', board.tasks[4]), true);
  assert.equal(isNewlyFinished(read, 'o1', board.tasks[0]), false);
});
