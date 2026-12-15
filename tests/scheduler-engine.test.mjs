import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createEngine } from '../apps/local-server/src/scheduler/engine.js';

// A real store, a clock the test moves, and an executor that runs nothing: each run stays "running" until the test ends it.
function setup(t, start = '2026-12-04T10:30:00Z') {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-engine-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const clock = { at: Date.parse(start) }, now = () => clock.at;
  let n = 0; const newId = () => `run-${String(++n).padStart(6, '0')}`;
  const store = createSchedulerStore({ root, now, newId });
  const listeners = new Set(), live = new Map(), notices = [];
  const executor = {
    async start(workflowId, { trigger, scheduleId }) {
      const workflow = await store.get(workflowId);
      const base = { id: newId(), workflowId, trigger, scheduleId, startedAt: now() };
      if (!workflow.settings.concurrent && [...live.values()].some(run => run.workflowId === workflowId)) {
        const run = await store.record(workflowId, { ...base, status: 'skipped', endedAt: now(), reason: '이전 실행이 아직 끝나지 않았습니다.' });
        for (const listener of listeners) listener(workflow, run);
        return run;
      }
      const run = await store.record(workflowId, { ...base, status: 'running' });
      live.set(run.id, run);
      return run;
    },
    async end(runId, status = 'done') {
      const run = live.get(runId); live.delete(runId);
      const ended = await store.record(run.workflowId, { id: runId, status, endedAt: now() });
      for (const listener of listeners) listener(await store.get(run.workflowId), ended);
    },
    async stop(workflowId) { const ids = [...live.values()].filter(run => run.workflowId === workflowId).map(run => run.id); for (const id of ids) await executor.end(id, 'stopped'); return { stopped: ids.length }; },
    blocked: async workflowId => [...live.values()].some(run => run.workflowId === workflowId) ? 'busy' : '',
    isRunning: workflowId => [...live.values()].some(run => run.workflowId === workflowId),
    onEnd: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    live
  };
  const engine = createEngine({ store, executor, now, newId, host: { notify: notice => notices.push(notice) }, setTimer: () => ({}), clearTimer: () => {} });
  engine.start();
  t.after(() => engine.stop());
  const move = async iso => { clock.at = Date.parse(iso); await engine.tick(); };
  const settle = () => engine.tick(); // lets the end listeners (queued behind ticks) finish
  const runs = async workflowId => (await store.runs(workflowId)).reverse();
  const command = () => store.upsert({ name: 'job', nodes: [{ id: 's', type: 'start' }], edges: [] });
  return { store, engine, executor, clock, move, settle, runs, command, notices };
}

test('a schedule runs at its times; missed times follow its policy', async t => {
  const { store, executor, move, settle, runs, command } = setup(t);
  const job = await command();
  const schedule = await store.upsertSchedule({ workflowId: job.id, cron: '0 * * * *', zone: 'UTC', missed: 'skip' });
  await move('2026-12-04T10:59:00Z');
  assert.equal((await runs(job.id)).length, 0);
  await move('2026-12-04T11:00:20Z');
  let list = await runs(job.id);
  assert.equal(list.length, 1); assert.equal(list[0].trigger, 'schedule'); assert.equal(list[0].scheduleId, schedule.id);
  await executor.end(list[0].id); await settle();

  // Off from 11:00 to 15:00:30: 12, 13 and 14 were missed, 15 is on time.
  await move('2026-12-04T15:00:30Z');
  list = await runs(job.id);
  assert.equal(list.length, 3);
  assert.equal(list[1].status, 'skipped'); assert.equal(list[1].missed, 3);
  assert.equal(list[2].status, 'running');
  await executor.end(list[2].id); await settle();

  // "once": all the missed times run as one.
  await store.upsertSchedule({ ...schedule, missed: 'once' });
  await move('2026-12-04T19:20:00Z');
  list = await runs(job.id);
  assert.equal(list.length, 4); assert.equal(list[3].status, 'running');
  await executor.end(list[3].id); await settle();

  // "all": each missed time runs, one after the other as the Command allows.
  await store.upsertSchedule({ ...schedule, missed: 'all' });
  await move('2026-12-04T22:30:00Z');
  list = await runs(job.id);
  assert.equal(list.length, 5);
  assert.equal((await store.scheduleState(schedule.id)).backlog, 2);
  for (let i = 0; i < 3; i++) { const open = (await runs(job.id)).find(run => run.status === 'running'); await executor.end(open.id); await settle(); }
  list = await runs(job.id);
  assert.equal(list.length, 7); assert.ok(list.filter(run => run.status !== 'skipped').every(run => run.status === 'done'));
  assert.equal((await store.scheduleState(schedule.id)).backlog, 0);
});

