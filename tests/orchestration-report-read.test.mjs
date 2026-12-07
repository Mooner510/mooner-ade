// Which reports are unread and which tasks lack one (apps/web/src/orchestration/report-read.ts). Read state is kept per device.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isUnread, markAllRead, markRead, missingReport, reportRows, reportsOf, unreadIn } from '../apps/web/src/orchestration/report-read.ts';

const head = (id, taskId, updatedAt) => ({ id, taskId, title: id, by: { kind: 'orchestrator' }, createdAt: updatedAt, updatedAt, blocks: 1 });
const task = (id, status) => ({ id, title: id, status, steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 1 });
const board = { id: 'o1', tasks: [task('a', 'done'), task('b', 'done'), task('c', 'active'), task('d', 'cancelled')], reports: [head('r1', 'a', 100), head('r2', 'a', 300), head('r3', 'c', 200)] };

test('reports of a task come newest first; a done task with none is told apart, an open or cancelled one is not', () => {
  assert.deepEqual(reportsOf(board, board.tasks[0]).map(item => item.id), ['r2', 'r1']);
  assert.equal(missingReport(board, board.tasks[0]), false);
  assert.equal(missingReport(board, board.tasks[1]), true);
  assert.equal(missingReport(board, board.tasks[2]), false);
  assert.equal(missingReport(board, board.tasks[3]), false);
});

test('opening a report reads it; a change of the report makes it unread again', () => {
  const rows = unread => reportRows(board, readMap(), unread).map(row => row.head.id);
  let current = {};
  const readMap = () => current;
  assert.deepEqual(rows(false), ['r2', 'r3', 'r1'], 'the collection is newest first');
  assert.deepEqual(rows(true), ['r2', 'r3', 'r1']);
  assert.equal(isUnread({}, 'o1', board.reports[0]), true);
  assert.equal(isUnread({ 'o1:r1': 100 }, 'o1', board.reports[0]), false);
  assert.equal(isUnread({ 'o1:r1': 100 }, 'o1', { ...board.reports[0], updatedAt: 101 }), true, 'an updated report is unread again');
  current = { 'o1:r2': 300 };
  assert.deepEqual(rows(true), ['r3', 'r1']);
  assert.equal(unreadIn(current, 'o1', reportsOf(board, board.tasks[0])), 1);
  assert.equal(unreadIn(current, 'other', reportsOf(board, board.tasks[0])), 2, 'read state is per orchestrator');
});

test('marking reports read works without a localStorage (this page only)', () => {
  markRead('o1', board.reports[0]);
  markAllRead('o1', board.reports);
});
