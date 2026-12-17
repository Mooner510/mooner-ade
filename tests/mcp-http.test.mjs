import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import nodeHttp from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listenMcpHttp, mcpReply } from '../apps/desktop/builtin-plugins/mcp-shared.mjs';
import { pluginTerminal } from '../apps/desktop/src/plugin-core.js';
import { validManifest } from '../apps/plugin-api/v1/host.js';
import { chatLaunchFiles } from '../apps/local-server/src/chat-launch-files.js';
import { cursorMcpServers } from '../apps/local-server/src/chat-rpc.js';
import { chatMcpServers, mcpHttpHeaders, setAgentMcpServers } from '../apps/local-server/src/terminal-sessions.js';
import { feedbackMcpDefinition } from '../apps/local-server/src/feedback-mcp.js';

const BUILTIN = path.resolve(import.meta.dirname, '../apps/desktop/builtin-plugins');
const TOKEN = 'a'.repeat(48);
const definition = { name: 'demo', version: '1.0.0', instructions: 'Say hi.', tools: [{ name: 'who', inputSchema: { type: 'object' } }],
  async call(name, args, ask) { if (name !== 'who') throw Object.assign(new Error('Unknown tool'), { rpc: -32602 }); return { content: [{ type: 'text', text: JSON.stringify(await ask({ op: 'who', args })) }] }; } };

