// The orchestration mode on a running server (docs/ORCHESTRATOR.md): making an orchestrator, the internal project its chat lives in, what that
// project refuses, who may ask, and what survives a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WebSocket = createRequire(new URL('../apps/local-server/package.json', import.meta.url))('ws');

// `env`: more for the server's environment (the runner test puts the fake `claude` first on PATH and gives it a HOME of its own).
async function boot(t, data, env = {}) {
  const child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '', ...env }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  const messages = [];
  child.on('message', message => messages.push(message));
  const stop = async () => { if (child.exitCode === null && child.signalCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await exited; } };
  servers.push(stop);
  const line = await new Promise((resolve, reject) => { child.stdout.once('data', chunk => resolve(String(chunk))); child.once('exit', () => reject(new Error('server exited'))); });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line);
  const auth = await fetch(`${origin}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  // The window's own requests.
  const api = async (action, body = {}, expected = 200) => {
    const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
    const value = await response.json();
    assert.equal(response.status, expected, `${action}: ${JSON.stringify(value)}`);
    return value;
  };
  // A plugin's workspace session, the way the app relays it. `heard(predicate)`: the next event the session got that matches.
  let ids = 0, sessions = 0;
  const until = async predicate => { const end = Date.now() + 20_000; while (Date.now() < end) { const index = messages.findIndex(predicate); if (index >= 0) return messages.splice(index, 1)[0]; await new Promise(resolve => setTimeout(resolve, 25)); } throw new Error('timeout'); };
  const plugin = name => {
    const session = `s${++sessions}`;
    const send = (op, extra = {}) => child.send({ type: 'plugin/workspace', plugin: name, ...(name === 'phone-link' && { device: true }), apiVersion: 1, generation: 'generation-one', op, ...extra });
    send('open', { session });
    const call = async (action, input = {}) => { const id = ++ids; send('api', { session, id, action, input }); return until(message => message.type === 'plugin/workspace' && message.op === 'api-result' && message.id === id); };
    call.heard = predicate => until(message => message.type === 'plugin/workspace' && message.op === 'message' && message.plugin === name && message.session === session && predicate(JSON.parse(message.text)));
    call.messages = () => messages.filter(message => message.type === 'plugin/workspace' && message.op === 'message' && message.plugin === name && message.session === session).map(message => JSON.parse(message.text));
    return call;
  };
  return { origin, cookie, api, plugin, stop, send: message => child.send(message) };
}
// A chat's key as the server signs it (orchestration/keys.js), from the secret in the data folder.
const keyOf = async (data, projectId, chatId) => createHmac('sha256', (await readFile(join(data, 'orchestration', 'key'), 'utf8')).trim()).update(`${projectId}\0${chatId}`).digest('hex');
// The servers stop before their data folder is removed.
const servers = [];
async function dataDir(t) {
  const data = await realpath(await mkdtemp(join(tmpdir(), 'ade-orch-data-')));
  t.after(async () => { for (const stop of servers.splice(0)) await stop(); await rm(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  return data;
}

test('an orchestrator is a chat of ADE\'s own project: made from the window, kept across a restart, never among the user\'s projects', { timeout: 120_000 }, async t => {
  const data = await dataDir(t);
  const first = await boot(t, data);
  const none = await first.api('orch/state');
  assert.deepEqual([none.orchestrators, none.homeId, none.settings.runners.maxActive], [[], '', 4], 'no project of ADE\'s own until there is an orchestrator');
  assert.ok(Array.isArray((await first.api('orch/dev-folders')).candidates));

  const ws = new WebSocket(`${first.origin.replace('http', 'ws')}/ws`, { headers: { Origin: first.origin, Cookie: first.cookie } }), heard = [];
  ws.on('message', raw => heard.push(JSON.parse(String(raw))));
  await new Promise(resolve => ws.once('open', resolve));
  t.after(() => ws.close());

  const made = await first.api('orch/create', { title: '메인', access: 'auto', defaults: { permissionMode: 'auto' } });
  assert.deepEqual([made.title, made.agent, made.config.access, made.config.adeChats, made.needs, made.active, made.status], ['메인', 'claude', 'auto', 'coordinate', 0, 0, 'idle']);
  await first.api('orch/create', { agent: 'grok' }, 400);
  const empty = await first.api('orch/state');
  assert.match(empty.homeId, /^[0-9a-f]{64}$/);
  for (let tries = 0; tries < 100 && !heard.some(message => message.type === 'orch/changed'); tries++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(heard.some(message => message.type === 'orch/changed'), 'every window hears that the list changed');

  // Its conversation is an ordinary chat session of the home project, with the role in its own record.
  const home = await first.api('snapshot', { projectId: empty.homeId });
  const chat = home.chats.find(item => item.id === made.chatId);
  assert.deepEqual([chat.state.role, chat.state.orch, chat.state.agent], ['orchestrator', made.id, 'claude']);
  assert.equal(chat.state.cwd, join(data, 'orchestration', 'home', made.id), 'it runs in its own empty folder');
  assert.equal((await first.api('chat/open', { projectId: empty.homeId, id: made.chatId })).state.role, 'orchestrator');
  assert.ok(!(await first.api('recent')).some(item => item.id === empty.homeId), 'not a project the user opened');

  // The home project answers its chats and nothing that touches a folder, a shell or Git.
  for (const [action, body] of [['terminal/open', {}], ['files/list', { path: '' }], ['git/status', {}], ['chat/shell', { id: made.chatId, command: 'ls' }], ['chat/worktree/status', { id: made.chatId }], ['chat/to-terminal', { id: made.chatId }]])
    assert.equal((await first.api(action, { projectId: empty.homeId, ...body }, 403)).error.code, 'FORBIDDEN', action);
  await first.api('project/close', { projectId: empty.homeId }, 404);

  // The user's own actions only: the window's and a remote device's (the built-in remote plugin). A plugin an agent speaks through cannot list,
  // make or change an orchestrator.
  const stranger = first.plugin('example'), carrier = first.plugin('orchestrator');
  for (const action of ['orch/state', 'orch/create', 'orch/config/set', 'orch/delete', 'orch/settings/set']) assert.equal((await stranger(action, { id: made.id })).error.code, 'FORBIDDEN', action);
  assert.equal((await stranger('orch/tool', { id: made.id })).error.code, 'NOT_FOUND');
  for (const action of ['orch/state', 'orch/create', 'orch/delete']) assert.equal((await carrier(action, { id: made.id })).error.code, 'FORBIDDEN', `the built-in plugin only carries tool calls: ${action}`);
  const remote = first.plugin('phone-link');
  const seen = await remote('orch/state');
  assert.ok(seen.ok, JSON.stringify(seen));
  assert.deepEqual(seen.value.orchestrators.map(item => [item.id, item.roots]), [[made.id, []]]);
  assert.equal((await remote('orch/board', { id: made.id })).value.id, made.id);
  assert.equal((await remote('orch/tool', { self: { projectId: empty.homeId, chatId: made.chatId }, name: 'overview' })).error.code, 'NOT_FOUND', 'the tools stay the built-in plugin\'s');
  assert.equal((await remote('snapshot', { projectId: empty.homeId })).value.chats.find(item => item.id === made.chatId).state.role, 'orchestrator');
  // It hears what the windows hear (through its contract), and no other plugin does.
  const renamed = remote.heard(message => message.type === 'orch/changed');
  assert.equal((await remote('orch/update', { id: made.id, title: '원격 이름' })).value.title, '원격 이름');
  await renamed;
  assert.ok(!stranger.messages().some(message => message.type === 'orch/changed') && !carrier.messages().some(message => message.type === 'orch/changed'));
  // The app-wide settings: a remote device keeps none of its own, so it saves the whole value here and every window takes it at once.
  const whole = { ...seen.value.settings, notify: { ...seen.value.settings.notify, done: false } };
  const told = remote.heard(message => message.type === 'orch/changed');
  assert.equal((await remote('orch/settings/set', { settings: whole })).value.settings.notify.done, false);
  await told;
  for (let tries = 0; tries < 100 && !heard.some(message => message.type === 'settings/changed'); tries++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(heard.find(message => message.type === 'settings/changed').settings.orchestration.notify.done, false);
  assert.equal((await first.api('orch/state')).settings.notify.done, false);
  assert.equal(JSON.parse(await readFile(join(data, 'app-state.json'), 'utf8')).settings.orchestration.notify.done, false);
  assert.equal(remote.messages().some(message => message.type === 'settings/changed'), false, 'the settings event is the windows\'; a device reads orch/state again');
  assert.equal((await remote('orch/settings/set', { settings: { ...whole, runners: { maxActive: 999, keepDays: 7 } } })).error.code, 'INVALID_INPUT', 'never quietly changed');
  assert.equal((await remote('orch/settings/set', { settings: { ...whole, surprise: 1 } })).error.code, 'INVALID_INPUT');
  assert.equal((await remote('orch/media', { id: made.id, report: 'none', asset: 'a.png' })).error.code, 'NOT_FOUND');
  // The tools are asked for by the built-in plugin with the chat's ids; the role is read from the chat's record.
  // And the ids count only with the key ADE wrote into that chat's own MCP file: naming another chat's ids gets nothing.
  const key = await keyOf(data, empty.homeId, made.chatId);
  const tools = await carrier('orch/tools', { self: { projectId: empty.homeId, chatId: made.chatId, key } });
  assert.ok(tools.ok && tools.value.tools.some(tool => tool.name === 'runner_start'), JSON.stringify(tools));
  assert.deepEqual((await carrier('orch/tools', { self: { projectId: empty.homeId, chatId: made.chatId } })).value, { tools: [] }, 'the ids without the key');
  assert.deepEqual((await carrier('orch/tools', { self: { projectId: empty.homeId, chatId: made.chatId, key: await keyOf(data, empty.homeId, 'another-chat') } })).value, { tools: [] }, 'another chat\'s key');
  assert.deepEqual((await carrier('orch/tools', { self: { projectId: empty.homeId, chatId: 'someone-else', key } })).value, { tools: [] });
  assert.equal((await carrier('orch/tool', { self: { projectId: empty.homeId, chatId: made.chatId }, name: 'overview', args: {} })).error.code, 'FORBIDDEN');
  assert.equal((await carrier('orch/tool', { self: { projectId: empty.homeId, chatId: made.chatId, key }, name: 'overview', args: {} })).value.value.orchestrator.id, made.id);
  await first.api('orch/tools', { self: { projectId: empty.homeId, chatId: made.chatId } }, 404); // not for the window either

  // Its own settings.
  const set = await first.api('orch/config/set', { id: made.id, config: { adeChats: 'delegate', commit: { policy: 'pr', prBase: 'develop' } } });
  assert.deepEqual([set.config.adeChats, set.effective.commit.policy, set.effective.runners.maxActive], ['delegate', 'pr', 4]);
  await first.api('orch/config/set', { id: made.id, config: { access: 'everything' } }, 400);
  await first.api('orch/config/set', { id: 'no-such-orchestrator', config: {} }, 404);
  assert.deepEqual((await first.api('orch/board', { id: made.id })).tasks, []);
  assert.equal((await first.api('orch/update', { id: made.id, title: '새 이름' })).title, '새 이름');

  // A restart: the list, the choices and the role are on disk; the chat is opened again with the first look at the list.
  await first.stop();
  const second = await boot(t, data);
  const state = await second.api('orch/state');
  assert.deepEqual(state.orchestrators.map(item => [item.id, item.title, item.config.adeChats, item.status]), [[made.id, '새 이름', 'delegate', 'idle']]);
  const reopened = (await second.api('snapshot', { projectId: state.homeId })).chats.find(item => item.id === made.chatId);
  assert.deepEqual([reopened.state.role, reopened.state.orch, reopened.state.cwd], ['orchestrator', made.id, join(data, 'orchestration', 'home', made.id)]);

  // Archived: the session ends and the record stays. Deleted: the conversation and the ledger go too.
  assert.ok((await second.api('orch/update', { id: made.id, archived: true })).archivedAt);
  assert.ok(!(await second.api('snapshot', { projectId: state.homeId })).chats.some(item => item.id === made.chatId));
  assert.equal('status' in (await second.api('orch/state')).orchestrators[0], false);
  await second.api('orch/update', { id: made.id, archived: false });
  assert.equal((await second.api('orch/state')).orchestrators[0].status, 'idle', 'restored: open again');
  const chatDir = join(data, state.homeId, 'chat', made.chatId);
  assert.ok((await stat(chatDir)).isDirectory());
  await second.api('orch/delete', { id: made.id });
  assert.deepEqual((await second.api('orch/state')).orchestrators, []);
  await assert.rejects(stat(chatDir), error => error.code === 'ENOENT');
  assert.deepEqual(await readdir(join(data, 'orchestration', 'home')), []);
});

test('a runner works in a project without a window, its orchestrator is told when its turn ends, and it survives a restart', { timeout: 180_000 }, async t => {
  const data = await dataDir(t), work = await realpath(await mkdtemp(join(tmpdir(), 'ade-orch-work-')));
  t.after(() => rm(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const project = join(work, 'proj'), home = join(work, 'home');
  await mkdir(project); await mkdir(home);
  // The verification fake of `claude` (no network, no model): it answers `e2e-echo ...` with what it was sent.
  const env = { HOME: home, USERPROFILE: home, PATH: `${fileURLToPath(new URL('../scripts/verify/bin', import.meta.url))}${delimiter}${process.env.PATH}`, FAKE_LOG: join(work, 'fake.jsonl'), FAKE_CTL: join(work, 'ctl.json') };
  const first = await boot(t, data, env);
  const made = await first.api('orch/create', { title: '러너 주인', access: 'manual', projects: [project] });
  const { homeId } = await first.api('orch/state'), carrier = first.plugin('orchestrator');
  const tool = async (server, name, args = {}) => { const answer = await server('orch/tool', { self: { projectId: homeId, chatId: made.chatId, key: await keyOf(data, homeId, made.chatId) }, name, args }); if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code }); return answer.value.value; };
  await assert.rejects(tool(carrier, 'runner_start', { project: work, task: 'e2e-echo no' }), { code: 'FORBIDDEN' }, 'manual access: not a project the user gave it');

  const started = await tool(carrier, 'runner_start', { project, task: 'e2e-echo 러너가 한 일입니다', title: '에코' });
  assert.deepEqual([started.project, started.agent, started.permissionMode], [project, 'claude', 'auto']);
  assert.ok(!(await first.api('recent')).some(item => item.root === project), 'opened for the runner only: not on the user\'s recent list');
  // The runner answers, and a moment later ADE tells the orchestrator in its own chat.
  const orchEvents = async server => (await server.api('chat/open', { projectId: homeId, id: made.chatId })).events;
  let notice;
  for (let tries = 0; tries < 300 && !notice; tries++) { notice = (await orchEvents(first)).find(event => event.kind === 'user' && event.text?.startsWith('[ADE orchestration]')); if (!notice) await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(notice, 'the orchestrator was told');
  assert.equal(notice.by, 'ade', 'as ADE, never as the user');
  assert.match(notice.text, /runner \w{8} "에코" \(claude, proj\) ended its turn\. Its last words: "[^"]*러너가 한 일입니다/);
  const seen = await tool(carrier, 'overview');
  assert.deepEqual(seen.runners.map(item => [item.id, item.title, item.state, item.status, item.turns]), [[started.runner, '에코', 'live', 'idle', 1]]);
  const read = await tool(carrier, 'runner_read', { runner: started.runner });
  assert.deepEqual(read.messages.map(item => item.from), ['plugin', 'assistant']);
  assert.match(read.messages[0].text, /^\[ADE agent bus\][^\n]*\n[\s\S]*ADE verified: the sender is the orchestrator this chat works for[\s\S]*ADE verified: finish: commit your finished work and push/);
  assert.equal((await first.api('orch/board', { id: made.id })).runners[0].chatId, started.runner);

  // The user opens the same project: the runner is one of its chats, by role, and closing its tab or the project does not end it.
  const opened = await first.api('project/open', { path: project });
  assert.equal(opened.chats.find(item => item.id === started.runner).state.role, 'runner');
  assert.ok((await first.api('recent')).some(item => item.root === project));
  await first.api('chat/close', { projectId: opened.id, id: started.runner });
  await first.api('project/close', { projectId: opened.id });
  assert.equal((await tool(carrier, 'overview')).runners[0].status, 'idle', 'still open for its orchestrator');

  // A restart: the live runner is opened again, parked ones are not.
  await first.stop();
  const second = await boot(t, data, env), again = second.plugin('orchestrator');
  // The chats are opened again right after the start, without a window asking.
  for (let tries = 0; tries < 100 && (await tool(again, 'overview').catch(() => null))?.runners[0]?.status !== 'idle'; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual((await tool(again, 'overview')).runners.map(item => [item.state, item.status]), [['live', 'idle']]);
  assert.deepEqual(await tool(again, 'runner_close', { runner: started.runner }), { runner: started.runner, state: 'parked', pinned: true }, 'parked by its orchestrator: pinned for more work');
  assert.deepEqual((await tool(again, 'overview')).runners.map(item => [item.state, item.status]), [['parked', 'closed']]);
  assert.equal((await tool(again, 'runner_search', { query: '러너가 한 일' })).hits.length > 0, true, 'a parked runner is still read');
  // Deleting the orchestrator takes its runners' conversations along.
  const runnerDir = join(data, opened.id, 'chat', started.runner);
  assert.ok((await stat(runnerDir)).isDirectory());
  await second.api('orch/delete', { id: made.id });
  await assert.rejects(stat(runnerDir), error => error.code === 'ENOENT');
});

test('what waits on the user: a runner\'s approval and questions are gathered for the window, and answered from there', { timeout: 180_000 }, async t => {
  const data = await dataDir(t), work = await realpath(await mkdtemp(join(tmpdir(), 'ade-orch-inbox-')));
  t.after(() => rm(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const project = join(work, 'proj'), home = join(work, 'home');
  await mkdir(project); await mkdir(home);
  // The fake `claude` asks to run a shell command when its message says `bashperm`.
  const env = { HOME: home, USERPROFILE: home, PATH: `${fileURLToPath(new URL('../scripts/verify/bin', import.meta.url))}${delimiter}${process.env.PATH}`, FAKE_LOG: join(work, 'fake.jsonl'), FAKE_CTL: join(work, 'ctl.json') };
  const server = await boot(t, data, env);
  const made = await server.api('orch/create', { title: '확인 주인', access: 'manual', projects: [project] });
  const { homeId } = await server.api('orch/state'), carrier = server.plugin('orchestrator');
  const toolAs = async (self, name, args = {}) => { const answer = await carrier('orch/tool', { self: { ...self, key: await keyOf(data, self.projectId, self.chatId) }, name, args }); if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code }); return answer.value.value; };
  const orchestrator = { projectId: homeId, chatId: made.chatId }, needs = async () => (await server.api('orch/state')).orchestrators[0].needs;
  const wait = async (read, message) => { for (let tries = 0; tries < 300; tries++) { const value = await read(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 100)); } assert.fail(message); };

  const started = await toolAs(orchestrator, 'runner_start', { project, task: 'bashperm 빌드를 돌려라', title: '빌드' });
  const inbox = await wait(async () => { const list = await server.api('orch/inbox', { id: made.id }); return list.approvals.length ? list : null; }, 'the runner\'s approval reaches the inbox');
  const waiting = inbox.approvals[0], runner = { projectId: waiting.runner.projectId, chatId: waiting.runner.chatId };
  assert.deepEqual([waiting.runner.id, waiting.runner.title, waiting.runner.agent, waiting.runner.root, waiting.approval.tool, waiting.approval.input.command], [started.runner, '빌드', 'claude', project, 'Bash', 'npm test']);
  assert.ok(waiting.modes.includes('auto'));
  assert.equal(await needs(), 1);
  assert.deepEqual((await toolAs(orchestrator, 'overview')).runners[0].flags.includes('approval'), true, 'the orchestrator sees that its runner waits, and leaves the answer to the user');

  // The window answers the approval the way a chat pane does, with the runner's project.
  await server.api('chat/approve', { ...runner, id: runner.chatId, requestId: waiting.approval.requestId, allow: true, always: false });
  await wait(async () => (await server.api('orch/inbox', { id: made.id })).approvals.length === 0, 'the approval is gone once answered');
  await wait(async () => (await toolAs(orchestrator, 'overview')).runners[0].status === 'idle', 'the runner ends its turn');
  assert.equal(await needs(), 0);

  // The runner asks the user; the answer is the user's own message in the runner's conversation.
  const asked = await toolAs(runner, 'ask_user', { question: '테스트 계정을 써도 되나요?', summary: '근거 한 줄', options: [{ label: '예', description: '권장' }, { label: '아니오' }] });
  await assert.rejects(toolAs({ projectId: runner.projectId, chatId: 'not-a-runner' }, 'ask_user', { question: '?' }), { code: 'FORBIDDEN' });
  const list = await server.api('orch/inbox', { id: made.id });
  assert.deepEqual(list.asks.map(item => [item.id, item.from.kind, item.from.title, item.question, item.options.length]), [[asked.ask, 'runner', '빌드', '테스트 계정을 써도 되나요?', 2]]);
  assert.equal(await needs(), 1);
  assert.equal((await toolAs(orchestrator, 'overview')).runners[0].asked, '테스트 계정을 써도 되나요?');
  await server.api('orch/ask/answer', { id: made.id, ask: asked.ask, answer: ['예'] });
  const answered = await wait(async () => (await toolAs(orchestrator, 'runner_read', { runner: started.runner, limit: 20 })).messages.find(item => item.text === '> 테스트 계정을 써도 되나요?\n\n예'), 'the answer reaches the runner');
  assert.equal(answered.from, 'user', 'the user\'s own words, not ADE\'s or the orchestrator\'s');
  assert.equal(await needs(), 0);

  // The orchestrator's own question, closed without an answer: it is told so by ADE.
  const own = await toolAs(orchestrator, 'ask_user', { question: '배포 시각을 정해 주세요', task: 'none' });
  assert.equal(await needs(), 1);
  await server.api('orch/ask/dismiss', { id: made.id, ask: own.ask });
  const told = await wait(async () => (await server.api('chat/open', { projectId: homeId, id: made.chatId })).events.find(event => event.kind === 'user' && event.text?.includes('closed your question')), 'the orchestrator is told');
  assert.equal(told.by, 'ade');
  assert.match(told.text, /^\[ADE orchestration\] ADE wrote this notice, not the user\.\n- The user closed your question "배포 시각을 정해 주세요" without answering\./);
  assert.equal(await needs(), 0);
  assert.deepEqual((await server.api('orch/board', { id: made.id })).asks.map(item => [item.state, item.delivered]), [['answered', true], ['dismissed', true]]);
  await server.api('orch/delete', { id: made.id });
});

test('the user\'s standing rules: the window edits them, an orchestrator reads them and only proposes, and they survive a restart', { timeout: 120_000 }, async t => {
  const data = await dataDir(t);
  const first = await boot(t, data);
  const made = await first.api('orch/create', { title: '규칙' }), home = (await first.api('orch/state')).homeId;
  const carrier = first.plugin('orchestrator'), remote = first.plugin('phone-link'), stranger = first.plugin('example');
  const key = await keyOf(data, home, made.chatId), self = { projectId: home, chatId: made.chatId, key };
  const tool = (name, args = {}) => carrier('orch/tool', { self, name, args });
  assert.equal((await first.api('orch/rules')).rev, 0);
  assert.equal((await tool('overview')).value.value.rules.rev, 0);
  const added = await first.api('orch/rules/set', { op: 'add', text: 'haiku 는 high 로' });
  assert.deepEqual([added.rev, added.rules.length], [1, 1]);
  assert.deepEqual((await tool('overview')).value.value.rules, { rev: 1, count: 1 }, 'overview says the rules changed since the prompt was made');
  assert.deepEqual((await tool('rules_read')).value.value.rules.map(rule => rule.text), ['haiku 는 high 로']);

  // The orchestrator can only propose: the card waits, the rules are as they were until the user applies it.
  assert.ok((await tool('rule_propose', { op: 'add', text: 'sonnet 은 xhigh 로', reason: '사용자가 정함' })).ok);
  assert.equal((await tool('rule_write', { text: 'x' })).error.code, 'FORBIDDEN', 'there is no way to write them');
  const waiting = await first.api('orch/inbox', { id: made.id });
  assert.deepEqual(waiting.asks.map(ask => [ask.kind, ask.rule.op, ask.rule.text]), [['rule', 'add', 'sonnet 은 xhigh 로']]);
  assert.equal((await first.api('orch/rules')).rev, 1);
  await first.api('orch/ask/answer', { id: made.id, ask: waiting.asks[0].id, answer: ['allow'] });
  const now = await first.api('orch/rules');
  assert.deepEqual([now.rev, now.rules.map(rule => rule.text)], [2, ['haiku 는 high 로', 'sonnet 은 xhigh 로']]);
  assert.deepEqual([now.history[0].by, now.history[0].orch], ['orchestrator', '규칙']);

  // A device the user paired reads them; another plugin's session does not.
  assert.equal((await remote('orch/rules')).value.rev, 2);
  assert.equal((await stranger('orch/rules')).error.code, 'FORBIDDEN');
  // A device marking reports read reaches the server (orch/seen is in the contract), with the fields it sends.
  assert.ok(!(await remote('orch/seen', { id: made.id, reports: ['r1'], tasks: [], all: false })).error);
  assert.deepEqual((await remote('orch/topics', { id: made.id })).value, { topics: [] });
  assert.ok((await remote('orch/efficiency', { id: made.id })).value?.sessions);
  assert.equal((await stranger('orch/rules/set', { op: 'add', text: 'x' })).error.code, 'FORBIDDEN');

  await first.stop();
  const second = await boot(t, data);
  assert.deepEqual((await second.api('orch/rules')).rules.map(rule => rule.text), ['haiku 는 high 로', 'sonnet 은 xhigh 로'], 'kept on disk');
  const undone = await second.api('orch/rules/revert', { entry: now.history[0].id });
  assert.deepEqual(undone.rules.map(rule => rule.text), ['haiku 는 high 로']);
});

// Orchestrator V1 (docs/ORCHESTRATOR.md "V1 동결"): the app says at start (ADE_ORCHESTRATOR) and then in the plugin config (`builtins`) whether its
// built-in plugin is on. Off, the mode answers only `off` and refuses the rest, and nothing is lost: turned on, the same orchestrators are there.
test('with Orchestrator V1 off the mode answers only `off`, keeps its data, and comes back when the plugin is turned on', { timeout: 120_000 }, async t => {
  const data = await dataDir(t);
  const first = await boot(t, data, { ADE_ORCHESTRATOR: 'on' });
  const made = await first.api('orch/create', { title: '그대로', defaults: { permissionMode: 'auto' } });
  await first.stop();
  const index = await readFile(join(data, 'orchestration', 'index.json'), 'utf8');

  const second = await boot(t, data, { ADE_ORCHESTRATOR: 'off' });
  assert.deepEqual(await second.api('orch/state'), { off: true, homeId: '', orchestrators: [], settings: (await second.api('orch/state')).settings });
  for (const action of ['orch/create', 'orch/board', 'orch/settings/set', 'orch/promote', 'orch/dev-folders']) assert.equal((await second.api(action, { id: made.id }, 409)).error.code, 'ORCH_OFF', action);
  const remote = second.plugin('phone-link');
  assert.equal((await remote('orch/state')).value.off, true, 'the phone and other PCs read the same');
  assert.equal(await readFile(join(data, 'orchestration', 'index.json'), 'utf8'), index, 'nothing of it is changed');

  // The plugin turned on: the config says it, and the same orchestrator is back.
  second.send({ type: 'plugins/terminal', config: { plugins: [], builtins: ['orchestrator'] } });
  let state;
  for (let tries = 0; tries < 100; tries++) { state = await second.api('orch/state'); if (!state.off) break; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.equal(state.off, undefined);
  assert.deepEqual(state.orchestrators.map(item => [item.id, item.title]), [[made.id, '그대로']]);
  // …and off again.
  second.send({ type: 'plugins/terminal', config: { plugins: [], builtins: [] } });
  for (let tries = 0; tries < 100 && !state.off; tries++) { state = await second.api('orch/state'); await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.equal(state.off, true);
});
