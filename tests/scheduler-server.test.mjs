import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The scheduler as the app serves it: a real local server on its own data folder, driven over /api like the window does.
test('the server keeps workflows, runs them, waits on an ask, and a kept process turns off', { skip: process.platform === 'win32', timeout: 60_000 }, async t => {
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

  const flow = (name, nodes, extra = {}) => ({ name, scope: { type: 'global' }, nodes: [{ id: 's', type: 'start' }, ...nodes], edges: nodes.map((node, index) => ({ from: index ? nodes[index - 1].id : 's', to: node.id })), ...extra });
  const shell = (name, script, extra = {}) => flow(name, [{ id: 'x', type: 'shell', name: 'x', script }], extra);

  const { workflow: hello } = await api('sched/workflow/upsert', { workflow: shell('hello', 'echo hello from $0') });
  assert.equal((await api('sched/list')).workflows.length, 1);
  const run = await api('sched/run', { id: hello.id });
  const done = await until(async () => (await api('sched/runs', { id: hello.id })).runs[0]?.status === 'done' && api('sched/run-log', { id: hello.id, runId: run.id }));
  assert.equal(done.run.trigger, 'button');
  assert.match(done.output, /hello from/);
  assert.match((await api('sched/run-log', { id: hello.id, runId: run.id, node: 'x' })).output, /hello from/, 'one node\'s own output');
  // An agent waits for the end in one request and reads a digest, not the whole output.
  const { workflow: build } = await api('sched/workflow/upsert', { workflow: shell('build', 'for i in $(seq 1 200); do echo "compiling $i"; done; echo "src/a.ts(3,1): error TS2304: Cannot find name x"; for i in $(seq 201 400); do echo "compiling $i"; done; echo done; exit 2') });
  const waited = await api('sched/run', { id: build.id, wait: 20, lines: 2, context: 0 });
  assert.equal(waited.ended, true);
  assert.equal(waited.run.status, 'failed');
  assert.match(waited.run.error, /종료 코드 2/);
  assert.equal(waited.output.problems, 2, 'the compiler error and the node failure line');
  assert.match(waited.output.text, /error TS2304: Cannot find name x\n[^]*── 마지막 2줄 ──\n\d+: done\n\d+:   실패: 종료 코드 2/);
  assert.equal((await api('sched/run-log', { id: build.id, runId: waited.run.id, view: 'grep', grep: 'compiling 39[89]' })).output.matches, 2);
  // A wait that is over first says so; waiting again gets the end.
  const { workflow: slow } = await api('sched/workflow/upsert', { workflow: shell('slow', 'echo working; sleep 1.5; echo finished') });
  const early = await api('sched/run', { id: slow.id, wait: 0 });
  assert.deepEqual([early.ended, early.run.status], [false, 'running']);
  const late = await api('sched/wait', { id: slow.id, runId: early.run.id, wait: 20, view: 'tail', lines: 1 });
  assert.deepEqual([late.ended, late.run.status], [true, 'done']); assert.match(late.output.text, /finished$/);
  // An ask node waits on the home page until the person answers; an agent may not answer it.
  const { workflow: asking } = await api('sched/workflow/upsert', { workflow: flow('asking', [{ id: 'q', type: 'ask', name: 'q', text: '계속할까요?', options: [{ id: 'yes', label: '예' }] }, { id: 'k', type: 'set', assign: [{ var: 'got', value: '${nodes.q.answer}' }] }]) });
  const asked = await api('sched/run', { id: asking.id });
  const waiting = await until(async () => (await api('sched/home')).waiting[0]);
  assert.deepEqual([waiting.workflowId, waiting.runId, waiting.text], [asking.id, asked.id, '계속할까요?']);
  await api('sched/ask/answer', { id: asking.id, runId: asked.id, node: 'q', option: 'yes' });
  const answered = await api('sched/wait', { id: asking.id, runId: asked.id, wait: 20 });
  assert.equal(answered.run.status, 'done');
  assert.equal((await api('sched/run-log', { id: asking.id, runId: asked.id })).run.vars.got, '예');
  assert.deepEqual((await api('sched/home')).waiting, []);
  // A failed run stays on the home page until the person has seen it.
  assert.deepEqual((await api('sched/home')).failures.map(item => item.workflowId), [build.id]);
  assert.equal((await api('sched/home')).failures[0].recovered, undefined);
  await api('sched/run/seen', { id: build.id, runId: waited.run.id });
  assert.deepEqual((await api('sched/home')).failures, []);
  // A failure the same workflow's later good run has mended is marked `recovered`, so the home can say it may be fixed already.
  const { workflow: mend } = await api('sched/workflow/upsert', { workflow: shell('mend', 'exit 3') });
  const broke = await api('sched/run', { id: mend.id });
  assert.equal((await api('sched/wait', { id: mend.id, runId: broke.id, wait: 20 })).run.status, 'failed');
  assert.equal((await api('sched/home')).failures[0].recovered, undefined);
  await api('sched/workflow/upsert', { workflow: { ...shell('mend', 'exit 0'), id: mend.id } });
  const fixed = await api('sched/run', { id: mend.id });
  assert.equal((await api('sched/wait', { id: mend.id, runId: fixed.id, wait: 20 })).run.status, 'done');
  assert.equal((await api('sched/home')).failures[0].recovered, true);
  await api('sched/workflow/delete', { id: mend.id });
  // An issue a run works on says so in its brief (a list, the home) until the run ends, so a row can show that the AI is at it.
  const { db: liveDb } = await api('sched/db/create', { db: { name: 'live', template: 'mine' } });
  const { issue: busyIssue } = await api('sched/issue/save', { db: liveDb.id, issue: { title: 'W', status: 'todo' } });
  const { workflow: slowWork } = await api('sched/workflow/upsert', { workflow: shell('slowwork', 'sleep 1') });
  const working = await api('sched/run', { id: slowWork.id, issue: { db: liveDb.id, id: busyIssue.id } });
  assert.deepEqual((await api('sched/issue/find', { db: liveDb.id })).issues[0].working.map(item => item.runId), [working.id]);
  assert.equal((await api('sched/home')).mine.find(item => item.id === busyIssue.id).working[0].workflowId, slowWork.id);
  await api('sched/wait', { id: slowWork.id, runId: working.id, wait: 20 });
  assert.equal((await api('sched/issue/find', { db: liveDb.id })).issues[0].working, undefined);
  await api('sched/workflow/delete', { id: slowWork.id });
  await api('sched/db/delete', { id: liveDb.id });
  for (const made of [build, slow, asking]) await api('sched/workflow/delete', { id: made.id });
  // A workflow keeps `state.<name>` between runs; the server shows what it keeps and forgets it on request.
  const { workflow: keeper } = await api('sched/workflow/upsert', { workflow: flow('keeper', [{ id: 'k', type: 'set', assign: [{ var: 'state.told', op: 'append', value: 'T-1,T-2' }, { var: 'state.runs', op: 'add', value: '1' }] }]) });
  for (let i = 0; i < 2; i++) assert.equal((await api('sched/run', { id: keeper.id, wait: 20 })).run.status, 'done');
  assert.deepEqual((await api('sched/state', { id: keeper.id })).state, { told: 'T-1,T-2', runs: '2' });
  assert.equal((await api('sched/state/clear', { id: keeper.id, key: 'runs' })).cleared, 1);
  assert.equal((await api('sched/state/clear', { id: keeper.id })).cleared, 1);
  assert.deepEqual((await api('sched/state', { id: keeper.id })).state, {});
  assert.equal((await call('sched/state', { id: 'no-such-flow' })).status, 404);
  // A patch changes one node and adds one by id, takes a field away with null, keeps the rest, and is checked whole.
  const patched = (await api('sched/workflow/patch', { id: keeper.id, set: { description: '유지', notes: null, nodes: [{ id: 'k', label: '기록' }, { id: 'e', type: 'finish', status: 'success' }], edges: [{ id: 'k-e', from: 'k', to: 'e' }] } })).workflow;
  assert.equal(patched.description, '유지'); assert.equal(patched.name, 'keeper');
  assert.equal(patched.nodes.find(item => item.id === 'k').label, '기록');
  assert.equal(patched.nodes.find(item => item.id === 'k').assign.length, 2, 'what the patch did not name stays');
  assert.deepEqual(patched.nodes.map(item => item.id), ['s', 'k', 'e']);
  assert.equal(patched.edges.length, 2);
  assert.equal((await call('sched/workflow/patch', { id: keeper.id, set: { nodes: [{ id: 's', remove: true }] } })).status, 400, 'a patch that breaks the whole is refused');
  assert.equal((await call('sched/workflow/patch', { id: 'no-such-flow', set: { name: 'x' } })).status, 404);
  await api('sched/workflow/delete', { id: keeper.id });
  // A second run while one runs answers a person with 409.
  await api('sched/workflow/upsert', { workflow: { ...hello, nodes: hello.nodes.map(node => node.type === 'shell' ? { ...node, script: 'sleep 3' } : node) } });
  await api('sched/run', { id: hello.id });
  assert.equal((await call('sched/run', { id: hello.id })).status, 409);
  await api('sched/stop', { id: hello.id });

  // A shell node may leave its process running: listed, and turned off from the workflow.
  const { workflow: server } = await api('sched/workflow/upsert', { workflow: flow('svc', [{ id: 'x', type: 'shell', name: 'x', label: '서버', script: 'echo up; sleep 30', keep: true }]) });
  assert.equal((await api('sched/run', { id: server.id, wait: 20 })).run.status, 'done');
  const [proc] = await until(async () => (await api('sched/procs', { id: server.id })).procs);
  assert.equal(proc.name, '서버');
  assert.match((await api('sched/proc-log', { id: server.id, procId: proc.id })).output, /up/);
  await api('sched/proc/stop', { id: server.id, procId: proc.id });
  await until(async () => (await api('sched/procs', { id: server.id })).procs.length === 0);

  // Schedules: the cron preview, a saved schedule with its next time, gone with its workflow.
  const preview = await api('sched/cron/preview', { cron: '0 9 * * 1-5', zone: 'Asia/Seoul', after: Date.parse('2026-12-05T00:00:00Z') });
  assert.equal(preview.text, '평일 9시 0분'); assert.equal(new Date(preview.next[0]).toISOString(), '2026-12-07T00:00:00.000Z');
  assert.match((await api('sched/cron/preview', { cron: '0 25 * * *' })).error, /0~23/);
  const { schedule, status: scheduled } = await api('sched/schedule/upsert', { schedule: { workflowId: hello.id, cron: '@daily' } });
  assert.ok(scheduled.next > Date.now());
  assert.deepEqual((await api('sched/list')).schedules.map(item => item.id), [schedule.id]);
  assert.equal((await call('sched/schedule/upsert', { schedule: { workflowId: hello.id, cron: 'nope' } })).status, 400);

  await api('sched/workflow/delete', { id: hello.id });
  assert.deepEqual((await api('sched/schedules')).schedules, []);
  assert.deepEqual((await api('sched/list')).workflows.map(item => item.id), [server.id]);
});