// fetch will not let a caller choose the Host header, a browser on a rebound DNS name sends its own.
const statusWithHost = (port, host, body) => new Promise((resolve, reject) => {
  const request = nodeHttp.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { host, 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` } }, response => { response.resume(); resolve(response.statusCode); });
  request.on('error', reject); request.end(JSON.stringify(body));
});

async function serve(t, options = {}) {
  const server = await listenMcpHttp({ definition, token: TOKEN, ask: async request => request.self, ...options });
  t.after(() => server.close());
  const { port } = server.address();
  const post = (body, headers = {}, url = `http://127.0.0.1:${port}/mcp`) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { port, post, url: `http://127.0.0.1:${port}/mcp` };
}

test('mcpReply answers the MCP calls and stays silent for notifications', async () => {
  assert.equal(await mcpReply(definition, { jsonrpc: '2.0', method: 'notifications/initialized' }, async () => null), null);
  const init = await mcpReply(definition, { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, async () => null);
  assert.deepEqual([init.result.protocolVersion, init.result.serverInfo.name, init.result.instructions], ['2025-03-26', 'demo', 'Say hi.']);
  assert.equal((await mcpReply(definition, { id: 2, method: 'tools/list' }, async () => null)).result.tools[0].name, 'who');
  assert.equal((await mcpReply(definition, { id: 3, method: 'nope' }, async () => null)).error.code, -32601);
  assert.equal((await mcpReply(definition, { id: 4, method: 'tools/call', params: { name: 'zzz' } }, async () => null)).error.code, -32602);
  const failed = await mcpReply({ ...definition, call: async () => { throw new Error('boom'); } }, { id: 5, method: 'tools/call', params: { name: 'who' } }, async () => null);
  assert.deepEqual([failed.result.isError, failed.result.content[0].text], [true, 'boom']);
});

test('the HTTP endpoint needs the token and a loopback Host, and tells the tool which chat is calling', async t => {
  const { post, port, url } = await serve(t);
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'who', arguments: {} } };
  const ok = await post(call, { 'x-ade-chat': 'chat%2F1', 'x-ade-project': 'p1', 'x-ade-agent': 'codex' });
  assert.equal(ok.status, 200);
  const answer = await ok.json();
  assert.equal(answer.jsonrpc, '2.0');
  assert.deepEqual(JSON.parse(answer.result.content[0].text), { chatId: '', projectId: 'p1', agent: 'codex', key: '' }, 'an id that is not plain text is dropped, never guessed');
  const keyed = await (await post(call, { 'x-ade-chat': 'c1', 'x-ade-project': 'p1', 'x-ade-agent': 'claude', 'x-ade-key': 'ab'.repeat(32) })).json();
  assert.equal(JSON.parse(keyed.result.content[0].text).key, 'ab'.repeat(32), 'the key ADE wrote into the chat\'s MCP file reaches the tool with its ids');
  const plain = await (await post(call, { 'x-ade-chat': encodeURIComponent('chat-1') })).json();
  assert.equal(JSON.parse(plain.result.content[0].text).chatId, 'chat-1');
  assert.equal((await post(call, { authorization: 'Bearer ' + 'b'.repeat(48) })).status, 403, 'a 401 would send the agent looking for an OAuth login');
  assert.equal((await post(call, { authorization: '' })).status, 403);
  assert.equal((await fetch(`http://127.0.0.1:${port}/.well-known/oauth-authorization-server`)).status, 404, 'no OAuth to discover');
  assert.equal((await post(call, { origin: 'https://evil.example' })).status, 403, 'a web page is never served');
  assert.equal((await post('42')).status, 400);
  assert.equal(await statusWithHost(port, 'evil.example:80', call), 403, 'a rebound DNS name is refused');
  assert.equal(await statusWithHost(port, `localhost:${port}`, call), 200);
  assert.equal((await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 405, 'no stream for the client to open');
  assert.equal((await post(call, {}, `http://127.0.0.1:${port}/other`)).status, 404);
  assert.equal((await post('{nope')).status, 400);
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const batch = await (await post([{ id: 1, method: 'ping' }, { id: 2, method: 'ping' }])).json();
  assert.deepEqual(batch.map(item => item.id), [1, 2]);
});

test('a port that is taken is not reused: the endpoint takes a free one', async t => {
  const first = await serve(t);
  const second = await serve(t, { port: first.port });
  assert.notEqual(second.port, first.port);
});

// The plugin process the way the app runs it: a Node child with an IPC channel (the test plays the app).
function startHost(t, plugin, storage = undefined) {
  const dir = path.join(BUILTIN, plugin), log = [], waiters = [];
  const child = fork(path.join(dir, 'host.mjs'), [], { cwd: dir, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  child.on('message', message => {
    log.push(message);
    if (message.type === 'workspace' && message.op === 'api') {
      const reply = value => child.send({ type: 'workspace', op: 'api-result', session: message.session, id: message.id, ok: true, value });
      if (message.action === 'chat/peers') reply([{ id: 'claude-1', projectId: 'p1', project: 'proj', agent: 'claude', title: 'Backend', status: 'idle', cwd: '/w' }, { id: 'codex-1', projectId: 'p1', project: 'proj', agent: 'codex', title: '', status: 'idle', cwd: '/w' }]);
      else if (message.action === 'settings/get') reply({ settings: { theme: 'dark' }, locked: [] });
      // The orchestration tools live in the local server: it answers by the calling chat's own record (here: only orch-1 has a role).
      else if (message.action === 'orch/tools') reply({ tools: message.input.self.chatId === 'orch-1' ? [{ name: 'overview', description: 'x', inputSchema: { type: 'object' } }] : [] });
      else if (message.action === 'orch/tool' && message.input.self.chatId !== 'orch-1') child.send({ type: 'workspace', op: 'api-result', session: message.session, id: message.id, ok: false, error: { code: 'FORBIDDEN', message: 'This chat has no such tool.' } });
      else if (message.action === 'orch/tool') reply({ value: { asked: message.input } });
      else reply({});
    }
    for (const waiter of [...waiters]) if (waiter.test(message)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); }
  });
  t.after(() => child.kill());
  const next = test => log.find(test) ?? new Promise(resolve => waiters.push({ test, resolve }));
  child.send({ type: 'init', apiVersion: 3, id: plugin, appVersion: '0', dataDir: os.tmpdir(), storage });
  return { child, log, next };
}
const mcpCall = (offer, chat, method, params, id = 1) => fetch(`http://127.0.0.1:${offer.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${offer.token}`, 'x-ade-chat': chat, 'x-ade-project': 'p1', 'x-ade-agent': 'claude' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) }).then(response => response.json());

test('the agent bus host answers MCP over HTTP for the chat named in the headers, and keeps its HTTP port across a restart', async t => {
  const host = startHost(t, 'agent-bus');
  const offered = await host.next(message => message.type === 'terminal');
  assert.ok(offered.mcpArgs.includes('--port'), 'the stdio command stays for terminals and agents without HTTP');
  assert.ok(Number.isInteger(offered.mcpHttp.port) && /^[0-9a-f]{48}$/.test(offered.mcpHttp.token));
  const tools = await mcpCall(offered.mcpHttp, 'claude-1', 'tools/list');
  assert.ok(tools.result.tools.some(tool => tool.name === 'list_peers'));
  const peers = JSON.parse((await mcpCall(offered.mcpHttp, 'claude-1', 'tools/call', { name: 'list_peers', arguments: {} })).result.content[0].text);
  assert.deepEqual([peers.you.title, peers.peers.map(peer => peer.id)], ['Backend', ['codex-1']]);
  const intruder = await mcpCall({ ...offered.mcpHttp, token: 'f'.repeat(48) }, 'claude-1', 'tools/call', { name: 'list_peers', arguments: {} });
  assert.equal(intruder.error, 'Not allowed.', 'a caller without the token gets nothing');
  const saved = host.log.find(message => message.type === 'storage').value;
  assert.equal(saved.link.httpPort, offered.mcpHttp.port);
  host.child.kill();
  const again = startHost(t, 'agent-bus', saved);
  const offeredAgain = await again.next(message => message.type === 'terminal');
  assert.deepEqual(offeredAgain.mcpHttp, offered.mcpHttp, 'chats started before the restart keep reaching the host');
});

test('a host ends when the app that started it is gone', async t => {
  for (const plugin of ['agent-bus', 'ade-control']) {
    const host = startHost(t, plugin);
    await host.next(message => message.type === 'ready');
    const ended = new Promise(resolve => host.child.once('exit', resolve));
    host.child.disconnect();
    assert.equal(await Promise.race([ended.then(() => 'exited'), new Promise(resolve => setTimeout(() => resolve('still running'), 5000))]), 'exited', plugin);
  }
});

test('ADE control host answers MCP over HTTP', async t => {
  const host = startHost(t, 'ade-control');
  const offered = await host.next(message => message.type === 'terminal');
  const settings = await mcpCall(offered.mcpHttp, 'claude-1', 'tools/call', { name: 'ade_settings_get', arguments: {} });
  assert.deepEqual(JSON.parse(settings.result.content[0].text).settings, { theme: 'dark' });
});

test('the orchestrator host only carries tool calls: the server names the tools of the calling chat and runs them', async t => {
  const host = startHost(t, 'orchestrator');
  const offered = await host.next(message => message.type === 'terminal');
  assert.ok(offered.mcpHttp?.port && offered.mcpArgs.includes('--port'), 'HTTP for chats, the stdio server for terminals');
  const names = async chat => (await mcpCall(offered.mcpHttp, chat, 'tools/list', {})).result.tools.map(tool => tool.name);
  assert.deepEqual(await names('orch-1'), ['overview'], 'the list is the server\'s answer for that chat');
  assert.deepEqual(await names('claude-1'), [], 'a chat with no role lists none');
  const called = await mcpCall(offered.mcpHttp, 'orch-1', 'tools/call', { name: 'overview', arguments: { scope: 'all' } });
  assert.deepEqual(JSON.parse(called.result.content[0].text), { asked: { self: { projectId: 'p1', chatId: 'orch-1', key: '' }, name: 'overview', args: { scope: 'all' } } }, 'only the ids of the chat and its key go on: the server reads the rest itself');
  const refused = await mcpCall(offered.mcpHttp, 'claude-1', 'tools/call', { name: 'overview', arguments: {} });
  assert.deepEqual([refused.result.isError, refused.result.content[0].text], [true, 'This chat has no such tool.'], 'the server\'s refusal reaches the agent');
  assert.equal((await mcpCall(offered.mcpHttp, 'orch-1', 'initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'orchestrator');
});

test('a stdio MCP server needs no say to be shared, and `mcpShared` in a report changes nothing', () => {
  const manifest = validManifest({ id: 'other', name: 'O', version: '1', apiVersion: 1, main: 'h.js', mcp: { name: 'o_tools', script: 'm.js' } });
  for (const value of [undefined, true, false]) assert.equal('shared' in pluginTerminal(manifest, '/p', { mcpShared: value }, '/node').mcp, false, String(value));
});

test('only a built-in plugin may offer its MCP server over HTTP, and the offer must be a loopback port with a token', () => {
  const manifest = validManifest({ id: 'other', name: 'O', version: '1', apiVersion: 1, main: 'h.js', mcp: { name: 'o_tools', script: 'm.js', chatOnly: true } });
  const offer = { mcpHttp: { port: 4455, token: TOKEN } };
  assert.equal(pluginTerminal(manifest, '/p', offer, '/node').mcp.http, undefined);
  assert.deepEqual(pluginTerminal(manifest, '/p', offer, '/node', { builtin: true }).mcp.http, { url: 'http://127.0.0.1:4455/mcp', token: TOKEN });
  for (const bad of [{ port: 0, token: TOKEN }, { port: 70000, token: TOKEN }, { port: 4455, token: 'short' }, { port: '4455', token: TOKEN }, null]) {
    assert.equal(pluginTerminal(manifest, '/p', { mcpHttp: bad }, '/node', { builtin: true }).mcp.http, undefined, JSON.stringify(bad));
  }
});

const http = { url: 'http://127.0.0.1:4455/mcp', token: TOKEN };
test('chats get an HTTP server as a URL with their identity in headers; the other agents and terminals keep the command', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-mcp-http-'));
  t.after(() => { setAgentMcpServers([]); fs.rmSync(root, { recursive: true, force: true }); });
  setAgentMcpServers([
    { name: 'agent_bus', command: '/node', args: ['/p/mcp.mjs', '--stdio'], chatOnly: true, autoApprove: true, http },
    { name: 'plain_tools', command: '/node', args: ['/p/x.js'] },
    { name: 'evil', command: '/node', args: ['/p/y.js'], http: { url: 'http://evil.example/mcp', token: TOKEN } },
    { name: 'badtoken', command: '/node', args: ['/p/y.js'], http: { url: 'http://127.0.0.1:1/mcp', token: 'x' } }
  ]);
  const servers = chatMcpServers({ chatId: 'c/1', projectId: 'p-1', agent: 'claude' });
  assert.deepEqual(mcpHttpHeaders(servers[0]), { Authorization: `Bearer ${TOKEN}`, 'X-Ade-Chat': 'c%2F1', 'X-Ade-Project': 'p-1', 'X-Ade-Agent': 'claude' });
  assert.deepEqual(servers.map(server => Boolean(server.http)), [true, false, false, false], 'only a loopback /mcp URL with a real token is kept');
  fs.mkdirSync(path.join(root, 'chat'));
  const files = await chatLaunchFiles(root)(path.join(root, 'chat'), { chatId: 'c/1', projectId: 'p-1', agent: 'claude', interactiveUi: false });
  const config = JSON.parse(fs.readFileSync(files.mcpFile, 'utf8')).mcpServers;
  assert.deepEqual(config.agent_bus, { type: 'http', url: http.url, headers: mcpHttpHeaders(servers[0]), timeout: 30 * 60_000 });
  assert.equal(config.plain_tools.type, 'stdio');
  assert.equal(config.agent_bus.env, undefined);
  // Cursor: a URL only when cursor-agent says it takes HTTP servers and no tool is hidden.
  assert.equal(cursorMcpServers(servers)[0].command, '/node');
  assert.deepEqual(cursorMcpServers(servers, true)[0], { type: 'http', name: 'agent_bus', url: http.url, headers: Object.entries(mcpHttpHeaders(servers[0])).map(([name, value]) => ({ name, value })) });
  assert.equal(cursorMcpServers([{ ...servers[0], disabledTools: ['list_peers'] }], false)[0].command, process.execPath, 'without HTTP a hidden tool goes through the stdio filter');
  assert.equal(cursorMcpServers([{ ...servers[0], disabledTools: ['list_peers'] }], true)[0].type, 'http', 'with HTTP the endpoint hides it');
});

test('the feedback tool is served over HTTP by the local server and writes a draft', async t => {
  const incoming = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-fb-http-'));
  t.after(() => fs.rmSync(incoming, { recursive: true, force: true }));
  const server = await listenMcpHttp({ definition: feedbackMcpDefinition(incoming), token: TOKEN, ask: async () => null });
  t.after(() => server.close());
  const offer = { port: server.address().port, token: TOKEN };
  const listed = await mcpCall(offer, 'c1', 'tools/list');
  assert.equal(listed.result.tools[0].name, 'ade_feedback_draft');
  const saved = await mcpCall(offer, 'c1', 'tools/call', { name: 'ade_feedback_draft', arguments: { title: '제목', body: '본문', types: ['bug'] } });
  assert.match(saved.result.content[0].text, /초안을 넣었습니다/);
  assert.equal(fs.readdirSync(incoming).filter(name => name.endsWith('.json')).length, 1);
  assert.equal((await mcpCall(offer, 'c1', 'tools/call', { name: 'nope', arguments: {} })).error.code, -32602);
});

test('a tool the user turned off is refused before it starts, not run and then denied', async t => {
  const ran = [];
  const guarded = { ...definition, tools: [{ name: 'danger' }, { name: 'who' }], async call(name, args, ask) { ran.push(name); return definition.call(name, args, ask); } };
  const server = await listenMcpHttp({ definition: guarded, token: TOKEN, ask: async () => ({}) });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const post = (body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...headers }, body: JSON.stringify(body) }).then(response => response.json());
  const hide = { 'x-ade-hide': encodeURIComponent('danger') };
  const refused = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'danger', arguments: {} } }, hide);
  assert.equal(refused.error.code, -32602);
  assert.deepEqual(ran, [], 'the tool body never ran');
  assert.deepEqual((await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, hide)).result.tools.map(tool => tool.name), ['who']);
  await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'who', arguments: {} } }, hide);
  assert.deepEqual(ran, ['who']);
});

