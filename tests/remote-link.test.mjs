// The client side of PC ↔ PC remote (apps/desktop/src/remote-link.js) against a fake Hub that answers like the other PC.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRemoteClient, parsePairLink } from '../apps/desktop/src/remote-link.js';
import { fakeHub, keyHash, memoryStore } from './remote-helpers.mjs';

const fast = { baseMs: 10, maxMs: 40 };
async function signedIn(t, options = {}) {
  const hub = await fakeHub(t, options.hub), store = memoryStore();
  const client = createRemoteClient({ store, baseUrl: hub.url, minPollMs: 0, backoff: fast, name: () => 'ADE · test' });
  await client.signInStart();
  await client.signInWait();
  return { hub, store, client };
}
const paired = async (t, options) => { const ctx = await signedIn(t, options); await ctx.client.pair(ctx.hub.pairLink()); return ctx; };

test('the pairing link follows the phone app rules', () => {
  const key = Buffer.alloc(32, 1).toString('base64url'), secret = Buffer.alloc(32, 2).toString('base64url');
  const good = `moonerade://pair?v=1&k=${key}&h=host_1&t=${secret}&n=${encodeURIComponent('내 PC\u0007')}`;
  const link = parsePairLink(`  ${good}\n`);
  assert.equal(link.hostId, 'host_1');
  assert.equal(link.name, '내 PC');
  assert.equal(link.hostKey.length, 32);
  assert.equal(link.secret.length, 32);
  for (const bad of ['', 'https://pair?v=1', good.replace('v=1', 'v=2'), good.replace(`k=${key}`, 'k=short'), good + '&v=1', good.replace('h=host_1', 'h=a%20b'), good + 'x'.repeat(1100), good.replace('moonerade://pair', 'moonerade://other')])
    assert.throws(() => parsePairLink(bad), { code: 'BAD_LINK' }, bad.slice(0, 60));
});

test('signing in registers a desktop device with a new key and keeps the tokens', async t => {
  const { hub, store, client } = await signedIn(t);
  assert.equal(hub.state.enrollBody.kind, 'desktop');
  assert.equal(Buffer.from(hub.state.enrollBody.key, 'base64').length, 32);
  assert.equal(client.signedIn, true);
  assert.equal(client.account, '무너');
  assert.equal(store.value.key.publicKey, hub.state.enrollBody.key);
  assert.deepEqual(store.value.hosts, []);
  await client.signOut();
  assert.equal(hub.state.signedOut, 1);
  assert.equal(client.signedIn, false);
});

test('a Hub that takes PKCE signs in through the browser coming back to this PC: no code to type', async t => {
  const hub = await fakeHub(t), store = memoryStore();
  hub.state.pkce = true;
  const client = createRemoteClient({ store, baseUrl: hub.url, minPollMs: 0 });
  const started = await client.signInStart();
  assert.equal(started.userCode, null);
  assert.match(hub.state.enrollBody.redirect, /^http:\/\/127\.0\.0\.1:\d+\/enrolled$/);
  const waiting = client.signInWait();
  assert.equal((await hub.approveLoopback('e-other')).status, 400, 'another sign-in gets nothing');
  assert.equal((await hub.approveLoopback()).status, 200);
  assert.deepEqual(await waiting, { account: '무너' });
  assert.equal(client.signedIn, true);
  assert.equal(hub.state.polls, 0);
  // Cancelling a PKCE sign-in ends the wait.
  await client.signOut();
  await client.signInStart();
  const cancelled = client.signInWait();
  client.signInCancel();
  await assert.rejects(cancelled, { code: 'CANCELLED' });
});

