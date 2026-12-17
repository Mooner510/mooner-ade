import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoProxy } from '../apps/desktop/src/remote-video.js';

const origin = 'ade-remote://test';
const url = `${origin}/remote-video/chat/media?projectId=p&id=c&path=clip.mp4`;
const MiB = 1024 * 1024;
const size = 7 * MiB;
function fixture({ changed = false } = {}) {
  const calls = [];
  const proxy = createVideoProxy({ origin, link: {
    hello: { api: ['chat/media'] },
    async call(action, input) {
      assert.equal(action, 'chat/media');
      assert.equal(input.path, 'clip.mp4');
      calls.push(input);
      if (input.info) return { size, version: '1', type: 'video/mp4' };
      return { version: changed ? '2' : '1', start: input.start, end: input.start + input.length, data: Buffer.alloc(input.length, 3).toString('base64') };
    }
  } });
  return { calls, get: (range, source = url) => proxy(new Request(source, { headers: range ? { Range: range } : {} })) };
}

test('video ranges stream a small first chunk and stop requesting on cancellation', async () => {
  const { calls, get } = fixture();
  const response = await get('bytes=1048576-');
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), `bytes ${MiB}-${size - 1}/${size}`);
  const reader = response.body.getReader();
  const { value } = await reader.read();
  assert.equal(value.byteLength, 256 * 1024);
  assert.equal(calls[1].start, MiB);
  assert.equal(calls[1].length, value.byteLength);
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
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), Buffer.alloc(10, 3));
  assert.equal((await get('bytes=99999999-')).status, 416);
  assert.equal((await get(null, url.replace('chat/media', 'project/media'))).status, 404);
  assert.equal((await get(null, url.replace(origin, 'ade-remote://other'))).status, 404);
  assert.equal(calls.filter(input => !input.info).length, 1);
});

test('video stream fails if the host file changes between metadata and a range', async () => {
  const { get } = fixture({ changed: true });
  await assert.rejects((await get('bytes=2-5')).arrayBuffer(), /changed/);
});
