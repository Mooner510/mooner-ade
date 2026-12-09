import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore, STATE_LIMITS } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { applyOp, cleanWorkflow, listOf, stepEnv, substitute } from '../apps/local-server/src/scheduler/workflow.js';
import { cleanCondition, evaluate, jsonAt } from '../apps/local-server/src/scheduler/conditions.js';

// Values passed between steps (filters, the whole answer, JSON blocks) and what a workflow keeps between runs (docs/SCHEDULER.md "워크플로").
const posix = process.platform !== 'win32';
const until = async (check, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } return null; };
const node = (id, type, extra = {}) => ({ id, type, ...extra });
const edge = (from, to, handle) => ({ from, to, ...(handle && { handle }) });
const step = (id, name, commandId, extra = {}) => node(id, 'command', { name, commandId, ...extra });

function setup(t, hostOverrides = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-state-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root }), notices = [];
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: notice => notices.push(notice), ...hostOverrides };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  const run = async command => { const started = await executor.start(command.id); return until(async () => { const item = await store.run(command.id, started.id); return item?.status !== 'running' && item; }); };
  return { root, store, executor, notices, run };
}

const REPORT = ['조사 결과입니다.', '```json', '{"tasks":[{"id":"T-1","title":"a"},{"id":"T-2","title":"b"},{"id":"T-3","title":"c"}]}', '```', 'ACCESS_PROBLEM=no', 'NEEDS_CONFIRM=no', 'WORK_READY=yes'].join('\n');

test('a value can be cut with filters: lines, lengths, the text after a mark, a JSON path, a list without what is already known', () => {
  const context = { steps: { r: { output: REPORT, answer: 'x', status: 'done', exit: 0 } }, vars: { n: '1', seen: 'T-9' }, state: { known: 'T-1, T-2' } };
  const is = (text, expected) => assert.equal(substitute(text, context), expected, text);
  is('${steps.r.output|lastline}', 'WORK_READY=yes');
  is('${steps.r.output|firstline}', '조사 결과입니다.');
  is('${steps.r.output|line:6}', 'NEEDS_CONFIRM=no');
  is('${steps.r.output|after:WORK_READY=}', 'yes');
  is('${steps.r.output|after:NO_SUCH=}', '');
  is('${steps.r.output|head:4}', '조사 결…');
  is('${steps.r.output|lastline|tail:3}', '…yes');
  is('${steps.r.output|json:tasks[0].title}', 'a');
  is('${steps.r.output|json:tasks[*].id}', 'T-1,T-2,T-3');
  is('${steps.r.output|json:tasks[*].id|except:state.known}', 'T-3');
  is('${steps.r.output|json:tasks[*].id|except:vars.seen|count}', '3');
  is('${steps.r.output|json:nope}', '');
  is('${state.known}|${state.missing}|${vars.n}', 'T-1, T-2||1');
  // What cannot be read stays as written: a step that did not run, a filter that does not exist or lacks its number.
  is('${steps.ghost.output}', '${steps.ghost.output}');
  is('${steps.r.output|bogus}', '${steps.r.output|bogus}');
  is('${steps.r.output|head}', '${steps.r.output|head}');
});

test('a filter that does not exist is refused when the workflow is saved; a kept variable is named state.<name>', () => {
  const flow = (extra, text = '알림') => ({ nodes: [node('s', 'start'), node('n', 'notify', { text }), node('v', 'set', { assign: [{ var: 'state.seen', op: 'append', value: '${vars.new}' }], ...extra })], edges: [edge('s', 'n'), edge('n', 'v')] });
  assert.throws(() => cleanWorkflow(flow({}, '${vars.x|bogus}')), /필터/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('v', 'set', { assign: [{ var: 'a', value: '${steps.x.output|head:abc}' }] })], edges: [edge('s', 'v')] }), /필터/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('v', 'set', { assign: [{ var: 'state.', value: '1' }] })], edges: [edge('s', 'v')] }), /변수 이름/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('v', 'set', { assign: [{ var: 'a.b', value: '1' }] })], edges: [edge('s', 'v')] }), /변수 이름/);
  const ok = cleanWorkflow(flow({}, '새 일 ${vars.n|head:20} ${steps.a.output|lastline}'));
  assert.equal(ok.nodes[2].assign[0].op, 'append');
  assert.equal(cleanWorkflow({ nodes: [node('s', 'start'), node('v', 'set', { assign: [{ var: 'a', op: 'weird', value: '1' }] })], edges: [edge('s', 'v')] }).nodes[1].assign[0].op, 'set');
});

