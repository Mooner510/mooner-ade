import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHUNK, createRemoteMedia, FIT_MAX, shrinkThroughApp, VIDEO_MAX } from '../apps/local-server/src/remote-media.js';
import { answerShrink, imageDimensions, isAnimated, shrinkFile, shrinkImage } from '../apps/desktop/src/image-shrink.js';

const MiB = 1024 * 1024;
async function sample(size, name = 'a.png') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-rm-'));
  const file = path.join(dir, name);
  const bytes = Buffer.alloc(size); for (let at = 0; at < size; at++) bytes[at] = at % 251;
  await fs.writeFile(file, bytes);
  return { dir, file, bytes };
}
const open = async (file, type) => ({ handle: await fs.open(file), size: (await fs.stat(file)).size, type, file });
const decode = reply => Buffer.from(reply.data, 'base64');

test('info answers the sizes and a version, without any data', async () => {
  const { dir, file } = await sample(5000);
  const reply = await createRemoteMedia().read(await open(file, 'video/mp4'), { info: true });
  assert.deepEqual(Object.keys(reply).sort(), ['size', 'type', 'version']);
  assert.equal(reply.size, 5000);
  await fs.rm(dir, { recursive: true });
});

test('a small file comes whole in the first reply; a big one only with its sizes until asked by piece', async () => {
  const small = await sample(1000);
  const whole = await createRemoteMedia().read(await open(small.file, 'image/png'), {});
  assert.deepEqual(decode(whole), small.bytes);
  assert.equal(whole.end, 1000);
  const big = await sample(CHUNK * 2 + 10, 'b.mp4');
  const media = createRemoteMedia();
  const sizes = await media.read(await open(big.file, 'video/mp4'), {});
  assert.equal(sizes.data, undefined);
  const parts = [];
  for (let start = 0; start < sizes.size;) {
    const part = await media.read(await open(big.file, 'video/mp4'), { start, length: 99 * MiB });
    assert.ok(decode(part).length <= CHUNK, 'a piece never exceeds the chunk');
    assert.equal(part.start, start);
    parts.push(decode(part)); start = part.end;
  }
  assert.deepEqual(Buffer.concat(parts), big.bytes);
  await Promise.all([small, big].map(item => fs.rm(item.dir, { recursive: true })));
});

test('a piece outside the file or with a bad length is refused', async () => {
  const { dir, file } = await sample(100);
  const media = createRemoteMedia();
  for (const input of [{ start: 101 }, { start: -1 }, { start: 1.5 }, { start: 0, length: 0 }, { start: 0, length: 'x' }]) {
    await assert.rejects(media.read(await open(file, 'image/png'), input), { code: 'INVALID_INPUT' }, JSON.stringify(input));
  }
  assert.equal((await media.read(await open(file, 'image/png'), { start: 100 })).end, 100); // at the end: an empty piece
  await fs.rm(dir, { recursive: true });
});

test('a file over the limit is refused, and every handle is closed', async () => {
  const { dir, file } = await sample(10);
  const opened = await open(file, 'video/mp4');
  let closed = 0; const close = opened.handle.close.bind(opened.handle);
  opened.handle.close = async () => { closed++; return close(); };
  opened.handle.stat = async () => ({ size: VIDEO_MAX + 1, mtimeMs: 1, dev: 1, ino: 1 });
  await assert.rejects(createRemoteMedia().read(opened, {}), { code: 'TOO_LARGE' });
  assert.equal(closed, 1);
  await fs.rm(dir, { recursive: true });
});

test('fit: a picture within it comes as it is, a bigger one is made smaller once and kept', async () => {
  const { dir, file } = await sample(3 * MiB);
  let calls = 0;
  const shrink = async request => { calls++; assert.equal(request.maxBytes, MiB); return { data: Buffer.alloc(200_000, 7), type: 'image/jpeg' }; };
  const media = createRemoteMedia({ shrink });
  const within = await media.read(await open(file, 'image/png'), { fit: 4 * MiB });
  assert.equal(within.reduced, undefined); assert.equal(decode(within).length, 3 * MiB);
  const [a, b] = await Promise.all([1, 2].map(async () => media.read(await open(file, 'image/png'), { fit: MiB })));
  for (const reply of [a, b]) { assert.equal(reply.reduced, true); assert.equal(reply.original, 3 * MiB); assert.equal(reply.type, 'image/jpeg'); assert.equal(decode(reply).length, 200_000); }
  await media.read(await open(file, 'image/png'), { fit: MiB });
  assert.equal(calls, 1, 'two devices at once and a later return cost one shrink');
  await fs.rm(dir, { recursive: true });
});