test('signing in again to the same account keeps the key and the paired PCs; another account, or signing out, does not', async t => {
  const { hub, client, store } = await paired(t);
  const key = store.value.key.publicKey;
  assert.equal(store.value.hosts.length, 1);
  // The Hub ends the session (a refresh refused): only the tokens go.
  hub.state.accessGood = 'aha_other'; hub.state.refreshToken = 'ahr_gone';
  await assert.rejects(client.hosts(), { code: 'UNAUTHORIZED' });
  assert.equal(client.signedIn, false);
  assert.equal(store.value.hosts.length, 1);
  hub.state.refreshToken = 'ahr_1';
  await client.signInStart();
  await client.signInWait();
  assert.equal(hub.state.enrollBody.key, key, 'the same key signs in again');
  assert.equal(store.value.hosts.length, 1, 'the PCs that approved it still do');
  // Another account: its PCs never approved anything here.
  hub.state.accountId = 'acc-2';
  await client.signInStart();
  await client.signInWait();
  assert.deepEqual(store.value.hosts, []);
  await client.signOut();
  assert.equal(store.value.key, null);
});

test('a denied sign-in ends with a clear error and stores nothing', async t => {
  const hub = await fakeHub(t, { approve: false }), store = memoryStore();
  const client = createRemoteClient({ store, baseUrl: hub.url, minPollMs: 0 });
  await client.signInStart();
  await assert.rejects(client.signInWait(), { code: 'DENIED' });
  assert.equal(store.writes, 0);
});

test('only a Hub page on the Hub origin is opened for the code, and only https or a local Hub is used', async t => {
  const hub = await fakeHub(t);
  const wrong = createRemoteClient({ store: memoryStore(), baseUrl: hub.url, minPollMs: 0, fetchImpl: async (url, init) => {
    const response = await fetch(url, init);
    if (!String(url).includes('enroll/start')) return response;
    const body = await response.json();
    return Response.json({ ...body, verifyUrl: 'https://evil.example/enroll' });
  } });
  await assert.rejects(wrong.signInStart(), { code: 'HTTP' });
  assert.equal(createRemoteClient({ store: memoryStore(), baseUrl: 'http://hub.example' }).available, false);
});

test('the PC list says which are online and paired, and flags a key that changed', async t => {
  const { hub, client, store } = await signedIn(t);
  let [host] = await client.hosts();
  assert.deepEqual([host.hostId, host.name, host.online, host.paired, host.keyChanged], ['host-1', '작업 PC', true, false, false]);
  await client.pair(hub.pairLink());
  [host] = await client.hosts();
  assert.equal(host.paired, true);
  assert.equal(host.scope, 'control');
  store.value.hosts[0].key = Buffer.alloc(32, 9).toString('base64');
  const again = createRemoteClient({ store, baseUrl: hub.url });
  assert.equal((await again.hosts())[0].keyChanged, true);
  hub.state.online = false;
  assert.equal((await client.hosts())[0].online, false);
});

test('an expired access token is refreshed once and the rotated refresh token is kept', async t => {
  const { hub, client, store } = await signedIn(t);
  hub.state.accessGood = 'aha_other';   // the Hub no longer accepts the token we hold: one 401, a refresh, and the call goes through
  assert.equal((await client.hosts()).length, 1);
  assert.equal(hub.state.refreshes, 1);
  assert.equal(store.value.tokens.refresh, 'ahr_2');
  assert.equal(hub.state.refreshToken, 'ahr_2');
});

test('pairing: the PC pins our key; the PC is stored with its scope', async t => {
  const { hub, client, store } = await signedIn(t, { hub: { scope: 'view' } });
  const result = await client.pair(hub.pairLink());
  assert.deepEqual(result, { hostId: 'host-1', name: '작업 PC', scope: 'view' });
  assert.equal(hub.state.pairings[0].name, 'ADE · test');
  assert.equal(store.value.hosts[0].key, hub.hostKey.publicKey.toString('base64'));
  assert.equal(hub.state.knownKey.toString('base64'), store.value.key.publicKey);
});

test('pairing refused by the PC, or with a wrong secret, stores nothing', async t => {
  const { hub, client, store } = await signedIn(t);
  hub.state.denyPair = true;
  await assert.rejects(client.pair(hub.pairLink()), { code: 'DENIED' });
  assert.deepEqual(store.value.hosts, []);
  hub.state.denyPair = false;
  const wrong = hub.pairLink().replace(/t=[^&]+/, `t=${Buffer.alloc(32, 1).toString('base64url')}`);
  await assert.rejects(client.pair(wrong), { code: 'DENIED' });
  assert.deepEqual(store.value.hosts, []);
});

