// A checked result that is opened again for a follow-up (the user tells the orchestrator something, it sends the runner back to the same card) and closes with
// nothing to look at must not come back as a new result; one with something to check still does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { markSeen, unreadOf } from '../apps/local-server/src/orchestration/seen.js';

const T = 1_000_000;
const task = (id, closedAt, extra = {}) => ({ id, title: id, status: 'done', steps: [], runnerIds: [], reportIds: [], createdAt: T, updatedAt: closedAt, closedAt, ...extra });

test('a checked task re-closed with check [] stays checked', () => {
  let seen = { since: T, reports: {}, tasks: {} };
  const first = { tasks: [task('a', T + 100, { check: ['look'] })], reports: [] };
  assert.deepEqual(unreadOf(first, seen).tasks, ['a']);
  seen = markSeen(first, seen, { tasks: ['a'] });
  assert.deepEqual(unreadOf(first, seen).tasks, []);
  // Follow-up (merge): same card, closes again later with nothing to check.
  const merged = { tasks: [task('a', T + 900, { check: [] })], reports: [] };
  assert.deepEqual(unreadOf(merged, seen).tasks, [], 'no new result for a merge');
});

test('a re-close with something to check, a failure, or an unchecked task is new', () => {
  const checked = { since: T, reports: {}, tasks: { a: T + 100, b: T + 100, c: 0 } };
  const ledger = { tasks: [task('a', T + 900, { check: ['look'] }), task('b', T + 900, { status: 'failed', check: [] }), task('c', T + 900, { check: [] }), task('d', T + 900, { check: [] })], reports: [] };
  assert.deepEqual(unreadOf(ledger, checked).tasks.sort(), ['a', 'b', 'c', 'd']);
});
