// The PC's clipboard, watched on request: with "자동 감지" on, what is copied (here or in any other app) is made ready for a
// paired device (the remote plugin keeps it in memory; a device asks for it from its own menu), and with "감지 후 즉시 전송"
// it is sent to the connected devices at once. Electron has no clipboard-change event, so this reads it about once a second,
// only while the setting is on, the remote plugin runs and a device is connected (watchClipboard). A copied file is shown by name and size but never sent: only text
// and pictures are (clipboard-share.js). Nothing here is written to disk except the two switches.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { briefClip, briefFiles, readSystemClipboard } from './clipboard-share.js';

const sha = value => crypto.createHash('sha1').update(value).digest('hex');
// Every 64th byte (at most 64 KB): enough to tell two pictures apart without hashing all of a large one.
function sampleOf(bytes) {
  const sample = Buffer.alloc(Math.min(64 * 1024, Math.ceil(bytes.length / 64)));
  const step = Math.max(1, Math.floor(bytes.length / sample.length));
  for (let i = 0; i < sample.length; i++) sample[i] = bytes[i * step];
  return sample;
}
// The encoded picture formats apps put on the clipboard, by platform (Electron's readBuffer names).
const RAW_IMAGE = { darwin: ['public.png', 'public.tiff'], win32: ['PNG'], linux: ['image/png'] };
// A Windows path (copied on this PC or read from a test) is named with the Windows rules whatever OS runs this code.
const nameOf = file => (/^([A-Za-z]:|\\)/.test(file) ? path.win32 : path).basename(file);
// Electron 44's clipboard is the web's (readText, read and has answer with a Promise; readBuffer, readImage and availableFormats are gone).
// A Promise is no value this look can use: it counts as nothing (its answer is dropped) instead of reaching a hash, which threw.
const safe = (read, fallback) => {
  try {
    const value = read();
    if (typeof value?.then === 'function') { value.then(() => {}, () => {}); return fallback; }
    return value ?? fallback;
  } catch { return fallback; }
};

// Absolute paths of copied files, or []. Windows exposes the first file as `FileNameW`; macOS a file URL; Linux a URI list.
export function readFilePaths(clipboard, platform = process.platform) {
  if (platform === 'win32') {
    const buffer = safe(() => clipboard.readBuffer('FileNameW'), null);
    if (!buffer?.length) return [];
    const file = buffer.toString('utf16le').split('\0')[0];
    return path.win32.isAbsolute(file) ? [file] : [];
  }
  const raw = platform === 'darwin' ? safe(() => clipboard.read('public.file-url'), '') : safe(() => clipboard.read('text/uri-list'), '');
  const files = [];
  for (const line of String(raw).split(/\r?\n/)) {
    if (!line.startsWith('file://')) continue;
    try { files.push(fileURLToPath(line.trim())); } catch { /* not a local file */ }
  }
  return files.slice(0, 200);
}

// Auto-detect reads the clipboard only while the remote plugin runs and a device (a phone or another PC) is connected: nobody can fetch what is staged
// before that, and the current clipboard is staged the moment one connects. `devices` is null when the plugin does not say (an older version): that keeps it on.
export const watchClipboard = (running, devices) => running === true && devices !== false;

// `instant` only counts while `auto` is on.
export function validSettings(value) {
  const auto = value?.auto === true;
  return { auto, instant: auto && value?.instant === true };
}

