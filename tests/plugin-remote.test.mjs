// The plugins page of a device connected through the remote-access plugin (apps/desktop/src/plugin-remote.js): the PC's state and steps, with what a step
// confirms asked on that device, and the remote-access plugin itself left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginManager, createPluginStore } from '../apps/desktop/src/plugin-core.js';
import { createPluginRemote, remotePluginState } from '../apps/desktop/src/plugin-remote.js';
import { pluginApi } from '../apps/plugin-api/active.js';

const sealer = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: buffer => buffer.toString() };
const manifest = extra => ({ id: 'example', name: 'Example', version: '1.0.0', apiVersion: 1, main: 'host.js', ...extra });
function add(root, value) {
  const dir = path.join(root, value.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(value)); fs.writeFileSync(path.join(dir, 'host.js'), '// host');
}
function fakeHost() {
  const child = new EventEmitter();
  return Object.assign(child, { sent: [], connected: true, exitCode: null, send(message, done) { child.sent.push(message); done?.(); }, kill() { child.connected = false; child.exitCode = 0; child.emit('exit', 0); } });
}
const until = async check => { for (let i = 0; i < 400; i++) { const value = check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error('기다리던 일이 일어나지 않았습니다.'); };
const extractZip = async ({ zip, dest }) => { for (const [name, data] of Object.entries(JSON.parse(fs.readFileSync(zip, 'utf8')))) { fs.mkdirSync(path.dirname(path.join(dest, name)), { recursive: true }); fs.writeFileSync(path.join(dest, name), data); } };

// The remote-access plugin runs, `example` waits for approval. `api(action, input, session)` is a request of a device through it.
async function setup(t, { others = [], ...options } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-plugin-remote-')), dir = path.join(root, 'plugins');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  add(dir, manifest({ id: 'mooner-remote', name: '원격 접속', workspace: true })); add(dir, manifest());
  for (const other of others) add(dir, manifest(other));
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer }); store.load();
  const hosts = {}, asked = [], server = [], opened = [];
  const manager = createPluginManager({
    dir, dataRoot: path.join(root, 'data'), stagingRoot: path.join(root, 'staging'), store, nodeBinary: '/node', log: { log() {}, warn() {}, error() {} }, extractZip,
    spawnHost: ({ id }) => hosts[id] = fakeHost(), ask: async value => { asked.push(value); return 0; }, toServer: message => { server.push(message); return true; }, openExternal: url => opened.push(url), ...options
  });
  t.after(() => manager.close());
  await manager.setEnabled(true); await manager.approve('mooner-remote');
  for (const other of others) { await manager.approve(other.id); hosts[other.id].emit('message', { type: 'ready' }); }
  const remote = hosts['mooner-remote']; remote.emit('message', { type: 'ready' });
  asked.length = 0;
  let next = 0;
  const api = async (action, input = {}, session = 's1', from = remote) => {
    const id = ++next;
    from.emit('message', { type: 'workspace', op: 'api', session, id, action, input });
    const reply = await until(() => from.sent.find(message => message.op === 'api-result' && message.id === id));
    if (!reply.ok) throw Object.assign(new Error(reply.error.message), reply.error);
    return reply.value;
  };
  const manage = (op, ...args) => api('plugins/manage', { op, args });
  const ask = async (session = 's1') => { for (let i = 0; i < 100; i++) { const { asks } = await api('plugins/state', {}, session); if (asks.length) return asks[0]; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error('확인 요청이 없습니다.'); };
  const state = async id => (await api('plugins/state')).state.plugins.find(item => item.id === id);
  return { root, dir, manager, store, hosts, asked, server, opened, remote, api, manage, ask, state };
}

test('a device approves, turns off and turns on a plugin, answering the dialog itself', async t => {
  const s = await setup(t);
  assert.equal((await s.state('example')).state, 'new');
  const step = s.manage('approve', 'example'), ask = await s.ask();
  assert.match(ask.message, /Example/); assert.deepEqual(ask.buttons, ['승인하고 실행', '취소']); assert.match(ask.detail, /요청하는 권한/);
  assert.deepEqual((await s.api('plugins/state', {}, 's2')).asks, [], 'another device is not asked');
  await s.manage('answer', ask.id, 0);
  await step;
  assert.equal((await s.state('example')).state, 'starting');
  await s.manage('revoke', 'example');
  assert.equal((await s.state('example')).state, 'new');
  assert.deepEqual(s.asked, [], 'no dialog opened on the PC');
});

test('cancelling, closing the connection or answering for another device never approves', async t => {
  const s = await setup(t);
  let step = s.manage('approve', 'example'), ask = await s.ask();
  await assert.rejects(s.api('plugins/manage', { op: 'answer', args: [ask.id, 0] }, 's2'), { code: 'NOT_FOUND' });
  await s.manage('answer', ask.id, 99);
  await step;
  assert.equal((await s.state('example')).state, 'new');
  step = s.manage('approve', 'example'); await s.ask();
  s.remote.emit('message', { type: 'workspace', op: 'close', session: 's1' });
  await step;
  assert.equal((await s.state('example')).state, 'new');
});

