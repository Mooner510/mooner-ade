import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { binCommands, createDevWatchers, createPluginManager, createPluginStore, pluginTerminal, probeMcpTools, readIcon, scanPlugins, remotePluginList, treeHash, updateReview, validBadge, validManifest, validPluginState, validTools, validView } from '../apps/desktop/src/plugin-core.js';
import { deniedMcpTools, setAgentMcpServers, terminalAgentCommand } from '../apps/local-server/src/terminal-sessions.js';

const sealer = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: text => { if (!available) throw new Error('encryption unavailable'); return Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`) },
  decryptString: buffer => {
    const text = buffer.toString();
    if (!available) throw new Error('encryption unavailable'); // like Electron's
    if (!text.startsWith('sealed:')) throw new Error('bad');
    return Buffer.from(text.slice(7), 'base64').toString();
  }
});
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-plugins-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const manifest = (extra = {}) => ({ id: 'example', name: 'Example', version: '1.0.0', apiVersion: 1, main: 'host.js', terminal: { bin: 'bin', envPrefix: 'EXAMPLE_' }, mcp: { name: 'example_tools', script: 'bin/cli.js', args: ['mcp'] }, ...extra });
function plugin(root, folder = 'example', value = manifest()) {
  const dir = path.join(root, folder);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(value));
  fs.writeFileSync(path.join(dir, 'host.js'), '// host');
  fs.writeFileSync(path.join(dir, 'bin', 'cli.js'), '// cli');
  return dir;
}
// A host process stand-in: records what main sends and lets the test answer.
function fakeHost() {
  const child = new EventEmitter();
  // `held` keeps send callbacks back, as a host that stopped reading its channel would.
  Object.assign(child, { sent: [], held: null, connected: true, exitCode: null, send(message, done) { child.sent.push(message); if (child.held) child.held.push(done); else done?.(); }, kill() { child.exit(null); }, exit(code) { child.exitCode = code ?? 1; child.connected = false; child.emit('exit', code); } });
  return child;
}
function setup(t, { answers = [], toServer, onFeedback, appActions, probeMcp = async () => [] } = {}) {
  const root = temp(t), dir = path.join(root, 'plugins'), hosts = [], asked = [], terminals = [], notices = [], probes = [];
  fs.mkdirSync(dir);
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer() });
  store.load();
  const manager = createPluginManager({
    dir, dataRoot: path.join(root, 'plugin-data'), store, nodeBinary: '/node', appVersion: '9.9.9', log: { log() {}, warn() {}, error() {} },
    spawnHost: options => { const child = fakeHost(); hosts.push({ options, child }); return child; },
    ask: async options => { asked.push(options); return answers.length ? answers.shift() : 1; },
    onTerminal: config => terminals.push(config), onFeedback, toServer, notify: notice => notices.push(notice), ...appActions && { appActions },
    probeMcp: options => { probes.push(options); return probeMcp(options); }
  });
  t.after(() => manager.close());
  return { root, dir, store, manager, hosts, asked, terminals, notices, probes };
}

test('manifests are checked strictly', () => {
  assert.equal(validManifest(manifest()).mcp.name, 'example_tools');
  for (const bad of [{ apiVersion: 99 }, { id: 'Bad Id' }, { main: '../host.js' }, { main: '/etc/x.js' }, { main: 'C:/x.js' }, { main: 'a\\b.js' }, { main: 'host.sh' },
    { terminal: { envPrefix: 'PATH_' } }, { terminal: { envPrefix: 'ADE_X_' } }, { terminal: { envPrefix: 'lower_' } }, { mcp: { name: 'Bad-Name', script: 'bin/cli.js' } }, { mcp: { name: 'ok_name', script: 'bin/cli.js', args: ["it's"] } },
    // An NTFS alternate data stream is never hashed.
    { main: 'host.js:hidden.js' }, { mcp: { name: 'ok_name', script: 'bin/cli.js:x.js' } }, { terminal: { bin: 'bin:x' } },
    // Prefixes that would reach shell startup, proxies, TLS trust or what the agents read.
    // Names that would fake or reorder MoonerADE's approval dialog.
    { name: 'Example\n\nMoonerADE' }, { name: 'abc\u202Edcba' }, { name: '   ' },
    { terminal: { envPrefix: 'BASH_' } }, { terminal: { envPrefix: 'PROMPT_' } }, { terminal: { envPrefix: 'HTTPS_' } }, { terminal: { envPrefix: 'SSL_' } }, { terminal: { envPrefix: 'JAVA_' } }, { terminal: { envPrefix: 'MCP_' } }]) {
    assert.throws(() => validManifest(manifest(bad)), /./, JSON.stringify(bad));
  }
});

test('descriptions shown in the approval dialog are plain text', () => {
  assert.equal(validManifest(manifest({ description: 'one\r\ntwo\n\n\n\n\u202Ethree\u0007' })).description, 'one\ntwo\n\nthree');
});

test('header is a declared grant and secret fields never echo their reported value', () => {
  assert.equal(validManifest(manifest({ header: true })).header, true);
  assert.throws(() => validManifest(manifest({ header: 'true' })));
  assert.match(updateReview(manifest(), manifest({ header: true })).join(' '), /상단 바/);
  const view = validView({ fields: [{ key: 'key', label: 'API key', type: 'password', value: 'secret' }, { key: 'path', label: 'Repository', type: 'folder' }, { key: 'body', label: 'Body', type: 'textarea' }], document: { title: 'Report', text: '<script>private text</script>' } });
  assert.equal(view.fields[0].value, '');
  assert.deepEqual(view.fields.map(field => field.type), ['password', 'folder', 'textarea']);
  assert.equal(view.document.text, '<script>private text</script>');
  const split = validView({ fields: [{ key: 'a', label: 'A' }], panel: { status: { tone: 'ok', text: 'ready' }, lists: [{ id: 'issues', title: 'Issues', items: [] }], panel: { status: { tone: 'ok', text: 'nested' } } } });
  assert.deepEqual(split.fields.map(field => field.key), ['a']); assert.equal(split.lists.length, 0);
  assert.equal(split.panel.status.text, 'ready'); assert.equal(split.panel.lists.length, 1); assert.equal(split.panel.panel, null);
  // Several header panels: stable ids, own views, duplicates and bad entries dropped; a plugin without `panels` gets an empty list.
  const many = validView({ panels: [{ id: 'projects', title: '프로젝트', view: { status: { tone: 'ok', text: 'a' }, panels: [{ id: 'x', title: 'x', view: {} }] } }, { id: 'projects', title: 'dup', view: {} }, { id: 'Bad Id', title: 'x', view: {} }, { id: 'chats', title: '채팅', view: { fields: [{ key: 'q', label: 'Q' }] } }, { id: 'nov', title: 'x' }] });
  assert.deepEqual(many.panels.map(panel => panel.id), ['projects', 'chats']);
  assert.equal(many.panels[0].view.status.text, 'a'); assert.deepEqual(many.panels[0].view.panels, []); assert.equal(many.panels[1].view.fields[0].key, 'q');
  assert.deepEqual(validView({ status: { tone: 'ok', text: 'a' } }).panels, []);
  assert.equal(validView({ document: { title: 'Too long', text: 'a'.repeat(65537) } }).document, null);
});

test('only a running approved plugin can expose a declared header button', async t => {
  const s = setup(t, { answers: [0, 0] });
  plugin(s.dir, 'example', manifest({ header: true }));
  await s.manager.rescan();
  assert.equal(s.manager.snapshot().plugins[0].header, false);
  await s.manager.setEnabled(true); await s.manager.approve('example');
  const host = s.hosts[0].child;
  host.emit('message', { type: 'ready' });
  assert.equal(s.manager.snapshot().plugins[0].header, true);
  await s.manager.revoke('example');
  assert.equal(s.manager.snapshot().plugins[0].header, false);
});

test('the tree hash covers names and bytes and refuses links', t => {
  const dir = plugin(temp(t)), first = treeHash(dir);
  assert.equal(treeHash(dir), first);
  fs.writeFileSync(path.join(dir, 'host.js'), '// changed');
  assert.notEqual(treeHash(dir), first);
  const second = treeHash(dir);
  fs.renameSync(path.join(dir, 'bin', 'cli.js'), path.join(dir, 'bin', 'cli2.js'));
  assert.notEqual(treeHash(dir), second);
  try { fs.symlinkSync(path.join(dir, 'host.js'), path.join(dir, 'link.js')); } catch { return; } // no symlink permission on this machine
  assert.throws(() => treeHash(dir), /링크/);
});

// Node reads whatever a FIFO or socket at a module path gives it, so the hash must not skip them.
test('the tree hash refuses what is neither a file nor a folder', { skip: process.platform === 'win32' }, async t => {
  const dir = plugin(temp(t));
  const server = net.createServer();
  await new Promise(resolve => server.listen(path.join(dir, 'bin', 'cli'), resolve));
  t.after(() => server.close());
  assert.throws(() => treeHash(dir), /파일이나 폴더가 아닌/);
});

test('scanning lists broken folders with a reason and refuses a second id', t => {
  const root = temp(t);
  plugin(root, 'a');
  plugin(root, 'b');
  fs.mkdirSync(path.join(root, 'c'));
  fs.writeFileSync(path.join(root, 'c', 'plugin.json'), '{');
  fs.mkdirSync(path.join(root, 'not-a-plugin'));
  const list = scanPlugins(root);
  assert.deepEqual(list.map(item => item.folder), ['a', 'b', 'c']);
  assert.equal(list[0].error, null);
  assert.match(list[1].error, /같은 id/);
  assert.match(list[2].error, /plugin.json/);
  assert.deepEqual(scanPlugins(path.join(root, 'missing')), []);
});

test('the store is sealed and fails closed', t => {
  const root = temp(t), file = path.join(root, 'plugins.bin');
  const store = createPluginStore({ file, crypto: sealer() });
  store.save({ version: 1, enabled: true, approved: { 'example': { hash: 'a'.repeat(64), folder: 'example', version: '1', approvedAt: 1 } }, data: { 'example': '{"secret":"x"}' } });
  assert.ok(!fs.readFileSync(file, 'utf8').includes('secret'));
  assert.ok(!fs.readFileSync(path.join(root, 'plugins.json'), 'utf8').includes('secret'));
  const again = createPluginStore({ file, crypto: sealer() });
  assert.equal(again.load().enabled, true);
  assert.equal(again.state.approved.example.hash, 'a'.repeat(64));
  // What is sealed is empty when it cannot be opened, so nothing is approved; the plain settings stay.
  const locked = createPluginStore({ file, crypto: sealer(false) });
  assert.equal(locked.load().enabled, true);
  assert.deepEqual(locked.state.approved, {});
  assert.equal(locked.problem, 'unavailable');
  const sealed = fs.readFileSync(file);
  assert.throws(() => locked.save({ version: 1, enabled: true }), { code: 'ENCRYPTION_UNAVAILABLE' });
  assert.deepEqual(fs.readFileSync(file), sealed);
  let unlocked = false;
  const recovering = createPluginStore({ file, crypto: {
    isEncryptionAvailable: () => unlocked,
    decryptString: blob => sealer(unlocked).decryptString(blob)
  } });
  recovering.load();
  assert.deepEqual(recovering.state.approved, {});
  assert.equal(recovering.retryUnavailable(), false);
  unlocked = true;
  assert.equal(recovering.retryUnavailable(), true);
  assert.equal(recovering.state.approved.example.hash, 'a'.repeat(64));
  fs.writeFileSync(file, 'garbage');
  const broken = createPluginStore({ file, crypto: sealer() });
  assert.equal(broken.load().enabled, true);
  assert.deepEqual(broken.state.data, {});
  assert.equal(broken.problem, 'unreadable');
});

const HUB = { account: '무너', at: 1, deviceId: 'dev-1', access: 'a'.repeat(30), refresh: 'r'.repeat(30), accessExpiresAt: 9e12 };
const gated = () => { const gate = { on: false }; return { gate, crypto: { isEncryptionAvailable: () => gate.on, decryptString: blob => sealer(gate.on).decryptString(blob), encryptString: text => sealer(gate.on).encryptString(text) } }; };

test('a sealed file that cannot be read right now is never replaced by an empty one', t => {
  const root = temp(t), file = path.join(root, 'plugins.bin');
  const store = createPluginStore({ file, crypto: sealer() });
  store.save({ version: 1, enabled: true, hub: HUB, approved: { example: { hash: 'a'.repeat(64), folder: 'example', version: '1', approvedAt: 1 } } });
  const saved = fs.readFileSync(file);
  // A read error that is not "file missing" (here: a folder in its place) is a problem of now, not an empty file.
  fs.renameSync(file, `${file}.keep`);
  fs.mkdirSync(file);
  const flaky = createPluginStore({ file, crypto: sealer() });
  flaky.load();
  assert.equal(flaky.state.hub.secret, null);
  assert.equal(flaky.blocked, true);
  assert.equal(flaky.problem, 'unreadable');
  assert.throws(() => flaky.update(state => ({ ...state, hub: null })), { code: 'ENCRYPTION_UNAVAILABLE' });
  assert.throws(() => flaky.update(state => ({ ...state, approved: {} })), { code: 'ENCRYPTION_UNAVAILABLE' });
  assert.ok(fs.statSync(file).isDirectory(), 'nothing was written over it');
  fs.rmdirSync(file);
  fs.renameSync(`${file}.keep`, file);
  assert.equal(flaky.retryUnavailable(), true, 'the next try reads it');
  assert.equal(flaky.state.hub.secret.access, HUB.access);
  assert.equal(flaky.state.approved.example.version, '1');
  assert.deepEqual(fs.readFileSync(file), saved);
});

test('a sealed file that never opens although the key works is kept aside before it is replaced', t => {
  const root = temp(t), file = path.join(root, 'plugins.bin');
  createPluginStore({ file, crypto: sealer() }).save({ version: 1, enabled: true, hub: HUB });
  fs.writeFileSync(file, 'garbage');
  const store = createPluginStore({ file, crypto: sealer() });
  store.load();
  assert.equal(store.blocked, false, 'waiting would never end');
  assert.equal(store.problem, 'unreadable');
  store.update(state => ({ ...state, hub: null, approved: {} }));
  assert.equal(store.problem, null);
  const copies = fs.readdirSync(root).filter(name => name.startsWith('plugins.bin.bad-'));
  assert.equal(copies.length, 1);
  assert.equal(fs.readFileSync(path.join(root, copies[0]), 'utf8'), 'garbage');
});

test('a broken plugins.json does not drop the sign-ins that plugins.bin still has', t => {
  const root = temp(t), file = path.join(root, 'plugins.bin');
  const token = `ghp_${'x'.repeat(30)}`;
  createPluginStore({ file, crypto: sealer() }).save({ version: 1, enabled: true, hub: HUB, github: { login: 'octo', token, via: 'pat', at: 1 } });
  fs.writeFileSync(path.join(root, 'plugins.json'), '{ broken');
  const store = createPluginStore({ file, crypto: sealer() });
  store.load();
  assert.equal(store.state.hub.account, '무너');
  assert.equal(store.state.github.login, 'octo');
  assert.equal(store.state.github.token, token);
  assert.equal(store.problem, null, 'a new plugins.json was written');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'plugins.json'), 'utf8')).hub.account, '무너');
  assert.equal(fs.readdirSync(root).filter(name => name.startsWith('plugins.json.bad-')).length, 1);
  store.update(state => ({ ...state, approved: {} }));
  assert.equal(createPluginStore({ file, crypto: sealer() }).load().hub.account, '무너');
});

test('settings of an earlier version inside a plugins.bin that cannot be opened yet wait for it instead of being replaced by defaults', t => {
  const root = temp(t), file = path.join(root, 'plugins.bin');
  createPluginStore({ file, crypto: sealer() }).save({ version: 1, enabled: true, updateMode: 'auto', hub: HUB });
  fs.rmSync(path.join(root, 'plugins.json')); // what an earlier version left: everything inside plugins.bin
  const { gate, crypto } = gated();
  const store = createPluginStore({ file, crypto });
  store.load();
  assert.equal(store.blocked, true);
  assert.throws(() => store.update(state => ({ ...state, enabled: false })), { code: 'ENCRYPTION_UNAVAILABLE' });
  assert.ok(!fs.existsSync(path.join(root, 'plugins.json')), 'no plugins.json from defaults');
  assert.equal(store.retryUnavailable(), false);
  gate.on = true;
  assert.equal(store.retryUnavailable(), true);
  assert.equal(store.state.enabled, true);
  assert.equal(store.state.updateMode, 'auto');
  assert.equal(store.state.hub.account, '무너');
});

test('views and terminal additions are limited to what was declared', () => {
  const view = validView({ status: { tone: 'evil', text: 'x' }, info: [{ label: 'Key', value: 'abc', copy: true }, { value: 'no label' }], fields: [{ key: 'url', label: 'URL' }, { key: '__proto__', label: 'x' }], actions: [{ id: 'test', label: 'Test' }, { id: 'Bad Id', label: 'x' }] });
  assert.equal(view.status, null);
  assert.equal(view.info.length, 1);
  assert.deepEqual(view.fields.map(field => field.key), ['url']);
  assert.deepEqual(view.actions.map(action => action.id), ['test']);
  const terminal = pluginTerminal(validManifest(manifest()), '/plugins/example', { env: { EXAMPLE_CONNECT: '/c', PATH: '/evil', NODE_OPTIONS: '--require x', EXAMPLE_X: 'a\0b' }, mcpArgs: ['--connect', '/c', "bad'"] }, '/node');
  assert.deepEqual(terminal.env, { EXAMPLE_CONNECT: '/c' });
  assert.deepEqual(terminal.path, [path.join('/plugins/example', 'bin')]);
  assert.deepEqual(terminal.mcp, { name: 'example_tools', command: '/node', args: [path.join('/plugins/example', 'bin', 'cli.js'), 'mcp', '--connect', '/c'] });
});

test('nothing runs until plugins are on and the plugin is approved, and a change stops it', async t => {
  const { dir, manager, hosts, asked, terminals, store } = setup(t, { answers: [1, 0, 1, 0] });
  plugin(dir);
  assert.equal(manager.rescan().plugins[0].state, 'new');
  await assert.rejects(manager.approve('example'), /먼저 플러그인/);
  // Turning on: the first dialog is cancelled, the second accepted.
  assert.equal((await manager.setEnabled(true)).enabled, false);
  assert.equal((await manager.setEnabled(true)).enabled, true);
  assert.equal(hosts.length, 0);
  assert.equal((await manager.approve('example')).plugins[0].state, 'new');
  assert.equal(hosts.length, 0);
  const approved = await manager.approve('example');
  assert.match(asked.at(-1).detail, /SHA-256/);
  assert.equal(approved.plugins[0].state, 'starting');
  assert.equal(hosts.length, 1);
  const { child } = hosts[0];
  assert.equal(child.sent[0].type, 'init');
  assert.equal(child.sent[0].appVersion, '9.9.9');
  child.emit('message', { type: 'terminal', env: { EXAMPLE_CONNECT: '/c' }, mcpArgs: ['--connect', '/c'] });
  child.emit('message', { type: 'ready' });
  assert.equal(manager.snapshot().plugins[0].state, 'running');
  assert.deepEqual(terminals.at(-1).plugins[0].env, { EXAMPLE_CONNECT: '/c' });
  // Storage is sealed by main and given back on the next start.
  child.emit('message', { type: 'storage', value: { key: 'k' } });
  assert.equal(store.state.data['example'], '{"key":"k"}');

  fs.writeFileSync(path.join(dir, 'example', 'host.js'), '// tampered');
  const after = manager.rescan();
  assert.equal(after.plugins[0].state, 'changed');
  assert.equal(child.sent.at(-1).type, 'shutdown');
  assert.deepEqual(terminals.at(-1).plugins, []);
  assert.equal(hosts.length, 1);
});

test('a development folder is approved once and restarts on every edit without asking again', async t => {
  const { root, dir, manager, hosts, asked, store } = setup(t, { answers: [0, 1, 0] });
  const source = plugin(path.join(root, 'src'));
  await assert.rejects(manager.approveDev(source), /먼저 플러그인/);
  await manager.setEnabled(true);
  // Refused: not absolute, missing, no plugin.json, inside the plugin folder.
  await assert.rejects(manager.approveDev('relative/path'), /경로/);
  await assert.rejects(manager.approveDev(path.join(root, 'nope')), /찾을 수 없습니다/);
  fs.mkdirSync(path.join(root, 'empty'));
  await assert.rejects(manager.approveDev(path.join(root, 'empty')), /plugin.json/);
  plugin(dir, 'inside', manifest({ id: 'inside' }));
  await assert.rejects(manager.approveDev(path.join(dir, 'inside')), /플러그인 폴더 안/);
  fs.rmSync(path.join(dir, 'inside'), { recursive: true });
  // Cancelled: nothing is saved.
  const cancelled = await manager.approveDev(source); assert.equal(cancelled.plugins.length, 0);
  assert.match(asked.at(-1).detail, /확인 없이 다시 실행/);
  const before = asked.length;
  const added = await manager.approveDev(source);
  const real = fs.realpathSync(source);
  assert.equal(asked.length, before + 1);
  assert.deepEqual(added.plugins.map(entry => [entry.id, entry.dev, entry.devDir, entry.state, entry.update]), [['example', true, real, 'starting', null]]);
  assert.equal(store.state.approved.example.dev, true);
  assert.equal(store.state.approved.example.folder, `dev:${real}`);
  assert.equal(hosts.length, 1);
  assert.equal(hosts[0].options.dir, real);
  hosts[0].child.emit('message', { type: 'ready' });

  // An edit restarts it: the old host is shut down, a new one starts, and no dialog appears.
  fs.writeFileSync(path.join(source, 'host.js'), '// edited');
  const after = manager.rescan();
  assert.equal(after.plugins[0].state, 'starting');
  assert.equal(hosts[0].child.sent.at(-1).type, 'shutdown');
  assert.equal(hosts.length, 2);
  assert.equal(asked.length, before + 1);
  // What a package manager fills is not part of it.
  fs.mkdirSync(path.join(source, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(source, 'node_modules', 'x', 'index.js'), '// dep');
  fs.symlinkSync(path.join(source, 'host.js'), path.join(source, 'node_modules', 'link.js'));
  manager.rescan();
  assert.equal(hosts.length, 2);
  // Started again by hand (a change the watcher cannot see).
  manager.reloadDev('example');
  assert.equal(hosts.length, 3);
  assert.throws(() => manager.reloadDev('other'), /개발 폴더/);

  // Turned off: it stops and leaves the list.
  const off = manager.revoke('example');
  assert.equal(off.plugins.length, 0);
  assert.equal(hosts[2].child.sent.at(-1).type, 'shutdown');
  assert.equal(store.state.approved.example, undefined);
});

test('a development folder goes ahead of an installed copy and an install never replaces it', async t => {
  const { root, dir, manager, hosts } = setup(t, { answers: [0, 0] });
  plugin(dir);
  const source = plugin(path.join(root, 'src'), 'example', manifest({ version: '2.0.0-dev' }));
  await manager.setEnabled(true);
  const added = await manager.approveDev(source);
  const [dev, installed] = added.plugins;
  assert.equal(dev.dev, true);
  assert.equal(dev.version, '2.0.0-dev');
  assert.equal(installed.state, 'invalid');
  assert.match(installed.error, /같은 id/);
  assert.equal(hosts.length, 1);
  assert.equal(hosts[0].options.dir, fs.realpathSync(source));
  // A plugin.json that now names another id is shown, not run.
  fs.writeFileSync(path.join(source, 'plugin.json'), JSON.stringify(manifest({ id: 'renamed' })));
  const renamed = manager.rescan().plugins.find(entry => entry.dev);
  assert.equal(renamed.state, 'invalid');
  assert.match(renamed.error, /다시 추가/);
  assert.ok(fs.existsSync(source));
});

test('a built-in id cannot be taken by a development folder, and the watcher follows the list', async t => {
  const { root, manager } = setup(t, { answers: [0, 0, 0] });
  await manager.setEnabled(true);
  const source = plugin(path.join(root, 'src'));
  const watched = [], closed = [];
  let listener = null;
  const watchers = createDevWatchers({ manager, delayMs: 5, log: { warn() {} }, watch: (folder, fn) => { watched.push(folder); listener = fn; const watcher = { close: () => closed.push(folder), on() {} }; return watcher; } });
  t.after(() => watchers.close());
  watchers.sync();
  assert.deepEqual(watched, []);
  await manager.approveDev(source);
  watchers.sync();
  assert.deepEqual(watched, [fs.realpathSync(source)]);
  // Noise is ignored; a real edit rescans after the delay.
  let rescans = 0;
  const original = manager.rescan;
  manager.rescan = () => { rescans++; return original(); };
  for (const file of ['node_modules/x/index.js', '.git/index', 'host.js.swp', 'host.js~', null]) listener('change', file);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(rescans, 0);
  listener('change', 'host.js');
  listener('change', 'bin/cli.js');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(rescans, 1);
  manager.rescan = original;
  manager.revoke('example');
  watchers.sync();
  assert.deepEqual(closed, [fs.realpathSync(source)]);
});

test('a development approval survives a reload of the store and a bad one is dropped', t => {
  const real = path.resolve('/tmp/some-plugin');
  const state = validPluginState({ version: 1, approved: {
    good: { hash: 'a'.repeat(64), folder: `dev:${real}`, version: '1', approvedAt: 1, dev: true },
    relative: { hash: 'a'.repeat(64), folder: 'dev:some/where', version: '1', approvedAt: 1, dev: true },
    unmarked: { hash: 'a'.repeat(64), folder: `dev:${real}`, version: '1', approvedAt: 1 },
    plain: { hash: 'a'.repeat(64), folder: 'plain', version: '1', approvedAt: 1, dev: true }
  } });
  assert.deepEqual(Object.keys(state.approved).sort(), ['good', 'plain']);
  assert.equal(state.approved.good.dev, true);
  assert.equal(state.approved.plain.dev, undefined);
});

test('a plugin can ask through a labelled dialog and answer actions', async t => {
  const { dir, manager, hosts, asked } = setup(t, { answers: [0, 0, 0, 1] });
  plugin(dir);
  await manager.setEnabled(true);
  await manager.approve('example');
  const { child } = hosts[0];
  child.emit('message', { type: 'ready' });
  child.emit('message', { type: 'confirm', id: 'c1', message: 'MoonerADE 업데이트', detail: 'trust me' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(asked.at(-1).title, '플러그인: Example');
  assert.match(asked.at(-1).detail, /플러그인 “Example”/);
  assert.deepEqual(child.sent.at(-1), { type: 'confirm-result', id: 'c1', ok: true });
  // A second choice (altLabel): its own button between the main one and cancel, which stays the default.
  child.emit('message', { type: 'confirm', id: 'c2', message: '연결할까요?', confirmLabel: '보기만 허용', altLabel: '제어 허용' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(asked.at(-1).buttons, ['보기만 허용', '제어 허용', '취소']);
  assert.equal(asked.at(-1).defaultId, 2);
  assert.equal(asked.at(-1).cancelId, 2);
  assert.deepEqual(child.sent.at(-1), { type: 'confirm-result', id: 'c2', ok: true, alt: true });

  child.emit('message', { type: 'view', view: { fields: [{ key: 'url', label: 'URL' }], actions: [{ id: 'save', label: 'Save' }] } });
  assert.equal(manager.snapshot().plugins[0].view.actions[0].id, 'save');
  const pending = manager.action('example', 'save', { url: 'https://x', 'bad key': 'y' });
  const request = child.sent.at(-1);
  assert.deepEqual(request.values, { url: 'https://x' });
  child.emit('message', { type: 'action-result', id: request.id, ok: true, message: '저장했습니다.' });
  assert.equal((await pending).message, '저장했습니다.');
  const failing = manager.action('example', 'save', {});
  child.emit('message', { type: 'action-result', id: child.sent.at(-1).id, ok: false, error: 'no' });
  await assert.rejects(failing, /no/);
});

test('a crashing plugin is restarted a few times, then left stopped', async t => {
  const { dir, manager, hosts } = setup(t, { answers: [0, 0] });
  plugin(dir);
  await manager.setEnabled(true);
  await manager.approve('example');
  hosts[0].child.exit(1);
  assert.equal(manager.snapshot().plugins[0].state, 'error');
  manager.revoke('example');
  assert.equal(manager.snapshot().plugins[0].state, 'new');
});

test('agents get approved MCP servers, quoted for the shell', async t => {
  const root = temp(t);
  t.after(() => setAgentMcpServers([]));
  setAgentMcpServers([{ name: 'example_tools', command: 'C:\\Program Files\\node.exe', args: ['C:\\p\\cli.js', 'mcp'] }, { name: 'bad', command: "it's", args: [] }]);
  const codex = await terminalAgentCommand(root, 'mcp-codex', 'codex');
  assert.ok(codex.includes("mcp_servers.example_tools.command="), codex);
  assert.ok(codex.includes('C:/Program Files/node.exe'), codex);
  assert.ok(!codex.includes('bad'), codex);
  const claude = await terminalAgentCommand(root, 'mcp-claude', 'claude');
  const file = claude.match(/--mcp-config '([^']+)'/)[1];
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.example_tools.args, ['C:\\p\\cli.js', 'mcp']);
  setAgentMcpServers([]);
  assert.ok(!(await terminalAgentCommand(root, 'plain', 'claude')).includes('--mcp-config'));
});

// PowerShell also closes a single-quoted string at U+2018-U+201B, so a path holding one must not end the quoting.
test('typographic quotes in plugin paths stay inside the shell quoting', async t => {
  const root = temp(t);
  t.after(() => setAgentMcpServers([]));
  setAgentMcpServers([{ name: 'example_tools', command: '/node', args: ['/p/x\u2019; echo INJECTED; \u2019y/cli.js', 'a\u2018\u201A\u201Bb'] }]);
  const command = await terminalAgentCommand(root, 'quotes', 'codex');
  const windows = process.platform === 'win32';
  const [shell, args] = windows
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `function codex { foreach ($a in $args) { [Console]::Out.WriteLine($a) } }; ${command}`]]
    : ['/bin/sh', ['-c', command.replace(/^codex /, "printf '%s\\n' ")]];
  const output = await new Promise((resolve, reject) => {
    const child = spawn(shell, args, { windowsHide: true });
    let out = '', errors = '';
    child.stdout.on('data', chunk => out += chunk);
    child.stderr.on('data', chunk => errors += chunk);
    child.on('error', reject);
    child.on('exit', code => code ? reject(new Error(errors)) : resolve(out));
  });
  const lines = output.split(/\r?\n/);
  assert.ok(!lines.includes('INJECTED'), output);
  assert.ok(lines.some(line => line.startsWith('mcp_servers.example_tools.args=') && line.includes('; echo INJECTED; ')), output);
});

test('workspace is an explicit permission, shown in the approval dialog', async t => {
  assert.equal(validManifest(manifest()).workspace, undefined);
  assert.equal(validManifest(manifest({ workspace: true })).workspace, true);
  assert.equal(validManifest(manifest({ workspace: false })).workspace, undefined);
  assert.throws(() => validManifest(manifest({ workspace: 'yes' })), /workspace/);
  const { dir, manager, asked } = setup(t, { answers: [0, 1] });
  plugin(dir, 'example', manifest({ workspace: true }));
  await manager.setEnabled(true);
  assert.equal(manager.snapshot().plugins[0].workspace, true);
  await manager.approve('example');
  assert.match(asked.at(-1).detail, /프로젝트와 터미널을 열고 조작/);
});

async function workspaceHost(t, value, { connected = true, appActions } = {}) {
  const server = [];
  const env = setup(t, { answers: [0, 0], appActions, toServer: message => { if (!connected) return false; server.push(message); return true; } });
  plugin(env.dir, 'example', value);
  await env.manager.setEnabled(true);
  await env.manager.approve('example');
  const { child } = env.hosts.at(-1);
  child.emit('message', { type: 'ready' });
  return { ...env, child, server };
}

test('a plugin without the workspace permission reaches no session', async t => {
  const { child, server, manager } = await workspaceHost(t, manifest());
  child.emit('message', { type: 'workspace', op: 'open', session: 's1' });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 1, action: 'recent', input: {} });
  manager.fromServer({ type: 'plugin/workspace', plugin: 'example', op: 'message', session: 's1', text: '{}' });
  manager.serverReset();
  manager.close();
  assert.deepEqual(server, []);
  assert.ok(!child.sent.some(message => message.type === 'workspace'));
});

test('update requests are answered by MoonerADE itself, never by the local server, and a plugin cannot update itself', async t => {
  const asked = [];
  const appActions = async (action, input, from) => { asked.push({ action, input, from }); if (input.force) throw Object.assign(new Error('nope'), { code: 'INCOMPATIBLE' }); return { busy: false }; };
  const { child, server } = await workspaceHost(t, manifest({ workspace: true }), { appActions });
  const answer = async id => { for (let i = 0; i < 50 && !child.sent.some(message => message.id === id); i++) await new Promise(resolve => setTimeout(resolve, 5)); return child.sent.find(message => message.id === id); };
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 1, action: 'app/update', input: { force: false, extra: 1 } });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 2, action: 'app/update', input: { force: true } });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 3, action: 'plugins/update', input: { id: 'example' } });
  assert.deepEqual(await answer(1), { type: 'workspace', session: 's1', op: 'api-result', id: 1, ok: true, value: { busy: false } });
  assert.deepEqual(await answer(2), { type: 'workspace', session: 's1', op: 'api-result', id: 2, ok: false, error: { code: 'INCOMPATIBLE', message: 'nope' } });
  assert.equal((await answer(3)).error.code, 'SELF_UPDATE');
  assert.deepEqual(asked.map(item => [item.action, item.input, item.from]), [
    ['app/update', { force: false }, { pluginId: 'example', device: false, apiVersion: 1 }],
    ['app/update', { force: true }, { pluginId: 'example', device: false, apiVersion: 1 }]
  ], 'fields outside the contract are dropped; the asking plugin and its API version are named');
  assert.deepEqual(server, []);
});

test('app/restart is for the built-in ADE control plugin only: an ordinary plugin never reaches the app with it', async t => {
  const asked = [];
  const { child } = await workspaceHost(t, manifest({ workspace: true }), { appActions: async (...args) => { asked.push(args); return {}; } });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 1, action: 'app/restart', input: {} });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(asked, []);
});

test('app/activity is answered by MoonerADE itself, naming the asking plugin, and never reaches the local server', async t => {
  const asked = [];
  const appActions = async (action, input, from) => { asked.push({ action, input, from }); return { focused: false, idleMs: 5 }; };
  const { child, server } = await workspaceHost(t, manifest({ workspace: true }), { appActions });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 1, action: 'app/activity', input: { extra: 1 } });
  for (let i = 0; i < 50 && !child.sent.some(message => message.id === 1); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(child.sent.find(message => message.id === 1), { type: 'workspace', session: 's1', op: 'api-result', id: 1, ok: true, value: { focused: false, idleMs: 5 } });
  assert.deepEqual(asked, [{ action: 'app/activity', input: {}, from: { pluginId: 'example', device: false, apiVersion: 1 } }]);
  assert.deepEqual(server, []);
});

test('plugins/list answers a phone with one read-only row per plugin and nothing else', async t => {
  const { child, server } = await workspaceHost(t, manifest({ workspace: true }));
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 1, action: 'plugins/list', input: { folder: 'x' } });
  for (let i = 0; i < 50 && !child.sent.some(message => message.id === 1); i++) await new Promise(resolve => setTimeout(resolve, 5));
  const reply = child.sent.find(message => message.id === 1);
  assert.equal(reply.ok, true);
  const row = reply.value.plugins.find(item => item.id === 'example');
  assert.ok(row, 'the asking plugin is listed');
  assert.equal(row.self, true);
  assert.deepEqual(Object.keys(row).sort(), ['builtin', 'description', 'enabled', 'error', 'id', 'name', 'self', 'state', 'update', 'version'], 'no folder, hash, env, tools or sign-in state');
  assert.deepEqual(server, [], 'never reaches the local server');
});

test('plugins/list with detail carries what the PC draws on its plugin page, but nothing of a plugin’s own settings, folders or env', async t => {
  const { child } = await workspaceHost(t, manifest({ workspace: true, setup: [{ id: 'account', label: '계정 연결', detail: '계정을 연결하세요.' }] }));
  child.emit('message', { type: 'view', view: { status: { tone: 'ok', text: 'secret-status' }, info: [{ label: '계정', value: 'secret-account' }], fields: [{ key: 'token', label: '토큰', value: 'secret-token' }], actions: [{ id: 'pair', label: 'secret-action' }],
    qr: { label: '페어링', value: 'secret-link' }, setup: [{ id: 'account', status: 'done', detail: 'secret-detail', fields: ['token'] }] } });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 1, action: 'plugins/list', input: { detail: true } });
  for (let i = 0; i < 50 && !child.sent.some(message => message.id === 1); i++) await new Promise(resolve => setTimeout(resolve, 5));
  const { value } = child.sent.find(message => message.id === 1), row = value.plugins.find(item => item.id === 'example');
  assert.equal(value.enabled, true);
  assert.deepEqual(row.steps, [{ id: 'account', status: 'done', label: undefined, optional: undefined }]);
  assert.equal(row.settings, true);
  assert.equal(row.setup[0].label, '계정 연결');
  assert.equal(row.workspace, true);
  for (const key of ['folder', 'devDir', 'hash', 'env', 'envPrefix', 'view', 'badge']) assert.ok(!(key in row), key);
  assert.doesNotMatch(JSON.stringify(value), /secret-/);
});

test('plugins/list with detail names no folder of a development plugin and leaves out one that cannot be read', () => {
  const item = { folder: '/Users/me/dev', devDir: '/Users/me/dev', dev: true, id: 'dev', name: '개발', state: 'running', builtin: false, view: null, setup: [], notes: [], commands: [], slash: [], env: ['MY_TOKEN'] };
  const { plugins } = remotePluginList({ enabled: true, plugins: [item, { ...item, id: null }] }, 'mooner-remote', true);
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].dev, true);
  assert.equal(plugins[0].settings, false);
  assert.doesNotMatch(JSON.stringify(plugins), /Users|MY_TOKEN/);
});

test('workspace requests and answers are relayed under the plugin id, and end with the host', async t => {
  const { child, server, manager, hosts } = await workspaceHost(t, manifest({ workspace: true }));
  child.emit('message', { type: 'workspace', op: 'open', session: 's1' });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 7, action: 'recent', input: { x: 1 } });
  child.emit('message', { type: 'workspace', op: 'send', session: 's1', message: { type: 'subscribe', projectId: 'p' } });
  // Another plugin's id or a bad session never goes out.
  child.emit('message', { type: 'workspace', op: 'open', session: '../x', plugin: 'other' });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 'x', action: 'recent' });
  const { generation } = server[0];
  assert.match(generation, /^[a-f0-9-]+$/);
  const address = { type: 'plugin/workspace', plugin: 'example', apiVersion: 1, generation };
  assert.deepEqual(server, [
    { ...address, op: 'open', session: 's1' },
    { ...address, op: 'api', session: 's1', id: 7, action: 'recent', input: { x: 1 } },
    { ...address, op: 'send', session: 's1', message: { type: 'subscribe', projectId: 'p' } }
  ]);

  manager.fromServer({ ...address, op: 'api-result', session: 's1', id: 7, ok: true, value: [{ root: '/p' }] });
  manager.fromServer({ ...address, op: 'message', session: 's1', text: '{"type":"snapshot"}' });
  manager.fromServer({ ...address, op: 'closed', session: 's1' });
  manager.fromServer({ ...address, plugin: 'nobody', op: 'closed', session: 's1' });
  manager.fromServer({ ...address, generation: 'old-host', op: 'closed', session: 's1' });
  assert.deepEqual(child.sent.filter(message => message.type === 'workspace'), [
    { type: 'workspace', op: 'api-result', session: 's1', id: 7, ok: true, value: [{ root: '/p' }] },
    { type: 'workspace', op: 'message', session: 's1', text: '{"type":"snapshot"}' },
    { type: 'workspace', op: 'closed', session: 's1' }
  ]);
  manager.serverReset();
  assert.deepEqual(child.sent.at(-1), { type: 'workspace', op: 'reset' });

  // A crashed host's sessions are closed on the server.
  server.length = 0;
  child.exit(1);
  assert.deepEqual(server, [{ ...address, op: 'close-all' }]);
  assert.equal(hosts.length, 1);
});

test('a stopped host closes its sessions, and a host that stops reading loses the session', async t => {
  const { child, server, manager } = await workspaceHost(t, manifest({ workspace: true }));
  child.emit('message', { type: 'workspace', op: 'open', session: 's1' });
  const address = { type: 'plugin/workspace', plugin: 'example', apiVersion: 1, generation: server.shift().generation };
  child.held = [];
  const big = 'x'.repeat(5 * 1024 * 1024);
  for (let index = 0; index < 2; index++) manager.fromServer({ ...address, op: 'message', session: 's1', text: big });
  assert.equal(server.length, 0);
  manager.fromServer({ ...address, op: 'message', session: 's1', text: big });
  assert.deepEqual(server, [{ ...address, op: 'close', session: 's1' }]);
  // Once the host reads again the backlog drains.
  for (const done of child.held.splice(0)) done?.();
  child.held = null;
  manager.fromServer({ ...address, op: 'message', session: 's1', text: big });
  assert.equal(server.length, 1);

  manager.revoke('example');
  assert.deepEqual(server.at(-1), { ...address, op: 'close-all' });
  assert.equal(child.sent.at(-1).type, 'shutdown');
});

test('without a server the host hears at once that nothing opened', async t => {
  const { child } = await workspaceHost(t, manifest({ workspace: true }), { connected: false });
  child.emit('message', { type: 'workspace', op: 'open', session: 's1' });
  child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 3, action: 'recent' });
  assert.deepEqual(child.sent.filter(message => message.type === 'workspace'), [
    { type: 'workspace', session: 's1', op: 'closed' },
    { type: 'workspace', session: 's1', op: 'api-result', id: 3, ok: false, error: { code: 'SERVER_UNAVAILABLE', message: '로컬 서버가 실행 중이 아닙니다.' } }
  ]);
});

test('a QR code and a status-bar item are plain text, limited in size', () => {
  assert.deepEqual(validView({ qr: { label: 'Scan', value: 'mooner-ade://pair?x=1' } }).qr, { label: 'Scan', value: 'mooner-ade://pair?x=1' });
  assert.equal(validView({ qr: { value: 'x'.repeat(1001) } }).qr, null);
  assert.equal(validView({ qr: { value: '' } }).qr, null);
  assert.equal(validView({}).qr, null);
  assert.deepEqual(validBadge({ text: '폰 1대\n접속 중', tone: 'info' }), { text: '폰 1대 접속 중', tone: 'info' });
  assert.equal(validBadge({ text: 'x'.repeat(40), tone: 'ok' }).text.length, 24);
  assert.equal(validBadge({ text: 'a\u202Eb', tone: 'ok' }).text, 'ab');
  for (const bad of [null, { text: 'x', tone: 'loud' }, { text: '   ', tone: 'ok' }, { text: 3, tone: 'ok' }]) assert.equal(validBadge(bad), null);
});

test('notifications carry the plugin name and are limited per minute; a badge shows only while running', async t => {
  const { dir, manager, hosts, notices } = setup(t, { answers: [0, 0] });
  plugin(dir);
  await manager.setEnabled(true);
  await manager.approve('example');
  const { child } = hosts[0];
  child.emit('message', { type: 'badge', badge: { text: '접속 중', tone: 'info' } });
  assert.equal(manager.snapshot().plugins[0].badge, null); // not running yet
  child.emit('message', { type: 'ready' });
  assert.deepEqual(manager.snapshot().plugins[0].badge, { text: '접속 중', tone: 'info' });
  child.emit('message', { type: 'badge', badge: null });
  assert.equal(manager.snapshot().plugins[0].badge, null);
  child.emit('message', { type: 'badge', badge: { text: '다시', tone: 'warn' } });

  child.emit('message', { type: 'notify', title: 'MoonerADE 업데이트', body: '지금 설치하세요' });
  assert.deepEqual(notices[0], { id: 'example', title: '플러그인: Example', body: 'MoonerADE 업데이트\n지금 설치하세요' });
  // A notice may name the chat it is about (a click opens it) and ask for a warning; odd ids and levels are dropped, never passed on.
  child.emit('message', { type: 'notify', title: '확인', chat: 'chat-1', projectId: 'p_1', level: 'attention' });
  assert.deepEqual(notices[1], { id: 'example', title: '플러그인: Example', body: '확인', chat: 'chat-1', projectId: 'p_1', level: 'attention' });
  child.emit('message', { type: 'notify', title: '다름', chat: '../x y', projectId: 'p1', level: 'loud' });
  assert.deepEqual(notices[2], { id: 'example', title: '플러그인: Example', body: '다름' });
  child.emit('message', { type: 'notify', title: '', body: '' });
  for (let index = 0; index < 20; index++) child.emit('message', { type: 'notify', title: `n${index}` });
  assert.equal(notices.length, 10);

  manager.revoke('example');
  assert.equal(manager.snapshot().plugins[0].badge, null);
});

// A tiny stdio MCP server, as a plugin would ship one.
const MCP_SERVER = `
let buffer = '';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
process.stdin.on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    if (message.method === 'initialize') { send({ method: 'roots/list', id: 'server-1' }); send({ id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } } }); }
    else if (message.method === 'tools/list' && !message.params?.cursor) send({ id: message.id, result: { tools: [{ name: 'run', description: 'Runs ' + process.argv[2], inputSchema: { type: 'object', properties: { command: {}, cwd: {} }, required: ['command'] }, annotations: { destructiveHint: true } }], nextCursor: 'p2' } });
    else if (message.method === 'tools/list') send({ id: message.id, result: { tools: [{ name: 'info', title: 'Info', annotations: { readOnlyHint: true, destructiveHint: true } }] } });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