test('list operations keep items once; JSON is read from an answer\'s code block', () => {
  assert.deepEqual(listOf('a, b\nc,,a'), ['a', 'b', 'c']);
  assert.equal(applyOp('append', 'a,b', 'b,c'), 'a,b,c');
  assert.equal(applyOp('remove', 'a,b,c', 'b'), 'a,c');
  assert.equal(applyOp('add', '2', '3'), '5');
  assert.equal(applyOp('set', 'old', 'new'), 'new');
  assert.equal(listOf(applyOp('append', '', Array.from({ length: 600 }, (_, i) => `i${i}`).join(','))).length, 500); // the newest are kept
  assert.equal(listOf(applyOp('append', '', Array.from({ length: 600 }, (_, i) => `i${i}`).join(',')))[0], 'i100');
  assert.equal(jsonAt(REPORT, 'tasks[1].id'), 'T-2');
  assert.deepEqual(jsonAt(REPORT, 'tasks[*].id'), ['T-1', 'T-2', 'T-3']);
  assert.equal(jsonAt('{"a":1}', 'a'), 1);
  assert.equal(jsonAt('no json here', 'a'), undefined);
  assert.equal(jsonAt('```\nnot json\n```', 'a'), undefined);
  assert.equal(jsonAt('{"a":1}', '__proto__'), undefined);
});

test('a condition reads a kept variable (state.name) and the JSON block of an answer', async () => {
  const context = { steps: { r: { status: 'done', output: REPORT, answer: REPORT } }, vars: { n: '1' }, state: { seen: 'T-1,T-2' }, now: () => 0, zone: 'UTC', isRunning: () => false };
  const is = async items => evaluate(cleanCondition({ mode: 'and', items }), context);
  assert.equal(await is([{ subject: 'var', var: 'state.seen', op: 'contains', value: 'T-2' }]), true);
  assert.equal(await is([{ subject: 'var', var: 'state.none', op: 'eq', value: '' }]), true);
  assert.equal(await is([{ subject: 'step.json', step: 'r', path: 'tasks[2].id', op: 'eq', value: 'T-3' }]), true);
  assert.equal(await is([{ subject: 'step.json', step: 'r', path: 'tasks[*].id', op: 'contains', value: 'T-3' }]), true);
});

test('shell steps get kept values as ADE_STATE_<NAME>', () => {
  const env = stepEnv({ steps: {}, vars: { a: '1' }, state: { seen: 'T-1,T-2' } });
  assert.equal(env.ADE_STATE_SEEN, 'T-1,T-2'); assert.equal(env.ADE_VAR_A, '1');
});

test('the store keeps values per workflow across restarts, with limits, and forgets them', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-kept-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let store = createSchedulerStore({ root });
  const flow = await store.upsert({ kind: 'workflow', name: 'w', workflow: { nodes: [node('s', 'start')], edges: [] } });
  assert.deepEqual(await store.stateOf(flow.id), {});
  assert.equal(await store.stateApply(flow.id, 'seen', old => applyOp('append', old, 'a,b')), 'a,b');
  // Two changes at once do not lose each other's.
  await Promise.all(['c', 'd', 'e'].map(item => store.stateApply(flow.id, 'seen', old => applyOp('append', old, item))));
  assert.deepEqual(listOf((await store.stateOf(flow.id)).seen).sort(), ['a', 'b', 'c', 'd', 'e']);
  store = createSchedulerStore({ root }); // a new server reads what the old one wrote
  assert.deepEqual(listOf((await store.stateOf(flow.id)).seen).sort(), ['a', 'b', 'c', 'd', 'e']);
  await assert.rejects(store.stateApply(flow.id, 'bad name', () => 'x'), error => error.code === 'INVALID_INPUT');
  await assert.rejects(store.stateApply(flow.id, 'big', () => 'x'.repeat(STATE_LIMITS.valueChars + 1)), error => error.code === 'SCHED_LIMIT');
  for (let i = 1; i < STATE_LIMITS.keys; i++) await store.stateApply(flow.id, `k${i}`, () => '1');
  await assert.rejects(store.stateApply(flow.id, 'one_more', () => '1'), error => error.code === 'SCHED_LIMIT');
  await store.stateApply(flow.id, 'k1', () => ''); // an empty value drops the name, which makes room
  await store.stateApply(flow.id, 'one_more', () => '1');
  assert.equal(await store.stateClear(flow.id, 'seen'), 1);
  assert.equal(await store.stateClear(flow.id, 'seen'), 0);
  const left = Object.keys(await store.stateOf(flow.id)).length;
  assert.ok(left > 40);
  assert.equal(await store.stateClear(flow.id), left);
  assert.deepEqual(await store.stateOf(flow.id), {});
  await store.stateApply(flow.id, 'left', () => '1');
  await store.remove(flow.id);
  assert.deepEqual(await store.stateOf(flow.id), {}); // a deleted Command takes its kept values with it
});