export function createClipboardSync({ clipboard, platform = process.platform, fsApi = fs, file, send, stage, onState = () => {}, hostRunning = () => false, interval = 1000, timers = { set: setInterval, clear: clearInterval } }) {
  let settings = { auto: false, instant: false };
  try { settings = validSettings(JSON.parse(fsApi.readFileSync(file, 'utf8'))); } catch { /* first run, or unreadable: both off */ }
  let timer = null, lastSig = '', staged = null, sentSeq = 0;

  // Cheap enough to run every tick: the clip itself is only read (and encoded) when this changes. Electron gives no change counter, so a
  // picture is told apart by a sample of the bytes the copying app put there (PNG, usually); only when there are none is it decoded into
  // pixels, which for a screenshot is tens of MB a second.
  // Never throws: it runs from the plugin manager's change notice (refresh), where a throw failed the install or check that changed something.
  function look() {
    try { return lookNow(); } catch { return { sig: '', files: [] }; }
  }
  function lookNow() {
    const files = readFilePaths(clipboard, platform);
    if (files.length) return { sig: `f:${files.join('|')}`, files };
    const formats = safe(() => clipboard.availableFormats(), []);
    if (formats.some(format => String(format).startsWith('image/'))) {
      for (const format of RAW_IMAGE[platform] ?? RAW_IMAGE.linux) {
        const raw = safe(() => clipboard.readBuffer?.(format), null);
        if (raw?.length) return { sig: `r:${format}:${raw.length}:${sha(sampleOf(raw))}`, files: [] };
      }
      const image = safe(() => clipboard.readImage(), null);
      if (image && !image.isEmpty?.()) {
        const bitmap = image.toBitmap();
        const { width, height } = image.getSize();
        return { sig: `i:${width}x${height}:${bitmap.length}:${sha(sampleOf(bitmap))}`, files: [] };
      }
    }
    const text = safe(() => clipboard.readText(), '');
    return typeof text === 'string' && text ?{ sig: `t:${sha(text)}`, files: [] } : { sig: '', files: [] };
  }

  function build(files) {
    if (files.length) {
      const list = files.map(item => {
        try { const stat = fsApi.statSync(item); return { name: nameOf(item), size: stat.isDirectory() ? null : stat.size }; }
        catch { return { name: nameOf(item), size: null }; }
      });
      return { summary: briefFiles(list), clip: null };
    }
    const clip = readSystemClipboard(clipboard);
    if (!clip) return null;
    if ('error' in clip) return { summary: clip.error === 'too-big' ? '너무 커서 보낼 수 없습니다' : '클립보드를 읽지 못했습니다', clip: null };
    return { summary: briefClip(clip), clip };
  }

  const state = () => ({ auto: settings.auto, instant: settings.instant, active: timer !== null, staged: staged ? { summary: staged.summary, sendable: Boolean(staged.clip) } : null, sent: sentSeq });
  const emit = () => onState(state());
  function setStaged(item) {
    staged = item;
    safe(() => stage(item ? { summary: item.summary, clip: item.clip } : null), null);
  }

  function tick() {
    const { sig, files } = look();
    if (sig === lastSig) return;
    lastSig = sig;
    if (!sig) return;
    const item = build(files);
    if (!item) return;
    setStaged(item);
    if (settings.instant && item.clip) { try { send(item.clip); sentSeq++; } catch { /* no device is connected right now */ } }
    emit();
  }

  function start() {
    if (timer) return;
    const { sig, files } = look();
    lastSig = sig;
    timer = timers.set(tick, interval);
    timer.unref?.();
    // What is on the clipboard now is ready as well, but is never sent only because the switch was turned on.
    setStaged(sig ? build(files) : null);
  }
  function stop() {
    if (!timer) return;
    timers.clear(timer);
    timer = null;
    setStaged(null);
  }
  // Called whenever a setting or the remote plugin's state may have changed.
  function refresh() {
    const want = settings.auto && hostRunning();
    const before = JSON.stringify(state());
    if (want) start(); else stop();
    if (JSON.stringify(state()) !== before) emit();
  }

  function setSettings(patch) {
    settings = validSettings({ auto: patch?.auto ?? settings.auto, instant: patch?.instant ?? settings.instant });
    try { fsApi.mkdirSync(path.dirname(file), { recursive: true }); fsApi.writeFileSync(file, `${JSON.stringify(settings)}\n`); } catch { /* the switches are lost on restart, nothing else */ }
    refresh();
    emit();
    return state();
  }
  // The ADE itself put a device's clip on the clipboard: it is not a new copy to send back.
  function wrote() {
    if (!timer) return;
    const { sig, files } = look();
    lastSig = sig;
    setStaged(sig ? build(files) : null);
    emit();
  }

  return { state, setSettings, refresh, wrote, tick, close: () => { if (timer) { timers.clear(timer); timer = null; } } };
}