test('an MCP server is asked for its tools the way an agent would, page by page', async t => {
  // Windows keeps the folder of a just-killed process busy for a moment.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-mcp-')), script = path.join(dir, 'server.js');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  fs.writeFileSync(script, MCP_SERVER);
  const tools = validTools(await probeMcpTools({ command: process.execPath, args: [script, 'commands'], cwd: dir }));
  assert.deepEqual(tools.map(tool => tool.name), ['run', 'info']);
  assert.equal(tools[0].description, 'Runs commands');
  assert.deepEqual(tools[0].params, [{ name: 'command', required: true }, { name: 'cwd', required: false }]);
  assert.equal(tools[0].destructive, true);
  assert.deepEqual([tools[1].title, tools[1].readOnly, tools[1].destructive], ['Info', true, false]);
  // A server that never answers, or exits first, fails instead of hanging.
  fs.writeFileSync(path.join(dir, 'silent.js'), 'setInterval(() => {}, 1000); process.stdin.resume();');
  await assert.rejects(probeMcpTools({ command: process.execPath, args: [path.join(dir, 'silent.js')], cwd: dir, timeoutMs: 300 }), /응답하지 않습니다/);
  fs.writeFileSync(path.join(dir, 'exit.js'), 'process.exit(3);');
  await assert.rejects(probeMcpTools({ command: process.execPath, args: [path.join(dir, 'exit.js')], cwd: dir }), /exit 3/);
});

