import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRemoteMedia } from '../apps/local-server/src/remote-media.js';
import { CHUNK, FIT, hold, keep, loadFirst, loadOriginal, peek, PIECES, sizeLabel, Stopped } from '../apps/web/src/remote-media.ts';

// The page's side of `chat/media`: `call` posts to /api/<action> outside a remote window, so fetch stands in for the PC and answers from the real server code.
const MiB = 1024 * 1024;
let inflight = 0, peak = 0, requests = [], gate = null;
async function fixture(size, name = 'v.mp4') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-rmw-')), file = path.join(dir, name), bytes = Buffer.alloc(size);
  for (let at = 0; at < size; at++) bytes[at] = (at * 7) % 251;
  await fs.writeFile(file, bytes);
  return { dir, file, bytes };
}
function serve(file, type, options = {}) {
  const media = createRemoteMedia(options);
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/chat/media');
    const input = JSON.parse(init.body);
    requests.push(input); inflight++; peak = Math.max(peak, inflight);
    try {
      if (gate) await gate(input);
      const value = await media.read({ handle: await fs.open(file), size: (await fs.stat(file)).size, type, file }, input);
      return { ok: true, json: async () => value };
    } finally { inflight--; }
  };
}
const ref = name => ({ projectId: 'p', chatId: 'c', path: name });
const bytesOf = async blob => Buffer.from(await blob.arrayBuffer());
const reset = () => { inflight = 0; peak = 0; requests = []; gate = null; };

test('a file of several pieces comes back whole, in order, with progress, never more than PIECES requests at once', async () => {
  reset();
  const { dir, file, bytes } = await fixture(CHUNK * 4 + 123);
  serve(file, 'video/mp4');
  const seen = [];
  const result = await loadFirst(ref('a.mp4'), 'video', new AbortController().signal, (received, total) => seen.push([received, total]));
  assert.equal(result.kind, 'ready');
  assert.deepEqual(await bytesOf(result.loaded.blob), bytes);
  assert.equal(result.loaded.blob.type, 'video/mp4');
  assert.equal(requests[0].start, 0);
  assert.equal(requests.length, 5, 'the first request carries bytes as well as metadata');
  assert.ok(peak <= PIECES, `peak ${peak}`);
  assert.equal(seen.at(-1)[0], bytes.length); assert.equal(seen.at(-1)[1], bytes.length);
  assert.ok(seen.every((step, at) => at === 0 || step[0] >= seen[at - 1][0]), 'progress never goes back');
  await fs.rm(dir, { recursive: true });
});

test('a small file is one request', async () => {
  reset();
  const { dir, file, bytes } = await fixture(5000, 'a.png');
  serve(file, 'image/png');
  const result = await loadFirst(ref('a.png'), 'image', new AbortController().signal, () => {});
  assert.equal(requests.length, 1);
  assert.deepEqual(await bytesOf(result.loaded.blob), bytes);
  await fs.rm(dir, { recursive: true });
});

test('an aborted download stops after its pieces in flight and the next call goes on from what arrived', async () => {
  reset();
  const { dir, file, bytes } = await fixture(CHUNK * 6);
  serve(file, 'video/mp4');
  const controller = new AbortController();
  let pieces = 0;
  gate = async input => { if (input.start !== undefined && ++pieces === 3) controller.abort(); };
  await assert.rejects(loadOriginal(ref('b.mp4'), controller.signal, () => {}), Stopped);
  const asked = requests.filter(item => item.start !== undefined).length;
  assert.ok(asked < 6, `asked ${asked} of 6 pieces before stopping`);
  reset();
  serve(file, 'video/mp4');
  const result = await loadOriginal(ref('b.mp4'), new AbortController().signal, () => {});
  assert.ok(requests.filter(item => item.start !== undefined).length < 6, 'the second call did not ask for everything again');
  assert.deepEqual(await bytesOf(result.blob), bytes);
  await fs.rm(dir, { recursive: true });
});

test('a file that changes on the PC between pieces is not stitched together', async () => {
  reset();
  const { dir, file } = await fixture(CHUNK * 3);
  serve(file, 'video/mp4');
  gate = async input => { if (input.start === CHUNK) await fs.appendFile(file, Buffer.from('more')); };
  await assert.rejects(loadOriginal(ref('c.mp4'), new AbortController().signal, () => {}), /changed/);
  await fs.rm(dir, { recursive: true });
});

