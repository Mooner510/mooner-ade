// Makes a picture small for a remote device that saves data (docs/REMOTE_UI.md, "미디어 미리보기"). The local server is plain Node and has
// no image codec, so it asks the app, which has Electron's `nativeImage`. Free of Electron: `nativeImage` is passed in, so the steps can be tested.
// The decode happens on the app's main thread: refuse what is too big to decode cheaply before it starts (the header says the pixel count).
import { constants, promises as fsPromises } from 'node:fs';

export const MAX_PIXELS = 40_000_000;

// [width, height] from the first bytes of a PNG, JPEG, WebP, GIF or BMP, or null when the header is not one of those.
export function imageDimensions(buffer) {
  const b = buffer;
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b.length >= 10 && b.toString('latin1', 0, 3) === 'GIF') return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (b.length >= 26 && b.toString('latin1', 0, 2) === 'BM') return [Math.abs(b.readInt32LE(18)), Math.abs(b.readInt32LE(22))];
  if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (kind === 'VP8L') { const bits = b.readUInt32LE(21); return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)]; }
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) { at++; continue; }
      const marker = b[at + 1];
      if (marker === 0xff) { at++; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
      at += 2 + b.readUInt16BE(at + 2);
    }
  }
  return null;
}

// An animated picture (APNG, animated WebP, GIF) would lose its motion as one still frame, so it is sent as it is.
export function isAnimated(buffer, type) {
  if (type === 'image/gif') return true;
  if (type === 'image/webp') return buffer.length >= 21 && buffer.toString('latin1', 12, 16) === 'VP8X' && (buffer[20] & 0x02) !== 0;
  if (type === 'image/png') return buffer.subarray(0, 4096).includes('acTL');
  return false;
}

export const SHRINKABLE = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/bmp']);
// [scale, JPEG quality]: from nearly lossless down to a thumbnail, stopping at the first that fits.
const STEPS = [[1, 80], [1, 62], [1, 46], [0.75, 62], [0.55, 60], [0.4, 55], [0.28, 50]];

// Whether any pixel of a BGRA bitmap is see-through (checked on a small copy: the whole picture would cost a second full decode).
function hasAlpha(image) {
  const { width } = image.getSize();
  const small = width > 256 ? image.resize({ width: 256, quality: 'good' }) : image;
  const bitmap = small.toBitmap();
  for (let at = 3; at < bitmap.length; at += 4) if (bitmap[at] !== 255) return true;
  return false;
}

// { data: Buffer, type } of `buffer` as small as `maxBytes` allows, or null when it cannot be done (not decodable, too many pixels, never small enough).
// A picture with transparency stays a PNG (JPEG would turn it black); everything else becomes a JPEG.
// `minScale`: give up rather than go below this share of the (capped) size.
export function shrinkImage({ nativeImage, buffer, type, maxBytes, maxSide, minScale = 0 }) {
  if (!SHRINKABLE.has(type) || isAnimated(buffer, type)) return null;
  const dimensions = imageDimensions(buffer);
  if (!dimensions || !dimensions[0] || !dimensions[1] || dimensions[0] * dimensions[1] > MAX_PIXELS) return null;
  const image = nativeImage.createFromBuffer(buffer);
  if (!image || image.isEmpty()) return null;
  const { width, height } = image.getSize(); // Electron's NativeImage answers { width, height }
  // A phone screen has no use for more than `maxSide` pixels; the original is one tap away.
  const cap = Math.min(1, maxSide / Math.max(width, height));
  const png = hasAlpha(image);
  let best = null, last = null;
  for (const [step, quality] of STEPS) {
    // A PNG has no quality: only a smaller size makes it smaller, so the steps that differ in quality alone are skipped.
    if (step < minScale) break;
    if (png && step === last) continue;
    last = step;
    const scale = cap * step, resized = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), quality: 'good' }) : image;
    const data = png ? resized.toPNG() : resized.toJPEG(quality);
    if (!best || data.length < best.data.length) best = { data, type: png ? 'image/png' : 'image/jpeg' };
    if (data.length <= maxBytes) return best;
  }
  return best && best.data.length <= maxBytes ? best : null;
}

// The file the server validated, opened again here: a link swapped in after its checks (another dev/ino, or a symlink) is refused.
// Resolves to { data: base64, type } or null.
export async function shrinkFile({ nativeImage, fsp = fsPromises, file, dev, ino, type, maxBytes, maxSide, minScale, sourceMax = 25 * 1024 * 1024 }) {
  if (typeof file !== 'string' || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isSafeInteger(maxSide) || maxSide <= 0) return null;
  const handle = await fsp.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > sourceMax || (dev !== undefined && stat.dev !== dev) || (ino !== undefined && stat.ino !== ino)) return null;
    const buffer = Buffer.allocUnsafe(stat.size);
    let done = 0;
    while (done < stat.size) {
      const { bytesRead } = await handle.read(buffer, done, stat.size - done, done);
      if (!bytesRead) break;
      done += bytesRead;
    }
    const result = shrinkImage({ nativeImage, buffer: buffer.subarray(0, done), type, maxBytes, maxSide, minScale });
    return result && { data: result.data.toString('base64'), type: result.type };
  } finally { await handle.close(); }
}

// Answers the server's `media/shrink` (local-server remote-media.js, shrinkThroughApp). `type` of an IPC message is its kind, so the picture's own type
// goes as `mime`, both ways: spread over the answer it would replace the kind, and the server would wait for an answer it already got.
export function answerShrink({ nativeImage, message, send }) {
  const { id, file, dev, ino, mime, maxBytes, maxSide, minScale } = message;
  const answer = value => send({ type: 'media/shrink-result', id, ...value });
  return shrinkFile({ nativeImage, file, dev, ino, type: mime, maxBytes, maxSide, minScale })
    .then(result => answer(result ? { ok: true, mime: result.type, data: result.data } : { ok: false }), () => answer({ ok: false }));
}