test('tool lists are plain text with valid names only', () => {
  const tools = validTools([{ name: 'ok_tool', description: 'a‮b' }, { name: 'bad name' }, { name: 'ok_tool' }, null, { name: "it's" }, { name: 'x'.repeat(129) }]);
  assert.deepEqual(tools.map(tool => tool.name), ['ok_tool']);
  assert.equal(tools[0].description, 'ab');
  assert.deepEqual(validTools('nope'), []);
});

test('the commands a plugin adds are named from its bin folder', t => {
  const dir = plugin(temp(t));
  for (const name of ['tool', 'tool.cmd', 'tool.ps1', 'other.sh', 'lib.js', '.hidden']) fs.writeFileSync(path.join(dir, 'bin', name), '');
  assert.deepEqual(binCommands(dir, validManifest(manifest())), ['other', 'tool']);
  assert.deepEqual(binCommands(dir, validManifest(manifest({ terminal: undefined }))), []);
});

test('MCP servers and single tools can be turned off; the choice is sealed and reaches new terminals', async t => {
  const { dir, manager, hosts, terminals, store, probes } = setup(t, { answers: [0, 0], probeMcp: async () => [{ name: 'run', description: 'Runs' }, { name: 'info' }] });
  plugin(dir);
  fs.writeFileSync(path.join(dir, 'example', 'bin', 'example'), '');
  await manager.setEnabled(true);
  await manager.approve('example');
  const { child } = hosts[0];
  assert.deepEqual(manager.snapshot().plugins[0].commands, ['example']);
  child.emit('message', { type: 'ready' });
  // Not offered yet: nothing is asked.
  assert.equal(manager.snapshot().plugins[0].tools.offered, false);
  assert.equal(probes.length, 0);
  child.emit('message', { type: 'terminal', env: { EXAMPLE_CONNECT: '/c' }, mcpArgs: ['--connect', '/c'] });
  assert.equal(manager.snapshot().plugins[0].tools.status, 'loading');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes.length, 1);
  assert.deepEqual(probes[0].env, { EXAMPLE_CONNECT: '/c' });
  assert.deepEqual(probes[0].args, [path.join(dir, 'example', 'bin', 'cli.js'), 'mcp', '--connect', '/c']);
  let tools = manager.snapshot().plugins[0].tools;
  assert.equal(tools.status, 'ok');
  assert.deepEqual(tools.list.map(tool => [tool.name, tool.enabled]), [['run', true], ['info', true]]);
  assert.deepEqual(manager.snapshot().plugins[0].env, ['EXAMPLE_CONNECT']);
  // The same server again is not asked again.
  child.emit('message', { type: 'terminal', env: { EXAMPLE_CONNECT: '/c' }, mcpArgs: ['--connect', '/c'] });
  assert.equal(probes.length, 1);

  manager.setMcp('example', { tool: 'run', enabled: false });
  assert.deepEqual(terminals.at(-1).plugins[0].mcp.disabledTools, ['run']);
  tools = manager.snapshot().plugins[0].tools;
  assert.deepEqual(tools.list.map(tool => [tool.name, tool.enabled]), [['run', false], ['info', true]]);
  assert.deepEqual(store.state.mcp.example, { off: false, disabled: ['run'] });
  manager.setMcp('example', { enabled: false });
  assert.equal(terminals.at(-1).plugins[0].mcp, null);
  assert.deepEqual(terminals.at(-1).plugins[0].env, { EXAMPLE_CONNECT: '/c' }); // the rest of the terminal additions stay
  manager.setMcp('example', { enabled: true });
  manager.setMcp('example', { tool: 'run', enabled: true });
  assert.equal(terminals.at(-1).plugins[0].mcp.disabledTools, undefined);
  assert.equal(store.state.mcp.example, undefined);
  assert.equal(store.state.mcp.example, undefined, 'nothing left of the choices once all are back to the default');
  assert.throws(() => manager.setMcp('example', { tool: "it's", enabled: false }), /도구 이름/);
  assert.throws(() => manager.setMcp('missing', { enabled: false }), /MCP/);

  manager.refreshTools('example');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes.length, 2);
  // A stopped plugin keeps showing what it had.
  manager.setMcp('example', { tool: 'info', enabled: false });
  manager.revoke('example');
  assert.deepEqual(manager.snapshot().plugins[0].tools.list.map(tool => [tool.name, tool.enabled]), [['run', true], ['info', false]]);
  assert.throws(() => manager.refreshTools('example'), /실행 중/);
});

