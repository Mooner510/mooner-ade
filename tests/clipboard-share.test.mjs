// The three copies of the clipboard check (desktop, the page, the remote plugin) accept the same clips and refuse the same ones.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { briefClip, briefFiles, briefText, CLIP_IMAGE_MAX, CLIP_TEXT_MAX, readSystemClipboard, validClip, writeSystemClipboard } from '../apps/desktop/src/clipboard-share.js';
import { createClipboardSync, readFilePaths, validSettings } from '../apps/desktop/src/clipboard-sync.js';
import { briefText as briefWeb, clipBrief, clipSummary, clipTargets, validClip as validWeb } from '../apps/web/src/clipboard-share.ts';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
// The remote plugin lives in a sibling repository; compare against its copy only when that checkout (with the file) is next to this one, so CI without it still checks the other two.
const validPlugin = await import('../../mooner-ade-plugins/remote/lib/clipboard.js').then(m => m.validClip, () => null);
const checks = [validClip, validWeb, ...(validPlugin ? [validPlugin] : [])];
const text = value => checks.map(check => check(value));
const same = values => values.every(value => JSON.stringify(value) === JSON.stringify(values[0]));

test('text and a png or jpeg image pass on every copy of the check', () => {
  const hello = { kind: 'text', text: '안녕' };
  const image = { kind: 'image', mime: 'image/png', data: png.toString('base64') };
  const photo = { kind: 'image', mime: 'image/jpeg', data: jpeg.toString('base64') };
  for (const clip of [hello, image, photo]) {
    const got = text(clip);
    assert.ok(same(got));
    assert.deepEqual(got[0], clip);
  }
});

test('an empty, broken, oversized or wrong picture is refused whole', () => {
  const huge = '가'.repeat(400_000);
  assert.ok(Buffer.byteLength(huge) > CLIP_TEXT_MAX);
  const over = Buffer.concat([png, Buffer.alloc(CLIP_IMAGE_MAX)]);
  const samples = [
    null, {}, { kind: 'text', text: '' }, { kind: 'text', text: 'a\0b' }, { kind: 'text', text: huge },
    { kind: 'image', mime: 'image/gif', data: png.toString('base64') },
    { kind: 'image', mime: 'image/png', data: png.toString('base64').replace(/=+$/, '') },
    { kind: 'image', mime: 'image/png', data: jpeg.toString('base64') },
    { kind: 'image', mime: 'image/png', data: over.toString('base64') },
  ];
  for (const sample of samples) assert.deepEqual(text(sample), checks.map(() => null), JSON.stringify(sample)?.slice(0, 80));
});

test('the menu shortens the preview and lists the phones that are connected', () => {
  const summary = clipSummary({ kind: 'text', text: '가'.repeat(300) });
  assert.equal(summary.kind, 'text');
  assert.equal(summary.text, `${'가'.repeat(280)}…`);
  const picture = clipSummary({ kind: 'image', mime: 'image/png', data: png.toString('base64') });
  assert.equal(picture.kind, 'image');
  assert.match(picture.text, /PNG/);
  assert.ok(picture.image.startsWith('data:image/png;base64,'));
  const plugin = { id: 'mooner-remote', badge: { text: '폰 2대 접속 중' }, view: { lists: [{ id: 'phones', items: [
    { id: 'phone-1', label: 'Pixel', tag: { text: '접속 중' } },
    { id: 'phone-2', label: '태블릿', tag: { text: '제어' } },
  ] }] } };
  assert.deepEqual(clipTargets(plugin), [{ id: 'phone-1', name: 'Pixel' }]);
  assert.deepEqual(clipTargets({ id: 'mooner-remote', badge: { text: '폰 1대 접속 중' } }), [{ id: '', name: '연결된 기기' }]);
  assert.deepEqual(clipTargets({ id: 'other', badge: { text: '접속 중' } }), []);
});

