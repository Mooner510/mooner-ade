import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { jobStatus, parseTasks } from '../apps/local-server/src/scheduler/jobs.js';

// Jobs (docs/SCHEDULER.md "Job"): the tasks a run reports become cards; one press starts the Command that takes a task, with that task alone.
const posix = process.platform !== 'win32';
const until = async (check, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } return null; };
const REPORT = ['조사 결과', '```json', JSON.stringify({ tasks: [
  { id: 'T-1', status: '신규', title: '팝업 배너 제작', action: '배너 zip 만들기', due: '2026-12-09', priority: 'high', jobType: 'popup-build', sources: ['https://mail.example/1', { title: 'Teams 대화', url: 'https://teams.example/2' }] },
  { id: 'T-2', title: '회신 초안', jobType: 'reply-draft', blockedBy: ['T-1'] },
  { id: 'T-3', status: '완료', title: '이미 끝난 일', jobType: 'popup-build' },
  { id: 'bad id!', title: 'x' }, { title: 'no id' }, { id: 'T-1', title: 'dup' }
] }), '```'].join('\n');

test('tasks are read from a report: a usable id, cleaned fields, sources, what blocks them', () => {
  const tasks = parseTasks(REPORT);
  assert.deepEqual(tasks.map(item => item.id), ['T-1', 'T-2', 'T-3']);
  assert.deepEqual(tasks[0].sources, [{ label: 'https://mail.example/1', url: 'https://mail.example/1' }, { label: 'Teams 대화', url: 'https://teams.example/2' }]);
  assert.deepEqual([tasks[1].blockedBy, tasks[1].jobType, tasks[0].priority], [['T-1'], 'reply-draft', 'high']);
  assert.deepEqual(parseTasks('no json'), []); assert.deepEqual(parseTasks('{"tasks": "x"}'), []);
  assert.equal(jobStatus({ status: '신규' }, []), 'new'); assert.equal(jobStatus({ status: '진행중' }, []), 'progress'); assert.equal(jobStatus({ status: '완료' }, []), 'done');
  assert.equal(jobStatus({ status: '신규' }, [{ status: 'failed' }]), 'failed'); assert.equal(jobStatus({}, [{ status: 'failed' }, { status: 'done' }]), 'done'); assert.equal(jobStatus({}, [{ status: 'running' }]), 'progress');
});

test('a run\'s tasks become Job cards; a press starts the Command named like the jobType with that task alone, once', { skip: !posix }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-jobs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reportFile = path.join(root, 'report.txt'); writeFileSync(reportFile, REPORT);
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  const shell = (name, script, extra = {}) => store.upsert({ kind: 'shell', name, shell: { source: 'inline', script, cwd: root }, once: { concurrent: true }, ...extra });
  const ended = async (command, started) => until(async () => { const item = await store.run(command.id, started.id); return item?.status !== 'running' && item; });
  const research = await shell('research', `cat '${reportFile}'`);
  const build = await shell('popup-build', 'echo "built $ADE_VAR_TASK_ID: $ADE_VAR_TASK_TITLE"; echo "$ADE_VAR_TASK"');
  // A report that is not finished (a failed run) leaves no cards.
  const bad = await shell('flaky', `cat '${reportFile}'; exit 1`);
  await ended(bad, await executor.start(bad.id));
  assert.deepEqual((await executor.jobs(bad.id)).jobs, []);

  const started = await executor.start(research.id); await ended(research, started);
  let { jobs } = await executor.jobs(research.id);
  assert.deepEqual(jobs.map(item => [item.id, item.status, item.current]), [['T-1', 'new', true], ['T-2', 'new', true], ['T-3', 'done', true]]);
  assert.equal(jobs[0].handler.name, 'popup-build'); assert.equal(jobs[1].handler, undefined); assert.deepEqual(jobs[1].blocked, ['T-1']);

  await assert.rejects(executor.startJob(research.id, 'T-2'), error => error.code === 'NO_HANDLER'); // no Command named reply-draft
  await shell('reply-draft', 'echo draft');
  await assert.rejects(executor.startJob(research.id, 'T-2'), error => error.code === 'JOB_BLOCKED'); // waits for T-1
  await assert.rejects(executor.startJob(research.id, 'nope'), error => error.code === 'NOT_FOUND');

  const attempts = await Promise.allSettled([executor.startJob(research.id, 'T-1'), executor.startJob(research.id, 'T-1')]);
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(item => item.status === 'rejected').reason.code, 'JOB_STARTED');
  const { run } = attempts.find(item => item.status === 'fulfilled').value;
  const done = await ended(build, run);
  assert.equal(done.status, 'done'); assert.deepEqual(done.job, { commandId: research.id, taskId: 'T-1' }); assert.equal(done.note, 'Job T-1');
  const output = await store.readOutput(build.id, run.id);
  assert.match(output, /built T-1: 팝업 배너 제작/); assert.match(output, /"jobType":"popup-build"/); assert.doesNotMatch(output, /T-2/); // that task alone
  jobs = (await executor.jobs(research.id)).jobs;
  assert.equal(jobs[0].status, 'done'); assert.equal(jobs[0].runs.length, 1); assert.deepEqual(jobs[1].blocked, []); // T-2 is free now
  await assert.rejects(executor.startJob(research.id, 'T-1'), error => error.code === 'JOB_STARTED'); // never twice
  assert.equal((await ended(build, (await executor.startJob(research.id, 'T-1', { force: true })).run)).status, 'done');

  // The next report keeps the cards, marks which ones it lists, and a new one joins.
  writeFileSync(reportFile, REPORT.replace('"T-3"', '"T-9"'));
  await ended(research, await executor.start(research.id));
  jobs = (await executor.jobs(research.id)).jobs;
  assert.deepEqual(jobs.map(item => [item.id, item.current]).sort(), [['T-1', true], ['T-2', true], ['T-3', false], ['T-9', true]]);
  assert.equal(jobs.find(item => item.id === 'T-1').runs.length, 2);

  // A workflow shows the cards of the Commands its steps run.
  const flow = await store.upsert({ kind: 'workflow', name: 'flow', once: { concurrent: true }, workflow: { nodes: [{ id: 's', type: 'start' }, { id: 'r', type: 'command', name: 'research', commandId: research.id }], edges: [{ from: 's', to: 'r' }] } });
  assert.equal((await executor.jobs(flow.id)).jobs.length, 4);
  await store.remove(flow.id);
  await store.remove(research.id);
  assert.deepEqual((await store.jobsOf(research.id)).items, {}); // a deleted Command takes its cards with it
});