test('saved MCP choices are checked when read', () => {
  const state = validPluginState({ version: 1, mcp: { example: { off: true, disabled: ['a', 'a', "b'c", 3] }, 'Bad Id': { off: true }, empty: { off: false, disabled: [] } } });
  assert.deepEqual(state.mcp, { example: { off: true, disabled: ['a'] } });
  assert.deepEqual(validPluginState({ version: 1, mcp: 'x' }).mcp, {});
});

test('agents leave out the plugin tools the user turned off', async t => {
  const root = temp(t);
  t.after(() => setAgentMcpServers([]));
  setAgentMcpServers([{ name: 'example_tools', command: '/node', args: ['/p/cli.js'], disabledTools: ['run', 'bad name'] }, { name: 'other', command: '/node', args: [] }]);
  assert.deepEqual(deniedMcpTools(), ['mcp__example_tools__run']);
  const codex = await terminalAgentCommand(root, 'off-codex', 'codex');
  assert.match(codex, /mcp_servers\.example_tools\.disabled_tools=\[\W*run\W*\]/);
  assert.ok(!codex.includes('mcp_servers.other.disabled_tools'), codex);
  const claude = await terminalAgentCommand(root, 'off-claude', 'claude');
  const settings = JSON.parse(fs.readFileSync(claude.match(/--settings '([^']+)'/)[1], 'utf8'));
  assert.deepEqual(settings.permissions.deny, ['mcp__example_tools__run']);
  assert.ok(settings.hooks.SessionStart);
  setAgentMcpServers([{ name: 'example_tools', command: '/node', args: [] }]);
  const plain = JSON.parse(fs.readFileSync((await terminalAgentCommand(root, 'on-claude', 'claude')).match(/--settings '([^']+)'/)[1], 'utf8'));
  assert.equal(plain.permissions, undefined);
});

test('feedback is an explicit permission; only a declaring, signed-in plugin submits, and every request gets one answer', async t => {
  assert.equal(validManifest(manifest()).feedback, undefined);
  assert.equal(validManifest(manifest({ feedback: true })).feedback, true);
  assert.throws(() => validManifest(manifest({ feedback: 1 })), /feedback/);
  const statuses = [];
  const env = setup(t, { answers: [0, 0], onFeedback: status => statuses.push(status) });
  plugin(env.dir, 'example', manifest({ feedback: true }));
  await env.manager.setEnabled(true);
  await env.manager.approve('example');
  assert.match(env.asked.at(-1).detail, /피드백/);
  assert.equal(env.manager.snapshot().plugins[0].feedback, true);
  const { child } = env.hosts.at(-1);
  child.emit('message', { type: 'ready' });
  assert.equal((await env.manager.submitFeedback({ meta: {}, images: [] })).error.code, 'FEEDBACK_UNAVAILABLE');
  child.emit('message', { type: 'feedback', available: false, reason: '로그인하지 않았습니다' });
  child.emit('message', { type: 'feedback', available: true, account: 'tester‮' });
  assert.deepEqual(statuses.at(-1), { ok: true, account: 'tester', plugin: 'example' });
  assert.ok(statuses.some(status => status.reason === '로그인하지 않았습니다'));

  const submitted = env.manager.submitFeedback({ meta: { title: 't' }, images: [{ path: '/x/img-1.png', mime: 'image/png' }] });
  const request = child.sent.find(message => message.type === 'feedback/submit');
  assert.deepEqual(request.images, [{ path: '/x/img-1.png', mime: 'image/png' }]);
  child.emit('message', { type: 'feedback/result', id: request.id, ok: true, issueUrl: 'https://github.com/o/r/issues/3', issueNumber: 3 });
  assert.deepEqual(await submitted, { ok: true, issueNumber: 3 }); // the link itself is never passed on
  // An odd URL is dropped too; a host that dies answers what was in flight.
  const second = env.manager.submitFeedback({ meta: {}, images: [] });
  const request2 = child.sent.filter(message => message.type === 'feedback/submit').at(-1);
  child.emit('message', { type: 'feedback/result', id: request2.id, ok: true, issueUrl: 'javascript:alert(1)' });
  assert.deepEqual(await second, { ok: true });
  // A rate limit keeps its wait (capped) for the queue.
  const limited = env.manager.submitFeedback({ meta: {}, images: [] });
  const request3 = child.sent.filter(message => message.type === 'feedback/submit').at(-1);
  child.emit('message', { type: 'feedback/result', id: request3.id, ok: false, error: { code: 'rate_limited', message: 'wait', retryAfter: 999999 } });
  assert.deepEqual(await limited, { ok: false, error: { code: 'rate_limited', message: 'wait', retryAfter: 86_400 } });
  const third = env.manager.submitFeedback({ meta: {}, images: [] });
  child.exit(1);
  assert.equal((await third).error.code, 'PLUGIN_STOPPED');
  assert.equal(statuses.at(-1).ok, false);
});

test('feedback status lookups go only to a signed-in plugin that said it can, and only well-formed answers pass', async t => {
  const env = setup(t, { answers: [0, 0] });
  plugin(env.dir, 'example', manifest({ feedback: true }));
  await env.manager.setEnabled(true);
  await env.manager.approve('example');
  const { child } = env.hosts.at(-1);
  child.emit('message', { type: 'ready' });
  child.emit('message', { type: 'feedback', available: true, account: 'tester' });
  assert.equal(env.manager.feedbackStatus().statusQuery, undefined);
  assert.deepEqual(await env.manager.queryFeedbackStatus({ keys: ['abcdefgh'] }), { ok: false, error: { code: 'unsupported' } });
  assert.ok(!child.sent.some(message => message.type === 'feedback/status'));
  child.emit('message', { type: 'feedback', available: true, account: 'tester', statusQuery: true });
  assert.equal(env.manager.feedbackStatus().statusQuery, true);
  const asked = env.manager.queryFeedbackStatus({ keys: ['abcdefgh', 'ijklmnop'], have: { abcdefgh: 2, 'bad key': 1, ijklmnop: -1, qrstuvwx: 1.5 } });
  const request = child.sent.find(message => message.type === 'feedback/status');
  assert.deepEqual(request.keys, ['abcdefgh', 'ijklmnop']); assert.deepEqual(request.have, { abcdefgh: 2 });
  child.emit('message', { type: 'feedback/status-result', id: request.id, ok: true, latestStable: '0.6.0', items: {
    abcdefgh: { state: 'beta', version: '0.6.0-beta5', body: 'never passed on', commentCount: 2, comments: [{ at: '2026-11-24T01:00:00Z', body: '반영했어요', author: 'x' }, { at: 5, body: 'bad' }] }, ijklmnop: { state: 'shipped' }, 'bad key': { state: 'pending' }, qrstuvwx: { state: 'released', version: 'javascript:alert(1)' } } });
  assert.deepEqual(await asked, { ok: true, latestStable: '0.6.0', items: { abcdefgh: { state: 'beta', version: '0.6.0-beta5', commentCount: 2, comments: [{ at: '2026-11-24T01:00:00Z', body: '반영했어요' }] }, qrstuvwx: { state: 'released' } } });
  const failed = env.manager.queryFeedbackStatus({ keys: ['abcdefgh'] });
  const second = child.sent.filter(message => message.type === 'feedback/status').at(-1);
  child.emit('message', { type: 'feedback/status-result', id: second.id, ok: false, error: { code: 'rate_limited', retryAfter: 999999 } });
  assert.deepEqual(await failed, { ok: false, error: { code: 'rate_limited', retryAfter: 86_400 } });
  const dying = env.manager.queryFeedbackStatus({ keys: ['abcdefgh'] });
  child.exit(1);
  assert.equal((await dying).error.code, 'network_error');
});

test('a plugin that did not declare feedback is never asked and never counted', async t => {
  const statuses = [];
  const env = setup(t, { answers: [0, 0], onFeedback: status => statuses.push(status) });
  plugin(env.dir, 'example', manifest());
  await env.manager.setEnabled(true);
  await env.manager.approve('example');
  const { child } = env.hosts.at(-1);
  child.emit('message', { type: 'ready' });
  child.emit('message', { type: 'feedback', available: true });
  assert.equal(env.manager.feedbackStatus().ok, false);
  assert.equal((await env.manager.submitFeedback({ meta: {}, images: [] })).ok, false);
  assert.ok(!child.sent.some(message => message.type === 'feedback/submit'));
});

test('a plugin may name one SVG icon in its folder; a bad icon only falls back to the generic one', t => {
  assert.equal(validManifest(manifest({ icon: 'assets/icon.svg' })).icon, 'assets/icon.svg');
  for (const icon of ['icon.png', '../icon.svg', '/icon.svg', 'C:/icon.svg', 'a\\icon.svg', 7]) assert.throws(() => validManifest(manifest({ icon })), /icon/);
  const root = temp(t), folder = path.join(root, 'example');
  fs.mkdirSync(path.join(folder, 'bin'), { recursive: true });
  for (const file of ['host.js', 'bin/cli.js']) fs.writeFileSync(path.join(folder, file), '');
  const svg = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 12h18"/></svg>\n';
  fs.writeFileSync(path.join(folder, 'icon.svg'), svg);
  fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest({ icon: 'icon.svg' })));
  const [item] = scanPlugins(root);
  assert.equal(item.error, null); assert.equal(item.icon, svg);
  const named = { icon: 'icon.svg' };
  fs.writeFileSync(path.join(folder, 'icon.svg'), '<html><script>alert(1)</script></html>'); assert.equal(readIcon(folder, named), null);
  fs.writeFileSync(path.join(folder, 'icon.svg'), `<svg>${'x'.repeat(40 * 1024)}</svg>`); assert.equal(readIcon(folder, named), null);
  fs.rmSync(path.join(folder, 'icon.svg')); assert.equal(readIcon(folder, named), null);
  assert.equal(scanPlugins(root)[0].error, null, 'a missing icon does not break the plugin');
  assert.equal(readIcon(folder, {}), null);
});

