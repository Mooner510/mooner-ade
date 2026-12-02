// The orchestration mode on a running server (docs/ORCHESTRATOR.md): making an orchestrator, the internal project its chat lives in, what that
// project refuses, who may ask, and what survives a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const WebSocket = createRequire(new URL('../apps/local-server/package.json', import.meta.url))('ws');

async function boot(t, data) {
  const child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '' }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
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
  // A plugin's workspace session, the way the app relays it.
  let ids = 0;
  const until = async predicate => { const end = Date.now() + 20_000; while (Date.now() < end) { const index = messages.findIndex(predicate); if (index >= 0) return messages.splice(index, 1)[0]; await new Promise(resolve => setTimeout(resolve, 25)); } throw new Error('timeout'); };
  const plugin = name => {
    const send = (op, extra = {}) => child.send({ type: 'plugin/workspace', plugin: name, apiVersion: 1, generation: 'generation-one', op, ...extra });
    send('open', { session: 's1' });
    return async (action, input = {}) => { const id = ++ids; send('api', { session: 's1', id, action, input }); return until(message => message.type === 'plugin/workspace' && message.op === 'api-result' && message.id === id); };
  };
  return { origin, cookie, api, plugin, stop };
}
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
  await first.api('orch/create', { agent: 'cursor' }, 400);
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

  // The user's own actions only. A plugin an agent or a remote device speaks through cannot list, make or change an orchestrator.
  const stranger = first.plugin('example'), carrier = first.plugin('orchestrator');
  for (const action of ['orch/state', 'orch/create', 'orch/config/set', 'orch/delete', 'orch/tool']) assert.equal((await stranger(action, { id: made.id })).error.code, 'NOT_FOUND', action);
  for (const action of ['orch/state', 'orch/create', 'orch/delete']) assert.equal((await carrier(action, { id: made.id })).error.code, 'NOT_FOUND', `the built-in plugin only carries tool calls: ${action}`);
  // The tools are asked for by the built-in plugin with the chat's ids; the role is read from the chat's record.
  const tools = await carrier('orch/tools', { self: { projectId: empty.homeId, chatId: made.chatId } });
  assert.ok(tools.ok && Array.isArray(tools.value.tools), JSON.stringify(tools.error));
  assert.deepEqual((await carrier('orch/tools', { self: { projectId: empty.homeId, chatId: 'someone-else' } })).value, { tools: [] });
  assert.equal((await carrier('orch/tool', { self: { projectId: empty.homeId, chatId: 'someone-else' }, name: 'overview', args: {} })).error.code, 'FORBIDDEN');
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
