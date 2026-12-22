import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPeerLinks } from '../apps/desktop/src/remote-peer-links.js';

// A fake client of remote-link.js: it only keeps the links it was asked for, and the test opens, closes and calls them by hand.
// follow: the client keeps the scope the other PC gives (remote-link.js setScope); without it, the fake is a client from before that.
function setup({ hosts = [], marker: initial = null, signedIn = true, follow = false } = {}) {
  const store = { hosts: hosts.map(host => ({ ...host })), reads: 0 };
  const links = [];
  const remote = {
    signedIn,
    pairedHosts() { store.reads += 1; return store.hosts.map(host => ({ ...host })); },
    pairedHost(hostId) { store.reads += 1; return store.hosts.find(host => host.hostId === hostId) ?? null; },
    ...(follow && { setScope(hostId, scope) { const host = store.hosts.find(item => item.hostId === hostId); if (!host || host.scope === scope) return false; host.scope = scope; return true; } }),
    link(hostId, on, options) {
      const link = { hostId, on, options, open: false, hello: null, closed: false, calls: [], close() { link.closed = true; link.open = false; }, call(action, input, ms) { link.calls.push({ action, input, ms }); return Promise.resolve({ ok: true }); } };
      links.push(link);
      return link;
    }
  };
  const marker = { value: initial, writes: [], read: () => marker.value, write(value) { marker.value = value; marker.writes.push(value); } };
  const timers = [];
  const setTimer = (fn, ms) => { const timer = { fn, ms, cleared: false, unref() {} }; timers.push(timer); return timer; };
  const clearTimer = timer => { if (timer) timer.cleared = true; };
  const peers = [], changes = [];
  const peerLinks = createPeerLinks({ remote, marker, onPeer: (peer, action, input) => { peers.push({ peer, action, input }); return { ok: true }; }, onChange: () => changes.push(1), setTimer, clearTimer });
  const up = (link, scope = 'peer', features = ['bus']) => { link.open = true; link.hello = { scope, features }; link.on.state(true); };
  return { store, links, remote, marker, timers, peers, changes, peerLinks, up };
}
const peerHost = (hostId, name = hostId) => ({ hostId, name, scope: 'peer' });

test('with no marker and no links, a start never reads the pairings', () => {
  const t = setup({ hosts: [peerHost('a')] });
  t.peerLinks.sync();
  assert.equal(t.store.reads, 0, 'the sealed store is not touched, so no keychain prompt for someone who never connected a PC');
  assert.equal(t.links.length, 0);
  assert.equal(t.marker.writes.length, 0);
});

test('a marker that names a PC makes the start read the pairings and open links for message-only PCs only', () => {
  const t = setup({ marker: { hosts: ['a'] }, hosts: [peerHost('a', 'PC-A'), { hostId: 'b', name: 'PC-B', scope: 'control' }, { hostId: 'c', name: 'PC-C', scope: 'view' }] });
  t.peerLinks.sync();
  assert.deepEqual(t.links.map(link => link.hostId), ['a']);
  assert.deepEqual(t.marker.value, { hosts: ['a'] });
  assert.deepEqual(t.links[0].options.backoff, { baseMs: 5000, maxMs: 120_000 });
  assert.deepEqual(t.peerLinks.stateOf('a'), { state: 'connecting', reason: '' });
  assert.equal(t.peerLinks.stateOf('b'), null);
  t.up(t.links[0]);
  assert.equal(t.peerLinks.stateOf('a').state, 'open');
});

test('a forced sync follows the pairings: a new peer PC gets a link, one that changed scope or was forgotten loses it', () => {
  const t = setup({ hosts: [peerHost('a')] });
  t.peerLinks.sync({ force: true });
  assert.deepEqual(t.links.map(link => link.hostId), ['a']);
  assert.deepEqual(t.marker.value, { hosts: ['a'] });
  t.store.hosts.push(peerHost('b'));
  t.peerLinks.sync({ force: true });
  assert.deepEqual(t.links.map(link => link.hostId), ['a', 'b'], 'the link to a is kept, not reopened');
  assert.deepEqual(t.marker.value, { hosts: ['a', 'b'] });
  t.store.hosts[0].scope = 'control';
  t.peerLinks.sync({ force: true });
  assert.ok(t.links[0].closed, 'a is no longer message-only: its link is closed, and the person opens it in a window');
  assert.deepEqual(t.marker.value, { hosts: ['b'] });
  t.peerLinks.forget('b');
  assert.ok(t.links[1].closed);
  assert.deepEqual(t.marker.value, { hosts: [] });
  assert.deepEqual(t.peerLinks.open(), []);
});

