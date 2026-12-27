import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginManager, createPluginStore } from '../apps/desktop/src/plugin-core.js';

// The app's middle part of the agent bus across PCs (plugin-core.js): the agent bus plugin asks, the remote plugin and the links answer.
const BUS_DIR = path.resolve(import.meta.dirname, '../apps/desktop/builtin-plugins/agent-bus');
const sealer = () => ({ isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`), decryptString: buffer => Buffer.from(buffer.toString().slice(7), 'base64').toString() });
function fakeHost() {
  const child = new EventEmitter();
  Object.assign(child, { sent: [], connected: true, exitCode: null, send(message, done) { child.sent.push(message); done?.(); }, kill() { child.exitCode = 0; child.connected = false; child.emit('exit', 0); } });
  return child;
}
async function setup(t, { links = [], callLink = async () => null, remotePlugin = true, more = {}, circle = null, hub = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-bus-route-')), dir = path.join(root, 'plugins'), builtinDir = path.join(root, 'builtin'), hosts = {};
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'remote'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'remote', 'plugin.json'), JSON.stringify({ id: 'mooner-remote', name: 'Remote', version: '1.0.0', apiVersion: 1, main: 'host.js' }));
  fs.writeFileSync(path.join(dir, 'remote', 'host.js'), '// host');
  fs.cpSync(BUS_DIR, path.join(builtinDir, 'agent-bus'), { recursive: true });
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer() });
  store.load();
  const linkState = { links, calls: [] };
  const manager = createPluginManager({ dir, builtinDir, dataRoot: path.join(root, 'data'), store, nodeBinary: '/node', log: { log() {}, warn() {}, error() {} },
    spawnHost: options => (hosts[options.id] = fakeHost()), ask: async () => 0,
    remoteLinks: { list: () => linkState.links, call: (id, action, input) => { linkState.calls.push({ id, action, input }); return callLink(id, action, input); }, ...more }, circle, ...(hub && { hub: hub(store) }) });
  t.after(() => manager.close());
  await manager.rescan();
  if (remotePlugin) { await manager.setEnabled(true); await manager.approve('remote'); }
  const ready = id => hosts[id]?.emit('message', { type: 'ready' });
  ready('agent-bus'); if (remotePlugin) ready('mooner-remote');
  return { manager, hosts, ready, linkState, bus: hosts['agent-bus'], remote: hosts['mooner-remote'], peerbus: id => hosts['agent-bus'].sent.filter(message => message.type === 'peerbus' && (!id || message.op === id)) };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the bus lists the PCs this PC connected to and the ones that connected to it', async t => {
  const s = await setup(t, { links: [{ id: 'hostA', name: 'Office\nPC' }] });
  s.remote.emit('message', { type: 'bus/devices', devices: [{ id: 'dev-1', name: 'Laptop' }, { id: 'bad id!', name: 'x' }] });
  assert.deepEqual(s.peerbus('pcs').at(-1).pcs, [{ id: 'h:hostA', name: 'Office PC', scope: 'control' }, { id: 'd:dev-1', name: 'Laptop', scope: 'control' }]);
  s.bus.emit('message', { type: 'peerbus', op: 'list', id: 7 });
  assert.deepEqual(s.peerbus('result').at(-1), { type: 'peerbus', op: 'result', id: 7, ok: true, value: [{ id: 'h:hostA', name: 'Office PC', scope: 'control' }, { id: 'd:dev-1', name: 'Laptop', scope: 'control' }] });
});

test('a call to a PC this PC connected to goes down that link, and only peers and send are allowed', async t => {
  const s = await setup(t, { links: [{ id: 'hostA', name: 'A' }], callLink: async (id, action) => ({ answered: action }) });
  s.bus.emit('message', { type: 'peerbus', op: 'call', id: 1, peer: 'h:hostA', action: 'peers', input: {} });
  await tick();
  assert.deepEqual(s.peerbus('result').at(-1), { type: 'peerbus', op: 'result', id: 1, ok: true, value: { answered: 'peers' } });
  assert.deepEqual(s.linkState.calls, [{ id: 'hostA', action: 'peers', input: {} }]);
  for (const [id, peer, action] of [[2, 'h:hostA', 'chat/close'], [3, 'h:unknown', 'peers'], [4, 'd:nobody', 'send'], [5, 'x', 'send']]) {
    s.bus.emit('message', { type: 'peerbus', op: 'call', id, peer, action, input: {} });
    await tick();
    const answer = s.peerbus('result').at(-1);
    assert.deepEqual([answer.id, answer.ok], [id, false], `${peer} ${action}`);
  }
  assert.equal(s.linkState.calls.length, 1, 'nothing else reached a link');
});

test('a call to a PC that connected to this one goes through the remote plugin, and its answer comes back', async t => {
  const s = await setup(t);
  s.remote.emit('message', { type: 'bus/devices', devices: [{ id: 'dev-1', name: 'Laptop' }] });
  s.bus.emit('message', { type: 'peerbus', op: 'call', id: 9, peer: 'd:dev-1', action: 'send', input: { text: 'hi' } });
  const out = s.remote.sent.find(message => message.type === 'bus/out');
  assert.deepEqual([out.deviceId, out.action, out.input], ['dev-1', 'send', { text: 'hi' }]);
  s.remote.emit('message', { type: 'bus/out-result', id: out.id, ok: true, value: { status: 'sent' } });
  await tick();
  assert.deepEqual(s.peerbus('result').at(-1), { type: 'peerbus', op: 'result', id: 9, ok: true, value: { status: 'sent' } });
  s.bus.emit('message', { type: 'peerbus', op: 'call', id: 10, peer: 'd:dev-1', action: 'peers', input: {} });
  const second = s.remote.sent.filter(message => message.type === 'bus/out').at(-1);
  s.remote.emit('message', { type: 'bus/out-result', id: second.id, ok: false, error: { code: 'BUS_OFF', message: 'off' } });
  await tick();
  assert.deepEqual(s.peerbus('result').at(-1), { type: 'peerbus', op: 'result', id: 10, ok: false, error: { message: 'off', code: 'BUS_OFF' } });
});

test('a request from a connected device reaches the bus with the peer taken from the connection', async t => {
  const s = await setup(t);
  s.remote.emit('message', { type: 'bus/devices', devices: [{ id: 'dev-1', name: 'Laptop' }] });
  s.remote.emit('message', { type: 'bus/in', id: 5, deviceId: 'dev-1', action: 'peers', input: { peer: { id: 'forged', name: 'x' } } });
  const incoming = s.peerbus('incoming').at(-1);
  assert.deepEqual([incoming.peer, incoming.action], [{ id: 'd:dev-1', name: 'Laptop', scope: 'control' }, 'peers']);
  s.bus.emit('message', { type: 'peerbus', op: 'reply', id: incoming.id, ok: true, value: [{ id: 'c1' }] });
  await tick();
  assert.deepEqual(s.remote.sent.find(message => message.type === 'bus/in-result'), { type: 'bus/in-result', id: 5, ok: true, value: [{ id: 'c1' }] });
  // A device that is not on the list, or an action outside the two, is answered with an error or not at all.
  s.remote.emit('message', { type: 'bus/in', id: 6, deviceId: 'stranger', action: 'peers', input: {} });
  s.remote.emit('message', { type: 'bus/in', id: 7, deviceId: 'dev-1', action: 'chat/send', input: {} });
  await tick();
  assert.equal(s.peerbus('incoming').length, 1, 'neither reached the bus');
  assert.deepEqual(s.remote.sent.filter(message => message.type === 'bus/in-result').map(message => [message.id, message.ok]), [[5, true], [7, false]]);
});

test('a request from a link goes to the bus, and an error from the bus is passed on as text and code only', async t => {
  const s = await setup(t);
  const asked = s.manager.peerIn({ id: 'h:hostA', name: 'A\n' }, 'send', { text: 'hi' });
  const incoming = s.peerbus('incoming').at(-1);
  assert.deepEqual(incoming.peer, { id: 'h:hostA', name: 'A', scope: 'control' });
  s.bus.emit('message', { type: 'peerbus', op: 'reply', id: incoming.id, ok: false, error: { code: 'REMOTE_OFF', message: 'off', stack: 'secret' } });
  await assert.rejects(asked, error => error.code === 'REMOTE_OFF' && error.message === 'off' && !('stack' in error && /secret/.test(error.stack)));
  await assert.rejects(s.manager.peerIn({ id: 'h:hostA', name: 'A' }, 'chat/close', {}), { code: 'FORBIDDEN' });
});

test('only the built-in bus and the remote plugin can use these messages, and a stopped bus answers BUS_OFF', async t => {
  const s = await setup(t);
  // The remote plugin cannot pose as the bus, and the bus cannot pose as the remote plugin.
  s.remote.emit('message', { type: 'peerbus', op: 'call', id: 1, peer: 'h:x', action: 'peers', input: {} });
  s.bus.emit('message', { type: 'bus/devices', devices: [{ id: 'dev-1', name: 'L' }] });
  s.bus.emit('message', { type: 'bus/in', id: 1, deviceId: 'dev-1', action: 'peers', input: {} });
  await tick();
  assert.equal(s.peerbus('result').length, 0);
  assert.equal(s.remote.sent.filter(message => message.type === 'bus/in-result').length, 0);
  s.bus.kill();
  await assert.rejects(s.manager.peerIn({ id: 'h:hostA', name: 'A' }, 'peers', {}), { code: 'BUS_OFF' });
});

test('the scope of a PC (message only or control) goes along: from the link\'s hello and from the remote plugin\'s device list, never from a request', async t => {
  const s = await setup(t, { links: [{ id: 'hostA', name: 'A', scope: 'peer' }, { id: 'hostB', name: 'B' }, { id: 'hostC', name: 'C', scope: 'root' }] });
  s.remote.emit('message', { type: 'bus/devices', devices: [{ id: 'dev-1', name: 'Laptop', scope: 'peer' }, { id: 'dev-2', name: 'Other', scope: 'control' }, { id: 'dev-3', name: 'Odd', scope: 'view' }] });
  assert.deepEqual(s.peerbus('pcs').at(-1).pcs.map(pc => [pc.id, pc.scope]), [['h:hostA', 'peer'], ['h:hostB', 'control'], ['h:hostC', 'control'], ['d:dev-1', 'peer'], ['d:dev-2', 'control'], ['d:dev-3', 'control']]);
  // A request's own fields cannot name a scope: the peer given to the bus comes from the connection.
  s.remote.emit('message', { type: 'bus/in', id: 5, deviceId: 'dev-1', action: 'peers', input: { peer: { id: 'x', name: 'x', scope: 'control' }, scope: 'control' } });
  assert.deepEqual(s.peerbus('incoming').at(-1).peer, { id: 'd:dev-1', name: 'Laptop', scope: 'peer' });
  const asked = s.manager.peerIn({ id: 'h:hostA', name: 'A', scope: 'peer' }, 'peers', {});
  assert.equal(s.peerbus('incoming').at(-1).peer.scope, 'peer');
  s.bus.emit('message', { type: 'peerbus', op: 'reply', id: s.peerbus('incoming').at(-1).id, ok: true, value: [] });
  assert.deepEqual(await asked, []);
  // Anything but 'peer' is control for the bus, and a missing one too (a plugin from before message-only access).
  const odd = s.manager.peerIn({ id: 'h:hostA', name: 'A', scope: 'view' }, 'peers', {});
  assert.equal(s.peerbus('incoming').at(-1).peer.scope, 'control');
  s.bus.emit('message', { type: 'peerbus', op: 'reply', id: s.peerbus('incoming').at(-1).id, ok: true, value: [] });
  await odd;
});

test('the bus hears how the kept links are doing, and its retry and keep reach only a PC this one connected to', async t => {
  const done = [];
  const s = await setup(t, { more: { states: () => [{ id: 'hostA', name: 'A\n', state: 'ended', reason: '거절' }, { id: 'hostB', name: 'B', state: 'odd' }], retry: async id => { done.push(['retry', id]); }, keep: async id => { throw Object.assign(new Error('제어 권한이 필요합니다.'), { code: 'FORBIDDEN' }); } } });
  s.manager.linksChanged();
  assert.deepEqual(s.peerbus('pcs').at(-1).links, [{ id: 'h:hostA', name: 'A', state: 'ended', reason: '거절' }, { id: 'h:hostB', name: 'B', state: 'ended', reason: '' }]);
  const ask = async (id, op, peer) => { s.bus.emit('message', { type: 'peerbus', op, id, peer }); await tick(); return s.peerbus('result').find(message => message.id === id); };
  assert.equal((await ask(1, 'retry', 'h:hostA')).ok, true);
  assert.deepEqual(done, [['retry', 'hostA']]);
  assert.deepEqual((await ask(2, 'keep', 'h:hostA')).error, { message: '제어 권한이 필요합니다.', code: 'FORBIDDEN' });
  assert.equal((await ask(3, 'retry', 'd:dev-1')).error.code, 'UNSUPPORTED');
  const plain = await setup(t);
  plain.manager.linksChanged();
  assert.equal('links' in plain.peerbus('pcs').at(-1), false, 'nothing is claimed when the app cannot say');
});

test('an older remote plugin that lost a PC after asking it does not read as "never sent"', async t => {
  const s = await setup(t);
  s.remote.emit('message', { type: 'bus/devices', devices: [{ id: 'dev-1', name: 'Laptop' }] });
  const codes = [];
  for (const [id, message] of [[1, '그 PC와의 연결이 끊어졌습니다.'], [2, '그 PC와 연결되어 있지 않습니다.']]) {
    s.bus.emit('message', { type: 'peerbus', op: 'call', id, peer: 'd:dev-1', action: 'send', input: {} });
    const out = s.remote.sent.filter(item => item.type === 'bus/out').at(-1);
    s.remote.emit('message', { type: 'bus/out-result', id: out.id, ok: false, error: { code: 'NOT_CONNECTED', message } });
    await tick();
    codes.push(s.peerbus('result').find(item => item.id === id).error.code);
  }
  assert.deepEqual(codes, ['REMOTE_DISCONNECTED', 'NOT_CONNECTED']);
});

// ---- the user's own PCs, and one sign-in per PC -----------------------------------------------------------------------------
function fakeCircle(session = null) {
  const heard = [];
  return { heard, link: message => heard.push(['link', message]), hosts: (hosts, gone) => heard.push(['hosts', hosts, gone]), card: () => ({ clientId: 'desk-1', clientKey: 'k' }), sibling: async input => { heard.push(['sibling', input]); return session; } };
}
const KEY = Buffer.alloc(32, 3).toString('base64');

test('only the remote-access plugin is told about the circle and heard about it', async t => {
  const circle = fakeCircle(), s = await setup(t, { circle });
  assert.ok(s.remote.sent.find(message => message.type === 'init').features.includes('circle'));
  assert.ok(!s.bus.sent.find(message => message.type === 'init').features.includes('circle'));
  s.bus.emit('message', { type: 'circle/link', linked: true });
  s.bus.emit('message', { type: 'circle/hosts', hosts: [{ hostId: 'h', hostKey: KEY, name: 'x' }], gone: [] });
  assert.deepEqual(circle.heard, []);
  s.remote.emit('message', { type: 'circle/link', linked: true, account: 'acc' });
  s.remote.emit('message', { type: 'circle/hosts', hosts: [{ hostId: 'h-1', hostKey: KEY, name: 'Office\nPC', scope: 'x' }, { hostId: 'bad id', hostKey: KEY }, { hostId: 'h-2', hostKey: 'short' }, null], gone: ['h-3', 'no good', 4] });
  assert.deepEqual(circle.heard, [['link', { linked: true, fresh: false, account: 'acc' }], ['hosts', [{ hostId: 'h-1', hostKey: KEY, name: 'Office PC' }], ['h-3']]]);
  s.remote.emit('message', { type: 'circle/card', id: 1 });
  await tick(); await tick();
  assert.deepEqual(s.remote.sent.at(-1), { type: 'circle/card', id: 1, ok: true, value: { clientId: 'desk-1', clientKey: 'k' } });
  // An app without it (an older wiring): the plugin is not told, and goes on as before.
  const old = await setup(t);
  assert.ok(!old.remote.sent.find(message => message.type === 'init').features.includes('circle'));
});

test('a sign-in of one role gives the others theirs', async t => {
  const saved = [], errors = [], hub = store => ({ available: true, url: 'https://hub.test', host: 'hub.test', signedIn: false, account: null,
    signInWith: async ask => { const body = await ask({ kind: 'app', name: 'PC', key: KEY }); if (!body) return null; saved.push(body); try { store.update(state => ({ ...state, hub: { account: 'A', at: 1, access: 'a'.repeat(24), refresh: 'r'.repeat(24), accessExpiresAt: 1, deviceId: 'd' } })); } catch (error) { errors.push(error); throw error; } return { account: 'A' }; },
    enrollSibling: async input => ({ from: 'market', ...input }), catalog: async () => ({ plugins: [], managedIds: [], incompatible: [], checkedAt: 1 }), latest: async () => null });
  const circle = fakeCircle(), s = await setup(t, { circle, hub });
  assert.equal(await s.manager.sibling({ kind: 'desktop', name: 'PC', key: KEY }), null, 'nobody is signed in');
  assert.ok(!s.remote.sent.some(message => message.type === 'sibling/enroll'), 'a plugin that is not linked is not asked');
  s.remote.emit('message', { type: 'circle/link', linked: true, fresh: true, account: 'acc' });
  await tick(); await tick();
  const ask = s.remote.sent.find(message => message.type === 'sibling/enroll');
  assert.deepEqual([ask.kind, ask.key], ['app', KEY]);
  s.remote.emit('message', { type: 'sibling/result', id: ask.id, ok: true, value: { mine: true } });
  await tick(); await tick();
  assert.deepEqual(errors, []); assert.deepEqual(saved, [{ mine: true }], 'the market is signed in with the link, no browser');
  // The plugin is not linked and asks: "다른 PC에 접속" first, then the market.
  s.remote.emit('message', { type: 'circle/link', linked: false });
  s.remote.emit('message', { type: 'sibling/enroll', id: 5, kind: 'app', name: 'PC', key: KEY });
  await tick(); await tick(); await tick();
  const answer = s.remote.sent.findLast(message => message.type === 'sibling/result');
  assert.deepEqual([answer.id, answer.ok, answer.value.from, answer.value.kind], [5, true, 'market', 'host'], 'the plugin only ever gets a sign-in of its own kind');
  assert.equal(circle.heard.at(-1)[0], 'sibling');
  s.manager.circleChanged();
  assert.deepEqual(s.remote.sent.at(-1), { type: 'circle/changed' });
});