test('initialize answers a protocol version this server knows, whatever the client asks for', async () => {
  const ask = version => mcpReply(definition, { id: 1, method: 'initialize', params: { protocolVersion: version } }, async () => null).then(answer => answer.result.protocolVersion);
  assert.deepEqual([await ask('2025-03-26'), await ask('2099-01-01'), await ask(undefined)], ['2025-03-26', '2025-06-18', '2025-06-18']);
});

test('the tools a chat uses on every turn are listed to be loaded with the session (X-Ade-Preload), the others and hidden ones are not', async t => {
  const tools = [{ name: 'often', inputSchema: { type: 'object' }, _meta: { other: 1 } }, { name: 'rare', inputSchema: { type: 'object' } }, { name: 'off', inputSchema: { type: 'object' } }];
  const server = await listenMcpHttp({ definition: { ...definition, tools }, token: TOKEN, ask: async () => ({}) });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const list = headers => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }).then(response => response.json()).then(body => body.result.tools);
  const plain = await list({});
  assert.deepEqual(plain.map(tool => tool._meta?.['anthropic/alwaysLoad'] ?? false), [false, false, false], 'nothing is preloaded without the header');
  const listed = await list({ 'x-ade-preload': encodeURIComponent('often\noff\nbad name'), 'x-ade-hide': encodeURIComponent('off') });
  assert.deepEqual(listed.map(tool => tool.name), ['often', 'rare'], 'a hidden tool stays hidden');
  assert.deepEqual(listed[0]._meta, { other: 1, 'anthropic/alwaysLoad': true }, 'its own _meta is kept');
  assert.equal(listed[1]._meta, undefined);
});

