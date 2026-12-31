// The pictures and videos of a chat, for a remote device (docs/REMOTE_UI.md, "미디어 미리보기"). A local window loads them from /chat-media; a
// remote page has no network path of its own, so `chat/media` hands them over through the link, base64, one piece at a time.
//   { info: true }            only { type, size, version }: a card can say how big a video is without receiving any of it.
//   { start, length }         one piece of the original (at most CHUNK), for what is too big for one message.
//   { fit }                   a picture as a preview: as it is when it is at most `fit` bytes, otherwise made smaller (the app does the pixels,
//                             shrink-through-app). A small `fit` (PREVIEW_MAX and under) is a wish: a picture that would lose too much for it comes
//                             in up to 1 MiB instead. A tiny one (TINY_MAX and under, a slow line) may lose more, and is
//                             given up for the ordinary preview. When it cannot be made small, `oversize: true` and no data.
//   nothing else              the whole file when it is small, otherwise the sizes alone (the device then asks piece by piece).
import { fault } from './files.js';

const MiB = 1024 * 1024;
export const CHUNK = 3 * MiB;       // one piece: 4 MiB as base64, so two in flight stay under the link's 8 MiB send buffer
export const FIT_MAX = 4 * MiB;     // the most a device may ask a picture to be made small to (a PC window's line; a phone's is 1 MiB)
export const VIDEO_MAX = 200 * MiB, IMAGE_MAX = 50 * MiB;
export const SHRINK_SOURCE_MAX = 25 * MiB; // a bigger picture is not decoded in the app's main thread
const KEPT = 32 * MiB;              // shrunken pictures kept in memory for the next device, reload or return to the chat
export const PREVIEW_MAX = 512 * 1024, TINY_MAX = 128 * 1024, PREVIEW = 256 * 1024;
const MAX_SIDE = { tiny: 1440, preview: 2048, small: 2560, large: 3840 };
const PREVIEW_SCALE = 0.75;         // a preview keeps at least this much of its side: below it the text of a screenshot is hard to read

// How long the app may take for one picture. A picture costs up to three tries (tiny, preview, 1 MiB), which must end before the device's own limit of a minute.
const SHRINK_MS = 10_000;

// The `shrink` of createRemoteMedia in the app: `media/shrink` goes to it over IPC and `answer` takes its `media/shrink-result` (desktop image-shrink.js, answerShrink).
// `send(message, failed)`: `failed` is called when it could not be sent. No answer in time is "cannot": the picture then goes as it is.
export function shrinkThroughApp({ send, timeoutMs = SHRINK_MS }) {
  const waiting = new Map();
  let ids = 0;
  return {
    shrink({ type, ...rest }) {
      const id = ++ids;
      return new Promise(resolve => {
        const settle = value => { clearTimeout(timer); waiting.delete(id); resolve(value); };
        const timer = setTimeout(settle, timeoutMs, null);
        timer.unref?.();
        waiting.set(id, settle);
        send({ type: 'media/shrink', id, mime: type, ...rest }, () => settle(null)); // `type` of an IPC message is its kind: the picture's own is `mime`, both ways
      });
    },
    answer: message => waiting.get(message.id)?.(message.ok && typeof message.data === 'string' ? { data: Buffer.from(message.data, 'base64'), type: message.mime } : null)
  };
}

const whole = value => Number.isSafeInteger(value) && value >= 0;

// `shrink({ file, dev, ino, type, maxBytes, maxSide })` -> { data: Buffer, type } | null, or no `shrink` where the app cannot (the server alone).
export function createRemoteMedia({ shrink = null } = {}) {
  const kept = new Map();           // key -> { data, type }, oldest first
  let keptBytes = 0;
  const running = new Map();        // key -> promise: one shrink for several devices asking together
  let queue = Promise.resolve();    // one shrink at a time: the app decodes on its main thread

  function keep(key, value) {
    if (value.data.length > KEPT / 2) return;
    kept.set(key, value); keptBytes += value.data.length;
    for (const [old, item] of kept) { if (keptBytes <= KEPT) break; kept.delete(old); keptBytes -= item.data.length; }
  }
  function shrunk(key, ask) {
    const held = kept.get(key);
    if (held) { kept.delete(key); kept.set(key, held); return Promise.resolve(held); } // most recently used goes last
    if (!running.has(key)) {
      const job = queue.then(ask).then(value => { if (value) keep(key, value); return value; }, () => null).finally(() => running.delete(key));
      queue = job.then(() => {}, () => {});
      running.set(key, job);
    }
    return running.get(key);
  }

  async function slice(handle, start, length) {
    const buffer = Buffer.allocUnsafe(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await handle.read(buffer, done, length - done, start + done);
      if (!bytesRead) break;
      done += bytesRead;
    }
    return buffer.subarray(0, done);
  }

  // `opened`: { handle, size, type, file } from openProjectMedia. The handle is closed here.
  async function read(opened, input = {}) {
    const { handle, type, file } = opened;
    try {
      const stat = await handle.stat(), size = stat.size, video = type.startsWith('video/');
      if (size > (video ? VIDEO_MAX : IMAGE_MAX)) throw fault('TOO_LARGE', `${video ? '영상' : '이미지'}이 너무 커서(${Math.round(size / MiB)}MB) 원격으로 볼 수 없어요.`, 413);
      const meta = { type, size, version: `${Math.trunc(stat.mtimeMs)}-${size}` };
      if (input.info === true) return meta;
      const piece = async (start, end, extra = {}) => ({ ...meta, ...extra, start, end, data: (await slice(handle, start, end - start)).toString('base64') });
      if (input.start !== undefined || input.length !== undefined) {
        const start = input.start ?? 0;
        if (!whole(start) || start > size || (input.length !== undefined && !(Number.isSafeInteger(input.length) && input.length > 0))) throw fault('INVALID_INPUT', '잘못된 범위입니다.');
        return piece(start, Math.min(size, start + Math.min(input.length ?? CHUNK, CHUNK)));
      }
      const fit = !video && Number.isSafeInteger(input.fit) && input.fit > 0 ? Math.min(input.fit, FIT_MAX) : 0;
      if (fit && size > fit) {
        const small = (maxBytes, maxSide, minScale) => shrink && size <= SHRINK_SOURCE_MAX
          ? shrunk(`${file}|${meta.version}|${maxBytes}`, () => shrink({ file, dev: stat.dev, ino: stat.ino, type, maxBytes, maxSide, ...(minScale && { minScale }) }))
          : null;
        const preview = fit <= PREVIEW_MAX;
        let result = fit <= TINY_MAX ? await small(fit, MAX_SIDE.tiny, 0.5) ?? (size <= PREVIEW ? null : await small(PREVIEW, MAX_SIDE.preview, PREVIEW_SCALE))
          : await small(fit, preview ? MAX_SIDE.preview : fit > MiB ? MAX_SIDE.large : MAX_SIDE.small, preview ? PREVIEW_SCALE : 0);
        if (preview && !result) {
          if (size <= MiB) return piece(0, size);
          result = await small(MiB, MAX_SIDE.small, 0);
        }
        if (result && result.data.length < size) {
          return { type: result.type, size: result.data.length, version: meta.version, reduced: true, original: size, start: 0, end: result.data.length, data: result.data.toString('base64') };
        }
        return preview && size <= MiB ? piece(0, size) : { ...meta, oversize: true };
      }
      if (size <= (fit || CHUNK)) return piece(0, size);
      return meta;
    } finally { await handle.close(); }
  }
  return { read };
}