test('reading prefers an image and writing puts that clip back', () => {
  const pngImage = { isEmpty: () => false, toPNG: () => png };
  const board = { readImage: () => pngImage, readText: () => '옆에 있는 글' };
  assert.deepEqual(readSystemClipboard(board), { kind: 'image', mime: 'image/png', data: png.toString('base64') });
  const empty = { isEmpty: () => true, toPNG: () => Buffer.alloc(0) };
  assert.deepEqual(readSystemClipboard({ readImage: () => empty, readText: () => '글' }), { kind: 'text', text: '글' });
  assert.equal(readSystemClipboard({ readImage: () => empty, readText: () => '' }), null);
  assert.deepEqual(readSystemClipboard({ readImage: () => ({ isEmpty: () => false, toPNG: () => Buffer.alloc(CLIP_IMAGE_MAX + 1) }), readText: () => '글' }), { error: 'too-big' });
  const nativeImage = { createFromBuffer: buffer => ({ isEmpty: () => buffer.length < 4, buffer }) };
  const target = { writeText(text) { this.wrote = { text }; }, writeImage(image) { this.wrote = { image }; } };
  assert.equal(writeSystemClipboard(target, nativeImage, { kind: 'text', text: '그대로' }), true);
  assert.deepEqual(target.wrote, { text: '그대로' });
  assert.equal(writeSystemClipboard(target, nativeImage, { kind: 'image', mime: 'image/png', data: png.toString('base64') }), true);
  assert.ok(target.wrote.image.buffer.equals(png));
  assert.equal(writeSystemClipboard(target, nativeImage, { kind: 'text', text: '' }), false);
});

test('the preview shows short text whole, cuts long text at 16 characters, and names a picture or file', () => {
  assert.equal(briefText('열다섯 글자까지는 전체가 보입니다'.slice(0, 15)), '열다섯 글자까지는 전체가 보');
  assert.equal(briefText('a'.repeat(15)), 'a'.repeat(15));
  assert.equal(briefText('a'.repeat(16)), `${'a'.repeat(16)}…`);
  assert.equal(briefText('줄\n바꿈\t과   공백'), '줄 바꿈 과 공백');
  assert.equal(briefText('  \n '), '(공백)');
  assert.equal(briefText('😀'.repeat(16)), `${'😀'.repeat(16)}…`);
  for (const sample of ['a', 'a'.repeat(15), 'a'.repeat(16), '가'.repeat(40), '😀'.repeat(20), 'x\ny  z', '  \n ']) assert.equal(briefWeb(sample), briefText(sample), sample);
  const image = { kind: 'image', mime: 'image/png', data: png.toString('base64') };
  assert.equal(briefClip(image), 'PNG 이미지 · 8 B');
  assert.equal(clipBrief(image), briefClip(image));
  assert.equal(briefClip({ kind: 'image', mime: 'image/jpeg', data: Buffer.alloc(3 * 1024 * 1024).toString('base64') }), 'JPEG 이미지 · 3.0 MB');
  assert.equal(briefFiles([{ name: 'report.pdf', size: 2048 }]), 'report.pdf · 2.0 KB');
  assert.equal(briefFiles([{ name: 'a.zip', size: 1024 }, { name: 'b.zip', size: 1024 }, { name: 'c', size: null }]), 'a.zip 외 2개 · 2.0 KB');
  assert.equal(briefFiles([{ name: 'photos', size: null }]), 'photos · 폴더');
  assert.equal(briefFiles([{ name: `${'긴'.repeat(50)}.txt`, size: 5 }]), `${'긴'.repeat(37)}… · 5 B`);
});

test('copied files are read from each platform clipboard', () => {
  const win = { readBuffer: format => format === 'FileNameW' ? Buffer.from('C:\\Users\\me\\보고서.pdf\0', 'utf16le') : Buffer.alloc(0) };
  assert.deepEqual(readFilePaths(win, 'win32'), ['C:\\Users\\me\\보고서.pdf']);
  assert.deepEqual(readFilePaths({ readBuffer: () => Buffer.from('relative.txt\0', 'utf16le') }, 'win32'), []);
  assert.deepEqual(readFilePaths({ readBuffer: () => { throw new Error('no format'); } }, 'win32'), []);
  // The URLs are built from paths of the machine running the test, so the same check passes on every OS.
  const [one, two] = [path.resolve('/tmp/a b.txt'), path.resolve('/tmp/b.txt')];
  const mac = { read: format => format === 'public.file-url' ? pathToFileURL(one).href : '' };
  assert.deepEqual(readFilePaths(mac, 'darwin'), [one]);
  const linux = { read: format => format === 'text/uri-list' ? `${pathToFileURL(one).href}\r\n# comment\r\nhttps://example.com/x\r\n${pathToFileURL(two).href}\r\n` : '' };
  assert.deepEqual(readFilePaths(linux, 'linux'), [one, two]);
  assert.deepEqual(readFilePaths({ read: () => '' }, 'linux'), []);
});