test('fit: what cannot be made small (no codec, too big to decode, still too big) is oversize, with no data', async () => {
  const { dir, file } = await sample(3 * MiB);
  for (const shrink of [null, async () => null, async () => ({ data: Buffer.alloc(4 * MiB), type: 'image/jpeg' })]) {
    const reply = await createRemoteMedia({ shrink }).read(await open(file, 'image/png'), { fit: MiB });
    assert.equal(reply.oversize, true); assert.equal(reply.data, undefined); assert.equal(reply.size, 3 * MiB);
  }
  assert.equal(FIT_MAX, 4 * MiB);
  const huge = await sample(26 * MiB, 'huge.png');
  let asked = false;
  const reply = await createRemoteMedia({ shrink: async () => { asked = true; return null; } }).read(await open(huge.file, 'image/png'), { fit: MiB });
  assert.equal(reply.oversize, true); assert.equal(asked, false, 'a picture over 25 MiB is never decoded in the app');
  await Promise.all([dir, huge.dir].map(item => fs.rm(item, { recursive: true })));
});

test('a preview (a small fit) falls back to 1 MiB when it would lose too much, and a file under 1 MiB comes as it is', async () => {
  const big = await sample(3 * MiB), asked = [];
  const shrink = async request => { asked.push(request); return request.minScale ? null : { data: Buffer.alloc(900_000), type: 'image/png' }; };
  const reply = await createRemoteMedia({ shrink }).read(await open(big.file, 'image/png'), { fit: 256 * 1024 });
  assert.equal(reply.reduced, true); assert.equal(reply.size, 900_000);
  assert.deepEqual(asked.map(({ maxBytes, maxSide }) => [maxBytes, maxSide]), [[256 * 1024, 2048], [MiB, 2560]]);
  const small = await sample(800 * 1024);
  const whole = await createRemoteMedia({ shrink: async () => null }).read(await open(small.file, 'image/gif'), { fit: 256 * 1024 });
  assert.equal(whole.oversize, undefined); assert.deepEqual(decode(whole), small.bytes);
  await Promise.all([big, small].map(item => fs.rm(item.dir, { recursive: true })));
});

test('a video ignores fit: it is never made smaller', async () => {
  const { dir, file } = await sample(5 * MiB, 'v.mp4');
  const reply = await createRemoteMedia({ shrink: async () => assert.fail('no shrink for a video') }).read(await open(file, 'video/mp4'), { fit: MiB });
  assert.equal(reply.oversize, undefined); assert.equal(reply.data, undefined); assert.equal(reply.size, 5 * MiB);
  await fs.rm(dir, { recursive: true });
});

test('a failing shrink does not take the others down: the next one still runs', async () => {
  const { dir, file } = await sample(2 * MiB);
  let calls = 0;
  const media = createRemoteMedia({ shrink: async () => { if (++calls === 1) throw new Error('boom'); return { data: Buffer.alloc(10), type: 'image/jpeg' }; } });
  assert.equal((await media.read(await open(file, 'image/png'), { fit: MiB })).oversize, true);
  assert.equal((await media.read(await open(file, 'image/png'), { fit: MiB })).reduced, true);
  await fs.rm(dir, { recursive: true });
});