test('open() lists only links that are up, with the bus offered, and a scope that may use it', () => {
  const t = setup({ hosts: [peerHost('a', 'PC-A'), peerHost('b', 'PC-B'), peerHost('c', 'PC-C'), peerHost('d', 'PC-D')] });
  t.peerLinks.sync({ force: true });
  const [a, b, c] = t.links;
  t.up(a);
  t.up(b, 'peer', ['view']);
  // A PC that answers a message link with any other scope (a plugin from before message links) is not kept: the link ends and says to update.
  t.up(c, 'view', ['bus']);
  assert.ok(c.closed);
  assert.equal(t.peerLinks.stateOf('c').state, 'ended');
  assert.match(t.peerLinks.stateOf('c').reason, /업데이트/);
  t.up(t.links[3], 'control');
  assert.ok(t.links[3].closed);
  assert.deepEqual(t.peerLinks.open(), [{ id: 'a', name: 'PC-A', scope: 'peer' }]);
  a.open = false;
  assert.deepEqual(t.peerLinks.open(), []);
});

test('a control pairing with the message link on keeps a link too, and asks for the bus alone', () => {
  const t = setup({ hosts: [{ hostId: 'a', name: 'PC-A', scope: 'control', bus: true }, { hostId: 'b', name: 'PC-B', scope: 'control' }] });
  t.peerLinks.sync({ force: true });
  assert.deepEqual(t.links.map(link => [link.hostId, link.options.bus]), [['a', true]]);
  t.up(t.links[0]);
  assert.deepEqual(t.peerLinks.open(), [{ id: 'a', name: 'PC-A', scope: 'peer' }]);
  t.store.hosts[0].bus = false;
  t.peerLinks.sync({ force: true });
  assert.ok(t.links[0].closed, 'turning it off ends the link');
});

test('the other PC\'s requests come in with the id of this link, only over an open link that offers the bus', () => {
  const t = setup({ hosts: [peerHost('a', 'PC-A')] });
  t.peerLinks.sync({ force: true });
  const [link] = t.links;
  assert.throws(() => link.on.peer('peers', {}), { code: 'FORBIDDEN' }, 'not open yet');
  t.up(link, 'peer', ['view']);
  assert.throws(() => link.on.peer('peers', {}), { code: 'FORBIDDEN' }, 'the bus is not offered');
  t.up(link, 'peer', ['bus']);
  assert.deepEqual(link.on.peer('send', { text: 'hi', peer: { id: 'forged', scope: 'control' } }), { ok: true });
  assert.deepEqual(t.peers[0].peer, { id: 'h:a', name: 'PC-A', scope: 'peer' }, 'the sender is the link, never what the request names');
  assert.equal(t.peers[0].action, 'send');
});

test('a message-only pairing the other PC changed to control or view follows it: the link ends, and the PC is opened in a window as any such PC', () => {
  const t = setup({ follow: true, hosts: [peerHost('a', 'PC-A'), peerHost('b', 'PC-B'), { hostId: 'c', name: 'PC-C', scope: 'control', bus: true }] });
  t.peerLinks.sync({ force: true });
  const [a, b, c] = t.links;
  t.up(a, 'control');
  assert.ok(a.closed);
  assert.equal(t.store.hosts[0].scope, 'control', 'the pairing now says what that PC gives');
  assert.equal(t.peerLinks.stateOf('a'), null, 'no message link is kept for it any more');
  assert.deepEqual(t.marker.value, { hosts: ['b', 'c'] });
  t.up(b, 'view');
  assert.equal(t.store.hosts[1].scope, 'view');
  assert.equal(t.peerLinks.stateOf('b'), null);
  // A control pairing that keeps a message link, answered with control: that PC's plugin does not know the link. The pairing is left as it is.
  t.up(c, 'control');
  assert.ok(c.closed);
  assert.equal(t.store.hosts[2].scope, 'control');
  assert.equal(t.peerLinks.stateOf('c').state, 'ended');
  assert.match(t.peerLinks.stateOf('c').reason, /설정 → 플러그인 → 원격 접속을 최신 버전으로 업데이트/);
  assert.equal(t.links.length, 3, 'nothing is opened again by itself');
});

