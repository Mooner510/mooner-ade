// The clipboard's auto-detect reads the clipboard only while the remote plugin has a device connected, and an older plugin that never says keeps today's behaviour.
// The signal is the status-bar badge the remote plugin keeps while a device (a phone or another PC) is connected, which the page's clipTargets uses as well.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClipboardSync, watchClipboard } from '../apps/desktop/src/clipboard-sync.js';
import { createPluginManager, createPluginStore } from '../apps/desktop/src/plugin-core.js';

const sealer = () => ({ isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`), decryptString: buffer => Buffer.from(buffer.toString().slice(7), 'base64').toString() });
function fakeHost() {
  const child = new EventEmitter();
  Object.assign(child, { sent: [], connected: true, exitCode: null, send(message, done) { child.sent.push(message); done?.(); }, kill() { child.exitCode = 0; child.connected = false; child.emit('exit', 0); } });
  return child;
}
async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-clip-gate-')), dir = path.join(root, 'plugins'), hosts = {};
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'remote'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'remote', 'plugin.json'), JSON.stringify({ id: 'mooner-remote', name: 'Remote', version: '1.0.0', apiVersion: 1, main: 'host.js' }));
  fs.writeFileSync(path.join(dir, 'remote', 'host.js'), '// host');
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer() });
  store.load();
  const manager = createPluginManager({ dir, builtinDir: path.join(root, 'builtin'), dataRoot: path.join(root, 'data'), store, nodeBinary: '/node', log: { log() {}, warn() {}, error() {} },
    spawnHost: options => (hosts[options.id] = fakeHost()), ask: async () => 0 });
  t.after(() => manager.close());
  await manager.rescan();
  await manager.setEnabled(true);
  await manager.approve('remote');
  return { manager, remote: () => hosts['mooner-remote'] };
}

test('the plugin says whether a device is connected through its badge; a version that never sends one is "not known"', async t => {
  const { manager, remote } = await setup(t);
  assert.equal(manager.remoteDevices(), null, 'not running yet');
  remote().emit('message', { type: 'ready' });
  assert.equal(manager.remoteDevices(), null, 'an older plugin sends no badge at all: nothing is known, so nothing is turned off');
  remote().emit('message', { type: 'badge', badge: null });
  assert.equal(manager.remoteDevices(), false, 'a plugin that sends badges says "none" with null');
  remote().emit('message', { type: 'badge', badge: { text: '폰 1대 접속 중', tone: 'info' } });
  assert.equal(manager.remoteDevices(), true, 'a phone');
  remote().emit('message', { type: 'badge', badge: { text: 'PC 1대 접속 중', tone: 'info' } });
  assert.equal(manager.remoteDevices(), true, 'another PC');
  remote().emit('message', { type: 'badge', badge: { text: '폰 1대, PC 1대 접속 중', tone: 'warn' } });
  assert.equal(manager.remoteDevices(), true, 'both, control access');
  remote().emit('message', { type: 'badge', badge: null });
  assert.equal(manager.remoteDevices(), false);
  assert.equal(watchClipboard(true, null), true);
  assert.equal(watchClipboard(true, true), true);
  assert.equal(watchClipboard(true, false), false);
  assert.equal(watchClipboard(false, true), false);
  // The plugin stopping forgets it, and a new process that has not said anything yet is "not known" again.
  await manager.setEnabled(false);
  assert.equal(manager.remoteDevices(), null);
});

test('auto-detect reads the clipboard only while a device is connected, stages what is copied when one connects, and an older plugin keeps it on', async t => {
  const { manager, remote } = await setup(t);
  const board = { text: '복사한 글' };
  // Electron 44's clipboard: every read answers with a Promise.
  const clipboard = { readText: async () => board.text, read: async () => [{ types: ['text/plain'], getType: async () => new Blob([board.text]) }] };
  let timer = null, reads = 0;
  const staged = [];
  const sync = createClipboardSync({
    clipboard: { ...clipboard, readText: async () => { reads++; return board.text; } }, platform: 'linux', file: '/settings.json',
    fsApi: { readFileSync: () => JSON.stringify({ auto: true, instant: false }), writeFileSync() {}, mkdirSync() {}, statSync: () => ({ size: 1, isDirectory: () => false }) },
    send() {}, stage: item => staged.push(item),
    hostRunning: () => watchClipboard(manager.snapshot().plugins.find(plugin => plugin.id === 'mooner-remote')?.state === 'running', manager.remoteDevices()),
    timers: { set: fn => { timer = fn; return { unref() {} }; }, clear: () => { timer = null; } }
  });
  t.after(() => sync.close());
  manager.snapshot();
  remote().emit('message', { type: 'ready' });
  // An older plugin: no badge, so auto-detect is on as it was before.
  sync.refresh();
  assert.ok(timer, 'on without a signal');
  remote().emit('message', { type: 'badge', badge: null });
  sync.refresh();
  assert.equal(timer, null, 'no device: not reading the clipboard');
  assert.equal(sync.state().active, false);
  const before = reads;
  // A device connects: the clipboard of this moment is ready for it at once.
  remote().emit('message', { type: 'badge', badge: { text: '폰 1대 접속 중', tone: 'info' } });
  sync.refresh();
  assert.ok(timer);
  await sync.idle();
  assert.equal(staged.at(-1).summary.includes('복사한 글'), true);
  assert.ok(reads > before);
  // The last device leaves: reading stops and what was staged is withdrawn.
  remote().emit('message', { type: 'badge', badge: null });
  sync.refresh();
  assert.equal(timer, null);
  assert.equal(staged.at(-1), null);
});