test('a Job never chooses a handler from an unrelated project', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-job-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => root, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host });
  t.after(() => executor.shutdown());
  const source = await store.upsert({ kind: 'shell', name: 'source', scope: { type: 'project', root: path.join(root, 'a') }, shell: { source: 'inline', script: 'true' } });
  await store.upsert({ kind: 'shell', name: 'build', scope: { type: 'project', root: path.join(root, 'b') }, shell: { source: 'inline', script: 'true' } });
  await store.jobsRecord(source.id, 'run-00001', [{ id: 'one', title: 'One', jobType: 'build', blockedBy: [] }], Date.now());
  assert.equal((await executor.jobs(source.id)).jobs[0].handler, undefined);
  await assert.rejects(executor.startJob(source.id, 'one'), error => error.code === 'NO_HANDLER');
});

test('Job ids matching object prototype names survive saving and reload', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-job-id-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root });
  const command = await store.upsert({ kind: 'shell', name: 'report', shell: { source: 'inline', script: 'true' } });
  await store.jobsRecord(command.id, 'run-00001', [{ id: '__proto__', title: 'A' }, { id: 'constructor', title: 'B' }], Date.now());
  const reloaded = createSchedulerStore({ root });
  const items = (await reloaded.jobsOf(command.id)).items;
  assert.deepEqual(Object.keys(items).sort(), ['__proto__', 'constructor']);
  assert.equal(items.__proto__.task.title, 'A');
});

test('workflow Jobs with the same task id start the selected source only', { skip: !posix }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-job-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host });
  t.after(() => executor.shutdown());
  const shell = name => store.upsert({ kind: 'shell', name, shell: { source: 'inline', script: 'echo ok' } });
  const a = await shell('source-a'), b = await shell('source-b'), handler = await shell('handler');
  await store.jobsRecord(a.id, 'run-00001', [{ id: 'same', title: 'first', jobType: 'handler' }], Date.now());
  await store.jobsRecord(b.id, 'run-00002', [{ id: 'same', title: 'second', jobType: 'handler' }], Date.now());
  const flow = await store.upsert({ kind: 'workflow', name: 'flow', workflow: {
    nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'command', name: 'a', commandId: a.id }, { id: 'b', type: 'command', name: 'b', commandId: b.id }],
    edges: [{ from: 's', to: 'a' }, { from: 'a', handle: 'ok', to: 'b' }]
  } });
  await assert.rejects(executor.startJob(flow.id, 'same'), error => error.code === 'JOB_AMBIGUOUS');
  const started = await executor.startJob(flow.id, 'same', { sourceId: b.id });
  assert.equal(started.run.commandId, handler.id);
  assert.equal(started.run.job.commandId, b.id);
});

