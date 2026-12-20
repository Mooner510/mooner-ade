import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { SESSION_PRELOAD, createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { cleanWorkflow } from '../apps/local-server/src/scheduler/model.js';
import { substitute } from '../apps/local-server/src/scheduler/template.js';

const posix = process.platform !== 'win32';
const until = async (check, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error('timed out'); };
let n = 0; const newId = () => `id-${String(++n).padStart(8, '0')}`;

// A real store and executor; shells are /bin/sh. `chats`: AI chats that answer `reply(chat, text)` a moment after each instruction.
function setup(t, { reply = () => 'ok' } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-graph-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root: path.join(root, 'scheduler'), retention: { runs: 20, outputBytes: 64 * 1024 } });
  const events = [], notices = [], chats = new Map(), opened = [], closed = [];
  let executor;
  const fakeChat = (projectId, id, agent) => {
    const chat = { id, agent, status: 'idle', sets: [], sent: [], events: [] };
    chat.state = () => ({ status: chat.status });
    chat.set = async change => { chat.sets.push(change); };
    chat.rename = async () => {};
    chat.setIdleCompact = async () => {};
    chat.accountId = () => 'cli';
    chat.storedEvents = () => chat.events;
    chat.interrupt = async () => { chat.status = 'idle'; };
    chat.send = async text => {
      chat.sent.push(text); chat.status = 'working';
      setTimeout(() => {
        chat.events.push({ kind: 'message', role: 'assistant', at: 1, blocks: [{ type: 'text', text: reply(chat, text) }] });
        chat.status = 'idle';
        executor.onChatEvent(projectId, id, { kind: 'result', status: 'success' });
      }, 20);
    };
    chats.set(`${projectId}\0${id}`, chat);
    return chat;
  };
  const host = {
    home: () => root, shell: () => ({ id: 'sh', path: '/bin/sh' }), env: () => process.env, changed: event => events.push(event), notify: notice => notices.push(notice),
    chatProject: async folder => ({ id: 'p1', root: folder }), account: async () => ({ account: 'cli', auth: 'login' }),
    chat: (projectId, chatId) => chats.get(`${projectId}\0${chatId}`),
    openChat: async (project, chatId, options) => chats.get(`${project.id}\0${chatId}`) ?? (opened.push(chatId), fakeChat(project.id, chatId, options.agent)),
    closeChat: async (project, chatId) => { closed.push(chatId); chats.delete(`${project.id}\0${chatId}`); }
  };
  executor = createExecutor({ store, host, pollMs: 20, newId });
  t.after(() => executor.shutdown());
  const save = (nodes, edges, extra = {}) => store.upsert({ name: 'flow', scope: { type: 'global' }, nodes, edges, ...extra });
  const ends = async (workflowId, runId) => until(async () => { const run = await store.run(workflowId, runId); return run && run.status !== 'running' && run; });
  return { root, store, executor, events, notices, chats, opened, closed, save, ends };
}
const edge = (from, to, handle) => ({ from, to, ...(handle && { handle }) });