test('limits: a full window is skipped once until it frees, the total ends the schedule', async t => {
  const { store, executor, move, settle, runs, command, notices, engine } = setup(t);
  const job = await command();
  const schedule = await store.upsertSchedule({ workflowId: job.id, cron: '*/10 * * * *', zone: 'UTC', limits: { total: 3, windows: [{ count: 1, unit: 'hour', mode: 'calendar' }] } });
  await move('2026-12-04T10:40:05Z');
  const first = (await runs(job.id))[0];
  await executor.end(first.id, 'failed'); await settle();
  assert.equal((await store.scheduleState(schedule.id)).used, 1);
  // The window is full: the next time shown is the first one in the next hour, with why.
  let shown = (await engine.status())[schedule.id];
  assert.equal(new Date(shown.next).toISOString(), '2026-12-04T11:00:00.000Z'); assert.match(shown.limited, /이번 시간 1회/);
  await move('2026-12-04T10:50:05Z');
  await move('2026-12-04T10:50:40Z');
  let list = await runs(job.id);
  assert.equal(list.length, 2); assert.equal(list[1].status, 'skipped'); assert.match(list[1].reason, /이번 시간 1회/);
  // A new hour has room again.
  await move('2026-12-04T11:00:05Z');
  list = await runs(job.id);
  assert.equal(list[2].status, 'running');
  // A stopped run does not use up a run by default.
  await executor.end(list[2].id, 'stopped'); await settle();
  assert.equal((await store.scheduleState(schedule.id)).used, 1);
  await store.upsertSchedule({ ...schedule, limits: { total: 3, windows: [] } });
  for (const at of ['2026-12-04T11:10:05Z', '2026-12-04T11:20:05Z']) {
    await move(at);
    const open = (await runs(job.id)).find(run => run.status === 'running');
    await executor.end(open.id); await settle();
  }
  const state = await store.scheduleState(schedule.id);
  assert.equal(state.used, 3); assert.match(state.ended.reason, /총 3회/);
  assert.ok(notices.some(notice => notice.status === 'schedule-ended'));
  const before = (await runs(job.id)).length;
  await move('2026-12-04T11:30:05Z');
  assert.equal((await runs(job.id)).length, before);
  assert.equal((await engine.status())[schedule.id].next, null);
});

test('start and end bound a schedule', async t => {
  const { store, executor, move, runs, notices, command } = setup(t);
  const job = await command();
  await store.upsertSchedule({ workflowId: job.id, cron: '0 9 * * *', zone: 'UTC', start: '2026-12-05T00:00:00Z', end: '2026-12-07T00:00:00Z' });
  await move('2026-12-04T09:00:10Z');
  assert.equal((await runs(job.id)).length, 0); // before its start
  await move('2026-12-05T09:00:10Z');
  assert.equal(executor.live.size, 1);
  for (const id of [...executor.live.keys()]) await executor.end(id);
  await move('2026-12-06T09:00:10Z');
  for (const id of [...executor.live.keys()]) await executor.end(id);
  await move('2026-12-07T09:00:10Z');
  assert.equal((await runs(job.id)).filter(run => !run.missed).length, 2); // the 7th is past the end
  assert.ok(notices.some(notice => /종료 일시/.test(notice.body)));
});

test('a schedule is checked when saved, and an agent cannot touch the schedules of a workflow with a Bypass AI', async t => {
  const { store, command } = setup(t);
  const job = await command();
  await assert.rejects(store.upsertSchedule({ workflowId: job.id, cron: '61 * * * *' }), /0~59/);
  await assert.rejects(store.upsertSchedule({ workflowId: job.id, cron: '* * * * *', zone: 'Mars/Base' }), /시간대/);
  await assert.rejects(store.upsertSchedule({ workflowId: job.id, cron: '* * * * *', start: '2026-12-05', end: '2026-12-04' }), /종료 일시/);
  await assert.rejects(store.upsertSchedule({ workflowId: 'missing-000', cron: '* * * * *' }), /찾을 수 없/);
  const bypass = await store.upsert({ name: 'ai', nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'ai', target: 'new', agent: 'claude', mode: 'bypass', prompt: 'hi', folder: '/tmp' }], edges: [{ from: 's', to: 'a' }] }, { by: 'user' });
  await assert.rejects(store.upsertSchedule({ workflowId: bypass.id, cron: '@daily' }, { by: 'agent' }), error => error.code === 'FORBIDDEN');
  const mine = await store.upsertSchedule({ workflowId: bypass.id, cron: '@daily' });
  await assert.rejects(store.removeSchedule(mine.id, { by: 'agent' }), error => error.code === 'FORBIDDEN');
  // Deleting the Command deletes its schedules.
  await store.remove(bypass.id);
  assert.deepEqual(await store.schedules(bypass.id), []);
});

test('a time that comes while a one-at-a-time Command runs waits for that run (one at most), a button run included', async t => {
  const { store, executor, move, settle, runs, command } = setup(t);
  const job = await command();
  const schedule = await store.upsertSchedule({ workflowId: job.id, cron: '*/10 * * * *', zone: 'UTC', missed: 'skip' });
  const button = await executor.start(job.id, { trigger: 'button' });
  await move('2026-12-04T10:40:10Z');
  assert.equal((await runs(job.id)).length, 1, 'the 10:40 time waits instead of a skipped run');
  assert.equal((await store.scheduleState(schedule.id)).backlog, 1);
  await move('2026-12-04T10:50:10Z');
  let list = await runs(job.id);
  assert.equal(list.length, 2); assert.equal(list[1].status, 'skipped', 'a second time while one waits is skipped');
  await executor.end(button.id); await settle(); await settle();
  list = await runs(job.id);
  assert.equal(list.length, 3); assert.equal(list[2].status, 'running'); assert.equal(list[2].scheduleId, schedule.id);
  assert.equal((await store.scheduleState(schedule.id)).backlog, 0);
});