test('call() goes out over an open link and says NOT_CONNECTED otherwise', async () => {
  const t = setup({ hosts: [peerHost('a')] });
  t.peerLinks.sync({ force: true });
  await assert.rejects(t.peerLinks.call('a', 'peers', {}), { code: 'NOT_CONNECTED' });
  await assert.rejects(t.peerLinks.call('zzz', 'peers', {}), { code: 'NOT_CONNECTED' });
  t.up(t.links[0]);
  assert.deepEqual(await t.peerLinks.call('a', 'send', { text: 'x' }, 5000), { ok: true });
  assert.deepEqual(t.links[0].calls, [{ action: 'bus/send', input: { text: 'x' }, ms: 5000 }]);
});

test('a link that gave up after a long outage is tried again later; a refusal is left until the person acts', () => {
  const t = setup({ hosts: [peerHost('a'), peerHost('b')] });
  t.peerLinks.sync({ force: true });
  const [a, b] = t.links;
  a.on.closed({ code: 'GAVE_UP', message: 'offline' });
  b.on.closed({ code: 'DENIED', message: 'the other PC turned this one away' });
  assert.deepEqual(t.peerLinks.stateOf('a'), { state: 'ended', reason: 'offline' });
  assert.deepEqual(t.peerLinks.stateOf('b'), { state: 'ended', reason: 'the other PC turned this one away' });
  const restart = t.timers.filter(timer => timer.ms === 10 * 60_000 && !timer.cleared);
  assert.equal(restart.length, 1, 'only the one that gave up');
  restart[0].fn();
  assert.equal(t.links.length, 3, 'a new link to a');
  assert.equal(t.links[2].hostId, 'a');
  // If the pairing was forgotten or changed meanwhile, the restart does nothing.
  t.links[2].on.closed({ code: 'GAVE_UP', message: 'offline again' });
  const second = t.timers.filter(timer => timer.ms === 10 * 60_000 && !timer.cleared).at(-1);
  t.store.hosts = [];
  second.fn();
  assert.equal(t.links.length, 3);
});

test('an old link\'s late events do not touch the one that replaced it', () => {
  const t = setup({ hosts: [peerHost('a')] });
  t.peerLinks.sync({ force: true });
  const [first] = t.links;
  t.store.hosts = [];
  t.peerLinks.sync({ force: true });
  t.store.hosts = [peerHost('a')];
  t.peerLinks.sync({ force: true });
  const second = t.links[1];
  first.on.closed({ code: 'GAVE_UP', message: 'late' });
  first.on.state(true);
  assert.deepEqual(t.peerLinks.stateOf('a'), { state: 'connecting', reason: '' });
  assert.ok(!second.closed);
});

test('signing out closes every link and empties the marker; the health check does the same when the sign-in is gone', () => {
  const t = setup({ hosts: [peerHost('a'), peerHost('b')] });
  t.peerLinks.sync({ force: true });
  t.peerLinks.signOut();
  assert.ok(t.links.every(link => link.closed));
  assert.deepEqual(t.marker.value, { hosts: [] });
  assert.deepEqual(t.peerLinks.open(), []);

  const h = setup({ hosts: [peerHost('a')] });
  h.peerLinks.sync({ force: true });
  const tick = h.timers.find(timer => timer.ms === 5 * 60_000 && !timer.cleared);
  assert.ok(tick, 'a health check is scheduled while a link exists');
  tick.fn();
  assert.ok(!h.links[0].closed, 'still signed in: nothing happens');
  h.remote.signedIn = false;
  h.timers.filter(timer => timer.ms === 5 * 60_000 && !timer.cleared).at(-1).fn();
  assert.ok(h.links[0].closed, 'no sign-in: the links stop instead of failing over and over');
  assert.deepEqual(h.marker.value, { hosts: ['a'] }, 'the pairing stays: signing in again brings the link back');
  h.remote.signedIn = true;
  h.peerLinks.sync({ force: true });
  assert.equal(h.links.length, 2);
});