test('a connection request: a phone scans the QR code this PC shows, then this PC pairs with its secret and keeps the scope asked for', async t => {
  const { hub, client, store } = await signedIn(t);
  const [listed] = await client.hosts();
  assert.equal(listed.canRequest, true);
  const started = await client.requestStart('host-1', 'view');
  const link = new URL(started.link);
  assert.deepEqual([link.protocol, link.hostname, link.searchParams.get('v'), link.searchParams.get('h'), link.searchParams.get('n')], ['moonerade:', 'approve', '1', 'host-1', 'ADE · test']);
  assert.equal(link.searchParams.get('d'), store.value.deviceId, 'the QR code names this PC\'s Hub device id');
  assert.equal(Buffer.from(link.searchParams.get('t'), 'base64url').length, 32);
  assert.deepEqual(hub.state.requests.map(item => [item.v, item.name, item.scope, item.approve.length]), [[2, 'ADE · test', 'view', 22]]);
  const waiting = client.requestWait();
  hub.approveRequest(started.link);
  assert.deepEqual(await waiting, { hostId: 'host-1', name: '작업 PC', scope: 'view' });
  assert.equal(store.value.hosts[0].key, hub.hostKey.publicKey.toString('base64'));
  assert.equal(hub.state.knownKey.toString('base64'), store.value.key.publicKey);
});

test('a connection request that is denied, cancelled, met by an older plugin or by a swapped PC key stores nothing', async t => {
  const { hub, client, store } = await signedIn(t);
  await client.hosts();
  hub.state.answerRequest = 'deny';
  await client.requestStart('host-1');
  await assert.rejects(client.requestWait(), { code: 'DENIED' });
  hub.state.answerRequest = null;
  await client.requestStart('host-1');
  const waiting = client.requestWait();
  client.requestCancel();
  await assert.rejects(waiting, { code: 'CANCELLED' });
  // A plugin that still compares codes: no QR code to scan, so this PC stops and asks for its update.
  hub.state.oldPlugin = true;
  await assert.rejects(client.requestStart('host-1'), { code: 'UPDATE' });
  await assert.rejects(client.requestWait(), { code: 'NOT_STARTED' });
  hub.state.oldPlugin = false;
  // The phone approved, but the PC that answers the pairing does not hold the psk (another key in the middle): nothing is pinned.
  const started = await client.requestStart('host-1');
  // A phone that names another device in the code does not get this request approved.
  assert.throws(() => hub.approveRequest(started.link.replace(/&d=[^&]*/, '&d=desktop-evil')), /no request/);
  const swapped = client.requestWait();
  hub.approveRequest(started.link);
  hub.state.grantPsk = Buffer.alloc(32, 3);
  await assert.rejects(swapped, { code: 'DENIED' });
  assert.deepEqual(store.value.hosts, []);
});

test('a paired PC answers api calls, forwards ws messages both ways and reports its state', async t => {
  const { hub, client } = await paired(t, { hub: { api: (action, input) => action === 'snapshot' ? { echoed: input } : (() => { throw Object.assign(new Error('없음'), { code: 'NOT_FOUND' }); })() } });
  const events = [], messages = [];
  const link = client.link('host-1', { state: open => events.push(open), message: text => messages.push(text) });
  t.after(() => link.close());
  await link.whenOpen();
  assert.equal(link.hello.scope, 'control');
  assert.deepEqual(link.hello.api.includes('ui/manifest'), true);
  assert.deepEqual(await link.call('snapshot', { projectId: 'p1' }), { echoed: { projectId: 'p1' } });
  await assert.rejects(link.call('nope'), { code: 'NOT_FOUND', message: '없음' });
  assert.equal(link.send({ type: 'subscribe', projectId: 'p1' }), true);
  const session = hub.state.sessions.at(-1);
  await hub.until(() => session.messages.find(message => message.t === 'ws'), 'a ws message');
  assert.deepEqual(session.messages.find(message => message.t === 'ws').message, { type: 'subscribe', projectId: 'p1' });
  session.send({ t: 'ws', message: { type: 'output', data: 'hi' } });
  await hub.until(() => messages.length, 'a forwarded message');
  assert.deepEqual(JSON.parse(messages[0]), { type: 'output', data: 'hi' });
  assert.deepEqual(events, [true]);
});