test('a Job is handed to a sub-command of its source first, and never to one the source may not run', { skip: !posix }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-job-children-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host });
  t.after(() => executor.shutdown());
  const shell = (name, extra = {}) => store.upsert({ kind: 'shell', name, shell: { source: 'inline', script: 'echo ok' }, ...extra });
  const source = await shell('source'), other = await shell('other');
  const inner = await shell('build', { parentId: source.id }), hidden = await shell('only-there', { parentId: other.id });
  await store.jobsRecord(source.id, 'run-00001', [{ id: 'a', title: 'A', jobType: 'build' }, { id: 'b', title: 'B', jobType: 'only-there' }], Date.now());
  let jobs = (await executor.jobs(source.id)).jobs;
  assert.equal(jobs.find(item => item.id === 'a').handler.id, inner.id); // a sub-command of the source
  assert.equal(jobs.find(item => item.id === 'b').handler, undefined); // inside another Command: not callable from here
  await assert.rejects(executor.startJob(source.id, 'b'), error => error.code === 'NO_HANDLER');
  const top = await shell('build'); // a top-level one with the same name does not win over the source's own sub-command
  jobs = (await executor.jobs(source.id)).jobs;
  assert.equal(jobs.find(item => item.id === 'a').handler.id, inner.id);
  assert.notEqual(top.id, inner.id); assert.ok(hidden.id);
  const started = await executor.startJob(source.id, 'a');
  assert.equal(started.run.commandId, inner.id);
});

test('a Job reported by a workflow step is handed to a sub-command of that workflow, only on the workflow screen', { skip: !posix }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-job-flow-child-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host });
  t.after(() => executor.shutdown());
  const shell = (name, extra = {}) => store.upsert({ kind: 'shell', name, shell: { source: 'inline', script: 'echo ok' }, ...extra });
  const step = await shell('research'), handler = await shell('other');
  const flow = await store.upsert({ kind: 'workflow', name: 'flow', workflow: { nodes: [{ id: 's', type: 'start' }, { id: 'r', type: 'command', name: 'research', commandId: step.id }], edges: [{ from: 's', to: 'r' }] } });
  await store.jobsRecord(step.id, 'run-00001', [{ id: 'a', title: 'A', jobType: 'other' }], Date.now());
  await store.upsert({ id: handler.id, kind: 'shell', name: 'other', shell: { source: 'inline', script: 'echo ok' }, parentId: flow.id }); // moved under the workflow
  assert.equal((await executor.jobs(flow.id)).jobs.find(item => item.id === 'a').handler?.id, handler.id);
  assert.equal((await executor.jobs(step.id)).jobs.find(item => item.id === 'a').handler, undefined); // the step itself may not run it
  const started = await executor.startJob(flow.id, 'a');
  assert.equal(started.run.commandId, handler.id);
});

test('a handler with job.auto takes the new tasks of a report by itself, two at a time, once each, only those first seen after it was turned on', { skip: !posix }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-auto-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reportFile = path.join(root, 'report.txt');
  const report = tasks => ['조사 결과', '```json', JSON.stringify({ tasks }), '```'].join('\n');
  writeFileSync(reportFile, report([
    { id: 'A-1', status: '신규', title: 'one', jobType: 'popup-build' }, { id: 'A-2', status: '신규', title: 'two', jobType: 'popup-build' },
    { id: 'A-3', status: '신규', title: 'three', jobType: 'popup-build' }, { id: 'A-4', status: '완료', title: 'done', jobType: 'popup-build' },
    { id: 'A-5', status: '진행중', title: 'doing', jobType: 'popup-build' }, { id: 'A-6', status: '신규', title: 'after', jobType: 'popup-build', blockedBy: ['A-9'] },
    { id: 'B-1', status: '신규', title: 'reply', jobType: 'reply-draft' }
  ]));
  let clock = 1_000_000;
  const store = createSchedulerStore({ root: path.join(root, 'data'), now: () => (clock += 10) });
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20, now: () => (clock += 10) });
  t.after(() => executor.shutdown());
  const shell = (name, script, extra = {}) => store.upsert({ kind: 'shell', name, shell: { source: 'inline', script, cwd: root }, once: { concurrent: true }, ...extra });
  const research = await shell('research', `cat '${reportFile}'`);
  const build = await shell('popup-build', 'sleep 0.3; echo "built $ADE_VAR_TASK_ID"', { job: { auto: true } });
  const reply = await shell('reply-draft', 'echo draft');
  assert.ok(build.job.auto && build.job.autoSince > 0); assert.equal(reply.job, undefined);
  // Saving it again keeps when it was turned on.
  assert.equal((await store.upsert({ ...build })).job.autoSince, build.job.autoSince);

  await until(async () => (await store.run(research.id, (await executor.start(research.id)).id))?.status === 'done');
  const runsOf = async () => (await store.runs(build.id, { limit: 50 }));
  const all = await until(async () => { const runs = await runsOf(); return runs.length === 3 && runs.every(run => run.status !== 'running') && runs; });
  assert.ok(all, 'the three new tasks ran');
  assert.deepEqual(all.map(run => run.job.taskId).sort(), ['A-1', 'A-2', 'A-3']); // not the done one, the one in progress, the blocked one, nor another handler's
  assert.ok(all.every(run => run.trigger === 'job' && run.status === 'done'));
  // Never more than two at once.
  const spans = all.map(run => [run.startedAt, run.endedAt]);
  for (const [start] of spans) assert.ok(spans.filter(([a, b]) => a <= start && start < b).length <= 2);

  // The next report starts nothing again; turning auto on later does not take tasks seen before it.
  await until(async () => (await store.run(research.id, (await executor.start(research.id)).id))?.status === 'done');
  await store.upsert({ ...reply, job: { auto: true } });
  await until(async () => (await store.run(research.id, (await executor.start(research.id)).id))?.status === 'done');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await runsOf()).length, 3);
  assert.deepEqual(await store.runs(reply.id, { limit: 5 }), []);
});