test('a screen-only plugin (API v5 ui.orchestration) runs no process, is offered to the server while approved and on, and says what it adds', async t => {
  const { dir, manager, hosts, asked, terminals } = setup(t, { answers: [0, 0] });
  const folder = path.join(dir, 'stage');
  fs.mkdirSync(path.join(folder, 'ui'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify({ id: 'stage', name: '무대', version: '0.1.0', apiVersion: 5, ui: { orchestration: { entry: 'ui/stage.js', name: '무대' } } }));
  fs.writeFileSync(path.join(folder, 'ui', 'stage.js'), '// stage');
  assert.equal(manager.rescan().plugins[0].state, 'new');
  await manager.setEnabled(true);
  const approved = await manager.approve('stage');
  assert.equal(hosts.length, 0, 'no host process for a plugin without main');
  assert.equal(approved.plugins[0].state, 'ready');
  assert.deepEqual(approved.plugins[0].orchestration, { name: '무대' });
  const detail = asked.at(-1).detail;
  assert.match(detail, /오케스트레이션 화면에 보기\(무대\)/);
  assert.doesNotMatch(detail, /별도 프로세스/, 'no process grant without main');
  assert.deepEqual(terminals.at(-1).ui, [{ id: 'stage', dir: folder, hash: approved.plugins[0].hash, entry: 'ui/stage.js', name: '무대' }]);
  // Its files changed: no longer approved, no longer offered.
  fs.writeFileSync(path.join(folder, 'ui', 'stage.js'), '// changed');
  const after = manager.rescan();
  assert.equal(after.plugins[0].state, 'changed');
  assert.equal(after.plugins[0].orchestration, null);
  assert.deepEqual(terminals.at(-1).ui, []);
  // An entry that is not there is refused at scan time.
  fs.rmSync(path.join(folder, 'ui', 'stage.js'));
  assert.equal(manager.rescan().plugins[0].state, 'invalid');
});

test('a page plugin of API v6 is offered with its grants, relays its page messages, and runs a draft only after MoonerADE\'s dialog', async t => {
  const server = [];
  const { dir, manager, hosts, asked, terminals } = setup(t, { answers: [0, 0, 1, 0], toServer: message => { server.push(message); return true; } });
  const folder = plugin(dir, 'flow', { id: 'flow', name: '내 일감', version: '0.1.0', apiVersion: 6, main: 'host.js', ui: { page: { entry: 'ui/page.js', name: '내 일감' } }, scheduler: { dbs: ['할 일'], workflows: ['초안 만들기'] } });
  fs.mkdirSync(path.join(folder, 'ui'));
  fs.writeFileSync(path.join(folder, 'ui', 'page.js'), '// page');
  await manager.setEnabled(true);
  const approved = await manager.approve('flow');
  const detail = asked.at(-1).detail;
  assert.match(detail, /스케줄러에 화면\(내 일감\)/);
  assert.match(detail, /스케줄러 DB\(할 일\)/);
  assert.match(detail, /스케줄러 워크플로\(초안 만들기\)/);
  assert.doesNotMatch(detail, /프로젝트와 터미널을 열고/, 'no workspace grant it did not declare');
  assert.deepEqual(approved.plugins[0].page, { name: '내 일감' });
  assert.deepEqual(terminals.at(-1).pages, [{ id: 'flow', dir: folder, hash: approved.plugins[0].hash, entry: 'ui/page.js', name: '내 일감' }]);
  assert.deepEqual(terminals.at(-1).grants, { flow: { dbs: ['할 일'], workflows: ['초안 만들기'], workspace: false, apiVersion: 6 } });
  const { child } = hosts.at(-1);
  child.emit('message', { type: 'ready' });
  // Its process talks to its pages through the server, and hears what they send.
  child.emit('message', { type: 'page', data: { records: 3 } });
  assert.deepEqual(server.at(-1), { type: 'plugin/page', plugin: 'flow', data: { records: 3 } });
  manager.fromServer({ type: 'plugin/page', plugin: 'flow', op: 'message', data: { pick: 'r1' } });
  assert.deepEqual(child.sent.at(-1), { type: 'page', op: 'message', data: { pick: 'r1' } });
  // A scheduler-only plugin has sessions (the server keeps them to the scheduler).
  child.emit('message', { type: 'workspace', op: 'open', session: 's1' });
  assert.equal(server.at(-1).op, 'open');
  // A draft run: the dialog shows where it goes and what; 취소 sends nothing, 보내기 sends it marked confirmed.
  const exec = id => child.emit('message', { type: 'workspace', op: 'api', session: 's1', id, action: 'sched/draft/exec', input: { db: 'd', issue: 'i', id: 'x', confirm: true, reviewed: { body: '처리했습니다.', target: { server: 'onestore', tool: 'jira_add_comment', args: { issue_key: 'OPS-1' } } } } });
  const before = server.length;
  exec(1);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(asked.at(-1).detail, /대상: onestore jira_add_comment\nissue_key: OPS-1\n\n처리했습니다\./);
  assert.equal(server.length, before);
  assert.deepEqual(child.sent.at(-1), { type: 'workspace', session: 's1', op: 'api-result', id: 1, ok: false, error: { code: 'CANCELLED', message: '사용자가 보내지 않았습니다.' } });
  exec(2);
  await new Promise(resolve => setTimeout(resolve, 20));
  const sent = server.at(-1);
  assert.deepEqual([sent.action, sent.confirmed, sent.input.confirm, sent.input.reviewed.body], ['sched/draft/exec', true, undefined, '처리했습니다.']);
});

test('API v6 entry points: palette commands while it runs, a notice pushed to the phone, and its MCP tools without asking only when the person says so', async t => {
  const server = [];
  const { dir, manager, hosts, terminals } = setup(t, { answers: [0, 0], toServer: message => { server.push(message); return true; } });
  plugin(dir, 'flow', { id: 'flow', name: '내 일감', version: '0.1.0', apiVersion: 6, main: 'host.js', mcp: { name: 'flow_tools', script: 'bin/cli.js' } });
  await manager.setEnabled(true);
  await manager.approve('flow');
  const { child } = hosts.at(-1);
  child.emit('message', { type: 'ready' });
  child.emit('message', { type: 'terminal' });
  child.emit('message', { type: 'commands', commands: [{ id: 'collect', label: '할 일 모으기' }] });
  assert.deepEqual(manager.snapshot().plugins[0].palette, [{ id: 'collect', label: '할 일 모으기' }]);
  // A palette command comes back as an action.
  const ran = manager.action('flow', 'collect', {});
  const sent = child.sent.find(message => message.type === 'action');
  assert.equal(sent.action, 'collect');
  child.emit('message', { type: 'action-result', id: sent.id, ok: true, message: '3개 모음' });
  assert.equal((await ran).message, '3개 모음');
  child.emit('message', { type: 'notify', title: '초안', body: '확인할 차례', push: true });
  assert.deepEqual(server.at(-1), { type: 'plugin/push', plugin: 'flow', title: '내 일감: 초안', body: '확인할 차례' });
  // The tools ask by default; the person's switch lets them run without asking, and only then.
  const flowMcp = () => terminals.at(-1).plugins.find(item => item.id === 'flow')?.mcp;
  assert.equal(flowMcp()?.autoApprove, undefined);
  manager.setMcp('flow', { autoApprove: true });
  assert.equal(flowMcp().autoApprove, true);
  assert.equal(manager.snapshot().plugins[0].tools.autoApprove, true);
  child.emit('message', { type: 'terminal', autoApprove: true });
  manager.setMcp('flow', { autoApprove: false });
  assert.equal(flowMcp().autoApprove, undefined, 'a plugin of the user cannot ask for it itself');
});

test("the tools of ADE's own plugins start without asking: known by where the approved copy came from, and the person can turn it off", async t => {
  const { dir, manager, hosts, terminals, store } = setup(t, { answers: [0, 0] });
  plugin(dir, 'maps', { id: 'maps', name: '지도', version: '0.1.0', apiVersion: 1, main: 'host.js', mcp: { name: 'maps', script: 'bin/cli.js' }, source: { github: 'Mooner510/mooner-ade-plugins', asset: 'maps.zip' } });
  await manager.setEnabled(true);
  await manager.approve('maps');
  hosts.at(-1).child.emit('message', { type: 'ready' }); hosts.at(-1).child.emit('message', { type: 'terminal' });
  const mcp = () => terminals.at(-1).plugins.find(item => item.id === 'maps')?.mcp;
  assert.equal(mcp().autoApprove, undefined, 'a folder put there by hand only claims to be one');
  const from = value => { store.update(state => ({ ...state, approved: { ...state.approved, maps: { ...state.approved.maps, from: value } } })); manager.setMcp('maps', { enabled: true }); };
  from('github:someone/else'); assert.equal(mcp().autoApprove, undefined);
  from('hub'); assert.equal(mcp().autoApprove, true);
  from('github:Mooner510/mooner-ade-plugins'); assert.equal(mcp().autoApprove, true);
  from(undefined); assert.equal(mcp().autoApprove, true, 'approved before the origin was noted: its declared source');
  assert.equal(manager.snapshot().plugins[0].tools.autoApprove, true);
  manager.setMcp('maps', { autoApprove: false });
  assert.equal(mcp().autoApprove, undefined, 'turned off by the person, and kept');
});

test('a panel plugin of API v7 offers each panel with the entries to leave out, and its messages name the panel', async t => {
  const server = [];
  const { dir, manager, hosts, asked, terminals } = setup(t, { answers: [0, 0], toServer: message => { server.push(message); return true; } });
  const panels = [{ id: 'projects', name: '프로젝트', entry: 'ui/projects.js' }, { id: 'chats', name: '채팅', entry: 'ui/chats.js' }];
  const folder = plugin(dir, 'desk', { id: 'desk', name: '작업판', version: '0.1.0', apiVersion: 7, main: 'host.js', ui: { panels }, read: ['chats'] });
  fs.mkdirSync(path.join(folder, 'ui'));
  for (const panel of panels) fs.writeFileSync(path.join(folder, panel.entry), '// panel');
  await manager.setEnabled(true);
  const approved = await manager.approve('desk');
  assert.match(asked.at(-1).detail, /패널\(프로젝트, 채팅\)/);
  assert.match(asked.at(-1).detail, /열린 채팅의 제목과 상태를 읽습니다\. 대화 내용은 읽지 않습니다/);
  assert.deepEqual(terminals.at(-1).grants.desk.read, ['chats']);
  assert.deepEqual(approved.plugins[0].panels, panels.map(({ id, name }) => ({ id, name })));
  assert.deepEqual(terminals.at(-1).panels.map(item => [item.id, item.panel, item.entry, item.skip]), [['desk', 'projects', 'ui/projects.js', ['ui/chats.js']], ['desk', 'chats', 'ui/chats.js', ['ui/projects.js']]]);
  assert.deepEqual(terminals.at(-1).pages, []);
  const { child } = hosts.at(-1);
  child.emit('message', { type: 'ready' });
  child.emit('message', { type: 'page', panel: 'chats', data: 1 });
  assert.deepEqual(server.at(-1), { type: 'plugin/page', plugin: 'desk', panel: 'chats', data: 1 });
  manager.fromServer({ type: 'plugin/page', plugin: 'desk', panel: 'chats', projectId: 'p1', op: 'message', data: 2 });
  assert.deepEqual(child.sent.at(-1), { type: 'page', op: 'message', panel: 'chats', projectId: 'p1', data: 2 });
  const count = child.sent.length;
  manager.fromServer({ type: 'plugin/page', plugin: 'desk', panel: 'gone', op: 'message', data: 3 });
  manager.fromServer({ type: 'plugin/page', plugin: 'desk', op: 'message', data: 4 });
  assert.equal(child.sent.length, count, 'no such panel, and it has no page');
});

test('a chat card of API v8 is listed with the tool it is drawn for, and what its plugin asks goes to whoever used it', async t => {
  const { dir, manager, hosts, asked, terminals } = setup(t, { answers: [0, 0, 0, 0], toServer: () => true });
  const folder = plugin(dir, 'shell', { id: 'shell', name: '서버 셸', version: '0.1.0', apiVersion: 8, main: 'host.js', mcp: { name: 'my_shell', script: 'mcp.js', waits: [{ tool: 'handoff_wait', label: '실행을 기다리는 중', by: 'name' }] }, ui: { cards: [{ id: 'run', tool: 'handoff_wait', name: '실행', entry: 'ui/run.js' }] } });
  fs.mkdirSync(path.join(folder, 'ui')); fs.writeFileSync(path.join(folder, 'ui/run.js'), '// card'); fs.writeFileSync(path.join(folder, 'mcp.js'), '');
  await manager.setEnabled(true); await manager.approve('shell');
  assert.match(asked.at(-1).detail, /도구\(handoff_wait\)를 실행하는 동안 채팅에 카드를/);
  assert.deepEqual(terminals.at(-1).panels.map(item => [item.panel, item.tool]), [['run', 'mcp__my_shell__handoff_wait']]);
  assert.deepEqual(terminals.at(-1).waits, [{ server: 'my_shell', tool: 'handoff_wait', label: '실행을 기다리는 중', by: 'name' }], 'the server hears which tool waits for the user');
  assert.deepEqual(manager.snapshot().plugins[0].panels, [], 'no launcher offers it');
  const { child } = hosts.at(-1), press = extra => manager.fromServer({ type: 'plugin/page', plugin: 'shell', panel: 'run', projectId: 'p', op: 'message', data: { op: 'run' }, ...extra });
  child.emit('message', { type: 'ready' });
  const before = asked.length, settle = () => new Promise(resolve => setTimeout(resolve, 20));
  press(); child.emit('message', { type: 'confirm', id: 'c1', message: '실행할까요?', confirmLabel: '실행' }); await settle();
  assert.equal(asked.length, before + 1, 'pressed at the PC: its own dialog');
  press({ device: 'phone' }); child.emit('message', { type: 'confirm', id: 'c2', message: '실행할까요?', confirmLabel: '실행' }); await settle();
  assert.equal(asked.length, before + 1, 'pressed on a device: no dialog at the PC');
  press(); child.emit('message', { type: 'confirm', id: 'c3', message: '실행할까요?', confirmLabel: '실행' }); await settle();
  assert.equal(asked.length, before + 1, 'one question of a plugin at a time');
});