test('a workflow tells only of what a former run has not: new ids are noticed once, then remembered', { skip: !posix }, async t => {
  const { store, run, notices } = setup(t);
  // The "report" step prints a file the test rewrites between runs.
  const reportFile = path.join(mkdtempSync(path.join(tmpdir(), 'ade-sched-rep-')), 'report.txt');
  t.after(() => rmSync(path.dirname(reportFile), { recursive: true, force: true }));
  const printer = await store.upsert({ kind: 'shell', name: 'printer', shell: { source: 'inline', script: `cat '${reportFile}'`, cwd: tmpdir() }, once: { concurrent: true } });
  const workflow = await store.upsert({ kind: 'workflow', name: 'watch', once: { concurrent: true }, workflow: {
    nodes: [
      node('s', 'start'), step('r', 'report', printer.id),
      node('f', 'set', { assign: [{ var: 'fresh', op: 'set', value: '${steps.report.output|json:tasks[*].id|except:state.told}' }, { var: 'ready', op: 'set', value: '${steps.report.output|after:WORK_READY=}' }] }),
      node('b', 'branch', { branches: [{ id: 'new', label: '새 일', condition: { mode: 'and', items: [{ subject: 'var', var: 'fresh', op: 'ne', value: '' }] } }] }),
      node('n', 'notify', { text: '새 일 ${vars.fresh} 착수 ${vars.ready}' }),
      node('k', 'set', { assign: [{ var: 'state.told', op: 'append', value: '${vars.fresh}' }, { var: 'state.runs', op: 'add', value: '1' }] }),
      node('e', 'end')
    ],
    edges: [edge('s', 'r'), edge('r', 'f', 'ok'), edge('f', 'b'), edge('b', 'n', 'new'), edge('b', 'e', 'else'), edge('n', 'k'), edge('k', 'e')]
  } });
  writeFileSync(reportFile, REPORT);
  let ended = await run(workflow);
  assert.equal(ended.status, 'done', ended.error);
  assert.deepEqual(notices.map(item => item.body), ['새 일 T-1,T-2,T-3 착수 yes']);
  assert.equal((await store.stateOf(workflow.id)).told, 'T-1,T-2,T-3');
  // The same report again: nothing is new, so nothing is told.
  ended = await run(workflow);
  assert.equal(ended.status, 'done', ended.error);
  assert.equal(notices.length, 1);
  // One more id: only it is told.
  writeFileSync(reportFile, REPORT.replace('{"id":"T-3","title":"c"}', '{"id":"T-3","title":"c"},{"id":"T-4","title":"d"}'));
  ended = await run(workflow);
  assert.equal(ended.status, 'done', ended.error);
  assert.deepEqual(notices.map(item => item.body).at(-1), '새 일 T-4 착수 yes');
  assert.equal((await store.stateOf(workflow.id)).told, 'T-1,T-2,T-3,T-4');
  assert.equal((await store.stateOf(workflow.id)).runs, '2'); // the runs that told something
});