test('a workflow is checked whoever saves it: one start, tags a session opens, loops bounded, filters known, names that exist, Bypass the user\'s', () => {
  const clean = (input, options) => cleanWorkflow({ name: 'w', scope: { type: 'global' }, ...input }, { newId, ...options });
  assert.throws(() => clean({ nodes: [], edges: [] }), /시작 노드/);
  assert.throws(() => clean({ nodes: [{ id: 's', type: 'start' }, { id: 'f', type: 'failure' }, { id: 'g', type: 'failure' }] }), /실패 노드/);
  assert.throws(() => clean({ nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'ai', target: 'session', tag: 'main', prompt: 'hi' }] }), /세션 노드가 없습니다/);
  assert.throws(() => clean({ nodes: [{ id: 's', type: 'start' }, ...['x', 'y'].map(id => ({ id, type: 'session', tag: 'main', agent: 'claude', folder: '/tmp' }))] }), /둘입니다/);
  const loopy = { nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'set', assign: [{ var: 'x', value: '1' }] }, { id: 'b', type: 'set', assign: [{ var: 'y', value: '1' }] }], edges: [edge('s', 'a'), edge('a', 'b'), edge('b', 'a')] };
  assert.throws(() => clean(loopy), /반복 노드로 잇거나/);
  assert.ok(clean({ ...loopy, edges: [edge('s', 'a'), edge('a', 'b'), { from: 'b', to: 'a', max: 3 }] }));
  assert.throws(() => clean({ nodes: [{ id: 's', type: 'start' }, { id: 'n', type: 'notify', text: '${vars.x|nope}' }] }), /필터 "nope"/);
  assert.throws(() => clean({ nodes: [{ id: 's', type: 'start' }, { id: 'n', type: 'notify', text: '${nodes.ghost.output}' }] }), /없는 노드 "ghost"/);
  assert.throws(() => clean({ nodes: [{ id: 's', type: 'start' }, { id: 'n', type: 'shell', name: 'a', script: 'x', keep: true, terminal: true }] }), /함께 쓸 수 없습니다/);
  const bypass = { nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'ai', target: 'new', agent: 'claude', mode: 'bypass', prompt: 'hi', folder: '/tmp' }], edges: [edge('s', 'a')] };
  assert.throws(() => clean(bypass, { by: 'agent' }), /사용자가 직접/);
  const saved = clean(bypass);
  assert.throws(() => clean({ ...saved, nodes: saved.nodes.map(node => node.type === 'ai' ? { ...node, prompt: 'other' } : node) }, { by: 'agent', previous: saved }), error => error.code === 'FORBIDDEN');
  assert.throws(() => clean({ nodes: [{ id: 's', type: 'start' }, { id: 'q', type: 'ask', text: '?' }] }), /선택지를 넣거나/);
  assert.equal(clean({ nodes: [{ id: 's', type: 'start' }, { id: 'n', type: 'shell', name: 'a', script: 'true' }] }).nodes[1].retry.count, 0);
});

test('a saved node that names the retired Cursor still loads; a node that names an unknown agent does not', () => {
  const clean = input => cleanWorkflow({ name: 'w', scope: { type: 'global' }, ...input }, { newId });
  const ai = agent => ({ nodes: [{ id: 's', type: 'start' }, { id: 'a', type: 'ai', target: 'new', agent, prompt: 'hi', folder: '/tmp' }], edges: [edge('s', 'a')] });
  assert.equal(clean(ai('cursor')).nodes.find(node => node.id === 'a').agent, 'cursor', 'kept as saved, not dropped');
  assert.throws(() => clean(ai('gemini')), /AI 에이전트를 고르세요/);
});

test('${...} reads nodes, variables, the loop, the issue and the failure; what is unknown stays as written', () => {
  const context = { nodes: { a: { output: ' hi \n', status: 'done', exit: 0, answer: 'A' } }, vars: { x: '1' }, state: {}, loop: { item: { key: 'K-1' }, index: 0, count: 2 }, issue: { id: 'i1', title: 'T', fields: { team: 'ops' } }, failure: { node: 'build', error: 'boom' }, trigger: { kind: 'button' } };
  assert.equal(substitute('${nodes.a.output|trim}/${vars.x}/${loop.item|json:key}/${loop.index}/${issue.title}/${issue.fields.team}/${failure.node}:${failure.error}/${trigger}', context), 'hi/1/K-1/0/T/ops/build:boom/button');
  assert.equal(substitute('${nodes.b.output} ${vars.y} ${HOME} ${vars.y|default:none}', context), '${nodes.b.output} ${vars.y} ${HOME} none');
});

