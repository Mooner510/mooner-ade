// A closed task: a follow-up opens it again (same card) however long ago it closed, keeping its result in its results; a cancelled one is refused; the user removes closed tasks for good, and
// ADE does after tasks.keepDays (reports go with the task). Open tasks are never removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createLedger, RESULTS_KEPT } from '../apps/local-server/src/orchestration/ledger.js';
import { orchestrationSettings, orchConfig, patchConfig, effective } from '../apps/local-server/src/orchestration/settings.js';

async function rig(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-life-')));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  let clock = 1_000_000, ids = 0;
  const store = createOrchStore({ root: path.join(root, 'data'), now: () => clock });
  const entry = await store.create({ title: '오케', agent: 'claude', config: orchConfig({ access: 'manual', projects: [] }) });
  const dropped = [], keep = { ms: 3 * 86_400_000 };
  const ledger = createLedger({ store, now: () => clock, newId: () => `task-${++ids}`.padEnd(10, '0'), host: { runners: () => [], changed: () => {}, dropReports: (orchId, list) => dropped.push(...list), keepMs: () => keep.ms } });
  await store.mutate(entry.id, draft => { draft.runners.push({ id: 'runner-1', projectId: 'p', chatId: 'c1', state: 'live' }); });
  const make = async title => (await ledger.upsert(entry.id, { title })).task;
  const close = async task => ledger.upsert(entry.id, { task, status: 'done', summary: '끝' });
  return { store, entry, ledger, dropped, keep, make, close, tick: ms => { clock += ms; }, tasks: async () => (await store.ledger(entry.id)).tasks };
}

test('a follow-up on a finished task opens the same card again however long ago it closed, and its result is kept, not wiped', async t => {
  const r = await rig(t);
  const id = await r.make('구현'); await r.ledger.upsert(r.entry.id, { task: id, steps: ['화면', '시험'] });
  await r.ledger.upsert(r.entry.id, { task: id, status: 'done', summary: '화면 끝', check: ['보드에서 확인'], unverified: ['폰'] });
  r.tick(10 * 86_400_000);
  assert.equal(await r.ledger.usable(r.entry.id, id), id, 'ten days later it is still the same work');
  await r.ledger.link(r.entry.id, id, 'runner-1');
  // More of the same work: its steps go below the old ones, marked with when they came.
  assert.equal(await r.ledger.addSteps(r.entry.id, id, ['병합']), 1);
  let [task] = await r.tasks();
  assert.equal(task.status, 'active'); assert.equal(task.closedAt, undefined); assert.equal(task.summary, undefined);
  // The user's check of the first result was a step of its own; the work going on leaves it behind (skipped), and the next result brings its own.
  // The steps never marked were skipped when it closed (ledger.js settleSteps) and stay so when it opens again: the new work is the new steps.
  assert.deepEqual(task.steps.map(step => [step.text, step.state, step.kind ?? '']), [['화면', 'skipped', ''], ['시험', 'skipped', ''], ['보드에서 확인', 'skipped', 'review'], ['병합', 'todo', '']]);
  assert.ok(task.steps[3].at && !task.steps[0].at);
  assert.equal(task.results.length, 1);
  assert.deepEqual([task.results[0].summary, task.results[0].check, task.results[0].unverified, task.results[0].upTo, task.results[0].status], ['화면 끝', ['보드에서 확인'], ['폰'], 3, 'done']);
  // Closed again and opened by the orchestrator itself: the second result goes after the first.
  await r.ledger.upsert(r.entry.id, { task: id, status: 'done', summary: '병합함', check: [] });
  await r.ledger.upsert(r.entry.id, { task: id, status: 'active' });
  [task] = await r.tasks();
  assert.deepEqual(task.results.map(item => item.summary), ['화면 끝', '병합함']);
  assert.equal(task.summary, undefined);
  assert.ok(RESULTS_KEPT >= 10);
});

test('steps for more work refuse a list past the limit, and nothing is added then', async t => {
  const r = await rig(t);
  const id = await r.make('긴 일');
  await r.ledger.upsert(r.entry.id, { task: id, steps: Array.from({ length: 29 }, (_, index) => `단계 ${index + 1}`) });
  await assert.rejects(r.ledger.addSteps(r.entry.id, id, ['하나', '둘']), /up to 30 steps/);
  assert.equal((await r.tasks())[0].steps.length, 29);
});

test('a runner linked with reopen: false (an answered task of a handed-over chat) leaves the closed task closed', async t => {
  const r = await rig(t);
  const id = await r.make('넘겨 받은 일'); await r.close(id);
  await r.ledger.link(r.entry.id, id, 'runner-1', { reopen: false });
  const [task] = await r.tasks();
  assert.equal(task.status, 'done'); assert.equal(task.summary, '끝'); assert.ok(task.closedAt);
  assert.deepEqual(task.runnerIds, ['runner-1']);
});

test('a cancelled task is not reused', async t => {
  const r = await rig(t);
  const gone = await r.make('취소'); await r.ledger.upsert(r.entry.id, { task: gone, status: 'cancelled' });
  await assert.rejects(r.ledger.usable(r.entry.id, gone), /cancelled[^]*new_task/);
});

test('the user removes closed tasks with their reports; an open task stays', async t => {
  const r = await rig(t);
  const done = await r.make('끝난 일'), open = await r.make('하는 일'); await r.close(done);
  await r.store.mutate(r.entry.id, draft => { draft.reports = [{ id: 'rep-1', taskId: done }, { id: 'rep-2', taskId: open }]; });
  await assert.rejects(r.ledger.remove(r.entry.id, { tasks: [open] }), /closed task/);
  assert.deepEqual((await r.ledger.remove(r.entry.id, { tasks: [done] })).removed, [done]);
  assert.deepEqual(r.dropped, ['rep-1']);
  assert.deepEqual((await r.tasks()).map(task => task.id), [open]);
  assert.deepEqual((await r.store.ledger(r.entry.id)).reports.map(report => report.id), ['rep-2']);
  assert.deepEqual((await r.ledger.remove(r.entry.id, { all: true })).removed, [], 'nothing closed is left, the open one stays');
});

test('closed tasks past the keep time are removed by the sweep', async t => {
  const r = await rig(t);
  const old = await r.make('3일 지남'); await r.close(old);
  r.tick(2 * 86_400_000);
  const fresh = await r.make('어제 끝남'); await r.close(fresh);
  r.tick(86_400_000 + 1000);
  await r.ledger.sweep();
  assert.deepEqual((await r.tasks()).map(task => task.id), [fresh]);
});

test('settings: tasks.keepDays defaults to 3, is clamped, and an orchestrator can override it', () => {
  assert.equal(orchestrationSettings({}).tasks.keepDays, 3);
  assert.equal(orchestrationSettings({ tasks: { keepDays: 999 } }).tasks.keepDays, 30);
  assert.equal(orchestrationSettings({ tasks: { keepDays: 0 } }).tasks.keepDays, 1);
  const patched = patchConfig(orchConfig({}), { tasks: { keepDays: 5 } });
  assert.equal(effective(orchestrationSettings({}), patched).tasks.keepDays, 5);
  assert.equal(effective(orchestrationSettings({}), orchConfig({})).tasks.keepDays, 3);
});