// ---- the app's side: a fake nativeImage whose output size follows the quality and the width ----
function png(width, height, extra = Buffer.alloc(0)) {
  const header = Buffer.alloc(24); header.writeUInt32BE(0x89504e47, 0); header.writeUInt32BE(width, 16); header.writeUInt32BE(height, 20);
  return Buffer.concat([header, extra]);
}
function fakeNative({ alpha = false, width = 4000, height = 3000 } = {}) {
  const image = (w, h) => ({
    isEmpty: () => false, getSize: () => ({ width: w, height: h }),
    resize: ({ width: next }) => image(next, Math.round(h * next / w)),
    toBitmap: () => { const bitmap = Buffer.alloc(w * h * 4, 255); if (alpha) bitmap[3] = 0; return bitmap; },
    toJPEG: quality => Buffer.alloc(Math.round(w * h * quality / 100 / 8)),
    toPNG: () => Buffer.alloc(Math.round(w * h / 2))
  });
  return { createFromBuffer: () => image(width, height) };
}

test('imageDimensions reads PNG, GIF, JPEG and WebP headers, and nothing else', () => {
  assert.deepEqual(imageDimensions(png(640, 480)), [640, 480]);
  const gif = Buffer.alloc(12); gif.write('GIF89a'); gif.writeUInt16LE(30, 6); gif.writeUInt16LE(20, 8);
  assert.deepEqual(imageDimensions(gif), [30, 20]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x0b, 8, 0x03, 0xe8, 0x07, 0xd0, 3, 0, 0, 0, 0, 0]);
  assert.deepEqual(imageDimensions(jpeg), [2000, 1000]);
  const webp = Buffer.alloc(30); webp.write('RIFF', 0); webp.write('WEBP', 8); webp.write('VP8X', 12); webp.writeUIntLE(799, 24, 3); webp.writeUIntLE(599, 27, 3);
  assert.deepEqual(imageDimensions(webp), [800, 600]);
  assert.equal(imageDimensions(Buffer.from('not a picture at all, just text')), null);
});

test('animated pictures are recognised and left alone', () => {
  assert.equal(isAnimated(Buffer.from('GIF89a'), 'image/gif'), true);
  assert.equal(isAnimated(png(10, 10, Buffer.from('acTL')), 'image/png'), true);
  assert.equal(isAnimated(png(10, 10), 'image/png'), false);
  const webp = Buffer.alloc(30); webp.write('RIFF', 0); webp.write('WEBP', 8); webp.write('VP8X', 12); webp[20] = 2;
  assert.equal(isAnimated(webp, 'image/webp'), true);
  assert.equal(shrinkImage({ nativeImage: fakeNative(), buffer: png(10, 10, Buffer.from('acTL')), type: 'image/png', maxBytes: MiB, maxSide: 2560 }), null);
});

test('shrinkImage: a JPEG within the budget; a see-through PNG stays a PNG; the picture is capped to the side', () => {
  const ok = shrinkImage({ nativeImage: fakeNative(), buffer: png(4000, 3000), type: 'image/png', maxBytes: MiB, maxSide: 2560 });
  assert.equal(ok.type, 'image/jpeg'); assert.ok(ok.data.length <= MiB);
  const see = shrinkImage({ nativeImage: fakeNative({ alpha: true }), buffer: png(4000, 3000), type: 'image/png', maxBytes: 3 * MiB, maxSide: 2560 });
  assert.equal(see.type, 'image/png'); assert.ok(see.data.length <= 3 * MiB);
  assert.equal(shrinkImage({ nativeImage: fakeNative({ alpha: true, width: 40000, height: 30000 }), buffer: png(40000, 30000), type: 'image/png', maxBytes: 10, maxSide: 2560 }), null, 'over 40 million pixels');
  assert.equal(shrinkImage({ nativeImage: fakeNative(), buffer: png(100, 100), type: 'image/gif', maxBytes: MiB, maxSide: 2560 }), null);
  assert.equal(shrinkImage({ nativeImage: fakeNative(), buffer: png(4000, 3000), type: 'image/png', maxBytes: 1, maxSide: 2560 }), null, 'never small enough');
  const alpha = { nativeImage: fakeNative({ alpha: true }), buffer: png(4000, 3000), type: 'image/png', maxBytes: 600_000, maxSide: 2048 };
  assert.ok(shrinkImage(alpha)); assert.equal(shrinkImage({ ...alpha, minScale: 0.75 }), null, 'not below the least share of its size');
});