test('without a sign-in a sync opens nothing, and close() ends everything for good', () => {
  const t = setup({ hosts: [peerHost('a')], signedIn: false });
  t.peerLinks.sync({ force: true });
  assert.equal(t.links.length, 0);
  t.remote.signedIn = true;
  t.peerLinks.sync({ force: true });
  assert.equal(t.links.length, 1);
  t.peerLinks.close();
  assert.ok(t.links[0].closed);
  t.peerLinks.sync({ force: true });
  assert.equal(t.links.length, 1, 'closed: it does not start again');
});

test('a marker that is broken or holds odd ids is harmless', () => {
  for (const value of [null, 'x', { hosts: 'a' }, { hosts: [1, null, '../x', 'bad id'] }]) {
    const t = setup({ marker: value, hosts: [peerHost('a')] });
    t.peerLinks.sync();
    assert.equal(t.links.length, 0);
    assert.equal(t.store.reads, 0);
  }
  const t = setup({ hosts: [peerHost('a'), peerHost('../evil')] });
  t.peerLinks.sync({ force: true });
  assert.deepEqual(t.links.map(link => link.hostId), ['a'], 'an id that is not a plain id is never linked');
});

test('a store that can not be read now is not an empty one: links and marker stay, and it is looked at again quietly', () => {
  const t = setup({ marker: { hosts: ['a'] }, hosts: [peerHost('a')] });
  t.remote.locked = true;
  t.peerLinks.sync();
  assert.equal(t.links.length, 0);
  assert.deepEqual(t.marker.value, { hosts: ['a'] }, 'the marker would be the only thing that brings the link up at the next start');
  const waiting = () => t.timers.filter(timer => timer.ms === 30_000 && !timer.cleared);
  assert.equal(waiting().length, 1);
  t.remote.locked = false;
  waiting()[0].fn();
  assert.deepEqual(t.links.map(link => link.hostId), ['a'], 'up by itself once the keychain opens');
  // A link that is up is not stopped by it either.
  t.up(t.links[0]);
  t.remote.locked = true;
  t.peerLinks.sync({ force: true });
  assert.ok(!t.links[0].closed);
});

test('after a sleep every link is checked and one waiting for a later try goes now; a refusal still waits for the person', () => {
  const t = setup({ hosts: [peerHost('up'), peerHost('gave-up'), peerHost('refused')] });
  t.peerLinks.sync({ force: true });
  const [up, gave, refused] = t.links;
  let nudged = 0;
  up.nudge = () => { nudged += 1; };
  t.up(up);
  gave.on.closed({ code: 'GAVE_UP', message: 'offline' });
  refused.on.closed({ code: 'DENIED', message: 'no' });
  t.peerLinks.wake();
  assert.equal(nudged, 1);
  assert.deepEqual(t.links.slice(3).map(link => link.hostId), ['gave-up']);
  // 다시 연결 starts any of them over, whatever ended it.
  t.peerLinks.retry('refused');
  assert.equal(t.links.at(-1).hostId, 'refused');
  t.peerLinks.retry('up');
  assert.ok(up.closed && t.links.at(-1).hostId === 'up');
  assert.deepEqual(t.peerLinks.states().map(state => [state.id, state.state]), [['up', 'connecting'], ['gave-up', 'connecting'], ['refused', 'connecting']]);
  assert.throws(() => t.peerLinks.retry('nobody'), { code: 'NOT_KEPT' });
  t.remote.signedIn = false;
  assert.throws(() => t.peerLinks.retry('up'), { code: 'NOT_SIGNED_IN' });
});

test('a PC whose plugin is too old for message links is tried again later, so an update there is enough', () => {
  const t = setup({ hosts: [{ hostId: 'a', name: 'A', scope: 'control', bus: true }] });
  t.peerLinks.sync({ force: true });
  t.up(t.links[0], 'control');
  assert.equal(t.peerLinks.stateOf('a').state, 'ended');
  t.timers.find(timer => timer.ms === 10 * 60_000 && !timer.cleared).fn();
  t.up(t.links[1], 'peer');
  assert.equal(t.peerLinks.stateOf('a').state, 'open');
});
