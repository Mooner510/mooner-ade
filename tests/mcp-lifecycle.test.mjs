import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, fork, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPluginManager, createPluginStore } from '../apps/desktop/src/plugin-core.js';
import { createSharedHost } from '../apps/desktop/src/builtin-host.js';

// The wiring the app has, without the AI: the desktop's plugin manager with the real built-in plugin hosts and a third-party plugin, the real local server, and a fake
// `claude` for the chats. The test plays the agent: it reads the MCP file the chat was started with and calls the servers in it. It checks that tools keep reaching the
// chats while plugins are turned off and on, and that the processes grow only with the chats (one agent each), never with the MCP servers.
const ROOT = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (check, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await sleep(50); } return false; };
const sealer = () => ({ isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`), decryptString: buffer => Buffer.from(buffer.toString().slice(7), 'base64').toString() });

function processTable() {
  return execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').map(row => row.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
}
const below = (root, table = processTable()) => table.filter(row => row.ppid === root).flatMap(row => [row, ...below(row.pid, table)]);

async function boot(t) {
  const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'ade-lifecycle-')));
  const data = path.join(work, 'data'), repo = path.join(work, 'repo'), plugins = path.join(work, 'plugins'), bin = path.join(work, 'bin'), echo = path.join(plugins, 'echo-tools');
  for (const dir of [data, repo, plugins, bin, echo]) mkdirSync(dir);
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main'); writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  // The chats' agent: a fake `claude -p` found on PATH.
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(ROOT, 'tests/fixtures/fake-claude-echo.mjs')}' "$@"\n`, { mode: 0o700 });
  // A third-party plugin whose stdio MCP server says nothing about sharing (the fake server answers with its pid and folder).
  writeFileSync(path.join(echo, 'plugin.json'), JSON.stringify({ id: 'echo-tools', name: 'Echo tools', version: '1.0.0', apiVersion: 3, description: 'test plugin', main: 'host.mjs', mcp: { name: 'echo_tools', script: 'mcp.mjs', args: [] } }));
  writeFileSync(path.join(echo, 'host.mjs'), `process.on('disconnect', () => process.exit(0));
process.on('message', message => { if (message.type === 'init') { process.send({ type: 'terminal' }); process.send({ type: 'ready' }); } else if (message.type === 'shutdown') process.exit(0); });\n`);
  copyFileSync(path.join(ROOT, 'tests/fixtures/fake-mcp-server.mjs'), path.join(echo, 'mcp.mjs'));

  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '' };
  const server = fork(path.join(ROOT, 'apps/local-server/src/index.js'), [], { env, stdio: ['ignore', 'pipe', 'ignore', 'ipc'], cwd: ROOT });
  const line = await new Promise((resolve, reject) => { server.stdout.once('data', chunk => resolve(String(chunk))); server.once('exit', () => reject(new Error('server exited'))); });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line);
  const store = createPluginStore({ file: path.join(work, 'plugins.bin'), crypto: sealer() }); store.load();
  const builtinDir = path.join(ROOT, 'apps/desktop/builtin-plugins');
  // As the app does it (plugins.js): the built-ins in one shared process, a third-party plugin in its own.
  const builtins = createSharedHost({ launch: () => spawn(process.execPath, [path.join(builtinDir, 'shared-host.mjs')], { cwd: builtinDir, env: { ...process.env, ADE_PLUGIN: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }) });
  const manager = createPluginManager({
    dir: plugins, builtinDir, dataRoot: path.join(work, 'plugin-data'), store, nodeBinary: process.execPath, terminalNode: process.execPath, appVersion: '0.0.0-test',
    log: { log() {}, warn() {}, error() {} }, ask: async () => 0,
    spawnHost: ({ dir, main, builtin }) => builtin ? builtins.spawn({ id: path.basename(dir), main }) : spawn(process.execPath, [main], { cwd: dir, env: { ...process.env, ADE_PLUGIN: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }),
    onTerminal: config => { if (server.connected) server.send({ type: 'plugins/terminal', config }); },
    toServer: message => { if (!server.connected) return false; server.send(message); return true; }
  });
  server.on('message', message => { if (message?.type === 'plugin/workspace') manager.fromServer(message); });
  t.after(async () => {
    manager.close();
    if (server.exitCode === null) { const exited = new Promise(resolve => server.once('exit', resolve)); server.kill('SIGTERM'); await Promise.race([exited, sleep(20_000)]); }
    rmSync(work, { recursive: true, force: true });
  });
  const auth = await fetch(`${origin}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const api = async (action, body = {}) => {
    const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
    const value = await response.json();
    assert.equal(response.status, 200, `${action}: ${JSON.stringify(value)}`);
    return value;
  };
  const project = await api('project/open', { path: repo });
  const call = (action, body) => api(action, { projectId: project.id, ...body });
  // A chat's agent starts with its first message: the MCP file it was given is then on disk.
  const startChat = async id => { await call('chat/open', { id, agent: 'claude' }); await call('chat/send', { id, text: 'hi' }); await waitFor(() => (readdirSafe(data).some(file => file.includes(`${path.sep}chat${path.sep}${id}${path.sep}claude-mcp.json`)))); };
  const mcpFile = id => readdirSafe(data).find(file => file.includes(`${path.sep}chat${path.sep}${id}${path.sep}claude-mcp.json`));
  const servers = id => JSON.parse(readFileSync(mcpFile(id), 'utf8')).mcpServers;
  await manager.setEnabled(true);
  manager.rescan();
  await waitFor(() => manager.snapshot().plugins.some(plugin => plugin.id === 'echo-tools'));
  await manager.approve(manager.snapshot().plugins.find(plugin => plugin.id === 'echo-tools').folder);
  assert.ok(await waitFor(() => ['agent-bus', 'ade-control', 'echo-tools'].every(id => manager.snapshot().plugins.find(plugin => plugin.id === id)?.state === 'running')), 'the three plugins run');
  await sleep(1000);
  return { manager, server, call, startChat, servers, repo, echo };
}
function readdirSafe(dir) { try { return readdirSync(dir, { recursive: true }).map(file => path.join(dir, String(file))); } catch { return []; } }

// What the agent does with one entry of its MCP file: a JSON-RPC call over HTTP, with the entry's own headers.
const rpc = (entry, method, params = {}) => fetch(entry.url, { method: 'POST', headers: { 'content-type': 'application/json', ...entry.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(response => response.json());
const toolsOf = async entry => (await rpc(entry, 'tools/list')).result.tools.map(tool => tool.name);

test('plugins turned off and on: the same chat reaches them again at once, new chats follow the switches', { skip: process.platform === 'win32', timeout: 120_000 }, async t => {
  const { manager, startChat, servers } = await boot(t);
  const status = id => manager.snapshot().plugins.find(plugin => plugin.id === id)?.state;
  await startChat('c1');
  const first = servers('c1');
  assert.deepEqual(Object.keys(first).sort(), ['ade_control', 'ade_feedback', 'ade_todo', 'agent_bus', 'echo_tools', 'orchestrator', 'scheduler'], 'every server in the chat\'s file');
  assert.ok(Object.values(first).every(entry => entry.type === 'http' && entry.timeout === 30 * 60_000), 'all over HTTP, with the long timeout');
  for (const [name, tool] of [['agent_bus', 'list_peers'], ['ade_control', 'ade_state'], ['ade_feedback', 'ade_feedback_draft'], ['echo_tools', 'where']]) assert.ok((await toolsOf(first[name])).includes(tool), `${name} offers ${tool}`);

  // Turned off: the host is gone and the call is refused; turned on: the SAME entry (same port and token) answers at once.
  manager.setBuiltin('agent-bus', false);
  assert.ok(await waitFor(() => status('agent-bus') !== 'running'));
  await assert.rejects(rpc(first.agent_bus, 'tools/list'), 'a stopped plugin refuses the connection (an error to the agent, no hang)');
  manager.setBuiltin('agent-bus', true);
  assert.ok(await waitFor(() => status('agent-bus') === 'running'));
  assert.ok(await waitFor(async () => (await toolsOf(first.agent_bus).catch(() => [])).includes('list_peers'), 10_000), 'the old entry works again without restarting the chat');
  assert.ok((await toolsOf(first.ade_control)).includes('ade_state'), 'the other plugin was never affected');

  // The same for the third-party plugin through the gateway: unknown while off, the same URL again once on.
  await manager.revoke('echo-tools', { forget: false });
  assert.ok(await waitFor(() => status('echo-tools') !== 'running'));
  assert.equal((await rpc(first.echo_tools, 'tools/list')).error.message, 'Unknown MCP server.', 'the gateway answers with a clean error');
  await manager.approve(manager.snapshot().plugins.find(plugin => plugin.id === 'echo-tools').folder);
  assert.ok(await waitFor(() => status('echo-tools') === 'running'));
  assert.ok(await waitFor(async () => (await toolsOf(first.echo_tools).catch(() => [])).includes('where'), 10_000), 'the same URL serves again');

  // A plugin's MCP switch withdraws the server from chats started from then on (the host keeps running).
  manager.setMcp('agent-bus', { enabled: false });
  await sleep(800);
  await startChat('c2');
  assert.equal(servers('c2').agent_bus, undefined, 'a chat started while it is off has no agent_bus');
  manager.setMcp('agent-bus', { enabled: true });
  await sleep(800);
  await startChat('c3');
  assert.ok(servers('c3').agent_bus, 'a chat started after it is on again has it');
});

test('processes grow with the chats (one agent each) and never with the MCP servers; a shared server is one process per folder', { skip: process.platform === 'win32', timeout: 120_000 }, async t => {
  const { server, call, startChat, servers, echo } = await boot(t);
  const kinds = () => {
    const rows = below(server.pid), by = { agent: 0, shim: 0, shared: 0, other: 0 };
    for (const row of rows) {
      if (/^\((git|ps)\)/.test(row.command) || /^ps /.test(row.command)) continue;
      if (row.command.includes('fake-claude-echo.mjs')) by.agent += 1;
      else if (/mcp\.mjs|feedback-mcp\.js|mcp-filter\.js/.test(row.command) && !row.command.includes(path.join(echo, 'mcp.mjs'))) by.shim += 1;
      else if (row.command.includes(path.join(echo, 'mcp.mjs'))) by.shared += 1;
      else by.other += 1;
    }
    return by;
  };
  const series = [];
  for (let n = 1; n <= 6; n += 1) { await startChat(`p${n}`); await sleep(300); series.push(kinds()); }
  assert.deepEqual(series.map(by => by.agent), [1, 2, 3, 4, 5, 6], 'one agent process per chat');
  assert.ok(series.every(by => by.shim === 0), 'no per-chat MCP process of the app\'s own');
  assert.ok(series.every(by => by.shared <= 1), 'the shared plugin server is one process however many chats use it');
  // The chats all call the shared server: the same process answers every chat of the folder.
  const pids = [];
  for (let n = 1; n <= 6; n += 1) { const entry = servers(`p${n}`).echo_tools; const answer = await rpc(entry, 'tools/call', { name: 'where', arguments: {} }); pids.push(JSON.parse(answer.result.content[0].text).pid); }
  assert.equal(new Set(pids).size, 1, 'one process answered all six chats');
  assert.equal(kinds().shared, 1);
  // Nothing runs under an agent: no helper of ours is started per chat, and the tree is shallow.
  const table = processTable(), agents = below(server.pid, table).filter(row => row.command.includes('fake-claude-echo.mjs'));
  assert.deepEqual(agents.flatMap(row => below(row.pid, table)).filter(row => !/^\((git|ps)\)|^ps /.test(row.command)), [], 'nothing below an agent');
  // A chat closed ends its agent.
  await call('chat/close', { id: 'p6' });
  assert.ok(await waitFor(() => kinds().agent === 5), 'closing a chat ends its agent');
});
