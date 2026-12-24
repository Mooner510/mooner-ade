// A remote page's pictures over a link that drops: the page's side (apps/web/src/remote-media.ts) inside a remote window, with the app that carries its calls scripted.
import assert from 'node:assert/strict';
import test from 'node:test';

let toPage = null, answer = null;
const asked = [];
globalThis.location = { hash: `#remote=${Buffer.from(JSON.stringify({ scope: 'control', api: ['chat/media'], messages: [] })).toString('base64url')}` };
globalThis.AdeRemoteNative = {
  client: 'desktop',
  addEventListener: (type, listener) => { toPage = value => listener({ data: JSON.stringify(value) }); },
  postMessage: text => { const message = JSON.parse(text); if (message.k === 'call') { asked.push(message); answer?.(message); } }
};
const { isLinked } = await import('../apps/web/src/transport.ts');
const { lineMeter, loadFirst, loadOriginal, Stopped } = await import('../apps/web/src/remote-media.ts');
const MiB = 1024 * 1024, bytes = Buffer.alloc(3 * MiB + 9, 5), ref = name => ({ projectId: 'p', chatId: 'c', path: name }), tick = () => new Promise(resolve => setTimeout(resolve, 5));
const reply = ({ id, input }) => {
  const start = input.start ?? 0, end = input.fit ? 1000 : Math.min(bytes.length, start + input.length);
  toPage({ k: 'result', id, ok: true, value: { type: 'image/png', version: '1', size: input.fit ? 1000 : bytes.length, ...(input.info ? {} : { start, end, data: bytes.subarray(start, end).toString('base64') }) } });
};

test('a picture whose link drops waits for the next one and comes then, by itself', async () => {
  answer = null; asked.length = 0;
  const loading = loadFirst(ref('a.png'), 'image', new AbortController().signal, () => {});
  await tick();
  assert.equal(asked.length, 1);
  toPage({ k: 'state', open: false });
  await tick(); await tick();
  assert.equal(isLinked(), false); assert.equal(asked.length, 1, 'nothing is asked while the link is down');
  answer = reply; toPage({ k: 'state', open: true });
  assert.equal((await loading).loaded.blob.size, 1000);
  assert.equal(asked.length, 2);
});

test('an original goes on from the pieces it has', async () => {
  asked.length = 0;
  answer = message => { if (message.input.start >= 2 * MiB && isLinked()) toPage({ k: 'state', open: false }); else reply(message); };
  const loading = loadOriginal(ref('b.png'), new AbortController().signal, () => {});
  await tick(); await tick(); await tick();
  answer = reply; toPage({ k: 'state', open: true });
  assert.deepEqual(Buffer.from(await (await loading).blob.arrayBuffer()), bytes);
  assert.equal(asked.filter(item => item.input.start === 0).length, 1);
});

test('a request that fails for another reason fails at once, and leaving the screen ends the wait', async () => {
  asked.length = 0;
  answer = ({ id }) => toPage({ k: 'result', id, ok: false, error: { code: 'NOT_FOUND', message: 'x' } });
  await assert.rejects(loadFirst(ref('c.png'), 'image', new AbortController().signal, () => {}), { code: 'NOT_FOUND' });
  assert.equal(asked.length, 1);
  answer = null;
  const controller = new AbortController(), loading = loadFirst(ref('d.png'), 'image', controller.signal, () => {});
  await tick(); toPage({ k: 'state', open: false }); await tick();
  controller.abort();
  await assert.rejects(loading, Stopped);
  toPage({ k: 'state', open: true });
});

test('the line is measured by what comes in while something is asked for', () => {
  let now = 0;
  const line = lineMeter(() => now);
  line.start(); now = 200; line.end(9_000);
  assert.equal(line.rate, 0, 'a small answer only says how long the round trip is');
  line.start(); line.start(); now += 1000; line.end(200_000); now += 1000; line.end(200_000);
  assert.equal(line.rate, 200_000);
  now += 60_000;
  line.start(); now += 100; line.end(1_000_000);
  assert.ok(line.rate > 5_000_000, 'the time nothing was asked for does not count');
});