test('a task a workflow step reports starts by itself in the workflow\'s own sub-command that takes it', { skip: !posix }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-auto-flow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reportFile = path.join(root, 'report.txt');
  writeFileSync(reportFile, ['```json', JSON.stringify({ tasks: [{ id: 'W-1', status: '신규', title: 'w', jobType: 'reply-draft' }] }), '```'].join('\n'));
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  const step = await store.upsert({ kind: 'shell', name: 'research', shell: { source: 'inline', script: `cat '${reportFile}'`, cwd: root } });
  const flow = await store.upsert({ kind: 'workflow', name: 'flow', workflow: { nodes: [{ id: 's', type: 'start' }, { id: 'r', type: 'command', name: 'research', commandId: step.id }], edges: [{ from: 's', to: 'r' }] } });
  const handler = await store.upsert({ kind: 'shell', name: 'reply-draft', shell: { source: 'inline', script: 'echo "draft $ADE_VAR_TASK_ID"', cwd: root }, job: { auto: true }, parentId: flow.id });
  await new Promise(resolve => setTimeout(resolve, 5)); // the task is first seen after auto was turned on
  await executor.start(flow.id);
  const runs = await until(async () => { const list = await store.runs(handler.id, { limit: 5 }); return list.length && list.every(run => run.status !== 'running') && list; });
  assert.ok(runs, 'the handler ran');
  assert.deepEqual(runs.map(run => [run.job.taskId, run.status]), [['W-1', 'done']]);
});

test('a Command\'s Job rules: its own words for done and in progress, and the handler of a jobType or of any task named by id', { skip: !posix }, async t => {
  assert.equal(jobStatus({ status: '배포됨' }, [], { done: ['배포됨'], doing: [] }), 'done');
  assert.equal(jobStatus({ status: '검토 대기' }, [], { done: [], doing: ['검토'] }), 'progress');
  assert.equal(jobStatus({ status: '배포됨' }, []), 'new');
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-jobrules-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reportFile = path.join(root, 'report.txt');
  writeFileSync(reportFile, ['```json', JSON.stringify({ tasks: [{ id: 'A', status: '배포됨', title: 'a', jobType: 'reply-draft' }, { id: 'B', title: 'b', jobType: 'odd-type' }, { id: 'C', title: 'c' }] }), '```'].join('\n'));
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  const shell = (name, script, extra = {}) => store.upsert({ kind: 'shell', name, shell: { source: 'inline', script, cwd: root }, once: { concurrent: true }, ...extra });
  const replier = await shell('회신 담당', 'echo r'), anyone = await shell('나머지 담당', 'echo n'), named = await shell('reply-draft', 'echo d');
  await assert.rejects(store.upsert({ kind: 'shell', name: 'bad', shell: { source: 'inline', script: 'true' }, jobs: { handlers: { 'a b': replier.id } } }), /Job 종류/);
  const research = await shell('research', `cat '${reportFile}'`, { jobs: { done: ['배포됨'], handlers: { 'reply-draft': replier.id, '*': anyone.id } } });
  assert.deepEqual(research.jobs, { done: ['배포됨'], doing: [], handlers: { 'reply-draft': replier.id, '*': anyone.id } });
  const started = await executor.start(research.id);
  await until(async () => (await store.run(research.id, started.id))?.status === 'done');
  const { jobs } = await executor.jobs(research.id), card = id => jobs.find(item => item.id === id);
  assert.equal(card('A').status, 'done', 'its own word for done');
  assert.equal(card('A').handler.id, replier.id, 'the rule wins over the Command named like the jobType');
  assert.equal(card('B').handler.id, anyone.id); assert.equal(card('C').handler.id, anyone.id, 'a task without a jobType goes to *');
  assert.ok(named);
});