test('the PC can ask this one something (agent bus): on.peer answers it, and a refusal or a missing handler still answers', async t => {
  const { hub, client } = await paired(t);
  const asked = [];
  const link = client.link('host-1', { peer: async (action, input) => { asked.push([action, input]); if (action === 'send') throw Object.assign(new Error('꺼져 있습니다'), { code: 'REMOTE_OFF', stack: 'secret' }); return { fine: true }; } });
  t.after(() => link.close());
  await link.whenOpen();
  const session = hub.state.sessions.at(-1);
  session.send({ t: 'peer', id: 1, action: 'peers', input: { a: 1 } });
  session.send({ t: 'peer', id: 2, action: 'send', input: {} });
  await hub.until(() => session.messages.filter(message => message.t === 'peer').length === 2, 'both answers');
  const answers = session.messages.filter(message => message.t === 'peer');
  assert.deepEqual(answers.find(answer => answer.id === 1), { t: 'peer', id: 1, ok: true, value: { fine: true } });
  assert.deepEqual(answers.find(answer => answer.id === 2), { t: 'peer', id: 2, ok: false, error: { code: 'REMOTE_OFF', message: '꺼져 있습니다' } });
  assert.deepEqual(asked, [['peers', { a: 1 }], ['send', {}]]);
  // A frame without a usable id or action is ignored (the session goes on).
  session.send({ t: 'peer', id: 'x', action: 'peers' });
  session.send({ t: 'peer', id: 3 });
  assert.deepEqual(await link.call('snapshot', {}), {}, 'the link is still open');
});

test('without on.peer the PC still gets an error answer, never silence', async t => {
  const { hub, client } = await paired(t);
  const link = client.link('host-1', {});
  t.after(() => link.close());
  await link.whenOpen();
  const session = hub.state.sessions.at(-1);
  session.send({ t: 'peer', id: 4, action: 'peers', input: {} });
  await hub.until(() => session.messages.find(message => message.t === 'peer'), 'an answer');
  assert.deepEqual(session.messages.find(message => message.t === 'peer'), { t: 'peer', id: 4, ok: false, error: { code: 'UNSUPPORTED', message: '이 앱은 이 요청을 받지 않습니다.' } });
});

test('a dropped session comes back by itself and pending calls fail with REMOTE_DISCONNECTED', async t => {
  let release;
  const stuck = new Promise(resolve => { release = resolve; });
  const { hub, client } = await paired(t, { hub: { api: action => action === 'slow' ? stuck : 'ok' } });
  const events = [];
  const link = client.link('host-1', { state: open => events.push(open) });
  t.after(() => link.close());
  await link.whenOpen();
  const slow = link.call('slow');
  await hub.until(() => hub.state.sessions.at(-1).messages.some(message => message.action === 'slow'), 'the slow call');
  hub.state.sessions.at(-1).ws.close(4001, 'restarting');
  await assert.rejects(slow, { code: 'REMOTE_DISCONNECTED' });
  await hub.until(() => events.join() === 'true,false,true', 'a second session');
  assert.equal(await link.call('x'), 'ok');
  release();
});