test('the remote-access plugin cannot be changed over its own link', async t => {
  const s = await setup(t);
  for (const [op, ...args] of [['revoke', 'mooner-remote'], ['restart', 'mooner-remote'], ['approve', 'mooner-remote'], ['action', 'mooner-remote', 'pair', {}], ['setMcp', 'mooner-remote', { enabled: false }], ['installUpdate', 'mooner-remote'], ['hubInstall', 'mooner-remote'], ['reloadDev', 'mooner-remote'], ['setEnabled', false]]) {
    await assert.rejects(s.manage(op, ...args), { code: 'REMOTE_SELF' }, op);
  }
  const fake = path.join(s.root, 'dev'); add(fake, manifest({ id: 'mooner-remote' }));
  await assert.rejects(s.manage('addDev', path.join(fake, 'mooner-remote')), { code: 'REMOTE_SELF' });
  await s.manage('upload', 'upload-self', 0, Buffer.from(JSON.stringify({ 'plugin.json': JSON.stringify(manifest({ id: 'mooner-remote', version: '2.0.0' })), 'host.js': '//' })).toString('base64'));
  await assert.rejects(s.manage('installZip', 'upload-self'), { code: 'REMOTE_SELF' });
  assert.equal(s.store.state.enabled, true);
  assert.equal((await s.state('mooner-remote')).state, 'running');
  await s.manager.revoke('mooner-remote'); // the PC itself still can
  assert.equal(s.store.state.approved['mooner-remote'], undefined);
});

test('its settings are not sent, those of the other plugins are', async t => {
  const s = await setup(t);
  s.remote.emit('message', { type: 'view', view: { status: { tone: 'ok', text: 'secret-status' }, info: [{ label: '계정', value: 'secret-account' }], fields: [], actions: [], qr: { label: '페어링', value: 'secret-link' } } });
  await s.manager.approve('example'); s.asked.length = 0;
  s.hosts.example.emit('message', { type: 'ready' });
  s.hosts.example.emit('message', { type: 'view', view: { info: [], fields: [{ key: 'path', label: '경로', value: '/tmp' }], actions: [{ id: 'save', label: '저장' }] } });
  const value = await s.api('plugins/state'), self = value.state.plugins.find(item => item.id === 'mooner-remote');
  assert.doesNotMatch(JSON.stringify(value), /secret-/);
  assert.equal(self.self, true); assert.equal(self.view, null);
  assert.equal(value.state.plugins.find(item => item.id === 'example').view.fields[0].value, '/tmp');
  // Its button runs in the plugin, and what the plugin then asks comes to the device.
  const step = s.manage('action', 'example', 'save', { path: '/new' }), sent = await until(() => s.hosts.example.sent.find(message => message.type === 'action'));
  assert.deepEqual(sent.values, { path: '/new' });
  s.hosts.example.emit('message', { type: 'action-result', id: sent.id, ok: true, message: '저장했습니다.' });
  assert.equal((await step).message, '저장했습니다.');
  s.hosts.example.emit('message', { type: 'confirm', id: 'c1', message: '지울까요?', confirmLabel: '지우기' });
  const ask = await s.ask();
  assert.match(ask.message, /지울까요/);
  await s.manage('answer', ask.id, 0);
  assert.equal((await until(() => s.hosts.example.sent.find(message => message.type === 'confirm-result'))).ok, true);
  assert.deepEqual(s.asked, []);
  // After a step of the PC's own window the plugin's questions are the PC's again.
  const own = s.manager.action('example', 'save', {});
  const second = await until(() => s.hosts.example.sent.filter(message => message.type === 'action')[1]);
  s.hosts.example.emit('message', { type: 'action-result', id: second.id, ok: true }); await own;
  s.hosts.example.emit('message', { type: 'confirm', id: 'c2', message: '지울까요?' });
  await until(() => s.asked.length === 1);
});

test('a plugin started by a device asks at the PC what no device set off', async t => {
  const s = await setup(t);
  const step = s.manage('approve', 'example'); await s.manage('answer', (await s.ask()).id, 0); await step;
  s.hosts.example.emit('message', { type: 'ready' });
  s.hosts.example.emit('message', { type: 'confirm', id: 'c1', message: '계속할까요?' });
  await until(() => s.asked.length === 1);
  assert.deepEqual((await s.api('plugins/state')).asks, []);
});

