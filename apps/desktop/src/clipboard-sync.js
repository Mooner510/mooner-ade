// The PC's clipboard, watched on request: with "자동 감지" on, what is copied (here or in any other app) is made ready for a
// paired device (the remote plugin keeps it in memory; a device asks for it from its own menu), and with "감지 후 즉시 전송"
// it is sent to the connected devices at once. Electron has no clipboard-change event, so this reads it about once a second,
// only while the setting is on, the remote plugin runs and a device is connected (watchClipboard). A copied file is shown by name and size but never sent: only text
// and pictures are (clipboard-share.js). Nothing here is written to disk except the two switches.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { briefClip, briefFiles, clipboardTypes, readSystemClipboard } from './clipboard-share.js';

const sha = value => crypto.createHash('sha1').update(value).digest('hex');
// Every 64th byte (at most 64 KB): enough to tell two pictures apart without hashing all of a large one.
function sampleOf(bytes) {
  const sample = Buffer.alloc(Math.min(64 * 1024, Math.ceil(bytes.length / 64)));
  const step = Math.max(1, Math.floor(bytes.length / sample.length));
  for (let i = 0; i < sample.length; i++) sample[i] = bytes[i * step];
  return sample;
}
// A Windows path (copied on this PC or read from a test) is named with the Windows rules whatever OS runs this code.
const nameOf = file => (/^([A-Za-z]:|\\)/.test(file) ? path.win32 : path).basename(file);
// Absolute paths of copied files, or []. Every platform but Windows exposes them as a `text/uri-list` of file URLs; Windows as the raw
// `FileNameW` format (the first file), which Electron 44 lists under its `electron application/osclipboard` MIME type.
export async function readFilePaths(clipboard, platform = process.platform) {
  const have = await clipboardTypes(clipboard);
  try {
    if (platform === 'win32') {
      const key = [...have.keys()].find(type => /^electron application\/osclipboard;format="FileNameW"$/i.test(type));
      if (key) {
        const file = (await have.get(key)()).toString('utf16le').split('\0')[0];
        if (path.win32.isAbsolute(file)) return [file];
      }
    }
    const list = have.get('text/uri-list');
    if (!list) return [];
    const files = [];
    for (const line of (await list()).toString('utf8').split(/\r?\n/)) {
      if (!line.startsWith('file://')) continue;
      try { files.push(fileURLToPath(line.trim())); } catch { /* not a local file */ }
    }
    return files.slice(0, 200);
  } catch { return []; }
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
  // Every start and stop is a new generation: a read that began before it must not stage what it saw after it.
  let generation = 0, busy = false;
  // Everything in flight, so a caller (and a test) can wait until what was asked has been read and staged.
  let inflight = Promise.resolve();
  const track = work => { inflight = inflight.then(() => work.catch(() => {})); return work; };

  // Cheap enough to run every tick: the clip itself is only read (and encoded) when this changes. Electron gives no change counter, so a
  // picture is told apart by a sample of the bytes the copying app put there; reading them is one Blob read, never a decode into pixels.
  // Never throws: it runs from the plugin manager's change notice (refresh), where a throw failed the install or check that changed something.
  async function look() {
    try { return await lookNow(); } catch { return { sig: '', files: [] }; }
  }
  async function lookNow() {
    const files = await readFilePaths(clipboard, platform);
    if (files.length) return { sig: `f:${files.join('|')}`, files };
    const have = await clipboardTypes(clipboard);
    for (const mime of ['image/png', 'image/jpeg']) {
      const raw = have.has(mime) ? await have.get(mime)().catch(() => null) : null;
      if (raw?.length) return { sig: `r:${mime}:${raw.length}:${sha(sampleOf(raw))}`, files: [] };
    }
    const text = await clipboard.readText?.();
    return typeof text === 'string' && text ? { sig: `t:${sha(text)}`, files: [] } : { sig: '', files: [] };
  }

  async function build(files) {
    if (files.length) {
      const list = files.map(item => {
        try { const stat = fsApi.statSync(item); return { name: nameOf(item), size: stat.isDirectory() ? null : stat.size }; }
        catch { return { name: nameOf(item), size: null }; }
      });
      return { summary: briefFiles(list), clip: null };
    }
    const clip = await readSystemClipboard(clipboard);
    if (!clip) return null;
    if ('error' in clip) return { summary: clip.error === 'too-big' ? '너무 커서 보낼 수 없습니다' : '클립보드를 읽지 못했습니다', clip: null };
    return { summary: briefClip(clip), clip };
  }

  const state = () => ({ auto: settings.auto, instant: settings.instant, active: timer !== null, staged: staged ? { summary: staged.summary, sendable: Boolean(staged.clip) } : null, sent: sentSeq });
  const emit = () => onState(state());
  function setStaged(item) {
    staged = item;
    try { stage(item ? { summary: item.summary, clip: item.clip } : null); } catch { /* the plugin is not there */ }
  }

  async function tick() {
    if (busy || timer === null) return;
    busy = true;
    const mine = generation;
    try {
      const { sig, files } = await look();
      if (mine !== generation || sig === lastSig) return;
      lastSig = sig;
      if (!sig) return;
      const item = await build(files);
      if (!item || mine !== generation) return;
      setStaged(item);
      if (settings.instant && item.clip) { try { send(item.clip); sentSeq++; } catch { /* no device is connected right now */ } }
      emit();
    } finally { busy = false; }
  }

  // What is on the clipboard now, as the current ready item (never sent): the first look of a start, and after this app wrote a clip itself.
  async function stageNow(mine) {
    const { sig, files } = await look();
    if (mine !== generation) return;
    lastSig = sig;
    const item = sig ? await build(files) : null;
    if (mine !== generation) return;
    setStaged(item);
    emit();
  }

  function start() {
    if (timer) return;
    generation++;
    timer = timers.set(() => track(tick().catch(() => {})), interval);
    timer.unref?.();
    // What is on the clipboard now is ready as well, but is never sent only because the switch was turned on.
    track(stageNow(generation).catch(() => {}));
  }
  function stop() {
    if (!timer) return;
    generation++;
    timers.clear(timer);
    timer = null;
    lastSig = '';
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
  // The ADE itself put a device's clip on the clipboard: it is not a new copy to send back. Resolves once what is ready is updated.
  function wrote() {
    if (!timer) return Promise.resolve();
    generation++;
    return track(stageNow(generation).catch(() => {}));
  }

  return { state, setSettings, refresh, wrote, tick, idle: () => inflight, close: () => { generation++; if (timer) { timers.clear(timer); timer = null; } } };
}
