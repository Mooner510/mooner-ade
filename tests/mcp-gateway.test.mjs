import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMcpGateway } from '../apps/local-server/src/mcp-gateway.js';
import { chatLaunchFiles } from '../apps/local-server/src/chat-launch-files.js';
import { cursorMcpServers } from '../apps/local-server/src/chat-rpc.js';
import { chatMcpServers, mcpHttpHeaders, mcpServers, setAgentMcpServers, setMcpGateway } from '../apps/local-server/src/terminal-sessions.js';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-mcp-server.mjs');
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (test, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await new Promise(resolve => setTimeout(resolve, 25)); } return false; };
const SERVER = { name: 'fake_tools', command: process.execPath, args: [FAKE] };

async function up(t, options = {}) {
  const gateway = createMcpGateway({ env: () => ({ ...process.env, FAKE_MCP_ENV: 'from-plugin' }), ...options });
  const link = await gateway.start();
  t.after(() => gateway.close());
  gateway.sync([SERVER]);
  const post = (name, body, { cwd, token = link.token } = {}) => fetch(`http://127.0.0.1:${link.port}/mcp/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(cwd && { 'x-ade-cwd': encodeURIComponent(cwd) }) }, body: JSON.stringify(body) }).then(async response => ({ status: response.status, body: response.status === 202 ? null : await response.json().catch(() => null) }));
  const where = async (cwd, id = 1) => JSON.parse((await post('fake_tools', { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'where', arguments: {} } }, { cwd })).body.result.content[0].text);
  return { gateway, link, post, where };
}
const folder = t => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-gw-'))); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('chats in one folder share one server process, another folder gets its own, and the server runs in the chat\'s folder', async t => {
  const { where, gateway } = await up(t), one = folder(t), two = folder(t);
  const first = await where(one), second = await where(one), other = await where(two);
  assert.equal(first.pid, second.pid, 'one process for both chats');
  assert.notEqual(first.pid, other.pid);
  assert.deepEqual([first.cwd, other.cwd], [one, two], 'servers read the folder they run in');
  assert.equal(first.env, 'from-plugin');
  assert.equal(first.meta, null, 'the server is told nothing about the chat');
  assert.equal(gateway.running(), 2);
});

test('a tools/call carries the asking chat as _meta["ade/chat"], from ADE\'s headers only', async t => {
  const { gateway, link } = await up(t), cwd = folder(t);
  const call = (headers, params = {}) => fetch(`http://127.0.0.1:${link.port}/mcp/fake_tools`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${link.token}`, 'x-ade-cwd': encodeURIComponent(cwd), ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'where', arguments: {}, ...params } }) }).then(async response => JSON.parse((await response.json()).result.content[0].text).meta);
  assert.deepEqual(await call({ 'x-ade-chat': 'c-1', 'x-ade-project': 'p1', 'x-ade-agent': 'claude' }), { 'ade/chat': { id: 'c-1', projectId: 'p1', agent: 'claude' } });
  assert.deepEqual(await call({}, { _meta: { 'ade/chat': { id: 'forged', projectId: 'p9' }, progressToken: 7 } }), { progressToken: 7 }, 'a claim made in the call is dropped');
  assert.equal(await call({ 'x-ade-chat': 'c1' }), null, 'without the project nothing is added');
  assert.equal(gateway.running(), 1);
});

test('initialize and tools/list come from the server, ping is answered at once, notifications need no answer', async t => {
  const { post } = await up(t), cwd = folder(t);
  const init = await post('fake_tools', { jsonrpc: '2.0', id: 'a', method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { cwd });
  assert.deepEqual([init.body.id, init.body.result.serverInfo.name, init.body.result.instructions], ['a', 'fake', 'fake instructions']);
  const tools = await post('fake_tools', { jsonrpc: '2.0', id: 7, method: 'tools/list' }, { cwd });
  assert.deepEqual([tools.body.id, tools.body.result.tools[0].name], [7, 'where'], 'the chat\'s own id comes back');
  assert.equal((await post('fake_tools', { jsonrpc: '2.0', id: 8, method: 'ping' }, { cwd })).body.result !== undefined, true);
  assert.equal((await post('fake_tools', { jsonrpc: '2.0', method: 'notifications/initialized' }, { cwd })).status, 202);
  assert.equal((await post('fake_tools', { jsonrpc: '2.0', id: 9, method: 'nope' }, { cwd })).body.error.code, -32601, 'the server\'s own error goes back');
  assert.equal((await post('nobody', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { cwd })).body.error.message, 'Unknown MCP server.');
});

test('concurrent calls from different chats get their own answers', async t => {
  const { post } = await up(t), cwd = folder(t);
  const answers = await Promise.all([1, 2, 3, 4, 5, 6].map(id => post('fake_tools', { jsonrpc: '2.0', id: `chat-${id}`, method: 'tools/call', params: { name: 'where', arguments: {} } }, { cwd })));
  assert.deepEqual(answers.map(answer => answer.body.id), ['chat-1', 'chat-2', 'chat-3', 'chat-4', 'chat-5', 'chat-6']);
  assert.equal(new Set(answers.map(answer => JSON.parse(answer.body.result.content[0].text).pid)).size, 1);
});

test('a server nobody calls is stopped, and the next call starts it again; a crash costs one call', async t => {
  const { where, post, gateway } = await up(t, { idleMs: 150 }), cwd = folder(t);
  const first = await where(cwd);
  assert.ok(await until(() => !alive(first.pid)), 'the idle server is gone');
  assert.equal(gateway.running(), 0);
  const second = await where(cwd);
  assert.notEqual(second.pid, first.pid);
  const crashed = await post('fake_tools', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'where', arguments: { crash: true } } }, { cwd });
  assert.equal(crashed.body.error.code, -32603, 'the call that was in flight gets an error, not a hang');
  assert.notEqual((await where(cwd)).pid, second.pid, 'the next call starts it again');
});