test('nodes pass values on; a shell gets them as environment variables', { skip: !posix }, async t => {
  const { store, executor, save, ends } = setup(t);
  const flow = await save([
    { id: 's', type: 'start' },
    { id: 'a', type: 'shell', name: 'a', script: 'echo hello' },
    { id: 'b', type: 'shell', name: 'b', script: 'echo "$ADE_NODE_A_OUTPUT world"' },
    { id: 'v', type: 'set', assign: [{ var: 'said', value: '${nodes.b.output|trim}' }, { var: 'state.count', op: 'add', value: '1' }] },
    { id: 'end', type: 'finish', status: 'success', message: '끝: ${vars.said}' }
  ], [edge('s', 'a'), edge('a', 'b'), edge('b', 'v'), edge('v', 'end')]);
  const run = await ends(flow.id, (await executor.start(flow.id)).id);
  assert.equal(run.status, 'done');
  assert.equal(run.vars.said, 'hello world');
  assert.equal(run.message, '끝: hello world');
  assert.equal(run.nodes.b.status, 'done'); assert.equal(run.nodes.b.exit, 0);
  assert.match(await store.readOutput(flow.id, run.id, null, 'b'), /hello world/);
  assert.equal((await store.stateOf(flow.id)).count, '1');
  // The cooldown and one-at-a-time rules are the workflow's.
  await store.upsert({ ...flow, settings: { cooldownSec: 60 } });
  await assert.rejects(executor.start(flow.id), error => error.code === 'SCHED_BLOCKED' && /쿨다운/.test(error.message));
  assert.equal((await executor.start(flow.id, { trigger: 'schedule' })).status, 'skipped');
});

test('an error anywhere goes on from the failure node with ${failure.*}; without one, or after a failure finish, the run fails', { skip: !posix }, async t => {
  const { executor, notices, save, ends } = setup(t);
  const nodes = [
    { id: 's', type: 'start' },
    { id: 'bad', type: 'shell', name: 'build', label: '빌드', script: 'echo compiling; echo oops >&2; exit 3' },
    { id: 'f', type: 'failure' },
    { id: 'tell', type: 'notify', text: '${failure.node}: ${failure.error} / ${failure.output|lastline}' }
  ];
  const handled = await save(nodes, [edge('s', 'bad'), edge('f', 'tell')]);
  let run = await ends(handled.id, (await executor.start(handled.id)).id);
  assert.equal(run.status, 'failed');
  assert.equal(run.failure.node, '빌드'); assert.match(run.failure.error, /종료 코드 3/);
  assert.equal(run.nodes.bad.status, 'failed'); assert.equal(run.nodes.tell.status, 'done');
  assert.ok(notices.some(notice => notice.body === '빌드: 종료 코드 3로 끝났습니다. / oops'));
  // A success finish on the failure path ends the run well.
  const recovered = await save([...nodes, { id: 'ok', type: 'finish', status: 'success' }], [edge('s', 'bad'), edge('f', 'tell'), edge('tell', 'ok')]);
  run = await ends(recovered.id, (await executor.start(recovered.id)).id);
  assert.equal(run.status, 'done'); assert.equal(run.error, undefined);
  // No failure node: the run fails naming the node.
  const bare = await save(nodes.slice(0, 2), [edge('s', 'bad')]);
  run = await ends(bare.id, (await executor.start(bare.id)).id);
  assert.equal(run.status, 'failed'); assert.match(run.error, /"빌드": 종료 코드 3/);
  // A failure finish is meant: it does not go to the failure node.
  const meant = await save([{ id: 's', type: 'start' }, { id: 'x', type: 'finish', status: 'failure', message: '조건 안 맞음' }, { id: 'f', type: 'failure' }, { id: 'tell', type: 'notify', text: 'handled' }], [edge('s', 'x'), edge('f', 'tell')]);
  run = await ends(meant.id, (await executor.start(meant.id)).id);
  assert.equal(run.status, 'failed'); assert.equal(run.error, '조건 안 맞음'); assert.equal(run.nodes.tell, undefined);
});