test('a close the PC meant ends the link for good; a PC that does not know our key ends it too', async t => {
  const { hub, client } = await paired(t);
  const closed = [];
  const link = client.link('host-1', { closed: info => closed.push(info) });
  t.after(() => link.close());
  await link.whenOpen();
  hub.state.knownKeys = new Set([Buffer.alloc(32, 5).toString('base64')]);   // the PC no longer knows our key: it hangs up with 4003 "unknown key"
  hub.state.sessions.at(-1).ws.close(4001, 'restart');
  await hub.until(() => closed.length, 'the final close');
  assert.equal(closed[0].code, 'DENIED');
  await assert.rejects(link.call('snapshot'), { code: 'DENIED' });
  assert.equal(link.final.code, 'DENIED');

  const { hub: other, client: second, store } = await paired(t);
  store.value.hosts[0].key = Buffer.alloc(32, 3).toString('base64');   // pinned to another key than the PC answers with
  const wrong = createRemoteClient({ store, baseUrl: other.url, backoff: fast }).link('host-1', {});
  t.after(() => wrong.close());
  await assert.rejects(wrong.whenOpen(), { code: 'PROTOCOL' });
  void second;
});

test('a Hub that refuses the upgrade once (token ran out) is retried with a fresh token', async t => {
  const { hub, client } = await paired(t);
  hub.state.accessGood = 'aha_rotated';   // the Hub now only takes a token the next refresh hands out (the one we hold ran out)
  const refreshes = hub.state.refreshes;
  const link = client.link('host-1', {});
  t.after(() => link.close());
  await link.whenOpen();
  assert.equal(hub.state.refreshes, refreshes + 1);
});

test('forgetting a PC removes the pairing; linking to an unpaired PC is refused', async t => {
  const { hub, client, store } = await paired(t);
  client.forget('host-1');
  assert.deepEqual(store.value.hosts, []);
  assert.throws(() => client.link('host-1'), { code: 'NOT_PAIRED' });
  void hub; void keyHash;
});

test('a connection request for message only is a v3 request; the PC must answer with that scope or nothing is saved', async t => {
  const { hub, client, store } = await signedIn(t);
  await client.hosts();
  const started = await client.requestStart('host-1', 'peer');
  assert.deepEqual(hub.state.requests.map(item => [item.v, item.scope]), [[3, 'peer']]);
  const waiting = client.requestWait();
  hub.approveRequest(started.link);
  assert.deepEqual(await waiting, { hostId: 'host-1', name: '작업 PC', scope: 'peer' });
  assert.equal(store.value.hosts[0].scope, 'peer');
  assert.deepEqual(client.pairedHosts().map(host => [host.hostId, host.scope]), [['host-1', 'peer']]);
  assert.equal((await client.hosts())[0].scope, 'peer');
  // view and control stay v 2.
  client.forget('host-1');
  await client.hosts();
  await client.requestStart('host-1', 'control');
  assert.deepEqual(hub.state.requests.map(item => [item.v, item.scope]), [[3, 'peer'], [2, 'control']]);
  client.requestCancel();   // the request keeps a socket and a ping timer open until it ends
});

test('a PC that answers a message-only request with another scope is not saved, and an older plugin is told to update', async t => {
  const { hub, client, store } = await signedIn(t);
  await client.hosts();
  // A plugin from before message-only access closes the v3 request: this PC says it needs the update.
  hub.state.oldPlugin = true;
  await assert.rejects(client.requestStart('host-1', 'peer'), { code: 'UPDATE' });
  hub.state.oldPlugin = false;
  const started = await client.requestStart('host-1', 'peer');
  const waiting = client.requestWait();
  hub.approveRequest(started.link);
  hub.state.grantScope = 'control';   // the PC grants more than was asked
  await assert.rejects(waiting, { code: 'SCOPE_MISMATCH' });
  assert.deepEqual(store.value.hosts, []);
});

test('a scope this app does not know is never stored: it counts as view', async t => {
  const { hub, client, store } = await signedIn(t, { hub: { scope: 'root' } });
  await client.pair(hub.pairLink());
  assert.equal(store.value.hosts[0].scope, 'view');
});

test('a message link asks for the bus alone in its start, and a control pairing remembers that it keeps one', async t => {
  const { hub, client, store } = await paired(t);
  const link = client.link('host-1', {}, { bus: true });
  t.after(() => link.close());
  await link.whenOpen();
  const session = hub.state.sessions.at(-1);
  await hub.until(() => session.messages.find(message => message.t === 'start'), 'a start');
  assert.deepEqual(session.messages.find(message => message.t === 'start'), { t: 'start', bus: true });
  client.setBus('host-1', true);
  assert.equal(store.value.hosts[0].bus, true);
  assert.equal(client.pairedHost('host-1').bus, true);
  client.setBus('host-1', false);
  assert.equal('bus' in store.value.hosts[0], false);
  assert.throws(() => client.setBus('nobody', true), { code: 'NOT_PAIRED' });
});

