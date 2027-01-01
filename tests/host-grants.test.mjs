// What a plugin does for the app beyond a plugin's own reach (plugin API v8 `host`, docs/PLUGINS.md "앱의 일을 맡는 권한"): it goes by what plugin.json declares
// and the user approved, never by the plugin's name; one plugin at a time holds each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginManager, createPluginStore, grantsFor, hostGrants, updateReview } from '../apps/desktop/src/plugin-core.js';
import { HOST_GRANTS } from '../apps/plugin-api/v8/host.js';
import { pluginApi } from '../apps/plugin-api/active.js';

const ALL = [...HOST_GRANTS];
const sealer = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: buffer => buffer.toString() };
const manifest = (id, extra = {}) => ({ id, name: id, version: '1.0.0', apiVersion: 8, main: 'host.js', workspace: true, ...extra });
function add(dir, value) { fs.mkdirSync(path.join(dir, value.id), { recursive: true }); fs.writeFileSync(path.join(dir, value.id, 'plugin.json'), JSON.stringify(value)); fs.writeFileSync(path.join(dir, value.id, 'host.js'), '// host'); }
function setup(t, plugins) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-host-grants-'))), dir = path.join(root, 'plugins'), hosts = {}, asked = [], server = [], clips = [], apps = [];
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const value of plugins) add(dir, value);
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer }); store.load();
  const manager = createPluginManager({ dir, dataRoot: path.join(root, 'data'), stagingRoot: path.join(root, 'staging'), store, nodeBinary: '/node', log: { log() {}, warn() {}, error() {} },
    ask: async value => { asked.push(value); return 0; }, toServer: message => { server.push(message); return true; }, onClipboard: message => clips.push(message),
    appActions: async (action, input, about) => { apps.push([action, about]); return {}; },
    spawnHost: ({ id }) => hosts[id] = Object.assign(new EventEmitter(), { sent: [], connected: true, exitCode: null, send(message, done) { this.sent.push(message); done?.(); }, kill() { this.connected = false; this.exitCode = 0; this.emit('exit', 0); } }) });
  t.after(() => manager.close());
  const find = id => manager.snapshot().plugins.find(item => item.id === id);
  const ask = async (id, action, input = {}) => {
    const child = hosts[id], n = child.sent.length; child.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 1, action, input });
    for (let i = 0; i < 200; i++) { const reply = child.sent.slice(n).find(message => message.op === 'api-result'); if (reply) return reply; await new Promise(resolve => setTimeout(resolve, 5)); }
    throw new Error('no answer');
  };
  return { root, dir, store, manager, hosts, asked, server, clips, apps, find, ask, start: async id => { await manager.approve(id); hosts[id].emit('message', { type: 'ready' }); } };
}

test('host is checked: known grants once each, with a process, and devices with workspace', () => {
  const v8 = pluginApi.get(8), check = value => v8.host.validManifest({ main: 'host.js', workspace: true, ...value }, { id: 'a', name: 'a', version: '1.0.0', apiVersion: 8 });
  assert.deepEqual(check({ host: ALL }).host, ALL);
  for (const bad of [[], 'devices', ['admin'], ['devices', 'devices'], [null]]) assert.throws(() => check({ host: bad }), undefined, JSON.stringify(bad));
  assert.throws(() => check({ host: ['devices'], workspace: false }), /workspace/);
  assert.throws(() => pluginApi.get(7).host.validManifest({ main: 'host.js', workspace: true, host: ALL }, { id: 'a', name: 'a', version: '1.0.0', apiVersion: 7 }) .host.length, 'v7 knows none');
  assert.ok(v8.host.encode({ type: 'init' }, { apiVersions: [8] }).features.includes('host'));
});