test('a loop goes over each item, n times, or while a condition holds, up to its most; a branch picks by a condition', async t => {
  const { executor, save, ends } = setup(t);
  const each = await save([
    { id: 's', type: 'start' },
    { id: 'l', type: 'loop', mode: 'each', list: '["a","b","c"]' },
    { id: 'add', type: 'set', assign: [{ var: 'seen', op: 'append', value: '${loop.item}${loop.index}' }] },
    { id: 'br', type: 'branch', branches: [{ id: 'many', label: '많음', condition: { mode: 'and', items: [{ subject: 'text', text: '${vars.seen|count}', op: 'gte', value: '3' }] } }] },
    { id: 'yes', type: 'set', assign: [{ var: 'verdict', value: 'many' }] },
    { id: 'no', type: 'set', assign: [{ var: 'verdict', value: 'few' }] }
  ], [edge('s', 'l'), edge('l', 'add', 'body'), edge('add', 'l'), edge('l', 'br', 'done'), edge('br', 'yes', 'many'), edge('br', 'no', 'else')]);
  let run = await ends(each.id, (await executor.start(each.id)).id);
  assert.equal(run.status, 'done'); assert.equal(run.vars.seen, 'a0,b1,c2'); assert.equal(run.vars.verdict, 'many');
  const capped = await save([
    { id: 's', type: 'start' }, { id: 'l', type: 'loop', mode: 'count', count: '10', max: 4 }, { id: 'add', type: 'set', assign: [{ var: 'n', op: 'add', value: '1' }] }
  ], [edge('s', 'l'), edge('l', 'add', 'body'), edge('add', 'l')]);
  run = await ends(capped.id, (await executor.start(capped.id)).id);
  assert.equal(run.vars.n, '4');
  const whilst = await save([
    { id: 's', type: 'start' }, { id: 'l', type: 'loop', mode: 'while', condition: { mode: 'and', items: [{ subject: 'var', var: 'n', op: 'lt', value: '3' }] } }, { id: 'add', type: 'set', assign: [{ var: 'n', op: 'add', value: '1' }] }
  ], [edge('s', 'l'), edge('l', 'add', 'body'), edge('add', 'l')], { vars: [{ name: 'n', value: '0' }] });
  run = await ends(whilst.id, (await executor.start(whilst.id)).id);
  assert.equal(run.vars.n, '3');
});

test('an ask node stops the run until a person answers; its answer picks the way on, and no answer in time takes the timeout way', async t => {
  const { executor, save, ends, notices } = setup(t);
  const flow = await save([
    { id: 's', type: 'start' },
    { id: 'q', type: 'ask', name: 'q', text: '배포할까요?', options: [{ id: 'go', label: '배포' }, { id: 'hold', label: '보류' }], input: true },
    { id: 'go', type: 'set', assign: [{ var: 'way', value: 'go' }] },
    { id: 'hold', type: 'set', assign: [{ var: 'way', value: 'hold' }] },
    { id: 'said', type: 'set', assign: [{ var: 'way', value: 'text:${nodes.q.answer}' }] }
  ], [edge('s', 'q'), edge('q', 'go', 'go'), edge('q', 'hold', 'hold'), edge('q', 'said', 'text')]);
  let started = await executor.start(flow.id);
  const asked = await until(async () => (await executor.waiting())[0]);
  assert.equal(asked.text, '배포할까요?'); assert.equal(asked.nodeId, 'q'); assert.deepEqual(asked.options.map(item => item.id), ['go', 'hold']);
  assert.ok(notices.some(notice => notice.status === 'attention'));
  await assert.rejects(executor.answerAsk(flow.id, started.id, 'q', { option: 'nope' }), /선택지는 없습니다/);
  await executor.answerAsk(flow.id, started.id, 'q', { option: 'hold' });
  let run = await ends(flow.id, started.id);
  assert.equal(run.vars.way, 'hold'); assert.equal(run.nodes.q.answer.label, '보류');
  await assert.rejects(executor.answerAsk(flow.id, started.id, 'q', { option: 'go' }), error => error.code === 'NOT_FOUND');
  started = await executor.start(flow.id);
  await until(async () => (await executor.waiting()).length);
  await executor.answerAsk(flow.id, started.id, 'q', { text: '내일 다시' });
  run = await ends(flow.id, started.id);
  assert.equal(run.vars.way, 'text:내일 다시');
  // A stop while it waits ends the run as stopped.
  started = await executor.start(flow.id);
  await until(async () => (await executor.waiting()).length);
  await executor.stop(flow.id);
  assert.equal((await ends(flow.id, started.id)).status, 'stopped');
  assert.deepEqual(await executor.waiting(), []);
  const timed = await save([{ id: 's', type: 'start' }, { id: 'q', type: 'ask', text: '?', options: [{ id: 'a', label: 'A' }], timeoutSec: 1 }, { id: 'late', type: 'set', assign: [{ var: 'way', value: 'late' }] }], [edge('s', 'q'), edge('q', 'late', 'timeout')]);
  run = await ends(timed.id, (await executor.start(timed.id)).id, 5000);
  assert.equal(run.vars.way, 'late');
});