test('the pairing follows the scope the PC gives now: a known scope only, the bus mark only where it still means something', async t => {
  const { client, store } = await paired(t);
  const before = store.value.hosts[0].scope;
  assert.equal(client.setScope('host-1', before), false, 'the same scope changes nothing');
  assert.equal(client.setScope('host-1', 'root'), false, 'a scope this app does not know is never stored');
  assert.equal(client.setScope('host-1', undefined), false);
  assert.equal(client.setScope('nobody', 'peer'), false);
  client.setScope('host-1', 'control');
  client.setBus('host-1', true);
  assert.equal(client.setScope('host-1', 'peer'), true);
  assert.equal(client.pairedHost('host-1').scope, 'peer');
  assert.equal('bus' in store.value.hosts[0], false, 'a message-only pairing keeps its link without the mark');
  assert.equal(client.setScope('host-1', 'view'), true);
  assert.equal(client.pairedHost('host-1').scope, 'view');
});

test('after a sleep: a live session answers the check and stays, a dead one is replaced at once, and a waiting try goes now', async t => {
  const { client, hub } = await paired(t);
  const states = [], link = client.link('host-1', { state: open => states.push(open) }, { nudgeMs: 150, backoff: { baseMs: 20, maxMs: 40 } });
  t.after(() => link.close());
  await link.whenOpen();
  const count = () => hub.state.sessions.filter(session => session.mode === 'session').length, wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  link.nudge(); link.nudge();
  await wait(300);
  assert.deepEqual([states, count()], [[true], 1], 'it answered: nothing changes');
  // The socket is there but nobody answers on it, as after a sleep: without the check this takes 90 s to notice.
  hub.state.sessions.findLast(session => session.mode === 'session').ws._socket.pause();
  const asked = link.call('snapshot', {}, 5000);
  link.nudge();
  await assert.rejects(asked, { code: 'REMOTE_DISCONNECTED' });
  await link.whenOpen(3000);
  assert.deepEqual([states, count()], [[true, false, true], 2]);

  // A link between tries does not wait its turn out.
  const slow = client.link('host-1', {}, { backoff: { baseMs: 60_000, maxMs: 60_000 } });
  t.after(() => slow.close());
  await slow.whenOpen();
  hub.state.sessions.findLast(session => session.mode === 'session').ws.close(1011);
  await wait(200);
  assert.equal(slow.open, false, 'the next try is half a minute away');
  slow.nudge();
  await slow.whenOpen(3000);
});

test('a media piece comes as bytes from a PC that can, as base64 from an older one, and the page gets base64 either way', async t => {
  const data = Buffer.from(Array.from({ length: 150_000 }, (_, at) => at % 256)).toString('base64'), piece = { type: 'image/png', size: 150_000, version: '1', start: 0, end: 150_000 };
  for (const rawMedia of [true, false]) {
    const { client } = await paired(t, { hub: { rawMedia, api: (action, input) => input.info ? { size: 1 } : { ...piece, data } } });
    const link = client.link('host-1');
    t.after(() => link.close());
    const raw = await link.callRaw('chat/media', { path: 'a.png' });
    assert.equal(Buffer.isBuffer(raw.data), rawMedia); assert.equal(raw.size, 150_000);
    assert.equal(Buffer.isBuffer(raw.data) ? raw.data.toString('base64') : raw.data, data);
    assert.deepEqual(await link.call('chat/media', { path: 'a.png' }), { ...piece, data });
    assert.deepEqual(await link.call('chat/media', { info: true }), { size: 1 });
  }
});