test('a server that does not start answers with its error and is tried again; a wrong token gets nothing', async t => {
  const { gateway, post } = await up(t, { startTimeoutMs: 1500 });
  gateway.sync([{ name: 'fake_tools', command: process.execPath, args: ['-e', "process.stderr.write('no config'); process.exit(2)"] }]);
  const failed = await post('fake_tools', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { cwd: folder(t) });
  assert.match(failed.body.error.message, /fake_tools/);
  assert.equal((await post('fake_tools', { jsonrpc: '2.0', id: 1, method: 'ping' }, { token: 'f'.repeat(48) })).status, 403);
});

test('tools the user turned off are left out of tools/list and cannot be called, whichever chat asks', async t => {
  const { post, gateway } = await up(t), cwd = folder(t);
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'where', arguments: {} } };
  const hide = { 'x-ade-hide': encodeURIComponent('where\nother') };
  const url = `http://127.0.0.1:${gateway.http('fake_tools').url.split(':')[2].split('/')[0]}/mcp/fake_tools`;
  const withHeader = (body, headers) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${gateway.http('fake_tools').token}`, 'x-ade-cwd': encodeURIComponent(cwd), ...headers }, body: JSON.stringify(body) }).then(response => response.json());
  assert.deepEqual((await withHeader({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, hide)).result.tools, []);
  assert.equal((await withHeader(call, hide)).error.code, -32602);
  assert.equal((await withHeader({ ...call, id: 3 }, {})).result.content.length, 1, 'another chat without the header still sees it');
  assert.equal((await post('fake_tools', { jsonrpc: '2.0', id: 4, method: 'tools/list' }, { cwd })).body.result.tools.length, 1);
});

test('a plugin update (a changed command) or removal stops the running server', async t => {
  const { where, gateway } = await up(t), cwd = folder(t);
  const first = await where(cwd);
  gateway.sync([{ ...SERVER, args: [FAKE, 'again'] }]);
  assert.ok(await until(() => !alive(first.pid)), 'the old command is stopped');
  assert.notEqual((await where(cwd)).pid, first.pid);
  const second = await where(cwd);
  gateway.sync([]);
  assert.ok(await until(() => !alive(second.pid)));
  assert.equal(gateway.running(), 0);
});

test('the gateway keeps its port and token across a restart, so a chat that outlived the server still reaches it', async t => {
  const linkFile = path.join(folder(t), 'gateway.json');
  const first = createMcpGateway(), link = await first.start({ linkFile });
  first.close();
  const second = createMcpGateway(), again = await second.start({ linkFile });
  t.after(() => second.close());
  assert.deepEqual(again, link);
  assert.equal(fs.statSync(linkFile).mode & 0o777, 0o600);
});

test('chats get a shared server as a URL with their folder; chat-only servers, terminals and chats without a folder keep their command', async t => {
  const root = folder(t), cwd = folder(t);
  const gateway = createMcpGateway();
  await gateway.start();
  t.after(() => { setMcpGateway(null); setAgentMcpServers([]); gateway.close(); });
  setAgentMcpServers([{ ...SERVER, disabledTools: ['x'] }, { name: 'agent_bus', command: '/node', args: ['/p/mcp.mjs'], chatOnly: true }, { name: 'plain', command: process.execPath, args: [FAKE] }, { name: 'own_http', command: '/node', args: ['/p/s.js'], http: { url: 'http://127.0.0.1:1/mcp', token: 'a'.repeat(48) } }]);
  gateway.sync(mcpServers());
  setMcpGateway(gateway);
  const [shared, bus, plain, ownHttp] = chatMcpServers({ chatId: 'c1', projectId: 'p1', agent: 'claude', cwd });
  assert.ok(plain.http, 'a server shares without saying so');
  assert.equal(ownHttp.http.url, 'http://127.0.0.1:1/mcp', 'a server with its own HTTP address keeps it');
  assert.equal(shared.http.url, `http://127.0.0.1:${gateway.http('fake_tools').url.split(':')[2].split('/')[0]}/mcp/fake_tools`);
  assert.equal(shared.env, undefined, 'no chat environment: the process is shared');
  assert.deepEqual(Object.keys(mcpHttpHeaders(shared)).sort(), ['Authorization', 'X-Ade-Agent', 'X-Ade-Chat', 'X-Ade-Cwd', 'X-Ade-Hide', 'X-Ade-Project'], 'the chat\'s ids ride on each call, never its key');
  assert.equal(bus.http, undefined, 'a chat-only server is never shared');
  assert.equal(chatMcpServers({ chatId: 'c1', projectId: 'p1', agent: 'claude' })[0].http, undefined, 'no folder, no sharing');
  fs.mkdirSync(path.join(root, 'chat'));
  const files = await chatLaunchFiles(root)(path.join(root, 'chat'), { chatId: 'c1', projectId: 'p1', agent: 'claude', cwd, interactiveUi: false });
  const config = JSON.parse(fs.readFileSync(files.mcpFile, 'utf8')).mcpServers;
  assert.deepEqual([config.fake_tools.type, config.fake_tools.headers['X-Ade-Cwd']], ['http', encodeURIComponent(cwd)]);
  assert.equal(config.fake_tools.timeout, 30 * 60_000, 'Claude waits as long on an HTTP server as on a stdio one');
  assert.deepEqual([config.plain.type, config.own_http.type], ['http', 'http']);
  assert.equal(config.agent_bus.type, 'stdio');
  // Cursor has no rule for a turned-off tool: the endpoint hides it (X-Ade-Hide), so a shared server needs no filter process there either.
  const cursor = cursorMcpServers([shared], true)[0];
  assert.deepEqual([cursor.type, cursor.headers.find(header => header.name === 'X-Ade-Hide').value], ['http', 'x']);
  assert.equal(cursorMcpServers([shared], false)[0].command, process.execPath, 'an older cursor-agent still gets the stdio filter');
  setMcpGateway(null);
  assert.equal(chatMcpServers({ cwd })[0].http, undefined, 'without the gateway (ADE_MCP_SHARE=0) every chat starts its own');
});

