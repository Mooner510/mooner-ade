// What a remote page fetches by itself on a metered network (mobile data) and off it: the phone app names the network in its launch URL and on every change.
import assert from 'node:assert/strict';
import test from 'node:test';

let toPage = null;
const posted = [], MiB = 1024 * 1024;
const hello = api => Buffer.from(JSON.stringify({ scope: 'control', api, messages: [] })).toString('base64url');
globalThis.location = { hash: `#remote=${hello(['chat/media', 'session/lazy'])}&nativeTerminal=1&metered=0` };
globalThis.AdeRemoteNative = {
  addEventListener: (_type, listener) => { toPage = value => listener({ data: JSON.stringify(value) }); },
  postMessage: text => {
    const message = JSON.parse(text); posted.push(message);
    if (message.k !== 'call') return;
    const value = message.action === 'session/lazy' ? { on: true } : { type: 'image/gif', version: '1', size: 3 * MiB, oversize: true };
    queueMicrotask(() => toPage({ k: 'result', id: message.id, ok: true, value }));
  }
};
const { dataSaver, isMetered, onMetered } = await import('../apps/web/src/transport.ts');
const { autoOriginal, loadFirst } = await import('../apps/web/src/remote-media.ts');

test('a remote page always saves data and says so before anything else', () => {
  assert.equal(dataSaver, true);
  const first = posted.find(message => message.k === 'call');
  assert.equal(first.action, 'session/lazy'); assert.deepEqual(first.input, { on: true });
});

test('the launch URL says the network is not metered: an opened picture brings an original of up to 8 MiB', () => {
  assert.equal(isMetered(), false); assert.equal(autoOriginal(), 8 * MiB);
});

test('a change of network is heard without a reload, told once, and lowers what comes by itself', async () => {
  let told = 0; const off = onMetered(() => { told++; });
  toPage({ k: 'network', metered: true }); toPage({ k: 'network', metered: true }); toPage({ k: 'network' });
  assert.equal(told, 1); assert.equal(isMetered(), true); assert.equal(autoOriginal(), 2 * MiB);
  const result = await loadFirst({ projectId: 'p', chatId: 'c', path: 'a.gif' }, 'image', new AbortController().signal, () => {});
  assert.deepEqual(result, { kind: 'oversize', size: 3 * MiB }, 'a picture that cannot be made small waits for a tap');
  off(); toPage({ k: 'network', metered: false });
  assert.equal(told, 1); assert.equal(isMetered(), false);
});