test('a zip arrives in pieces and is installed after the device says yes', async t => {
  const s = await setup(t);
  const zip = Buffer.from(JSON.stringify({ 'plugin.json': JSON.stringify(manifest({ id: 'sent', name: '보낸 플러그인' })), 'host.js': '// host' }));
  await s.manage('upload', 'upload-one', 0, zip.subarray(0, 40).toString('base64'));
  await assert.rejects(s.manage('upload', 'upload-one', 2, ''), { code: 'INVALID_INPUT' });
  await assert.rejects(s.api('plugins/manage', { op: 'upload', args: ['upload-one', 1, ''] }, 's2'), { code: 'INVALID_INPUT' });
  await s.manage('upload', 'upload-one', 1, zip.subarray(40).toString('base64'));
  const step = s.manage('installZip', 'upload-one'), ask = await s.ask();
  assert.match(ask.detail, /접속한 기기에서 고른 파일/);
  await s.manage('answer', ask.id, 0);
  assert.match((await step).message, /설치했습니다/);
  assert.ok(fs.existsSync(path.join(s.dir, 'sent', 'plugin.json')));
  assert.deepEqual(fs.readdirSync(path.join(s.root, 'staging')), [], 'nothing is left behind');
});

test('only the remote-access plugin may ask, so no plugin approves itself', async t => {
  const s = await setup(t, { others: [{ id: 'other', name: 'Other', workspace: true }] });
  await assert.rejects(s.api('plugins/state', {}, 's1', s.hosts.other), { code: 'FORBIDDEN' });
  await assert.rejects(s.api('plugins/manage', { op: 'approve', args: ['example'] }, 's1', s.hosts.other), { code: 'FORBIDDEN' });
  for (const op of ['close', 'constructor', '__proto__', 'job', 'answer']) await assert.rejects(s.manage(op), { code: 'NOT_FOUND' }, op);
});

test('a change is told to the devices, once a second at most', async t => {
  const s = await setup(t), told = () => s.server.filter(message => message.type === 'plugins/changed').length;
  s.server.length = 0;
  s.manager.refresh(); assert.equal(told(), 0, 'no device looks');
  await s.api('plugins/state');
  for (let i = 0; i < 20; i++) s.manager.refresh();
  assert.equal(told(), 1);
  await until(() => told() === 2);
});

test('a long step answers with a job to ask again, and a sign-in page opens on the device', async () => {
  let finish;
  const opened = [], remote = createPluginRemote({
    ops: { slow: () => new Promise(resolve => { finish = resolve; }), login: async () => { remote.openExternal('https://hub.example/enroll'); return {}; }, bad: async () => { throw Object.assign(new Error('안 됩니다'), { code: 'NO' }); } },
    snapshot: () => ({ plugins: [] }), ask: async () => 0, openExternal: url => opened.push(url), tell() {}, stagingRoot: os.tmpdir(), maxZip: 1, waitMs: 20
  });
  const { job } = await remote.manage('s1', 'slow', []);
  assert.ok(job);
  await assert.rejects(remote.manage('s2', 'job', [job]), { code: 'NOT_FOUND' });
  assert.deepEqual(await remote.manage('s1', 'job', [job]), { job });
  finish({ message: '끝' });
  assert.deepEqual(await remote.manage('s1', 'job', [job]), { message: '끝' });
  assert.deepEqual(await remote.manage('s1', 'login', []), { message: null, open: 'https://hub.example/enroll' });
  assert.deepEqual(opened, []);
  await assert.rejects(remote.manage('s1', 'bad', []), { code: 'NO' });
});

test('what a device holds is not sent again', () => {
  const state = { plugins: [{ id: 'a', state: 'running', icon: '<svg/>', notes: [1] }], hub: { signedIn: true, catalog: { plugins: [{ id: 'x' }] } } };
  const first = remotePluginState(state);
  assert.equal(first.state.plugins[0].icon, undefined);
  assert.deepEqual(first.parts[first.state.plugins[0].part], { icon: '<svg/>', notes: [1] });
  assert.deepEqual(first.parts[first.state.hub.catalogPart], { plugins: [{ id: 'x' }] });
  assert.deepEqual(remotePluginState({ ...state, plugins: [{ ...state.plugins[0], state: 'off' }] }, Object.keys(first.parts)).parts, {});
});

test('the contract carries the plugins page, the pages and the panels to a device', () => {
  const { workspace } = pluginApi.get(1);
  assert.deepEqual(workspace.request('plugins/manage', { op: 'approve', args: ['x'], extra: 1 }), { op: 'approve', args: ['x'] });
  assert.deepEqual(workspace.request('plugins/panel-state', { projectId: 'p', id: 'a', panel: 'b', state: null }), { projectId: 'p', id: 'a', panel: 'b', state: null });
  assert.deepEqual(workspace.event({ type: 'plugin/page', plugin: 'a', panel: 'b', op: 'message', value: { x: 1 }, extra: 1 }), { type: 'plugin/page', plugin: 'a', panel: 'b', op: 'message', value: { x: 1 } });
  for (const type of ['plugins/changed', 'plugins/pages-changed', 'plugins/panels-changed', 'plugins/ui-changed']) assert.deepEqual(workspace.event({ type }), { type });
});
