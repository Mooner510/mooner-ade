// The user's own PCs, introduced by their phone: this app signs in by itself and takes them into its pairings (apps/desktop/src/remote-circle.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRemoteCircle } from '../apps/desktop/src/remote-circle.js';
import { createRemoteClient } from '../apps/desktop/src/remote-link.js';
import { keepsLink } from '../apps/desktop/src/remote-peer-links.js';
import { fakeHub, memoryStore, siblingOf } from './remote-helpers.mjs';

const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const key = byte => Buffer.alloc(32, byte).toString('base64');
const pc = (id, byte = 1, name = id) => ({ hostId: id, hostKey: key(byte), name });

async function setup(t, { answer = input => siblingOf(input.kind), hub: options } = {}) {
  const hub = await fakeHub(t, options), store = memoryStore(), log = { asked: [], changed: 0, adopted: [], timers: [] }, gate = { open: true };
  const client = createRemoteClient({ store, baseUrl: hub.url, minPollMs: 0, backoff: { baseMs: 10, maxMs: 40 }, name: () => 'ADE - test', ownHostId: () => 'own-host' });
  const circle = createRemoteCircle({ remote: client, canRead: () => gate.open, changed: () => log.changed++, adopted: value => log.adopted.push(value),
    ask: async input => { log.asked.push(input); return answer(input); }, setTimer: fn => { log.timers.push(fn); return log.timers.length; }, clearTimer: id => { if (id) log.timers[id - 1] = () => {}; } });
  t.after(() => circle.close());
  return { hub, store, client, circle, log, gate, fire: async () => { log.timers.at(-1)(); await tick(); } };
}
const linked = { linked: true, fresh: false, account: 'acc' };

test('a linked PC signs this app in without a browser, and what the phone brings is paired with control and a message link', async t => {
  const { circle, client, store, log, hub } = await setup(t);
  assert.equal(circle.card(), null);
  circle.link(linked);
  await tick();
  assert.equal(client.signedIn, true);
  assert.equal(hub.state.enrolls, 0, 'nothing went through the browser');
  assert.deepEqual(circle.card(), { clientId: 'desktop-sib', clientKey: store.value.key.publicKey, name: 'ADE - test' });
  assert.equal(log.asked[0].key, store.value.key.publicKey);
  assert.ok(log.changed > 0, 'the plugin hears that there is a card now');
  circle.hosts([pc('host-b', 1, 'B'), pc('own-host', 9)], []);
  const [host] = client.pairedHosts();
  assert.equal(client.pairedHosts().length, 1, 'never this PC itself');
  assert.deepEqual([host.hostId, host.name, host.scope, host.bus, host.via], ['host-b', 'B', 'control', true, 'circle']);
  assert.equal(keepsLink(host), true);
  assert.equal(log.adopted.length, 2);
  circle.hosts([pc('host-b', 1, 'B')], []);
  assert.deepEqual(log.adopted.slice(2), [{ gone: [], rekeyed: [] }], 'nothing new: only links that had ended are tried again');
});

test('a link to a PC the phone introduced really connects with the key it brought', async t => {
  const { circle, client, hub } = await setup(t);
  circle.link(linked); await tick();
  circle.hosts([{ hostId: hub.hostId, hostKey: hub.hostKey.publicKey.toString('base64'), name: 'B' }], []);
  const link = client.link(hub.hostId);
  t.after(() => link.close());
  await link.whenOpen();
  assert.equal(link.hello.host.id, hub.hostId);
  const listed = await client.hosts();
  assert.deepEqual([listed[0].paired, listed[0].auto, listed[0].scope], [true, true, 'control']);
});

