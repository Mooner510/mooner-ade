import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoProxy } from '../apps/desktop/src/remote-video.js';

const origin = 'ade-remote://test';
const url = `${origin}/remote-video/chat/media?projectId=p&id=c&path=clip.mp4`;
const MiB = 1024 * 1024;
const size = 7 * MiB;
const bytes = Buffer.alloc(size); for (let at = 0; at < size; at++) bytes[at] = at % 251;
// Answers as remote-media.js does: every piece says the size, the type and the version too. `delay`: ms per call; `inflight.peak`: the most at once.
// `lose`: how many calls the link drops under. `perByte`: ms per byte of a line that carries one answer after another.
function fixture({ changed = false, delay = 0, lose = 0, perByte = 0 } = {}) {
  let line = Promise.resolve();
  const pc = { version: '1', now: 1000 };
  const calls = [], inflight = { now: 0, peak: 0 };
  const proxy = createVideoProxy({ origin, now: () => pc.now, link: {
    hello: { api: ['chat/media'] },
    async callRaw(action, input) {
      assert.equal(action, 'chat/media');
      assert.equal(input.path, 'clip.mp4');
      calls.push(input);
      inflight.peak = Math.max(inflight.peak, ++inflight.now);
      try {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (perByte && !input.info) await (line = line.then(() => new Promise(resolve => setTimeout(resolve, perByte * input.length))));
        if (input.start > 0 && lose-- > 0) throw Object.assign(new Error('gone'), { code: 'REMOTE_DISCONNECTED' });
        const meta = { size, version: changed && input.start > 2 * MiB ? '2' : pc.version, type: 'video/mp4' };
        if (input.info) return meta;
        if (input.start > size) throw Object.assign(new Error('range'), { code: 'INVALID_INPUT' });
        const end = Math.min(size, input.start + input.length);
        return { ...meta, start: input.start, end, data: bytes.subarray(input.start, end).toString('base64') };
      } finally { inflight.now--; }
    }
  } });
  return { pc, calls, inflight, get: (range, source = url) => proxy(new Request(source, { headers: range ? { Range: range } : {} })) };
}

test('video ranges stream a small first chunk and stop requesting on cancellation', async () => {
  const { calls, get } = fixture();
  const response = await get('bytes=1048576-');
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), `bytes ${MiB}-${size - 1}/${size}`);
  const reader = response.body.getReader();
  const { value } = await reader.read();
  assert.equal(value.byteLength, 256 * 1024);
  assert.deepEqual(calls, [{ projectId: 'p', id: 'c', path: 'clip.mp4', start: MiB, length: 256 * 1024 }], 'the first piece carries the sizes: no request of its own for them');
  await reader.cancel();
  const remaining = calls.length;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, remaining);
  assert.ok(calls.reduce((total, item) => total + (item.length ?? 0), 0) < size - MiB);
});

test('suffix seeks return the requested bytes and invalid or unavailable routes are rejected', async () => {
  const { calls, get } = fixture();
  const tail = await get('bytes=-10');
  assert.equal(tail.headers.get('Content-Range'), `bytes ${size - 10}-${size - 1}/${size}`);
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), bytes.subarray(size - 10));
  assert.equal((await get('bytes=99999999-')).status, 416);
  assert.equal((await get(null, url.replace('chat/media', 'project/media'))).status, 404);
  assert.equal((await get(null, url.replace(origin, 'ade-remote://other'))).status, 404);
  assert.equal(calls.filter(input => !input.info && input.start < size).length, 1);
});

test('a whole video comes in order from several requests at once', async () => {
  const { inflight, get } = fixture({ delay: 5 });
  assert.deepEqual(Buffer.from(await (await get('bytes=0-')).arrayBuffer()), bytes);
  assert.ok(inflight.peak >= 8 && inflight.peak <= 12, `peak ${inflight.peak}`);
  assert.deepEqual(Buffer.from(await (await get('bytes=5-700000')).arrayBuffer()), bytes.subarray(5, 700001));
});

const read = async response => Buffer.from(await response.arrayBuffer());
test('ranges asked for again, at the same time or later, share what is on its way or kept', async () => {
  const { calls, get } = fixture({ delay: 5 });
  const [a, b] = await Promise.all([get('bytes=300000-2000000'), get('bytes=500000-1500000')].map(async item => read(await item)));
  assert.deepEqual(a, bytes.subarray(300000, 2000001)); assert.deepEqual(b, bytes.subarray(500000, 1500001));
  const reader = (await get('bytes=600000-')).body.getReader();
  await reader.read(); await reader.cancel();
  assert.deepEqual(await read(await get('bytes=-100')), bytes.subarray(size - 100));
  assert.deepEqual(await read(await get('bytes=0-')), bytes);
  const starts = calls.filter(item => !item.info).map(item => item.start);
  assert.equal(new Set(starts).size, starts.length, 'no block is asked for twice');
  assert.equal(calls.filter(item => item.info).length, 0);
  assert.deepEqual(Buffer.from(await (await get('bytes=0-')).arrayBuffer()), bytes, 'handing bytes to the player leaves the kept ones as they were');
});

test('what waits for its turn is not asked for once its reader left, and can be asked for again', async () => {
  const { calls, get } = fixture({ delay: 10 });
  const reader = (await get('bytes=0-')).body.getReader();
  for (let n = 0; n < 5; n++) await reader.read();
  await reader.cancel();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(calls.length < size / (256 * 1024), `${calls.length} blocks asked for`);
  assert.deepEqual(await read(await get('bytes=0-')), bytes);
});

test('a video held a while ago is checked again: a changed file is read anew, the same one costs only the check', async () => {
  const { pc, calls, get } = fixture();
  await read(await get('bytes=0-'));
  const first = calls.length;
  pc.now += 60_000;
  assert.deepEqual(await read(await get('bytes=0-')), bytes);
  assert.equal(calls.length, first + 1);
  pc.now += 60_000; pc.version = '3';
  assert.deepEqual(await read(await get('bytes=0-')), bytes);
  assert.equal(calls.length, 2 * first + 2, 'the check, then every block again');
});

test('a video nobody reads on asks for little', async () => {
  const { calls, get } = fixture();
  const reader = (await get('bytes=0-')).body.getReader();
  await reader.read();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(calls.reduce((total, item) => total + item.length, 0) <= 1.25 * MiB);
  await reader.cancel();
});

test('video stream fails if the host file changes between metadata and a range', async () => {
  const { get } = fixture({ changed: true });
  await assert.rejects((await get('bytes=2-')).arrayBuffer(), /changed/);
});

test('a link that drops while a video plays costs the player only the wait', async () => {
  const { calls, get } = fixture({ delay: 2, lose: 9 });
  assert.deepEqual(await read(await get('bytes=0-')), bytes);
  assert.equal(calls.length, size / (256 * 1024) + 9);
});

test('on a slow line little is on its way at once, so a seek does not wait behind it', async () => {
  const { inflight, get } = fixture({ perByte: 200 / (256 * 1024) });   // 200 ms per block
  const reader = (await get('bytes=0-')).body.getReader();
  for (let n = 0; n < 12; n++) await reader.read();
  await reader.cancel();
  assert.ok(inflight.peak <= 8, `peak ${inflight.peak}`);
});
