import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { cleanWorkflow, substitute, stepEnv } from '../apps/local-server/src/scheduler/workflow.js';
import { cleanCondition, evaluate, jsonAt } from '../apps/local-server/src/scheduler/conditions.js';

// Workflows (docs/SCHEDULER.md "워크플로"): a real store, the real executor and real shell steps; the host only records notices.
const posix = process.platform !== 'win32';
const until = async (check, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 25)); } throw new Error('timed out'); };
function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-flow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root }), notices = [];
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: notice => notices.push(notice) };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  const shell = (name, script, extra = {}) => store.upsert({ kind: 'shell', name, shell: { source: 'inline', script, cwd: root }, once: { concurrent: true }, ...extra });
  const flow = (name, workflow) => store.upsert({ kind: 'workflow', name, workflow, once: { concurrent: true } });
  const run = async (command, ms) => { const started = await executor.start(command.id); return until(async () => { const now = await store.run(command.id, started.id); return now?.status !== 'running' && now; }, ms); };
  return { root, store, executor, notices, shell, flow, run };
}
const node = (id, type, extra = {}) => ({ id, type, ...extra });
const edge = (from, to, handle, extra = {}) => ({ from, to, ...(handle && { handle }), ...extra });
const step = (id, name, commandId, extra = {}) => node(id, 'command', { name, commandId, ...extra });

test('a workflow is checked: one start, loops that say how often, handles that exist, conditions that read real steps', () => {
  const ok = 'abcdefgh-0001';
  assert.throws(() => cleanWorkflow({ nodes: [] }), /시작 노드/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('t', 'start')] }), /시작 노드/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), step('a', '1bad', ok)] }), /단계 이름/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), step('a', 'x', ok), step('b', 'x', ok)] }), /두 번/);
  const loop = { nodes: [node('s', 'start'), step('a', 'a', ok), step('b', 'b', ok)], edges: [edge('s', 'a'), edge('a', 'b', 'ok'), edge('b', 'a', 'ok')] };
  assert.throws(() => cleanWorkflow(loop), /최대 반복 횟수/);
  assert.equal(cleanWorkflow({ ...loop, edges: [edge('s', 'a'), edge('a', 'b', 'ok'), edge('b', 'a', 'ok', { max: 3 })] }).edges[2].max, 3);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), step('a', 'a', ok)], edges: [edge('a', 's', 'ok')] }), /들어가는 연결/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('e', 'end')], edges: [edge('e', 's')] }), /낼 수 없습니다|들어가는/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('w', 'wait', { mode: 'condition', condition: { items: [{ subject: 'step.status', step: 'ghost', op: 'eq', value: 'done' }] } })] }), /없는 단계 "ghost"/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('w', 'wait', { mode: 'until', at: '25:00' })] }), /HH:MM/);
  const branch = cleanWorkflow({ nodes: [node('s', 'start'), node('b', 'branch', { branches: [{ label: '예' }, { label: '아니오' }] })] }).nodes[1];
  assert.deepEqual(branch.branches.map(item => item.id), ['b1', 'b2']);
});