test('a call the server never answers is ended with an error and does not hold the server for good', async t => {
  const { post, gateway } = await up(t, { callTimeoutMs: 300, idleMs: 100 }), cwd = folder(t);
  const hung = await post('fake_tools', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'where', arguments: { hang: true } } }, { cwd });
  assert.equal(hung.body.error.code, -32603);
  assert.ok(await until(() => gateway.running() === 0), 'the idle stop is not held up by the lost call');
});

test('at the limit the server idle for the longest makes room, and a stopped server is replaced, never reused', async t => {
  const { where, gateway } = await up(t, { maxRunners: 2 }), one = folder(t), two = folder(t), three = folder(t);
  const first = await where(one), second = await where(two);
  await where(two);
  const third = await where(three);
  assert.equal(gateway.running(), 2);
  assert.ok(await until(() => !alive(first.pid)), 'the oldest was stopped for the new one');
  assert.ok(alive(second.pid) && alive(third.pid));
  assert.notEqual((await where(one)).pid, first.pid, 'a folder whose server was stopped starts a new one');
});

test('a server that cannot start is not left running and does not hang the call', async t => {
  const { gateway, post } = await up(t, { startTimeoutMs: 400 });
  gateway.sync([{ ...SERVER, args: ['-e', 'setInterval(() => {}, 1000)'] }]);
  const answer = await post('fake_tools', { jsonrpc: '2.0', id: 1, method: 'initialize' }, { cwd: folder(t) });
  assert.equal(answer.body.error.code, -32603);
  assert.equal(gateway.running(), 0, 'the silent process was stopped');
});

test('a server started by initialize alone is stopped when no call follows', async t => {
  const { post, gateway } = await up(t, { idleMs: 150 });
  const init = await post('fake_tools', { jsonrpc: '2.0', id: 1, method: 'initialize' }, { cwd: folder(t) });
  assert.equal(init.body.result.serverInfo.name, 'fake');
  assert.equal(gateway.running(), 1);
  assert.ok(await until(() => gateway.running() === 0), 'the idle stop was armed by the initialize');
});