test('a workflow step that is an AI chat hands its whole answer on, not the one-line cut the run keeps', { skip: !posix }, async t => {
  const long = `${'가나다라마바사 '.repeat(900)}\n${REPORT}`; // far past the 4000 characters a run keeps
  const chats = new Map();
  let executor;
  const fakeChat = (projectId, id) => {
    const chat = { status: 'idle', events: [], sent: [] };
    chat.state = () => ({ status: chat.status }); chat.set = async () => {}; chat.rename = async () => {}; chat.accountId = () => 'cli';
    chat.storedEvents = () => chat.events; chat.interrupt = async () => {};
    chat.send = async text => { chat.sent.push(text); chat.status = 'working'; setTimeout(() => { chat.events.push({ kind: 'message', role: 'assistant', at: 1, blocks: [{ type: 'text', text: long }] }); chat.status = 'idle'; executor.onChatEvent(projectId, id, { kind: 'result', status: 'success' }); }, 20); };
    chats.set(`${projectId}\0${id}`, chat); return chat;
  };
  const made = setup(t, {
    chatProject: async root => ({ id: 'p1', root }), account: async () => ({ account: 'cli', auth: 'login' }),
    chat: (projectId, chatId) => chats.get(`${projectId}\0${chatId}`),
    openChat: async (project, chatId) => fakeChat(project.id, chatId), closeChat: async () => {}
  });
  executor = made.executor;
  const { store, run, notices } = made;
  const ask = await store.upsert({ kind: 'chat', name: 'ask', scope: { type: 'global' }, chat: { agent: 'claude', mode: 'auto', prompt: 'look', folder: '/tmp' }, once: { concurrent: true } });
  const workflow = await store.upsert({ kind: 'workflow', name: 'flow', once: { concurrent: true }, workflow: {
    nodes: [node('s', 'start'), step('a', 'ask', ask.id), node('n', 'notify', { text: '준비 ${steps.ask.answer|after:WORK_READY=} / ${steps.ask.answer|json:tasks[*].id}' })],
    edges: [edge('s', 'a'), edge('a', 'n', 'ok')]
  } });
  const ended = await run(workflow);
  assert.equal(ended.status, 'done', ended.error);
  assert.equal(notices.at(-1).body, '준비 yes / T-1,T-2,T-3');
  assert.ok((await store.run(ask.id, (await store.runs(ask.id))[0].id)).answer.length <= 4000); // the run itself still keeps the short one
});

test('a confirm node waits for a person: approve goes on, skip takes the other way, silence skips or fails, a stop ends the wait', { skip: !posix }, async t => {
  const { store, executor, notices, run } = setup(t, { tools: async () => [{ server: 'onestore', tools: [{ name: 'jira_search' }, { name: 'teams_chats' }] }] });
  const echo = await store.upsert({ kind: 'shell', name: 'echo', shell: { source: 'inline', script: 'echo sent', cwd: tmpdir() }, once: { concurrent: true } });
  const flow = (extra = {}) => store.upsert({ kind: 'workflow', name: `ask${Math.random()}`, once: { concurrent: true }, workflow: {
    nodes: [node('s', 'start'), node('c', 'confirm', { text: '${vars.what} 보낼까요?', ...extra }), step('g', 'send', echo.id), node('k', 'set', { assign: [{ var: 'path', value: 'skipped' }] })],
    edges: [edge('s', 'c'), edge('c', 'g', 'approve'), edge('c', 'k', 'skip')], vars: [{ name: 'what', value: '회신' }]
  } });
  const waitingNode = async (command, runId) => until(async () => { const item = await store.run(command.id, runId); return item?.nodes?.c?.waiting && item; });
  const started = async command => (await executor.start(command.id)).id;

  let command = await flow(), runId = await started(command);
  const waiting = await waitingNode(command, runId);
  assert.equal(waiting.nodes.c.waiting.text, '회신 보낼까요?');
  assert.deepEqual(notices.at(-1) && [notices.at(-1).status, notices.at(-1).body], ['attention', '회신 보낼까요?']);
  assert.throws(() => executor.answerConfirm(runId, 'c', 'maybe'), error => error.code === 'INVALID_INPUT');
  assert.throws(() => executor.answerConfirm(runId, 'nope', 'approve'), error => error.code === 'NOT_FOUND');
  executor.answerConfirm(runId, 'c', 'approve');
  let ended = await until(async () => { const item = await store.run(command.id, runId); return item?.status !== 'running' && item; });
  assert.equal(ended.status, 'done'); assert.equal(ended.nodes.c.decision, 'approve'); assert.equal(ended.nodes.g.status, 'done');
  assert.ok(!ended.nodes.c.waiting);
  assert.throws(() => executor.answerConfirm(runId, 'c', 'approve'), error => error.code === 'NOT_FOUND'); // answered once

  runId = await started(command); await waitingNode(command, runId);
  executor.answerConfirm(runId, 'c', 'skip');
  ended = await until(async () => { const item = await store.run(command.id, runId); return item?.status !== 'running' && item; });
  assert.equal(ended.status, 'done'); assert.equal(ended.nodes.k.status, 'done'); assert.equal(ended.nodes.g, undefined); // the skip edge ran, not the send

  command = await flow({ timeoutSec: 1, onTimeout: 'skip' });
  ended = await run(command); assert.equal(ended.status, 'done'); assert.equal(ended.nodes.c.decision, 'timeout'); assert.equal(ended.nodes.k.status, 'done');
  command = await flow({ timeoutSec: 1, onTimeout: 'fail' });
  ended = await run(command); assert.equal(ended.status, 'failed'); assert.match(ended.error, /시간이 지났/);

  command = await flow(); runId = await started(command); await waitingNode(command, runId);
  await executor.stop(command.id, runId);
  ended = await until(async () => { const item = await store.run(command.id, runId); return item?.status !== 'running' && item; });
  assert.equal(ended.status, 'stopped');
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('c', 'confirm', { text: '${vars.x|bogus}' })], edges: [edge('s', 'c')] }), /필터/);
});