test('a source given as { type, from, at, ref } keeps a label, and other list names are read too', () => {
  const [task] = parseTasks(JSON.stringify({ tasks: [{ id: 'T-1', sources: [{ type: 'teams', from: '문성화', at: '12-09 13:33', ref: '잘 되어집니다', attachments: null }, { ref: '메일 회신' }, { attachments: null }], blockedBy: null, blocked: 'T-0' }] }));
  assert.deepEqual(task.sources, [{ label: 'teams 문성화 12-09 13:33: 잘 되어집니다' }, { label: '메일 회신' }]);
  assert.deepEqual(task.blockedBy, ['T-0']);
  assert.deepEqual(parseTasks(JSON.stringify({ tasks: [{ id: 'T-2', links: 'https://a.example/x', depends_on: ['T-1'] }] }))[0], { id: 'T-2', status: '', title: '', action: '', due: '', priority: '', sources: [{ label: 'https://a.example/x', url: 'https://a.example/x' }], blockedBy: ['T-1'] });
  assert.equal(jobStatus({ status: 'in_progress' }, [], null, 'done'), 'done');
  assert.equal(jobStatus({}, [{ status: 'running' }], null, 'done'), 'progress');
});

test('Job cards can be marked done or hidden, deleted one by one, and the ones the latest report dropped cleared at once', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-job-tidy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => root, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host });
  t.after(() => executor.shutdown());
  const source = await store.upsert({ kind: 'shell', name: 'source', shell: { source: 'inline', script: 'true' } });
  await store.upsert({ kind: 'shell', name: 'build', shell: { source: 'inline', script: 'true' } });
  await store.jobsRecord(source.id, 'run-00001', ['A', 'B', 'C', 'D'].map(id => ({ id, title: id, status: 'in_progress', jobType: 'build' })), 1);
  await store.jobsRecord(source.id, 'run-00002', ['C', 'D', 'E'].map(id => ({ id, title: id, status: 'open', jobType: 'build' })), 2);
  const cards = async options => (await executor.jobs(source.id, options)).jobs.map(card => [card.id, card.status, card.current, card.mark ?? '']).sort();

  await executor.markJob(source.id, 'C', { mark: 'done' });
  await executor.markJob(source.id, 'D', { mark: 'hidden' });
  // A later report keeps the marks; a hidden card stays out of the list and does not start.
  await store.jobsRecord(source.id, 'run-00003', ['C', 'D', 'E'].map(id => ({ id, title: id, status: 'open', jobType: 'build' })), 3);
  assert.deepEqual(await cards(), [['A', 'progress', false, ''], ['B', 'progress', false, ''], ['C', 'done', true, 'done'], ['E', 'new', true, '']]);
  assert.equal((await executor.jobs(source.id)).hiddenCount, 1);
  assert.deepEqual((await cards({ hidden: true })).map(card => card[0]), ['A', 'B', 'C', 'D', 'E']);
  await assert.rejects(executor.startJob(source.id, 'D'), error => error.code === 'JOB_HIDDEN');
  await assert.rejects(executor.markJob(source.id, 'E', { mark: 'later' }), error => error.code === 'INVALID_INPUT');
  await assert.rejects(executor.markJob(source.id, 'nope', { mark: 'done' }), error => error.code === 'NOT_FOUND');

  // Old cards go at once; the ones the latest report lists stay.
  assert.deepEqual((await executor.removeJobs(source.id, { stale: true })).removed.sort(), ['A', 'B']);
  assert.deepEqual((await cards({ hidden: true })).map(card => card[0]), ['C', 'D', 'E']);
  assert.deepEqual(await executor.removeJobs(source.id, { taskIds: ['E'] }), { removed: ['E'], kept: [] });
  await assert.rejects(executor.removeJobs(source.id, {}), error => error.code === 'INVALID_INPUT');
  await executor.markJob(source.id, 'D', { mark: '' });
  assert.deepEqual(await cards(), [['C', 'done', true, 'done'], ['D', 'new', true, '']]);
});