test('conditions: AND and OR groups, JSON paths, a port, a file, the time of day', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const port = server.address().port, file = path.join(tmpdir(), `ade-cond-${process.pid}`);
  writeFileSync(file, 'x'); t.after(() => rmSync(file, { force: true }));
  const context = { steps: { build: { status: 'done', exit: 0, output: '{"data":{"items":[{"id":7}]}}', answer: '배포 완료' } }, vars: { count: '3' }, now: () => Date.parse('2026-12-07T01:30:00Z'), zone: 'Asia/Seoul', isRunning: id => id === 'abcdefgh-0002' };
  const is = async (items, mode = 'and') => evaluate(cleanCondition({ mode, items }), context);
  assert.equal(await is([{ subject: 'step.status', step: 'build', op: 'eq', value: 'done' }, { subject: 'step.exit', step: 'build', op: 'eq', value: '0' }]), true);
  assert.equal(await is([{ subject: 'step.json', step: 'build', path: 'data.items[0].id', op: 'gte', value: '7' }]), true);
  assert.equal(jsonAt('not json', 'a'), undefined);
  assert.equal(await is([{ subject: 'step.answer', step: 'build', op: 'regex', value: '^배포' }, { subject: 'var', var: 'count', op: 'gt', value: '10' }], 'or'), true);
  assert.equal(await is([{ subject: 'var', var: 'count', op: 'gt', value: '10' }, { subject: 'var', var: 'count', op: 'in', value: '1, 2' }], 'or'), false);
  assert.equal(await is([{ subject: 'port.open', port, op: 'true' }, { subject: 'file.exists', file, op: 'true' }, { subject: 'service.on', commandId: 'abcdefgh-0002', op: 'true' }]), true);
  assert.equal(await is([{ subject: 'file.exists', file: `${file}-none`, op: 'true' }]), false);
  // 01:30Z is 10:30 in Seoul, a Monday.
  assert.equal(await is([{ subject: 'time', op: 'gte', value: '09:00' }, { subject: 'time', op: 'lt', value: '18:00' }, { subject: 'weekday', op: 'in', value: '1,2,3,4,5' }]), true);
  assert.equal(await is([{ mode: 'or', items: [{ subject: 'var', var: 'count', op: 'eq', value: '4' }, { subject: 'var', var: 'count', op: 'eq', value: '3.0' }] }]), true, 'a nested group, numbers compared as numbers');
  assert.throws(() => cleanCondition({ items: [{ subject: 'var', var: 'x', op: 'regex', value: '(' }] }), /정규식/);
  // A pattern that could run away is refused when saved (a repeat in a repeat, too long) and never matches if it got in anyway; only a value's own keys are read from JSON.
  for (const value of ['(a+)+$', '(.*)*x', 'a'.repeat(201)]) assert.throws(() => cleanCondition({ items: [{ subject: 'var', var: 'x', op: 'regex', value }] }), /정규식/);
  assert.equal(await evaluate({ mode: 'and', items: [{ subject: 'var', var: 'x', op: 'regex', value: '(a+)+$' }] }, { ...context, vars: { x: `${'a'.repeat(40)}!` } }), false);
  assert.equal(jsonAt('{"a":{"b":1}}', 'a.b'), 1);
  assert.equal(jsonAt('{"a":{"b":1}}', 'a.__proto__'), undefined);
  assert.equal(jsonAt('{"a":{"b":1}}', 'constructor.name'), undefined);
  assert.throws(() => cleanCondition({ items: [{ subject: 'time', op: 'contains', value: '09:00' }] }), /시각/);
});

test('values pass on: env for a shell step, ${...} in text', () => {
  const context = { steps: { build: { status: 'done', exit: 0, output: 'v1.2' } }, vars: { who: '팀' } };
  assert.deepEqual(stepEnv(context), { ADE_STEP_BUILD_OUTPUT: 'v1.2', ADE_STEP_BUILD_EXIT: '0', ADE_STEP_BUILD_STATUS: 'done', ADE_VAR_WHO: '팀' });
  assert.equal(substitute('${steps.build.output} 배포, ${vars.who}, ${vars.none}, ${steps.nope.output}', context), 'v1.2 배포, 팀, ${vars.none}, ${steps.nope.output}');
});

test('filters an AI would reach for: default, join, replace, case, urlencode, quote, and times from ${now}', () => {
  const at = Date.parse('2026-12-11T00:30:00Z');
  const context = { steps: { list: { output: 'a\nb\nc' } }, vars: { empty: '', path: 'feat/x', who: "it's" }, now: () => at, zone: 'Asia/Seoul' };
  const is = (text, want) => assert.equal(substitute(text, context), want, text);
  is('${vars.branch|default:master} ${vars.empty|default:없음} ${vars.path|default:x}', 'master 없음 feat/x');
  is('${steps.list.output|join} / ${steps.list.output|join:+} / ${steps.list.output|join:\\n}', 'a, b, c / a+b+c / a\nb\nc');
  is('${vars.path|replace:/=>-|upper} ${vars.path|replace:feat/=>|lower}', 'FEAT-X x');
  is('q=${vars.path|urlencode} ${vars.who|quote}', "q=feat%2Fx 'it'\\''s'");
  is('${now|date:YYYY-MM-DD HH:mm} ${now|add:-1d|date:YYYYMMDD} ${now|add:2h|date:HH}', '2026-12-11 09:30 20261210 11');
  is('${now|date:iso}', '2026-12-11T00:30:00.000Z');
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('n', 'notify', { text: '${vars.x|replace:abc}' })], edges: [edge('s', 'n')] }), /replace:찾을=>바꿀/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('n', 'notify', { text: '${now|add:3y}' })], edges: [edge('s', 'n')] }), /필터/);
});