test('a message-only pairing becomes control once; a scope that PC set later stays, and a changed key is followed', async t => {
  const { circle, client, store, log } = await setup(t);
  circle.link(linked); await tick();
  store.value.hosts = [{ hostId: 'host-b', name: 'B', key: key(1), scope: 'peer', pairedAt: 5 }];
  store.write(store.value);
  const again = createRemoteClient({ store, baseUrl: 'http://127.0.0.1:9', ownHostId: () => null });
  assert.ok(again.adoptHosts([pc('host-b', 1, 'B')]));
  assert.deepEqual([again.pairedHost('host-b').scope, again.pairedHost('host-b').bus, again.pairedHost('host-b').pairedAt], ['control', true, 5]);
  again.setScope('host-b', 'peer');
  assert.equal(again.adoptHosts([pc('host-b', 1, 'B')]), null);
  assert.equal(again.pairedHost('host-b').scope, 'peer', 'that PC decides what it gives');
  again.setScope('host-b', 'control');
  assert.equal(again.pairedHost('host-b').bus, true, 'its message link comes back with it');
  assert.deepEqual(again.adoptHosts([pc('host-b', 2, 'B')]), { gone: [], rekeyed: ['host-b'] });
  // The same PC under a new id (it was linked again): one entry.
  assert.deepEqual(again.adoptHosts([pc('host-c', 2, 'B')]), { gone: ['host-b'], rekeyed: [] });
  assert.equal(again.pairedHosts().length, 1);
  assert.ok(client && log);
});

test('a PC removed here stays away until it is paired by hand; one removed on the phone goes', async t => {
  const { circle, client, hub, log } = await setup(t);
  circle.link(linked); await tick();
  const other = { hostId: hub.hostId, hostKey: hub.hostKey.publicKey.toString('base64'), name: 'B' };
  circle.hosts([other, pc('host-c', 2)], []);
  client.forget(hub.hostId);
  circle.hosts([other, pc('host-c', 2)], []);
  assert.deepEqual(client.pairedHosts().map(host => host.hostId), ['host-c']);
  await client.pair(hub.pairLink());
  circle.hosts([other], ['host-c']);
  assert.deepEqual(client.pairedHosts().map(host => host.hostId), [hub.hostId]);
  assert.deepEqual(log.adopted.at(-1).gone, ['host-c']);
  // Paired by hand, not by the phone: the phone's list does not remove it.
  const byHand = await setup(t);
  byHand.circle.link(linked); await tick();
  await byHand.client.pair(byHand.hub.pairLink());
  byHand.circle.hosts([], [byHand.hub.hostId]);
  assert.equal(byHand.client.pairedHosts().length, 1);
});

test('after 로그아웃 nothing signs in by itself, until the PC is linked again or 로그인 is pressed', async t => {
  const { circle, client, log } = await setup(t);
  circle.link(linked); await tick();
  await client.signOut();
  circle.link(linked); await tick();
  circle.hosts([pc('host-b')], []); await tick();
  assert.equal(client.signedIn, false);
  assert.equal(log.asked.length, 1);
  assert.equal(circle.card(), null);
  assert.equal(await circle.signIn(), true);
  await client.signOut();
  circle.link({ ...linked, fresh: true }); await tick();
  assert.equal(client.signedIn, true);
});

test('a locked store, or a sign-in that fails, is tried again and what the phone brought waits for it', async t => {
  let good = false;
  const { circle, client, gate, fire, log } = await setup(t, { answer: input => good ? siblingOf(input.kind) : null });
  gate.open = false;
  circle.link(linked);
  circle.hosts([pc('host-b')], []);
  await tick();
  assert.equal(log.asked.length, 0, 'the store is not touched while it is locked');
  gate.open = true;
  await fire();
  assert.equal(log.asked.length, 1);
  assert.equal(client.signedIn, false);
  good = true;
  await fire();
  assert.deepEqual(client.pairedHosts().map(host => host.hostId), ['host-b']);
});

test('two accounts on one PC do not mix', async t => {
  const { circle, client } = await setup(t);
  circle.link(linked); await tick();
  circle.link({ ...linked, account: 'someone-else' }); await tick();
  assert.equal(circle.card(), null);
  circle.hosts([pc('host-b')], []); await tick();
  assert.deepEqual(client.pairedHosts(), []);
});

test('this app gives the other roles a sign-in, and an older Hub simply does not', async t => {
  const { client, hub } = await setup(t);
  assert.equal(await client.enrollSibling({ kind: 'host', name: 'PC', key: key(4) }), null, 'signed out');
  await client.signInStart(); await client.signInWait();
  assert.equal((await client.enrollSibling({ kind: 'host', name: 'PC', key: key(4) })).device.id, 'host-sib');
  assert.deepEqual(hub.state.siblings, [{ kind: 'host', name: 'PC', key: key(4) }]);
  hub.state.oldHub = true;
  assert.equal(await client.enrollSibling({ kind: 'app', name: 'PC', key: key(4) }), null);
});