test('a large remote image uses a reduced preview when available and its original can still be requested', async () => {
  reset();
  const { dir, file, bytes } = await fixture(3 * MiB, 'preview.png');
  const preview = bytes.subarray(0, 10000);
  serve(file, 'image/png', { shrink: async () => ({ data: preview, type: 'image/png' }) });
  const photo = ref('preview.png'), signal = new AbortController().signal;
  const result = await loadFirst(photo, 'image', signal, () => {});
  assert.equal(result.loaded.reduced, true);
  assert.equal(result.loaded.original, bytes.length);
  assert.deepEqual(await bytesOf(result.loaded.blob), preview);
  assert.equal(requests.length, 1);
  assert.deepEqual(await bytesOf((await loadOriginal(photo, signal, () => {})).blob), bytes);
  await fs.rm(dir, { recursive: true });
});

test('an ordinary screenshot comes as a preview too, and as it is when that is not possible', async () => {
  reset();
  const { dir, file, bytes } = await fixture(700 * 1024, 'shot.png');
  let asked = null;
  serve(file, 'image/png', { shrink: async request => { asked = request; return { data: bytes.subarray(0, 9000), type: 'image/jpeg' }; } });
  const signal = new AbortController().signal, small = await loadFirst(ref('shot.png'), 'image', signal, () => {});
  assert.equal(small.loaded.reduced, true); assert.equal(asked.maxBytes, FIT);
  serve(file, 'image/png', { shrink: async () => null });
  reset();
  const whole = await loadFirst(ref('shot2.png'), 'image', signal, () => {});
  assert.equal(whole.loaded.reduced, false); assert.equal(requests.length, 1);
  assert.deepEqual(await bytesOf(whole.loaded.blob), bytes);
  await fs.rm(dir, { recursive: true });
});

test('outside data saving an image that cannot be reduced comes whole', async () => {
  reset();
  const { dir, file } = await fixture(3 * MiB, 'big.png');
  serve(file, 'image/png', { shrink: async () => null });
  const result = await loadFirst(ref('big.png'), 'image', new AbortController().signal, () => {});
  assert.equal(result.kind, 'ready');
  await fs.rm(dir, { recursive: true });
});

test('kept files: a used one is never dropped, the budget drops the oldest unused, a new video replaces the old unused one', () => {
  const blob = (size, type) => new Blob([new Uint8Array(size)], { type });
  const loaded = (size, type = 'image/png') => ({ blob: blob(size, type), size, reduced: false, original: size });
  const a = ref('k1.png'), b = ref('k2.png'), c = ref('k3.png');
  keep(a, 'image', loaded(15 * MiB)); hold(a, true);
  keep(b, 'image', loaded(15 * MiB));
  keep(c, 'image', loaded(15 * MiB)); // 45 MB kept: over the 40 MB budget
  assert.ok(peek(a), 'in use: kept'); assert.equal(peek(b), null, 'oldest unused: dropped'); assert.ok(peek(c));
  hold(a, false);
  const v1 = ref('v1.mp4'), v2 = ref('v2.mp4');
  keep(v1, 'video', loaded(MiB, 'video/mp4')); keep(v2, 'video', loaded(MiB, 'video/mp4'));
  assert.equal(peek(v1), null, 'one unused video at most'); assert.ok(peek(v2));
});

test('sizeLabel is short', () => {
  assert.equal(sizeLabel(512), '1KB'); assert.equal(sizeLabel(300 * 1024), '300KB'); assert.equal(sizeLabel(1.5 * MiB), '1.5MB'); assert.equal(sizeLabel(38 * MiB), '38MB');
});

test('a preview that arrives after the reader scrolled past it is kept, so coming back asks for nothing', async () => {
  reset();
  const { dir, file, bytes } = await fixture(5000, 'past.png');
  serve(file, 'image/png');
  const controller = new AbortController();
  gate = async () => { controller.abort(); };
  await assert.rejects(loadFirst(ref('past.png'), 'image', controller.signal, () => {}), Stopped);
  assert.deepEqual(await bytesOf(peek(ref('past.png')).loaded.blob), bytes);
  assert.equal(requests.length, 1);
  await fs.rm(dir, { recursive: true });
});