test('a chat that loads tools with its session gets them in its MCP file header; no other chat does', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-mcp-preload-'));
  t.after(() => { setAgentMcpServers([]); fs.rmSync(root, { recursive: true, force: true }); });
  setAgentMcpServers([{ name: 'scheduler', command: '/node', args: ['/p/mcp.mjs', '--stdio'], autoApprove: true, http }, { name: 'plain_tools', command: '/node', args: ['/p/x.js'] }]);
  const preload = context => context.chatId === 'sched-chat' ? { scheduler: ['sched_issue_get', 'sched_issue_note', 'not a name'], plain_tools: ['x'] } : null;
  const prepare = chatLaunchFiles(root, { preload });
  const read = async chatId => {
    fs.mkdirSync(path.join(root, chatId), { recursive: true });
    const files = await prepare(path.join(root, chatId), { chatId, projectId: 'p-1', agent: 'claude', interactiveUi: false });
    return JSON.parse(fs.readFileSync(files.mcpFile, 'utf8')).mcpServers;
  };
  const own = await read('sched-chat'), other = await read('user-chat');
  assert.equal(own.scheduler.headers['X-Ade-Chat'], 'sched-chat');
  assert.equal(own.scheduler.headers['X-Ade-Project'], 'p-1');
  assert.equal(own.scheduler.headers['X-Ade-Key'], undefined);
  assert.equal(decodeURIComponent(own.scheduler.headers['X-Ade-Preload']), 'sched_issue_get\nsched_issue_note');
  assert.equal(own.plain_tools.type, 'stdio', 'a stdio server cannot be told and is left as it was');
  assert.equal(other.scheduler.headers['X-Ade-Preload'], undefined);
});