test('steps in order pass their output, a branch picks by it, variables count, and a notice says them', { skip: !posix }, async t => {
  const { shell, flow, run, store, notices } = setup(t);
  const make = await shell('make', 'printf "build-42"');
  const use = await shell('use', 'echo "got $ADE_STEP_MAKE_OUTPUT as $ADE_VAR_TAG"');
  const command = await flow('order', {
    vars: [{ name: 'tag', value: 'beta' }],
    nodes: [node('s', 'start'), step('a', 'make', make.id), step('b', 'use', use.id), node('br', 'branch', { branches: [{ id: 'yes', label: '빌드', condition: { items: [{ subject: 'step.output', step: 'use', op: 'contains', value: 'build-42' }] } }] }),
      node('set', 'set', { assign: [{ var: 'tag', op: 'set', value: 'ok-${steps.make.output}' }, { var: 'n', op: 'add', value: '2' }] }), node('note', 'notify', { text: '${vars.tag} ${vars.n}' }), node('no', 'end', { status: 'failure' })],
    edges: [edge('s', 'a'), edge('a', 'b', 'ok'), edge('b', 'br', 'ok'), edge('br', 'set', 'yes'), edge('br', 'no', 'else'), edge('set', 'note')]
  });
  const done = await run(command);
  assert.equal(done.status, 'done', done.error);
  assert.match(await store.readOutput(use.id, (await store.runs(use.id))[0].id), /got build-42 as beta/);
  assert.deepEqual(notices.find(item => item.status === 'workflow')?.body, 'ok-build-42 2');
  assert.deepEqual([done.nodes.a.status, done.nodes.br.status, done.nodes.no], ['done', 'done', undefined]);
  assert.equal(done.vars.n, '2');
  const child = (await store.runs(make.id))[0];
  assert.deepEqual([child.trigger, child.parent?.commandId], ['workflow', command.id]);
});

test('parallel paths and joins: all waits for every path, any goes on with the first', { skip: !posix }, async t => {
  const { shell, flow, run, store } = setup(t);
  const fast = await shell('fast', 'echo fast'), slow = await shell('slow', 'sleep 0.4; echo slow'), after = await shell('after', 'echo "$ADE_STEP_F_STATUS $ADE_STEP_W_STATUS"');
  const shape = mode => ({
    nodes: [node('s', 'start'), node('p', 'parallel'), step('f', 'f', fast.id), step('w', 'w', slow.id), node('j', 'join', { mode }), step('z', 'z', after.id)],
    edges: [edge('s', 'p'), edge('p', 'f'), edge('p', 'w'), edge('f', 'j', 'ok'), edge('w', 'j', 'ok'), edge('j', 'z')]
  });
  const all = await run(await flow('all', shape('all')));
  assert.equal(all.status, 'done', all.error);
  assert.match(await store.readOutput(after.id, (await store.runs(after.id))[0].id), /^done done/);
  assert.equal(all.nodes.z.count, 1, 'the step after the join ran once');
  const any = await run(await flow('any', shape('any')));
  assert.equal(any.status, 'done');
  assert.match(await store.readOutput(after.id, (await store.runs(after.id))[0].id), /^done \n/, 'with any, the step after ran before the slow path ended');
  assert.equal(any.nodes.z.count, 1);
});

test('a retry, a loop bounded by its edge, a failure taken by the fail edge', { skip: !posix }, async t => {
  const { shell, flow, run, root, store } = setup(t);
  const counter = path.join(root, 'tries');
  const flaky = await shell('flaky', `n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; [ $n -ge 3 ]`);
  const retried = await run(await flow('retry', { nodes: [node('s', 'start'), step('a', 'flaky', flaky.id, { retry: { count: 3, delaySec: 0 } })], edges: [edge('s', 'a')] }));
  assert.equal(retried.status, 'done'); assert.equal(retried.nodes.a.attempts, 3);
  const noop = await shell('noop', 'true');
  const loop = await run(await flow('loop', {
    nodes: [node('s', 'start'), node('inc', 'set', { assign: [{ var: 'i', op: 'add', value: '1' }] }), step('a', 'noop', noop.id), node('br', 'branch', { branches: [{ id: 'more', condition: { items: [{ subject: 'var', var: 'i', op: 'lt', value: '10' }] } }] })],
    edges: [edge('s', 'inc'), edge('inc', 'a'), edge('a', 'br', 'ok'), edge('br', 'inc', 'more', { max: 4 })]
  }));
  assert.equal(loop.status, 'done'); assert.equal(loop.vars.i, '5', 'the back edge was taken 4 times'); assert.equal(loop.nodes.a.count, 5);
  const bad = await shell('bad', 'echo nope; exit 3'), rescue = await shell('rescue', 'echo "rescued after $ADE_STEP_BAD_EXIT"');
  const taken = await run(await flow('fail-edge', { nodes: [node('s', 'start'), step('a', 'bad', bad.id), step('r', 'rescue', rescue.id)], edges: [edge('s', 'a'), edge('a', 'r', 'fail')] }));
  assert.equal(taken.status, 'done'); assert.equal(taken.nodes.a.status, 'failed');
  assert.match(await store.readOutput(rescue.id, (await store.runs(rescue.id))[0].id), /rescued after 3/);
});

