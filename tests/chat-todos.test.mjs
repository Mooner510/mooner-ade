import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { createChatProtocol } from '../apps/local-server/src/chat-rpc.js';
import { cleanTodos, isTodoTool, TODO_TOOL, todoMcpDefinition } from '../apps/local-server/src/chat-todos.js';
import { chatMcpServers, setAgentMcpServers } from '../apps/local-server/src/terminal-sessions.js';
import { isTodoTool as webTodoTool, todoLine, workLine } from '../apps/web/src/chat-model.ts';

const until = async (predicate, what) => { for (let i = 0; i < 500; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(what); };
const item = (content, status) => ({ content, status });
const states = list => list?.map(entry => `${entry.text}:${entry.state}`).join(' ') ?? null;

test('a list from any agent becomes one shape, with one step running', () => {
  assert.equal(states(cleanTodos([item(' 읽기 \n 하기', 'completed'), item('고치기', 'in_progress'), item('또', 'in_progress'), item('', 'pending'), null, item('끝', 'odd')])), '읽기 하기:done 고치기:doing 또:todo 끝:todo');
  assert.equal(states(cleanTodos([{ step: 'codex', status: 'inProgress' }])), 'codex:doing');
  assert.deepEqual(cleanTodos([]), []);
  assert.equal(cleanTodos('x'), null);
  assert.equal(cleanTodos(Array.from({ length: 50 }, () => item('x'.repeat(500), 'pending'))).length, 30);
  for (const check of [isTodoTool, webTodoTool]) {
    for (const name of ['mcp__ade_todo__todo_write', 'todo_write', 'TodoWrite', 'ade_todo: todo_write']) assert.ok(check(name), name);
    for (const name of ['Write', 'Bash', 'my_autotodowrite', 'todo_read']) assert.ok(!check(name), name);
  }
});

test('what the one line says', () => {
  const list = cleanTodos([item('a', 'completed'), item('b', 'in_progress'), item('c', 'pending')]);
  const said = (...args) => { const line = todoLine(...args); return line && `${line.phase} ${line.count} ${line.text}`; };
  assert.equal(said(list, 'working'), 'running 2/3 b');
  assert.equal(said(list, 'attention'), 'waiting 2/3 b');
  assert.equal(said(list, 'idle'), 'paused 멈춤 2개 남음', 'nothing runs, so nothing is said to run');
  assert.equal(said(list, 'idle', 1), 'waiting 2/3 b', 'a background job will go on with it');
  assert.equal(said(list, 'working', 1, false), 'paused 멈춤 2개 남음', 'a new request does not restart an old list');
  assert.equal(said(cleanTodos([item('a', 'completed'), item('b', 'pending')]), 'working'), 'running 2/2 b', 'between two steps the next one is named');
  assert.equal(said(cleanTodos([item('a', 'completed')]), 'working'), 'done 완료 1 / 1 단계');
  assert.equal(said(cleanTodos([item('a', 'completed')]), 'idle'), 'done 완료 1 / 1 단계');
  assert.equal(said(null, 'working'), null);
});

test('progress follows the displayed step and keeps completed progress when paused', () => {
  const listAt = index => cleanTodos(Array.from({ length: 6 }, (_, i) => item(String(i + 1), i < index ? 'completed' : i === index ? 'in_progress' : 'pending')));
  for (const index of [0, 3, 5]) {
    const line = todoLine(listAt(index), 'working');
    assert.equal(line.count, `${index + 1}/6`);
    assert.equal(line.value, index + 1);
  }
  assert.equal(todoLine(listAt(5), 'idle').value, 5);
  assert.equal(todoLine(listAt(6), 'idle').value, 6);
});

test('steps, subagents and jobs share one line, and what needs a look comes first', () => {
  const steps = todoLine(cleanTodos([item('a', 'completed'), item('b', 'in_progress')]), 'working');
  const agent = (id, status, more = {}) => ({ id, status, description: `일 ${id}`, ...more }), job = { job: true };
  const said = (line, agents, waiting = [], seen = []) => { const out = workLine(line, agents, new Set(waiting), new Set(seen)); return out && `${out.tone} ${out.head} / ${out.text} / ${out.agents} ${out.jobs}`; };
  assert.equal(said(steps, [agent('1', 'running'), agent('2', 'done'), agent('3', 'running', job)]), 'running 2/2 / b / 1 1', 'only what runs is counted');
  assert.equal(said(steps, [agent('1', 'running'), agent('2', 'running')], ['2']), 'approval 승인 대기 / 일 2 / 2 0');
  assert.equal(said(steps, [agent('1', 'error'), agent('2', 'error')]), 'error 오류 / 일 1 외 1개 / 0 0');
  assert.equal(said(steps, [agent('1', 'error')], [], ['1']), 'running 2/2 / b / 0 0', 'a failure that was looked at gives the line back');
  assert.equal(said(null, [agent('1', 'running'), agent('2', 'done')]), 'running null / 일 1 / 1 0');
  assert.equal(said(null, [agent('1', 'running'), agent('2', 'running', job), agent('3', 'running', job)]), 'running null / 실행 중 / 1 2');
  assert.equal(said(null, [agent('1', 'done'), agent('2', 'done', job)]), 'done null / 모두 완료 / 1 1');
  assert.equal(said(null, [agent('1', 'done'), agent('2', 'stopped')]), 'stopped null / 완료 1, 중단 1 / 2 0');
  assert.equal(said(null, []), null);
  const background = [agent('a', 'running'), agent('b', 'running'), agent('t', 'running', job)];
  const runningCounts = (agents, asking = []) => {
    const line = workLine(steps, agents, new Set(asking), new Set());
    return [line.runningAgents, line.runningJobs];
  };
  assert.deepEqual(runningCounts(background), [2, 1]);
  assert.deepEqual(runningCounts(background, ['a', 'b']), [0, 1], 'waiting agents leave the terminal spinner running');
  assert.deepEqual(runningCounts(background, ['t']), [2, 0], 'a waiting terminal leaves the agent spinner running');
  assert.deepEqual(runningCounts([agent('a', 'done'), agent('t', 'error', job)]), [0, 0]);
});

test('Codex and ACP plans arrive as the same list', () => {
  const run = (agent, message) => { const events = [], protocol = createChatProtocol(agent, { write: async () => {}, emit: event => events.push(event) }); protocol.handle(message); protocol.dispose(); return states(cleanTodos(events.find(event => event.kind === 'todos')?.list)); };
  assert.equal(run('codex', { method: 'turn/plan/updated', params: { turnId: 't', plan: [{ step: 'a', status: 'completed' }, { step: 'b', status: 'inProgress' }] } }), 'a:done b:doing');
  assert.equal(run('grok', { method: 'session/update', params: { update: { sessionUpdate: 'plan', entries: [{ content: 'a', status: 'in_progress', priority: 'high' }] } } }), 'a:doing');
});

test('the chat keeps the list through a stop and a restart, and lets it go when it is over', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-todos-'));
  const events = [], views = [], options = { directory, id: 'todos', cwd: directory, env: {}, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-todos.mjs', import.meta.url))], onEvent: event => events.push(event), onState: view => views.push(view) };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const results = () => events.filter(event => event.kind === 'result').length;
  const say = async steps => { const before = results(); await session.send(typeof steps === 'string' ? steps : JSON.stringify(steps)); await until(() => results() > before && session.state().status === 'idle', 'the turn did not end'); };
  const open = [item('a', 'completed'), item('b', 'in_progress'), item('c', 'pending')];
  await say([{ todos: open }, { todos: [item('subagent', 'in_progress')], parent: 'agent1' }]);
  assert.equal(states(session.state().todos), 'a:done b:doing c:todo', "a subagent's own list is not the chat's");
  await session.close(); session = await openChatSession(options);
  assert.equal(states(session.state().todos), 'a:done b:doing c:todo', 'kept over a restart');
  await say('잠깐 질문');
  assert.equal(states(session.state().todos), 'a:done b:doing c:todo', 'a question in between leaves it');
  await say('다른 일');
  assert.equal(session.state().todos, null, 'a whole request passed without a word about it');
  await say([{ name: 'TodoWrite', todos: open }]);
  assert.equal(states(session.state().todos), 'a:done b:doing c:todo', "Claude's own tool counts too");
  await say([{ todos: open.map(entry => ({ ...entry, status: 'completed' })) }]);
  assert.equal(states(session.state().todos), 'a:done b:done c:done', 'the finished list is visible while idle');
  await session.close(); session = await openChatSession(options);
  assert.equal(states(session.state().todos), 'a:done b:done c:done', 'finishing is retained across restart');
  await say('새 질문');
  assert.equal(session.state().todos, null, 'the next request clears the finished list');

  const last = [item('a', 'completed'), item('b', 'in_progress')];
  await say([{ todos: last }]);
  assert.equal(states(session.state().todos), 'a:done b:done', 'a clean reply can finish its last active step');
  for (const end of [{ resultStatus: 'failed' }, { resultStatus: 'interrupted' }, { toolError: true }]) {
    await say([{ todos: last }, end]);
    assert.equal(states(session.state().todos), 'a:done b:doing', 'an error or interrupt preserves partial completion');
    assert.equal(session.state().todosActive, false);
  }
  views.length = 0;
  await say('상관없는 질문');
  assert.ok(views.some(view => view.status === 'working' && states(view.todos) === 'a:done b:doing'));
  assert.ok(views.every(view => !view.todosActive), 'an unrelated turn does not activate or complete the old list');
  assert.equal(states(session.state().todos), 'a:done b:doing');
  await say([{ todos: [item('a', 'completed'), item('b', 'pending')] }]);
  assert.equal(states(session.state().todos), 'a:done b:todo', 'a pending last step stays pending after a successful reply');
  await say([{ todos: last }]);
  assert.equal(states(session.state().todos), 'a:done b:done', 'an explicit list update can resume the work');

  await say([{ todos: open }]);
  await session.reset();
  assert.equal(session.state().todos, null, '/clear');
});

test('ordinary chats get the tool, without a prompt; runners, orchestrators and scheduler steps do not', t => {
  t.after(() => setAgentMcpServers([]));
  setAgentMcpServers([{ name: 'ade_todo', command: 'node', args: ['chat-todos.js'], chatOnly: true, autoApprove: true }]);
  const names = context => chatMcpServers({ chatId: 'c', projectId: 'p', agent: 'claude', ...context }).map(server => server.name);
  assert.deepEqual(names({}), ['ade_todo']);
  for (const context of [{ role: 'runner' }, { role: 'orchestrator' }, { agent: 'scheduler' }]) assert.deepEqual(names(context), []);
});

test('the tool answers over stdio too, and refuses what is no list', async t => {
  assert.equal((await todoMcpDefinition.call('todo_write', { todos: 'x' })).isError, true);
  await assert.rejects(todoMcpDefinition.call('other', {}));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../apps/local-server/src/chat-todos.js', import.meta.url))]);
  t.after(() => child.kill());
  let out = ''; child.stdout.on('data', chunk => { out += chunk; });
  for (const [id, method, params] of [[1, 'tools/list', {}], [2, 'tools/call', { name: 'todo_write', arguments: { todos: [item('a', 'pending')] } }]]) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  await until(() => out.split('\n').length > 2, 'no answer over stdio');
  const replies = out.trim().split('\n').map(line => JSON.parse(line)), of = id => replies.find(reply => reply.id === id).result;
  assert.equal(of(1).tools[0].name, TODO_TOOL.name);
  assert.equal(of(2).content[0].text, 'Shown.');
});