test('shrinkFile refuses another file than the one the server checked, a symlink, and a file over the source limit', async () => {
  const { dir, file, bytes } = await sample(2000, 'p.png');
  const native = { createFromBuffer: () => fakeNative().createFromBuffer() };
  const stat = await fs.stat(file);
  const base = { nativeImage: native, type: 'image/png', maxBytes: MiB, maxSide: 2560 };
  await fs.writeFile(file, png(4000, 3000, bytes));
  const fresh = await fs.stat(file);
  const ok = await shrinkFile({ ...base, file, dev: fresh.dev, ino: fresh.ino });
  assert.equal(ok?.type, 'image/jpeg');
  assert.equal(await shrinkFile({ ...base, file, dev: fresh.dev, ino: fresh.ino + 1 }), null, 'another inode');
  assert.equal(await shrinkFile({ ...base, file, dev: fresh.dev, ino: fresh.ino, sourceMax: 10 }), null, 'over the source limit');
  const link = path.join(dir, 'link.png'); await fs.symlink(file, link);
  if (process.platform !== 'win32') await assert.rejects(shrinkFile({ ...base, file: link }), { code: process.platform === 'darwin' ? 'ELOOP' : 'ELOOP' });
  assert.ok(stat);
  await fs.rm(dir, { recursive: true });
});

test('a tiny preview for a slow line may be smaller; when even that does not fit, the ordinary preview comes, not the original', async () => {
  const { dir, file, bytes } = await sample(900 * 1024);
  const asked = [], run = async shrinks => { asked.length = 0; return createRemoteMedia({ shrink: async request => { asked.push([request.maxBytes, request.maxSide, request.minScale]); return shrinks(request) ? { data: bytes.subarray(0, request.maxBytes), type: 'image/jpeg' } : null; } }).read(await open(file, 'image/png'), { fit: 96 * 1024 }); };
  assert.equal((await run(() => true)).size, 96 * 1024);
  assert.deepEqual(asked, [[96 * 1024, 1440, 0.5]]);
  assert.equal((await run(request => request.maxBytes > 100_000)).size, 256 * 1024);
  assert.deepEqual(asked.map(item => item[0]), [96 * 1024, 256 * 1024]);
  assert.equal((await run(() => false)).size, bytes.length);
  await fs.rm(dir, { recursive: true });
});

// The two ends together, over messages that are copied the way IPC copies them: the app's answer once named the picture's type as its own kind, and
// the server waited out its whole limit for every picture that had to be made smaller.
function linkedToApp(options = {}) {
  const kinds = [];
  const app = shrinkThroughApp({ ...options, send: message => {
    kinds.push(message.type);
    void answerShrink({ nativeImage: fakeNative(), message: structuredClone(message), send: value => { kinds.push(value.type); if (value.type === 'media/shrink-result') app.answer(structuredClone(value)); } });
  } });
  return { app, kinds };
}

test('the app answers a shrink over IPC with its own kind and the type of the picture, at once', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-rm-')), file = path.join(dir, 'big.png');
  await fs.writeFile(file, png(4000, 3000, Buffer.alloc(2 * MiB)));
  const { app, kinds } = linkedToApp({ timeoutMs: 5000 }), from = Date.now();
  const reply = await createRemoteMedia({ shrink: app.shrink }).read(await open(file, 'image/png'), { fit: MiB });
  assert.deepEqual(kinds, ['media/shrink', 'media/shrink-result']);
  assert.equal(reply.reduced, true); assert.equal(reply.type, 'image/jpeg'); assert.ok(reply.size <= MiB);
  assert.ok(Date.now() - from < 2000, 'nothing waited for the limit');
  await fs.rm(dir, { recursive: true });
});

test('a picture the app cannot make smaller, or never answers for, or cannot be sent, ends as "cannot"', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-rm-')), file = path.join(dir, 'a.gif');
  await fs.writeFile(file, Buffer.alloc(1000));
  const request = { file, type: 'image/gif', maxBytes: 100, maxSide: 100 };
  assert.equal(await linkedToApp().app.shrink(request), null);
  assert.equal(await shrinkThroughApp({ send() {}, timeoutMs: 20 }).shrink(request), null);
  assert.equal(await shrinkThroughApp({ send: (_message, failed) => failed() }).shrink(request), null);
  await fs.rm(dir, { recursive: true });
});
