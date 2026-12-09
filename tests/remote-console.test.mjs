import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginManager, createPluginStore } from '../apps/desktop/src/plugin-core.js';

// A plugin's console tab on a remote device (plugin-core.js "console tabs on a remote device"): the remote plugin asks, MoonerADE hands the
// request to the console plugin, and the console's events reach the remote plugin only while a device watches.
const sealer = () => ({ isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`), decryptString: buffer => Buffer.from(buffer.toString().slice(7), 'base64').toString() });
function fakeHost() {
  const child = new EventEmitter();
  Object.assign(child, { sent: [], connected: true, exitCode: null, send(message, done) { child.sent.push(message); done?.(); }, kill() { child.exitCode = 0; child.connected = false; child.emit('exit', 0); } });
  return child;
}
function write(dir, folder, manifest) {
  fs.mkdirSync(path.join(dir, folder), { recursive: true });
  fs.writeFileSync(path.join(dir, folder, 'plugin.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, folder, 'host.js'), '// host');
}
async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-remote-console-')), dir = path.join(root, 'plugins'), hosts = {}, window = [], asked = [];
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(dir, 'remote', { id: 'mooner-remote', name: 'Remote', version: '1.0.0', apiVersion: 1, main: 'host.js', workspace: true });
  write(dir, 'shell', { id: 'admin-shell', name: 'Admin shell', version: '1.0.0', apiVersion: 2, main: 'host.js', console: true });
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer() });
  store.load();
  const manager = createPluginManager({ dir, dataRoot: path.join(root, 'data'), store, nodeBinary: '/node', log: { log() {}, warn() {}, error() {} },
    spawnHost: options => (hosts[options.id] = fakeHost()), ask: async options => { asked.push(options); return 0; }, onConsole: event => window.push(event), toServer: () => true });
  t.after(() => manager.close());
  await manager.rescan();
  await manager.setEnabled(true);
  await manager.approve('remote'); await manager.approve('shell');
  for (const id of ['mooner-remote', 'admin-shell']) hosts[id].emit('message', { type: 'ready' });
  const remote = hosts['mooner-remote'], shell = hosts['admin-shell'];
  asked.length = 0; // the approval dialogs
  return { manager, remote, shell, window, asked, sent: (child, type) => child.sent.filter(message => message.type === type) };
}

test('a remote request reaches the console plugin through its contract and is answered to the remote plugin', async t => {
  const s = await setup(t);
  s.remote.emit('message', { type: 'console/request', id: 1, plugin: 'admin-shell', request: { op: 'run', run: 'r1', command: 'uptime', extra: 1 } });
  assert.deepEqual(s.sent(s.shell, 'console').at(-1), { type: 'console', op: 'run', run: 'r1', command: 'uptime' });
  assert.deepEqual(s.sent(s.remote, 'console/result').at(-1), { type: 'console/result', id: 1, ok: true });
  // A bad request, a plugin without a console and the remote plugin itself are refused, with the reason.
  for (const [id, plugin, request, code] of [[2, 'admin-shell', { op: 'run', run: 'bad id', command: 'x' }, 'PLUGIN_INVALID'], [3, 'nobody', { op: 'warm' }, 'PLUGIN_STOPPED'], [4, 'mooner-remote', { op: 'warm' }, 'PLUGIN_NO_CONSOLE']]) {
    s.remote.emit('message', { type: 'console/request', id, plugin, request });
    const answer = s.sent(s.remote, 'console/result').at(-1);
    assert.deepEqual([answer.id, answer.ok], [id, false], plugin);
    assert.ok(answer.error.message, `${plugin}: a reason`);
    if (code !== 'PLUGIN_INVALID') assert.equal(answer.error.code, code);
  }
  // Only the remote plugin may ask.
  s.shell.emit('message', { type: 'console/request', id: 5, plugin: 'admin-shell', request: { op: 'warm' } });
  assert.equal(s.sent(s.shell, 'console/result').length, 0);
});

test('console events go to the remote plugin only while a device watches, with the command line of every run', async t => {
  const s = await setup(t);
  s.shell.emit('message', { type: 'console', run: 'r0', op: 'out', fd: 1, data: 'before' });
  assert.equal(s.sent(s.remote, 'console/event').length, 0, 'nobody watches: nothing leaves for the remote plugin');
  assert.equal(s.window.length, 1, 'the window still gets it');
  s.remote.emit('message', { type: 'console/watch', on: true });
  s.manager.consoleRequest('admin-shell', { op: 'run', run: 'r1', command: 'df -h' });
  s.shell.emit('message', { type: 'console', run: 'r1', op: 'out', fd: 1, data: 'ok' });
  assert.deepEqual(s.sent(s.remote, 'console/event').map(message => message.event), [
    { plugin: 'admin-shell', op: 'command', run: 'r1', command: 'df -h' },
    { plugin: 'admin-shell', run: 'r1', op: 'out', fd: 1, data: 'ok' }
  ]);
  s.remote.emit('message', { type: 'console/watch', on: false });
  s.shell.emit('message', { type: 'console', run: 'r1', op: 'out', fd: 1, data: 'after' });
  assert.equal(s.sent(s.remote, 'console/event').length, 2);
});

test('a confirmation a remote request set off is answered by the device, not by a dialog on the PC', async t => {
  const s = await setup(t);
  s.remote.emit('message', { type: 'console/watch', on: true });
  s.remote.emit('message', { type: 'console/request', id: 1, plugin: 'admin-shell', request: { op: 'run', run: 'r1', command: 'id' } });
  s.shell.emit('message', { type: 'confirm', id: 'c1', message: '관리자 셸을 열까요?', detail: 'root', confirmLabel: '열기' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.asked.length, 0, 'no dialog on the PC');
  assert.deepEqual(s.sent(s.remote, 'console/event').at(-1).event, { plugin: 'admin-shell', op: 'confirm', id: 'c1', message: '관리자 셸을 열까요?', detail: 'root', confirmLabel: '열기' });
  s.remote.emit('message', { type: 'console/request', id: 2, plugin: 'admin-shell', request: { op: 'confirm', id: 'c1', ok: true } });
  assert.deepEqual(s.sent(s.shell, 'confirm-result').at(-1), { type: 'confirm-result', id: 'c1', ok: true });
  assert.deepEqual(s.sent(s.remote, 'console/event').at(-1).event, { plugin: 'admin-shell', op: 'confirmed', id: 'c1' });
  // Answered once only.
  s.remote.emit('message', { type: 'console/request', id: 3, plugin: 'admin-shell', request: { op: 'confirm', id: 'c1', ok: true } });
  assert.equal(s.sent(s.remote, 'console/result').at(-1).ok, false);
  assert.equal(s.sent(s.shell, 'confirm-result').length, 1);
  // A device that stops watching leaves no confirmation waiting: it is refused.
  s.shell.emit('message', { type: 'confirm', id: 'c2', message: 'again?' });
  s.remote.emit('message', { type: 'console/watch', on: false });
  assert.deepEqual(s.sent(s.shell, 'confirm-result').at(-1), { type: 'confirm-result', id: 'c2', ok: false });
});

test('a confirmation after a request from the window stays a dialog on the PC', async t => {
  const s = await setup(t);
  s.remote.emit('message', { type: 'console/watch', on: true });
  s.remote.emit('message', { type: 'console/request', id: 1, plugin: 'admin-shell', request: { op: 'warm' } });
  s.manager.consoleRequest('admin-shell', { op: 'run', run: 'r1', command: 'id' });
  s.shell.emit('message', { type: 'confirm', id: 'c1', message: '관리자 셸을 열까요?' });
  for (let i = 0; i < 20 && !s.sent(s.shell, 'confirm-result').length; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.asked.length, 1);
  assert.deepEqual(s.sent(s.shell, 'confirm-result').at(-1), { type: 'confirm-result', id: 'c1', ok: true });
  assert.ok(!s.sent(s.remote, 'console/event').some(message => message.event.op === 'confirm'));
});

test('plugins/list marks the plugins a device can open a console tab of', async t => {
  const s = await setup(t);
  s.remote.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 9, action: 'plugins/list', input: {} });
  for (let i = 0; i < 50 && !s.sent(s.remote, 'workspace').some(message => message.id === 9); i++) await new Promise(resolve => setTimeout(resolve, 5));
  const rows = s.sent(s.remote, 'workspace').find(message => message.id === 9).value.plugins;
  assert.equal(rows.find(row => row.id === 'admin-shell').console, true);
  assert.equal(rows.find(row => row.id === 'mooner-remote').console, undefined);
});