test('any plugin that declares the grants has them once approved, and the approval says each', async t => {
  const s = setup(t, [manifest('my-link', { host: ALL })]);
  await s.manager.setEnabled(true); s.asked.length = 0; await s.start('my-link');
  for (const line of grantsFor({ host: ALL })) assert.ok(s.asked[0].detail.includes(line), line);
  assert.equal(new Set(grantsFor({ host: ALL })).size, ALL.length, 'one line for each');
  assert.deepEqual(s.find('my-link').host, ALL);
  const child = s.hosts['my-link'];
  child.emit('message', { type: 'workspace', op: 'open', session: 's1' });
  assert.equal(s.server.at(-1).device, true, 'the server hears that the session is a device');
  assert.equal((await s.ask('my-link', 'plugins/state')).ok, true);
  await s.ask('my-link', 'app/activity'); assert.equal(s.apps.at(-1)[1].device, true);
  child.emit('message', { type: 'clipboard', clip: {} }); assert.equal(s.clips.length, 1);
  assert.equal(s.manager.holderId('peers'), 'my-link');
});

test('the old name alone gives nothing: a v8 plugin called that without `host` is a plugin like any other', async t => {
  const s = setup(t, [manifest('mooner-remote')]);
  await s.manager.setEnabled(true); await s.start('mooner-remote');
  assert.deepEqual(s.find('mooner-remote').host, []);
  const child = s.hosts['mooner-remote'];
  child.emit('message', { type: 'workspace', op: 'open', session: 's1', device: true });
  assert.equal(s.server.at(-1).device, undefined, 'what the plugin says of itself does not count');
  for (const action of ['plugins/state', 'plugins/manage']) assert.equal((await s.ask('mooner-remote', action)).error.code, 'FORBIDDEN', action);
  await s.ask('mooner-remote', 'app/activity'); assert.equal(s.apps.at(-1)[1].device, false);
  child.emit('message', { type: 'clipboard', clip: {} }); assert.equal(s.clips.length, 0);
  assert.equal(s.manager.holderId('devices'), null);
});

test('a version from before v8 keeps what it had, and its update to v8 asks for nothing new', () => {
  const old = manifest('mooner-remote', { apiVersion: 1 }), now = manifest('mooner-remote', { host: ALL });
  assert.deepEqual(hostGrants(old), ALL); assert.deepEqual(hostGrants(manifest('another', { apiVersion: 1 })), []);
  assert.deepEqual(updateReview(old, now), [], 'a phone can update it');
  assert.equal(updateReview(manifest('demo', { apiVersion: 1 }), manifest('demo')).length, 1, 'another plugin still says that its API changed');
  assert.match(updateReview(manifest('demo'), manifest('demo', { host: ['clipboard'] })).join(), /새 권한: .*클립보드/);
});

test('one holder at a time: a second plugin that wants the same grant is not approved, and one that slipped in does not start and says why', async t => {
  const s = setup(t, [manifest('first', { host: ['devices', 'clipboard'] }), manifest('second', { host: ['clipboard'] }), manifest('third', { host: ['console'] })]);
  await s.manager.setEnabled(true); await s.start('first');
  await assert.rejects(s.manager.approve('second'), { code: 'GRANT_TAKEN' });
  await s.start('third'); assert.equal(s.find('third').state, 'running', 'another grant is free');
  const { hash, folder } = s.find('second');
  s.store.update(state => ({ ...state, approved: { ...state.approved, second: { hash, folder, version: '1.0.0', approvedAt: Date.now() + 1000 } } })); s.manager.rescan();
  assert.deepEqual([s.find('second').state, s.find('second').host, Boolean(s.hosts.second)], ['invalid', [], false]); assert.match(s.find('second').error, /first/);
  await s.manager.revoke('first'); s.manager.rescan();
  assert.ok(s.hosts.second, 'free again: it starts');
});

test('a development folder that starts to ask for a grant is approved again first', async t => {
  const s = setup(t, []), dev = path.join(s.root, 'dev'); add(dev, manifest('mine'));
  await s.manager.setEnabled(true); await s.manager.approveDev(path.join(dev, 'mine'));
  assert.equal(s.find('mine').state, 'starting');
  add(dev, manifest('mine', { version: '1.0.1' })); s.manager.rescan();
  assert.equal(s.find('mine').state, 'starting', 'an ordinary edit is not asked about');
  add(dev, manifest('mine', { host: ['devices'] })); s.manager.rescan();
  assert.deepEqual([s.find('mine').state, s.find('mine').host], ['changed', []]);
  await s.manager.approveDev(path.join(dev, 'mine'));
  assert.deepEqual([s.find('mine').state, s.find('mine').host], ['starting', ['devices']]);
});