// A clipboard the test can change, a timer it can fire, and the places the sync reports to.
function syncRig({ settings, running = true } = {}) {
  const board = { text: '', image: null, files: [], formats: () => (board.image ? ['image/png'] : board.text ? ['text/plain'] : []) };
  const clipboard = {
    availableFormats: () => board.formats(), readText: () => board.text,
    readImage: () => board.image ?? { isEmpty: () => true },
    readBuffer: () => (board.files.length ? Buffer.from(`${board.files[0]}\0`, 'utf16le') : Buffer.alloc(0)),
  };
  const files = new Map(settings ? [['/settings.json', JSON.stringify(settings)]] : []);
  const rig = { board, staged: [], sent: [], states: [], running, ticks: null, files };
  rig.sync = createClipboardSync({
    clipboard, platform: 'win32', file: '/settings.json',
    fsApi: {
      readFileSync: file => { if (!files.has(file)) throw new Error('ENOENT'); return files.get(file); },
      writeFileSync: (file, data) => files.set(file, data), mkdirSync: () => {},
      statSync: file => ({ size: file.endsWith('big.zip') ? 3 * 1024 * 1024 : 100, isDirectory: () => false }),
    },
    send: clip => rig.sent.push(clip), stage: item => rig.staged.push(item), onState: state => rig.states.push(state), hostRunning: () => rig.running,
    timers: { set: fn => { rig.ticks = fn; return { unref() {} }; }, clear: () => { rig.ticks = null; } },
  });
  return rig;
}
const lastStaged = rig => rig.staged.at(-1);

test('auto-detect is off until switched on, and sending at once needs auto-detect', () => {
  const rig = syncRig();
  assert.deepEqual(rig.sync.state(), { auto: false, instant: false, active: false, staged: null, sent: 0 });
  rig.sync.refresh();
  assert.equal(rig.ticks, null, 'nothing is read while it is off');
  assert.deepEqual(rig.sync.setSettings({ instant: true }), { auto: false, instant: false, active: false, staged: null, sent: 0 });
  assert.equal(JSON.parse(rig.files.get('/settings.json')).instant, false);
  assert.deepEqual(validSettings({ auto: false, instant: true }), { auto: false, instant: false });
  assert.deepEqual(validSettings({ auto: true, instant: true }), { auto: true, instant: true });
  assert.deepEqual(validSettings('x'), { auto: false, instant: false });
  assert.deepEqual(syncRig({ settings: { auto: true, instant: true } }).sync.state(), { auto: true, instant: true, active: false, staged: null, sent: 0 });
});

test('with auto-detect on a copy is made ready, and with send-at-once it is also sent', () => {
  const rig = syncRig();
  rig.board.text = '이미 복사해 둔 글';
  rig.sync.setSettings({ auto: true });
  assert.ok(rig.ticks);
  assert.deepEqual(lastStaged(rig), { summary: '이미 복사해 둔 글', clip: { kind: 'text', text: '이미 복사해 둔 글' } });
  assert.deepEqual(rig.sent, [], 'what was already copied is ready, never sent only because the switch turned on');
  const long = '새로 복사한 아주 긴 문장입니다';
  rig.board.text = long;
  rig.ticks();
  assert.equal(lastStaged(rig).summary, `${Array.from(long).slice(0, 16).join('')}…`);
  assert.equal(lastStaged(rig).clip.text, long, 'the clip keeps the whole text');
  assert.deepEqual(rig.sent, []);
  const before = rig.staged.length;
  rig.ticks();
  assert.equal(rig.staged.length, before, 'an unchanged clipboard is not staged again');
  rig.sync.setSettings({ instant: true });
  rig.board.text = '바로 보낼 글';
  rig.ticks();
  assert.deepEqual(rig.sent, [{ kind: 'text', text: '바로 보낼 글' }]);
  assert.equal(rig.sync.state().sent, 1);
  rig.board.text = '';
  rig.ticks();
  assert.equal(rig.sent.length, 1, 'an emptied clipboard sends nothing');
  rig.sync.setSettings({ auto: false });
  assert.equal(rig.ticks, null);
  assert.equal(lastStaged(rig), null, 'switching it off clears what was ready');
  assert.deepEqual(rig.sync.state(), { auto: false, instant: false, active: false, staged: null, sent: 1 });
});

