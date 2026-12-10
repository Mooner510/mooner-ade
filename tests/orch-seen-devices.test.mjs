// "새 결과" on a second device: what the user checked on one device must not be new again on the next.
// The new-result list (apps/web/src/orchestration/topics.ts buildTopics) used to decide what was new from a record each window kept in its own storage
// (a time per topic, the results checked one by one), so two devices showing the same board disagreed. It now reads the server's `unread` (seen.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTopics } from '../apps/web/src/orchestration/topics.ts';
import { markSeen, unreadOf } from '../apps/local-server/src/orchestration/seen.js';
import { request } from '../apps/plugin-api/v1/workspace.js';
import { orchRig } from './orchestration-helpers.mjs';

const T = 1_000_000;
const task = (id, closedAt, extra = {}) => ({ id, title: id, status: 'done', steps: [], runnerIds: [], reportIds: [], createdAt: T, updatedAt: closedAt, closedAt, ...extra });
const tasks = [task('a', T + 100), task('b', T + 200)];
const ledger = { tasks, reports: [] };
const board = { id: 'o1', rev: 1, tasks, runners: [], reports: [], projects: [], claims: [], stops: [], queue: [], decisions: [], totals: { costUsd: 0, turns: 0 } };
const fresh = options => buildTopics(board, [], options).flatMap(topic => topic.fresh.map(item => item.id)).sort();

test('the old way: a result checked in one window is new again in another (what the user saw)', () => {
  // Window A opened the screen first (base T) and checked both results; window B opened it later and checked nothing: its own record knows nothing of A's.
  assert.deepEqual(fresh({ base: T, acked: new Set(['a', 'b']) }), [], 'window A: nothing new');
  assert.deepEqual(fresh({ base: T }), ['a', 'b'], 'window B: both new again');
});

test('now: every window reads the same server record, so a check made anywhere holds everywhere', () => {
  let seen = { since: T, reports: {}, tasks: {} };
  const unread = () => new Set(unreadOf(ledger, seen).tasks);
  // Both windows are given the one record: whatever their own storage says (here: opposite), the list is the same.
  assert.deepEqual(fresh({ base: T, acked: new Set(['a', 'b']), unread: unread() }), ['a', 'b']);
  assert.deepEqual(fresh({ base: T + 999, unread: unread() }), ['a', 'b']);
  // The user checks "a" on the phone: the next read of the board on the PC has it checked, with nothing sent from the PC.
  seen = markSeen(ledger, seen, { tasks: ['a'] });
  assert.deepEqual(fresh({ base: T, unread: unread() }), ['b']);
  assert.deepEqual(fresh({ base: T + 999, acked: new Set(), unread: unread() }), ['b']);
  // 모두 읽음 from either device: nothing is new anywhere.
  seen = markSeen(ledger, seen, { all: true });
  assert.deepEqual(fresh({ base: T, unread: unread() }), []);
});

test('a checked result opened again is new again, even one that closed before the server began keeping marks', () => {
  let seen = { since: T + 500, reports: {}, tasks: {} };
  assert.deepEqual(unreadOf(ledger, seen).tasks, [], 'older than `since`: counted as seen');
  seen = markSeen(ledger, seen, { unseen: ['a', 'nope'] });
  assert.deepEqual(unreadOf(ledger, seen).tasks, ['a']);
  seen = markSeen(ledger, seen, { tasks: ['a'] });
  assert.deepEqual(unreadOf(ledger, seen).tasks, [], 'checked again');
  // The task finishes again later (a new close): it is new once more.
  const later = { tasks: [task('a', T + 900), tasks[1]], reports: [] };
  assert.deepEqual(unreadOf(later, seen).tasks, ['a']);
  // A result still in `following` stays out of the list however the server counts it.
  const following = buildTopics({ ...board, tasks: [task('a', T + 100, { following: true })] }, [], { unread: new Set(['a']) });
  assert.equal(following.flatMap(topic => topic.fresh).length, 0);
});

test('a remote device may send every field of the mark (the contract drops the ones it does not list)', () => {
  const sent = { id: 'o1', reports: ['r'], tasks: ['t'], unseen: ['u'], all: true, junk: 1 };
  assert.deepEqual(request('orch/seen', sent), { id: 'o1', reports: ['r'], tasks: ['t'], unseen: ['u'], all: true });
});

// The route as a device sends it: the next read of the board, on any device, carries the marks.
test('orch/seen: a mark from one device is in the next read of the board; 모두 읽음 and "open again" are kept on the server', async t => {
  const r = await orchRig(t), id = r.entry.id;
  await r.store.seen(id); // the server starts keeping from now on
  const finish = async title => { const made = (await r.ledger.upsert(id, { title })).task; r.tick(1000); await r.ledger.upsert(id, { task: made, status: 'done', summary: '끝' }); return made; };
  const [a, b, c] = [await finish('가'), await finish('나'), await finish('다')];
  const unread = async () => (await r.route('orch/board', { id })).unread.tasks.sort();
  assert.deepEqual(await unread(), [a, b, c].sort(), 'all three are new on every device');
  assert.deepEqual((await r.route('orch/seen', { id, tasks: [a] })).unread.tasks.sort(), [b, c].sort(), 'device A checked one');
  assert.deepEqual(await unread(), [b, c].sort(), 'device B reads the board: it is checked there too');
  assert.deepEqual((await r.route('orch/seen', { id, unseen: [a] })).unread.tasks.sort(), [a, b, c].sort(), 'opened again');
  const done = await r.route('orch/seen', { id, all: true });
  assert.deepEqual(done.unread, { reports: [], tasks: [] });
  assert.deepEqual(await unread(), [], 'nothing is new on any device after 모두 읽음');
  // Read again later: the marks are the server's, not a window's.
  const again = await r.route('orch/board', { id });
  assert.deepEqual(again.unread, { reports: [], tasks: [] });
  assert.ok(r.changes.length > 0, 'the windows are told when marks change');
});

test('checking a result also reads its reports: the row count is not left holding reports of a result nobody has to open again', () => {
  const head = (id, taskId, updatedAt) => ({ id, taskId, title: id, by: 'x', createdAt: T, updatedAt, blocks: 1 });
  const withReports = { tasks, reports: [head('r1', 'a', T + 150), head('r2', 'a', T + 160), head('r3', 'b', T + 250)] };
  let seen = { since: T, reports: {}, tasks: {} };
  assert.deepEqual(unreadOf(withReports, seen).reports, ['r1', 'r2', 'r3']);
  seen = markSeen(withReports, seen, { tasks: ['a'] });
  assert.deepEqual(unreadOf(withReports, seen).reports, ['r3'], "a's reports are read with its check; b's are not");
  // A report that changes after the check is unread again.
  const edited = { ...withReports, reports: withReports.reports.map(item => item.id === 'r1' ? { ...item, updatedAt: T + 999 } : item) };
  assert.deepEqual(unreadOf(edited, seen).reports, ['r1', 'r3']);
  // Putting a checked result back among the new ones does not make its reports unread.
  seen = markSeen(withReports, seen, { unseen: ['a'] });
  assert.deepEqual(unreadOf(withReports, seen).reports, ['r3']);
});
