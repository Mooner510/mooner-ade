// A closed task: a follow-up within a day opens it again (same card), later or cancelled it is refused; the user removes closed tasks for good, and
// ADE does after tasks.keepDays (reports go with the task). Open tasks are never removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createLedger, REUSE_MS } from '../apps/local-server/src/orchestration/ledger.js';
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

test('a follow-up on a task closed within a day opens the same card again', async t => {
  const r = await rig(t);
  const id = await r.make('구현'); await r.close(id);
  assert.equal(await r.ledger.usable(r.entry.id, id), id);
  r.tick(REUSE_MS - 1000);
  await r.ledger.link(r.entry.id, id, 'runner-1');
  const [task] = await r.tasks();
  assert.equal(task.status, 'active'); assert.equal(task.closedAt, undefined); assert.equal(task.summary, undefined);
});

test('a runner linked with reopen: false (an answered task of a handed-over chat) leaves the closed task closed', async t => {
  const r = await rig(t);
  const id = await r.make('넘겨 받은 일'); await r.close(id);
  await r.ledger.link(r.entry.id, id, 'runner-1', { reopen: false });
  const [task] = await r.tasks();
  assert.equal(task.status, 'done'); assert.equal(task.summary, '끝'); assert.ok(task.closedAt);
  assert.deepEqual(task.runnerIds, ['runner-1']);
});

test('a task closed over a day ago, or cancelled, is not reused', async t => {
  const r = await rig(t);
  const old = await r.make('오래됨'); await r.close(old);
  const gone = await r.make('취소'); await r.ledger.upsert(r.entry.id, { task: gone, status: 'cancelled' });
  assert.equal(await r.ledger.usable(r.entry.id, gone).catch(error => error.code ?? error.message) !== gone, true);
  r.tick(REUSE_MS + 1000);
  await assert.rejects(r.ledger.usable(r.entry.id, old), /new_task/);
  await assert.rejects(r.ledger.usable(r.entry.id, gone), /new_task/);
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