test('an upload and a pasted picture go as bytes to a PC that lists `raw`, as base64 to one that does not', async t => {
  const data = Buffer.alloc(100_000, 9).toString('base64');
  for (const raw of [true, false]) {
    const seen = [], { hub, client } = await paired(t, { hub: { hello: { api: ['files/upload'], messages: ['terminal/paste-image'], features: raw ? ['raw'] : [] }, api: (action, input) => { seen.push(input); return { path: '/tmp/x' }; }, onWs: message => seen.push(message) } });
    const link = client.link('host-1');
    t.after(() => link.close());
    link.send({ type: 'terminal/paste-image', id: 't', mime: 'image/png', data }); // not open yet: refused, as before
    assert.deepEqual(await link.call('files/upload', { name: 'x', data }), { path: '/tmp/x' });
    assert.equal(link.send({ type: 'terminal/paste-image', id: 't', mime: 'image/png', data }), true);
    await link.call('files/upload', { name: 'y', data: '' });
    assert.deepEqual(seen, [{ name: 'x', data }, { type: 'terminal/paste-image', id: 't', mime: 'image/png', data }, { name: 'y', data: '' }]);
    assert.equal(hub.state.sessions.at(-1).raws ?? 0, raw ? 3 : 0);
  }
});

test('a link that goes silent under a request, or whose PC moved to another network, is replaced in seconds; one that answers or moves stays', async t => {
  const { client, hub } = await paired(t, { hub: { api: async (action, input, session) => { if (action === 'slow') await new Promise(resolve => setTimeout(resolve, 400)); return action; } } });
  let here = '10.0.0.2';
  const link = client.link('host-1', {}, { network: () => here, quiet: { tickMs: 10, quietMs: 60, uploadMs: 60, answerMs: 80, movedMs: 80 } });
  t.after(() => link.close());
  await link.whenOpen();
  const sessions = () => hub.state.sessions.filter(session => session.mode === 'session'), wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  assert.equal(await link.call('slow'), 'slow', 'a PC that only takes long answers the pings: nothing is dropped');
  assert.equal(sessions().length, 1);
  assert.equal(sessions()[0].messages[0].replaces, undefined);
  sessions()[0].ws._socket.pause();
  const began = Date.now();
  await assert.rejects(link.call('snapshot'), { code: 'REMOTE_DISCONNECTED' });
  assert.ok(Date.now() - began < 1500);
  assert.equal(await link.call('snapshot'), 'snapshot');
  assert.equal(sessions()[1].messages[0].replaces, 's1', 'the PC is told which session this one takes over');
  // Nothing is asked for: silence alone is fine, but a move is checked.
  sessions()[1].ws._socket.pause();
  await wait(250);
  assert.equal(sessions().length, 2);
  here = ''; await wait(50); here = '10.0.0.2'; await wait(200);
  assert.equal(sessions().length, 2, 'the same network again is no move');
  here = '192.168.0.9';
  await hub.until(() => sessions().length === 3, 'a session over the new network');
  // Between tries a move ends the wait.
  const slow = client.link('host-1', {}, { network: () => here, quiet: { tickMs: 10 }, backoff: { baseMs: 60_000, maxMs: 60_000 } });
  t.after(() => slow.close());
  await slow.whenOpen();
  sessions().at(-1).ws.close(1011);
  await hub.until(() => !slow.open, 'the drop');
  await wait(50); here = '172.16.0.4';
  await slow.whenOpen(3000);
});

test('a request on a slow line goes on waiting while data comes in, and ends when little does', async t => {
  const piece = Buffer.alloc(40_000, 3).toString('base64');
  const { client } = await paired(t, { hub: { api: async (action, input) => { await new Promise(resolve => setTimeout(resolve, input.after)); return { data: piece }; } } });
  const link = client.link('host-1');
  t.after(() => link.close());
  await link.whenOpen();
  const others = [50, 100, 150, 250, 300, 350].map(after => link.call('chat/media', { after }));
  assert.ok((await link.call('chat/media', { after: 500 }, 200)).data, 'more than its time, but the line was busy');
  await Promise.all(others);
  await assert.rejects(link.call('chat/media', { after: 500 }, 200), { code: 'REMOTE_TIMEOUT' });
});