test('a copied file or picture shows by name and size, and a file is never sent', () => {
  const rig = syncRig({ settings: { auto: true, instant: true } });
  rig.sync.refresh();
  rig.board.files = ['C:\\data\\big.zip'];
  rig.ticks();
  assert.deepEqual(lastStaged(rig), { summary: 'big.zip · 3.0 MB', clip: null });
  assert.deepEqual(rig.sync.state().staged, { summary: 'big.zip · 3.0 MB', sendable: false });
  assert.deepEqual(rig.sent, []);
  rig.board.files = [];
  rig.board.image = { isEmpty: () => false, toPNG: () => png, toBitmap: () => Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), getSize: () => ({ width: 2, height: 1 }) };
  rig.ticks();
  assert.equal(lastStaged(rig).summary, 'PNG 이미지 · 8 B');
  assert.equal(rig.sent.length, 1);
  assert.equal(rig.sent[0].kind, 'image');
});

test('auto-detect follows the remote plugin, and what the ADE wrote itself is not sent back', () => {
  const rig = syncRig({ settings: { auto: true, instant: true }, running: false });
  rig.sync.refresh();
  assert.equal(rig.ticks, null, 'no plugin, no reading');
  rig.running = true;
  rig.sync.refresh();
  assert.ok(rig.ticks);
  rig.board.text = '폰에서 받은 글';
  rig.sync.wrote();
  rig.ticks();
  assert.deepEqual(rig.sent, [], 'a clip that came from a device is not echoed back');
  assert.equal(lastStaged(rig).summary, '폰에서 받은 글');
  rig.running = false;
  rig.sync.refresh();
  assert.equal(rig.ticks, null);
  assert.deepEqual(rig.sync.state().staged, null);
  rig.sync.close();
});

test('a copied picture is told apart by its encoded bytes, never decoded into pixels on every look', () => {
  let raw = Buffer.alloc(200_000, 1), decoded = 0, staged = [];
  const image = { isEmpty: () => false, toPNG: () => png, toBitmap: () => { decoded++; return Buffer.alloc(8); }, getSize: () => ({ width: 2, height: 1 }) };
  const clipboard = { availableFormats: () => ['image/png'], readText: () => '', readImage: () => image, read: () => '', readBuffer: format => format === 'public.png' ? raw : Buffer.alloc(0) };
  let tick = null;
  const sync = createClipboardSync({
    clipboard, platform: 'darwin', file: '/s.json', fsApi: { readFileSync: () => JSON.stringify({ auto: true }), writeFileSync() {}, mkdirSync() {}, statSync() { throw new Error('none'); } },
    send() {}, stage: item => staged.push(item), hostRunning: () => true, timers: { set: fn => { tick = fn; return {}; }, clear() {} }
  });
  sync.refresh();
  const before = staged.length;
  for (let i = 0; i < 5; i++) tick();
  assert.equal(staged.length, before, 'the same picture is not staged again');
  raw = Buffer.alloc(200_000, 2);
  tick();
  assert.equal(staged.length, before + 1, 'a new picture is');
  assert.equal(decoded, 0, 'no picture was decoded to compare it');
});

// Electron 44's main-process clipboard is the web's: readText, read and has answer with a Promise, and readBuffer, readImage and availableFormats
// are gone. Its Promise once reached the hash ('The "data" argument must be … Received an instance of Promise'), and since refresh runs from the
// plugin manager's change notice, every plugin update and check failed while a device was connected. Now it reads as an empty clipboard.
test('an Electron 44 clipboard (Promises, no readBuffer) never throws out of auto-detect', async () => {
  const clipboard = { readText: async () => '복사한 글', read: async () => [], has: async () => false, writeText: async () => {}, write: async () => {}, clear: async () => {} };
  const staged = [], sent = [];
  let tick = null;
  const sync = createClipboardSync({
    clipboard, platform: 'win32', file: '/settings.json',
    fsApi: { readFileSync: () => JSON.stringify({ auto: true, instant: true }), writeFileSync: () => {}, mkdirSync: () => {}, statSync: () => ({ size: 1, isDirectory: () => false }) },
    send: clip => sent.push(clip), stage: item => staged.push(item), hostRunning: () => true,
    timers: { set: fn => { tick = fn; return { unref() {} }; }, clear: () => { tick = null; } },
  });
  assert.doesNotThrow(() => sync.refresh());
  assert.ok(tick, 'the watch is on');
  assert.doesNotThrow(() => tick());
  assert.equal(sync.state().staged, null);
  assert.deepEqual(sent, []);
  for (const platform of ['win32', 'darwin', 'linux']) assert.deepEqual(readFilePaths(clipboard, platform), []);
  assert.equal(readSystemClipboard(clipboard), null);
  await new Promise(resolve => setImmediate(resolve));
});