test('a service step fails when the service is down again right after it was turned on', { skip: !posix }, async t => {
  const { flow, run, store, executor, root } = setup(t);
  const dies = await store.upsert({ kind: 'service', name: 'dies', service: { source: 'inline', script: 'echo port taken; exit 1', cwd: root } });
  const failed = await run(await flow('dies', { nodes: [node('s', 'start'), step('a', 'dies', dies.id)], edges: [edge('s', 'a')] }));
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /켠 뒤 2초 안에 꺼졌습니다/);
  const stays = await store.upsert({ kind: 'service', name: 'stays', service: { source: 'inline', script: 'sleep 30', cwd: root } });
  const done = await run(await flow('stays', { nodes: [node('s', 'start'), step('a', 'stays', stays.id)], edges: [edge('s', 'a')] }));
  assert.equal(done.status, 'done'); assert.equal(executor.isRunning(stays.id), true);
  await executor.stop(stays.id);
});

test('a failure runs the failure path then the finally path; an end node can fail the run', { skip: !posix }, async t => {
  const { shell, flow, run, notices } = setup(t);
  const bad = await shell('bad', 'exit 1'), never = await shell('never', 'echo never');
  const failed = await run(await flow('failing', {
    nodes: [node('s', 'start'), step('a', 'bad', bad.id), step('n', 'never', never.id), node('f', 'failure'), node('fn', 'notify', { text: '실패 처리' }), node('fin', 'finally'), node('finn', 'notify', { text: '마무리' })],
    edges: [edge('s', 'a'), edge('a', 'n', 'ok'), edge('f', 'fn'), edge('fin', 'finn')]
  }));
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /"bad" 단계가 실패했습니다/);
  assert.deepEqual(notices.filter(item => item.status === 'workflow').map(item => item.body), ['실패 처리', '마무리']);
  assert.equal(failed.nodes.n, undefined);
  const ended = await run(await flow('end-fail', { nodes: [node('s', 'start'), node('e', 'end', { status: 'failure', label: '중단' })], edges: [edge('s', 'e')] }));
  assert.equal(ended.status, 'failed'); assert.match(ended.error, /"중단"에서 실패로/);
});

test('waits: a delay, a condition that comes true, one that times out to its fail edge, and the whole run\'s time limit', { skip: !posix }, async t => {
  const { shell, flow, run, root } = setup(t);
  const flag = path.join(root, 'flag'), maker = await shell('maker', `sleep 0.3; touch "${flag}"`);
  const started = Date.now();
  const waited = await run(await flow('wait', {
    nodes: [node('s', 'start'), node('d', 'wait', { mode: 'delay', delaySec: 1 }), node('p', 'parallel'), step('m', 'maker', maker.id), node('c', 'wait', { mode: 'condition', intervalSec: 1, timeoutSec: 10, condition: { items: [{ subject: 'file.exists', file: flag, op: 'true' }] } })],
    edges: [edge('s', 'd'), edge('d', 'p', 'ok'), edge('p', 'm'), edge('p', 'c')]
  }));
  assert.equal(waited.status, 'done'); assert.ok(Date.now() - started >= 1000); assert.ok(existsSync(flag)); assert.equal(waited.nodes.c.status, 'done');
  const note = await shell('note', 'echo timed out');
  const late = await run(await flow('wait-timeout', {
    nodes: [node('s', 'start'), node('c', 'wait', { mode: 'condition', intervalSec: 1, timeoutSec: 1, condition: { items: [{ subject: 'file.exists', file: `${flag}-never`, op: 'true' }] } }), step('n', 'note', note.id)],
    edges: [edge('s', 'c'), edge('c', 'n', 'fail')]
  }));
  assert.equal(late.status, 'done'); assert.equal(late.nodes.n.status, 'done');
  const long = await shell('long', 'sleep 30');
  const capped = await run(await flow('capped', { timeoutSec: 1, nodes: [node('s', 'start'), step('l', 'long', long.id)], edges: [edge('s', 'l')] }));
  assert.equal(capped.status, 'timeout'); assert.match(capped.error, /제한 시간/); assert.equal(capped.nodes.l.status, 'stopped');
});