test('a node is tried again as its retry says before it counts as an error', async t => {
  const { executor, save, ends } = setup(t);
  let calls = 0;
  executor.extend({ actions: { 'issue.note': async () => { calls += 1; if (calls < 3) throw new Error(`fail ${calls}`); return { output: 'noted' }; } } });
  const flow = await save([{ id: 's', type: 'start' }, { id: 'n', type: 'issue.note', name: 'n', db: 'db-00000001', text: 'x', retry: { count: 2, delaySec: 0 } }], [edge('s', 'n')]);
  const run = await ends(flow.id, (await executor.start(flow.id)).id);
  assert.equal(run.status, 'done'); assert.equal(calls, 3); assert.equal(run.nodes.n.attempts, 3);
});

test('a shell node may leave its process running: it is listed, kept one per node unless the workflow allows more, and turned off', { skip: !posix }, async t => {
  const { executor, save, ends } = setup(t);
  const flow = await save([{ id: 's', type: 'start' }, { id: 'srv', type: 'shell', name: 'srv', label: '서버', script: 'echo up; sleep 30', keep: true }], [edge('s', 'srv')]);
  let run = await ends(flow.id, (await executor.start(flow.id)).id);
  assert.equal(run.status, 'done');
  const [proc] = executor.procs(flow.id);
  assert.equal(proc.name, '서버'); assert.ok(proc.pid);
  run = await ends(flow.id, (await executor.start(flow.id)).id);
  assert.equal(run.status, 'done'); assert.equal(executor.procs(flow.id).length, 1, 'one per node');
  await executor.stopProc(flow.id, proc.id);
  await until(() => executor.procs(flow.id).length === 0);
  // One that dies at once fails the node.
  const broken = await save([{ id: 's', type: 'start' }, { id: 'srv', type: 'shell', script: 'exit 4', keep: true }], [edge('s', 'srv')]);
  run = await ends(broken.id, (await executor.start(broken.id)).id);
  assert.equal(run.status, 'failed'); assert.match(run.error, /꺼졌습니다/);
});

