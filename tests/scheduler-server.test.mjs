import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The scheduler as the app serves it: a real local server on its own data folder, driven over /api like the window does.
test('the server keeps Commands, runs them, and a service turns on and off', { skip: process.platform === 'win32', timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ade-sched-server-')));
  const data = join(root, 'data'), home = join(root, 'home');
  for (const dir of [data, home]) await mkdir(dir, { recursive: true });
  const child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, HOME: home, USERPROFILE: home, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '', ADE_HUB_URL: 'http://127.0.0.1:9', ADE_NO_AGENT_PROBE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await exited; }
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const line = await new Promise((resolve, reject) => { child.stdout.once('data', chunk => resolve(String(chunk))); child.once('exit', () => reject(new Error('server exited'))); });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line);
  const auth = await fetch(`${origin}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const call = async (action, body = {}) => {
    const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const api = async (action, body) => { const { status, body: value } = await call(action, body); assert.equal(status, 200, `${action}: ${JSON.stringify(value)}`); return value; };
  const until = async check => { for (let i = 0; i < 250; i++) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error('timed out'); };

  const { command } = await api('sched/command/upsert', { command: { kind: 'shell', name: 'hello', shell: { source: 'inline', script: 'echo hello from $0' } } });
  assert.equal((await api('sched/list')).commands.length, 1);
  const run = await api('sched/run', { id: command.id });
  const done = await until(async () => (await api('sched/runs', { id: command.id })).runs[0]?.status === 'done' && api('sched/run-log', { id: command.id, runId: run.id }));
  assert.equal(done.run.trigger, 'button');
  assert.match(done.output, /hello from/);
  // An agent waits for the end in one request and reads a digest, not the whole output.
  const { command: build } = await api('sched/command/upsert', { command: { kind: 'shell', name: 'build', shell: { source: 'inline', script: 'for i in $(seq 1 200); do echo "compiling $i"; done; echo "src/a.ts(3,1): error TS2304: Cannot find name x"; for i in $(seq 201 400); do echo "compiling $i"; done; echo done; exit 2' } } });
  const waited = await api('sched/run', { id: build.id, wait: 20, lines: 2, context: 0 });
  assert.equal(waited.ended, true);
  assert.equal(waited.run.status, 'failed');
  assert.equal(waited.run.exitCode, 2);
  assert.equal(waited.output.problems, 1);
  assert.equal(waited.output.text, '201: src/a.ts(3,1): error TS2304: Cannot find name x\n── 마지막 2줄 ──\n401: compiling 400\n402: done');
  assert.equal((await api('sched/run-log', { id: build.id, runId: waited.run.id, view: 'grep', grep: 'compiling 39[89]' })).output.matches, 2);
  assert.match((await api('sched/run-log', { id: build.id, runId: waited.run.id })).output, /^compiling 1\n/);
  // A wait that is over first says so; waiting again gets the end.
  const { command: slow } = await api('sched/command/upsert', { command: { kind: 'shell', name: 'slow', shell: { source: 'inline', script: 'echo working; sleep 1.5; echo finished' } } });
  const early = await api('sched/run', { id: slow.id, wait: 0 });
  assert.equal(early.ended, false);
  assert.equal(early.run.status, 'running');
  const late = await api('sched/wait', { id: slow.id, runId: early.run.id, wait: 20, view: 'tail', lines: 1 });
  assert.deepEqual([late.ended, late.run.status, late.output.text], [true, 'done', '2: finished']);
  // Job cards over the wire: a report's tasks, marking one hidden, deleting one.
  const { command: reporter } = await api('sched/command/upsert', { command: { kind: 'shell', name: 'reporter', shell: { source: 'inline', script: `echo '{"tasks":[{"id":"T-1","title":"one"},{"id":"T-2","title":"two"}]}'` } } });
  await api('sched/run', { id: reporter.id, wait: 20 });
  assert.deepEqual((await api('sched/jobs', { id: reporter.id })).jobs.map(card => card.id).sort(), ['T-1', 'T-2']);
  assert.deepEqual(await api('sched/job/mark', { id: reporter.id, taskId: 'T-1', mark: 'hidden' }), { mark: 'hidden' });
  assert.deepEqual(await api('sched/jobs', { id: reporter.id }).then(value => [value.jobs.map(card => card.id), value.hiddenCount]), [['T-2'], 1]);
  assert.deepEqual((await api('sched/job/remove', { id: reporter.id, taskIds: ['T-2'] })).removed, ['T-2']);
  assert.equal((await call('sched/job/remove', { id: reporter.id })).status, 400);
  for (const made of [build, slow, reporter]) await api('sched/command/delete', { id: made.id });
  // The repeat card asks which repeated commands are worth offering: not one the project already has, not one the user dismissed.
  const { command: saved } = await api('sched/command/upsert', { command: { kind: 'shell', name: 'test', scope: { type: 'project', root: home }, shell: { source: 'inline', script: 'pnpm typecheck\npnpm  test' } } });
  assert.deepEqual((await api('sched/suggest/check', { root: home, commands: ['pnpm test', './check.sh', 'make  build'] })).commands, ['./check.sh', 'make build']);
  await api('sched/suggest/dismiss', { root: home, command: './check.sh' });
  assert.deepEqual((await api('sched/suggest/check', { root: home, commands: ['./check.sh', 'make build'] })).commands, ['make build']);
  assert.deepEqual((await api('sched/suggest/check', { root: data, commands: ['./check.sh'] })).commands, ['./check.sh'], 'dismissed in one project only');
  await api('sched/command/delete', { id: saved.id });
  // A workflow keeps `state.<name>` between runs; the server shows what it keeps and forgets it on request.
  const { command: keeper } = await api('sched/command/upsert', { command: { kind: 'workflow', name: 'keeper', workflow: { nodes: [{ id: 's', type: 'start' }, { id: 'k', type: 'set', assign: [{ var: 'state.told', op: 'append', value: 'T-1,T-2' }, { var: 'state.runs', op: 'add', value: '1' }] }], edges: [{ from: 's', to: 'k' }] } } });
  for (let i = 0; i < 2; i++) assert.equal((await api('sched/run', { id: keeper.id, wait: 20 })).run.status, 'done');
  assert.deepEqual((await api('sched/state', { id: keeper.id })).state, { told: 'T-1,T-2', runs: '2' });
  assert.equal((await api('sched/state/clear', { id: keeper.id, key: 'runs' })).cleared, 1);
  assert.equal((await api('sched/state/clear', { id: keeper.id })).cleared, 1);
  assert.deepEqual((await api('sched/state', { id: keeper.id })).state, {});
  assert.equal((await call('sched/state', { id: 'no-such-command' })).status, 404);
  // A patch changes one node and adds one by id, takes a field away with null, keeps the rest, and is checked whole.
  const patched = (await api('sched/command/patch', { id: keeper.id, set: { description: '유지', notes: null, workflow: { nodes: [{ id: 'k', label: '기록' }, { id: 'e', type: 'end' }], edges: [{ id: 'k-e', from: 'k', to: 'e' }] } } })).command;
  assert.equal(patched.description, '유지'); assert.equal(patched.name, 'keeper');
  assert.equal(patched.workflow.nodes.find(item => item.id === 'k').label, '기록');
  assert.equal(patched.workflow.nodes.find(item => item.id === 'k').assign.length, 2, 'what the patch did not name stays');
  assert.deepEqual(patched.workflow.nodes.map(item => item.id), ['s', 'k', 'e']);
  assert.equal(patched.workflow.edges.length, 2);
  assert.equal((await call('sched/command/patch', { id: keeper.id, set: { workflow: { nodes: [{ id: 's', remove: true }] } } })).status, 400, 'a patch that breaks the whole is refused');
  assert.equal((await call('sched/command/patch', { id: 'no-such-command', set: { name: 'x' } })).status, 404);
  await api('sched/command/delete', { id: keeper.id });
  // The cooldown and second-run rules answer a person with 409.
  await api('sched/command/upsert', { command: { ...command, shell: { ...command.shell, script: 'sleep 3' } } });
  await api('sched/run', { id: command.id });
  assert.equal((await call('sched/run', { id: command.id })).status, 409);
  await api('sched/stop', { id: command.id });

  const { command: service } = await api('sched/command/upsert', { command: { kind: 'service', name: 'svc', service: { source: 'inline', script: 'echo up; sleep 30' } } });
  const on = await api('sched/run', { id: service.id });
  assert.ok(on.pid);
  const instances = await until(async () => { const list = (await api('sched/instances', { id: service.id })).instances; return list[0]?.lastLine === 'up' && list; });
  assert.equal(instances.length, 1);
  assert.equal((await api('sched/list')).summary[service.id].running, 1);
  await api('sched/stop', { id: service.id });
  assert.equal((await until(async () => { const { runs } = await api('sched/runs', { id: service.id }); return runs[0]?.status !== 'running' && runs; }))[0].status, 'stopped');
  assert.deepEqual((await api('sched/instances', { id: service.id })).instances, []);

  // Schedules: the cron preview, a saved schedule with its next time, gone with its Command.
  const preview = await api('sched/cron/preview', { cron: '0 9 * * 1-5', zone: 'Asia/Seoul', after: Date.parse('2026-12-05T00:00:00Z') });
  assert.equal(preview.text, '평일 9시 0분'); assert.equal(new Date(preview.next[0]).toISOString(), '2026-12-07T00:00:00.000Z');
  assert.match((await api('sched/cron/preview', { cron: '0 25 * * *' })).error, /0~23/);
  const { schedule, status: scheduled } = await api('sched/schedule/upsert', { schedule: { commandId: command.id, cron: '@daily' } });
  assert.ok(scheduled.next > Date.now());
  assert.deepEqual((await api('sched/list')).schedules.map(item => item.id), [schedule.id]);
  assert.equal((await call('sched/schedule/upsert', { schedule: { commandId: command.id, cron: 'nope' } })).status, 400);

  await api('sched/command/delete', { id: command.id });
  assert.deepEqual((await api('sched/schedules')).schedules, []);
  assert.deepEqual((await api('sched/list')).commands.map(item => item.id), [service.id]);
});