test('legacy literal templates remain loadable and survive unrelated writes and edits', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-legacy-workflow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root });
  const made = await store.upsert({ kind: 'workflow', name: 'legacy', workflow: {
    nodes: [node('s', 'start'), node('n', 'notify', { text: 'placeholder' }), node('v', 'set', { assign: [{ var: 'x', value: 'placeholder' }] })],
    edges: [edge('s', 'n'), edge('n', 'v')]
  } });
  const commandsFile = path.join(root, 'commands.json');
  const fs = await import('node:fs/promises');
  const stored = JSON.parse(await fs.readFile(commandsFile, 'utf8'));
  const literal = '$' + '{vars.x|old-literal}';
  stored[0].workflow.nodes.find(item => item.id === 'n').text = literal;
  stored[0].workflow.nodes.find(item => item.id === 'v').assign[0].value = literal;
  await fs.writeFile(commandsFile, JSON.stringify(stored));
  const reloaded = createSchedulerStore({ root });
  const existing = await reloaded.get(made.id);
  assert.equal(existing.workflow.nodes.find(item => item.id === 'n').text, literal);
  await reloaded.upsert({ kind: 'shell', name: 'other', shell: { source: 'inline', script: 'true' } });
  await reloaded.upsert({ ...existing, description: 'changed' });
  const again = createSchedulerStore({ root });
  assert.equal((await again.get(made.id)).workflow.nodes.find(item => item.id === 'n').text, literal);
  const changed = structuredClone(await again.get(made.id));
  changed.workflow.nodes.find(item => item.id === 'n').text = '$' + '{vars.x|new-invalid}';
  await assert.rejects(again.upsert(changed), /필터/);
});

test('kept variables with object prototype names behave as ordinary missing and stored values', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-state-own-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root });
  const flow = await store.upsert({ kind: 'workflow', name: 'w', workflow: { nodes: [node('s', 'start')], edges: [] } });
  assert.equal(substitute('$' + '{state.constructor}', { steps: {}, vars: {}, state: {} }), '');
  assert.equal(await store.stateClear(flow.id, 'constructor'), 0);
  assert.equal(await store.stateApply(flow.id, 'constructor', old => old + 'first'), 'first');
  assert.equal((await store.stateOf(flow.id)).constructor, 'first');
  assert.equal(await store.stateClear(flow.id, 'constructor'), 1);
});

test('a check node asks the MCP servers for the tools a step needs before the AI runs', { skip: !posix }, async t => {
  const { store, run } = setup(t, { tools: async () => [{ server: 'onestore', tools: [{ name: 'jira_search' }, { name: 'teams_chats' }] }] });
  const make = (server, tools, withFail) => store.upsert({ kind: 'workflow', name: `chk${Math.random()}`, once: { concurrent: true }, workflow: {
    nodes: [node('s', 'start'), node('c', 'check', { server, tools }), node('good', 'set', { assign: [{ var: 'r', value: 'ok' }] }), node('bad', 'set', { assign: [{ var: 'r', value: 'fail' }] })],
    edges: [edge('s', 'c'), edge('c', 'good', 'ok'), ...(withFail ? [edge('c', 'bad', 'fail')] : [])]
  } });
  assert.equal((await run(await make('onestore', ['jira_search'], true))).vars.r, 'ok');
  assert.equal((await run(await make('onestore', ['jira_search', 'ms_graph'], true))).vars.r, 'fail');
  assert.equal((await run(await make('gone', ['x'], true))).vars.r, 'fail');
  const ended = await run(await make('onestore', ['ms_graph'], false)); // no fail edge: the run fails and says why
  assert.equal(ended.status, 'failed'); assert.match(ended.error, /ms_graph/);
  assert.throws(() => cleanWorkflow({ nodes: [node('s', 'start'), node('c', 'check', { server: 'bad name!', tools: [] })], edges: [edge('s', 'c')] }), /MCP 서버/);
});