test('a stop ends the running step, then the finally path runs; a workflow runs another, never itself', { skip: !posix }, async t => {
  const { shell, flow, executor, store, notices } = setup(t);
  const long = await shell('long', 'sleep 30');
  const command = await flow('stoppable', { nodes: [node('s', 'start'), step('l', 'long', long.id), node('fin', 'finally'), node('n', 'notify', { text: '정리' })], edges: [edge('s', 'l'), edge('fin', 'n')] });
  const started = await executor.start(command.id);
  await until(async () => (await store.runs(long.id))[0]?.status === 'running');
  await executor.stop(command.id);
  const stopped = await until(async () => { const now = await store.run(command.id, started.id); return now.status !== 'running' && now; });
  assert.equal(stopped.status, 'stopped');
  assert.equal((await store.runs(long.id))[0].status, 'stopped');
  assert.ok(notices.some(item => item.body === '정리'), 'the finally path ran');

  const inner = await flow('inner', { nodes: [node('s', 'start'), node('n', 'notify', { text: '안쪽' })], edges: [edge('s', 'n')] });
  const outer = await flow('outer', { nodes: [node('s', 'start'), step('i', 'inner', inner.id)], edges: [edge('s', 'i')] });
  const nested = await executor.start(outer.id);
  const done = await until(async () => { const now = await store.run(outer.id, nested.id); return now.status !== 'running' && now; });
  assert.equal(done.status, 'done'); assert.ok(notices.some(item => item.body === '안쪽'));
  await assert.rejects(store.upsert({ ...inner, workflow: { nodes: [node('s', 'start'), step('o', 'outer', outer.id)], edges: [edge('s', 'o')] } }), /자기 자신을 실행/);
  await assert.rejects(store.upsert({ kind: 'workflow', name: 'ghost', workflow: { nodes: [node('s', 'start'), step('g', 'ghost', 'abcdefgh-9999')], edges: [] } }), /실행할 Command가 없습니다/);
  await assert.rejects(store.remove(inner.id), /워크플로 "outer"/);
});

test('a workflow the restart cut off goes on from the cut steps: what ended stays, its outputs still read, a confirm asks again', { skip: !posix }, async t => {
  const { root, store, executor, shell, flow } = setup(t);
  const mark = path.join(root, 'b-ran');
  const a = await shell('a', 'echo A-OUT');
  const b = await shell('b', `if [ -f "${mark}" ]; then echo B2; else touch "${mark}"; sleep 30; fi`);
  const c = await shell('c', 'echo "got $ADE_STEP_A_OUTPUT"');
  const wf = await flow('wf', {
    nodes: [node('s', 'start'), step('na', 'a', a.id), step('nb', 'b', b.id), node('q', 'confirm', { text: '계속할까요?' }), step('nc', 'c', c.id)],
    edges: [edge('s', 'na'), edge('na', 'nb', 'ok'), edge('nb', 'q', 'ok'), edge('q', 'nc', 'approve')]
  });
  const first = await executor.start(wf.id);
  await until(async () => (await store.run(wf.id, first.id))?.nodes?.nb?.status === 'running' && existsSync(mark));
  await executor.shutdown();
  const cut = await store.run(wf.id, first.id);
  assert.equal(cut.status, 'interrupted'); assert.equal(cut.resumable, true);

  // The app starts again: a new executor on the same store.
  const again = createExecutor({ store, host: { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} }, pollMs: 20 });
  t.after(() => again.shutdown());
  await again.recover();
  const old = await store.run(wf.id, first.id);
  assert.ok(old.resumedBy, 'the cut run names the run that went on');
  const next = await until(async () => { const run = await store.run(wf.id, old.resumedBy); return run?.nodes?.q?.waiting && run; });
  assert.equal(next.trigger, 'resume'); assert.equal(next.from, first.id);
  assert.equal((await store.runs(a.id)).length, 1, 'a step that ended is not run again');
  assert.equal((await store.runs(b.id)).length, 2, 'the cut step runs again');
  again.answerConfirm(next.id, 'q', 'approve');
  const done = await until(async () => { const run = await store.run(wf.id, next.id); return run?.status !== 'running' && run; });
  assert.equal(done.status, 'done');
  const cRun = (await store.runs(c.id))[0];
  assert.match(await store.readOutput(c.id, cRun.id), /got A-OUT/, 'the step before the restart still passes its output');

  // Restarting once more does not run it a second time.
  await again.recover();
  assert.equal((await store.runs(wf.id)).length, 2);
});