test('AI nodes send to the session a tag opened, one after the other in one chat; a new-session node has a chat of its own; a kept session is used again next run', async t => {
  const { executor, save, ends, opened, closed, chats } = setup(t, { reply: (chat, text) => text.startsWith('fail') ? 'no\n```ade-result\n{"outcome": "failed", "title": "메일 조회 실패"}\n```' : `answer ${chat.sent.length}\n\`\`\`ade-result\n{"outcome": "done", "title": "ok"}\n\`\`\`` });
  const flow = await save([
    { id: 's', type: 'start' },
    { id: 'open', type: 'session', tag: 'main', agent: 'claude', model: 'haiku', effort: 'low', folder: '/tmp', keep: true },
    { id: 'a1', type: 'ai', name: 'first', target: 'session', tag: 'main', prompt: 'look' },
    { id: 'a2', type: 'ai', name: 'second', target: 'session', tag: 'main', prompt: 'more after ${nodes.first.answer|firstline}' },
    { id: 'solo', type: 'ai', name: 'solo', target: 'new', agent: 'codex', folder: '/tmp', prompt: 'alone' }
  ], [edge('s', 'open'), edge('open', 'a1'), edge('open', 'a2'), edge('a1', 'solo')]);
  let run = await ends(flow.id, (await executor.start(flow.id)).id);
  assert.equal(run.status, 'done', run.error);
  const main = [...chats.values()].find(chat => chat.agent === 'claude') ?? null;
  assert.equal(opened.length, 2);
  assert.ok(run.nodes.a1.chat.chatId === run.nodes.a2.chat.chatId);
  assert.notEqual(run.nodes.solo.chat.chatId, run.nodes.a1.chat.chatId);
  assert.ok(closed.includes(run.nodes.solo.chat.chatId), 'a node\'s own session closes with the node');
  // The chats the scheduler opened load its issue tools with their session; any other chat does not.
  assert.deepEqual(executor.preload('p1', run.nodes.a1.chat.chatId), SESSION_PRELOAD);
  assert.deepEqual(executor.preload('p1', run.nodes.solo.chat.chatId), SESSION_PRELOAD);
  assert.equal(executor.preload('p1', 'a-chat-of-the-user'), null);
  assert.ok(SESSION_PRELOAD.scheduler.includes('sched_issue_result'));
  void main;
  // The second instruction waited for the first and read its answer; the result guide follows each.
  const sessionChat = run.nodes.a1.chat.chatId;
  assert.equal(run.nodes.a2.result.title, 'ok');
  assert.ok(run.vars !== undefined);
  // The kept session is opened again on the next run (same chat id).
  const again = await save([
    { id: 's', type: 'start' },
    { id: 'open', type: 'session', tag: 'main', agent: 'claude', folder: '/tmp', keep: true },
    { id: 'a1', type: 'ai', target: 'session', tag: 'main', prompt: 'look' }
  ], [edge('s', 'a1')], { id: flow.id });
  run = await ends(again.id, (await executor.start(again.id)).id);
  assert.equal(run.status, 'done', run.error); assert.equal(run.nodes.a1.chat.chatId, sessionChat);
  // An AI that reports failed fails the node, and so the run.
  const failing = await save([{ id: 's', type: 'start' }, { id: 'a', type: 'ai', target: 'new', agent: 'claude', folder: '/tmp', prompt: 'fail now' }], [edge('s', 'a')]);
  run = await ends(failing.id, (await executor.start(failing.id)).id);
  assert.equal(run.status, 'failed'); assert.match(run.error, /메일 조회 실패/);
});

test('a run a restart cut off goes on from the nodes that were running, with the values of the named nodes that had ended', { skip: !posix }, async t => {
  const { store, executor, save, ends } = setup(t);
  const flow = await save([
    { id: 's', type: 'start' }, { id: 'a', type: 'shell', name: 'a', script: 'echo first' }, { id: 'w', type: 'wait', mode: 'delay', delaySec: 1 },
    { id: 'v', type: 'set', assign: [{ var: 'got', value: '${nodes.a.output|trim}' }] }
  ], [edge('s', 'a'), edge('a', 'w'), edge('w', 'v')]);
  const cut = await store.record(flow.id, { id: 'run-cut-0001', workflowId: flow.id, trigger: 'button', status: 'running', startedAt: Date.now(), nodes: { s: { status: 'done' }, a: { status: 'done' }, w: { status: 'running' } } });
  const log = store.output(flow.id, cut.id, 'a'); await log.write('first\n'); await log.close();
  await executor.recover();
  const old = await store.run(flow.id, cut.id);
  assert.equal(old.status, 'interrupted'); assert.ok(old.resumedBy);
  const run = await ends(flow.id, old.resumedBy, 6000);
  assert.equal(run.status, 'done'); assert.equal(run.trigger, 'resume'); assert.equal(run.vars.got, 'first');
});

test('a scheduler folder from before workflows is moved aside whole on the first start', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-v1-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'scheduler');
  mkdirSync(path.join(folder, 'runs'), { recursive: true });
  writeFileSync(path.join(folder, 'commands.json'), '[]'); writeFileSync(path.join(folder, 'runs', 'x.jsonl'), '');
  const backups = [];
  const store = createSchedulerStore({ root: folder, now: () => Date.parse('2026-12-15T03:00:00Z'), onBackup: target => backups.push(target) });
  assert.deepEqual(await store.list(), []);
  const moved = readdirSync(root).filter(name => name.startsWith('scheduler-v1-backup-'));
  assert.equal(moved.length, 1); assert.equal(backups.length, 1);
  assert.ok(existsSync(path.join(root, moved[0], 'commands.json')) && existsSync(path.join(root, moved[0], 'runs', 'x.jsonl')));
  assert.deepEqual(readdirSync(folder), []);
});
