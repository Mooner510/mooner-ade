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

// A clipboard shaped like Electron 44's main process one (probed on macOS): readText and read answer with a Promise, read gives ClipboardItems
// whose types are MIME types, each read as a Blob. `board` is changed by the test: text, image (PNG bytes), uris (a text/uri-list), fileNameW (Windows).
function webClipboard(board = {}) {
  const clipboard = {
    board, wrote: null,
    readText: async () => board.text ?? '',
    read: async () => {
      const data = new Map();
      if (board.text) data.set('text/plain', Buffer.from(board.text));
      if (board.image) data.set('image/png', board.image);
      if (board.jpeg) data.set('image/jpeg', board.jpeg);
      if (board.uris) data.set('text/uri-list', Buffer.from(board.uris));
      if (board.fileNameW) data.set('electron application/osclipboard;format="FileNameW"', Buffer.from(`${board.fileNameW}\0`, 'utf16le'));
      if (!data.size) return [];
      return [{ types: [...data.keys()], getType: async type => { if (!data.has(type)) throw new Error('no such type'); return new Blob([data.get(type)], { type }); } }];
    },
    writeText: async text => { clipboard.wrote = { text }; },
    write: async items => { clipboard.wrote = { items }; },
  };
  return clipboard;
}
class FakeItem { constructor(parts) { this.parts = parts; } }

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
  const plugin = { id: 'phone-link', host: ['devices', 'clipboard'], badge: { text: '폰 2대 접속 중' }, view: { lists: [{ id: 'phones', items: [
    { id: 'phone-1', label: 'Pixel', tag: { text: '접속 중' } },
    { id: 'phone-2', label: '태블릿', tag: { text: '제어' } },
  ] }] } };
  assert.deepEqual(clipTargets(plugin), [{ id: 'phone-1', name: 'Pixel' }]);
  assert.deepEqual(clipTargets({ id: 'phone-link', host: ['devices', 'clipboard'], badge: { text: '폰 1대 접속 중' } }), [{ id: '', name: '연결된 기기' }]);
  assert.deepEqual(clipTargets({ id: 'other', badge: { text: '접속 중' } }), []);
});

test('reading prefers an image and writing puts that clip back', async () => {
  assert.deepEqual(await readSystemClipboard(webClipboard({ image: png, text: '옆에 있는 글' })), { kind: 'image', mime: 'image/png', data: png.toString('base64') });
  assert.deepEqual(await readSystemClipboard(webClipboard({ jpeg })), { kind: 'image', mime: 'image/jpeg', data: jpeg.toString('base64') });
  assert.deepEqual(await readSystemClipboard(webClipboard({ text: '글' })), { kind: 'text', text: '글' });
  assert.deepEqual(await readSystemClipboard(webClipboard({ text: '한글 😀 text\nline 2' })), { kind: 'text', text: '한글 😀 text\nline 2' });
  assert.equal(await readSystemClipboard(webClipboard({})), null);
  assert.equal(await readSystemClipboard(webClipboard({ text: '' })), null);
  assert.deepEqual(await readSystemClipboard(webClipboard({ image: Buffer.concat([png, Buffer.alloc(CLIP_IMAGE_MAX)]), text: '글' })), { error: 'too-big' });
  assert.deepEqual(await readSystemClipboard(webClipboard({ text: 'a'.repeat(CLIP_TEXT_MAX + 1) })), { error: 'too-big' });
  assert.deepEqual(await readSystemClipboard({ readText: async () => { throw new Error('denied'); }, read: async () => { throw new Error('denied'); } }), { error: 'read' });
  // a clipboard that is the old synchronous shape still reads as text
  assert.deepEqual(await readSystemClipboard({ readText: () => '옛 글' }), { kind: 'text', text: '옛 글' });

  const nativeImage = { createFromBuffer: buffer => ({ isEmpty: () => buffer.length < 4, toPNG: () => png }) };
  const target = webClipboard();
  assert.equal(await writeSystemClipboard(target, nativeImage, { kind: 'text', text: '그대로' }, FakeItem), true);
  assert.deepEqual(target.wrote, { text: '그대로' });
  assert.equal(await writeSystemClipboard(target, nativeImage, { kind: 'image', mime: 'image/png', data: png.toString('base64') }, FakeItem), true);
  const blob = target.wrote.items[0].parts['image/png'];
  assert.equal(blob.type, 'image/png');
  assert.ok(Buffer.from(await blob.arrayBuffer()).equals(png));
  assert.equal(await writeSystemClipboard(target, nativeImage, { kind: 'image', mime: 'image/jpeg', data: jpeg.toString('base64') }, FakeItem), true, 'a jpeg goes on the clipboard as png');
  assert.equal(await writeSystemClipboard(target, nativeImage, { kind: 'text', text: '' }, FakeItem), false);
  assert.equal(await writeSystemClipboard({ writeText: async () => { throw new Error('denied'); } }, nativeImage, { kind: 'text', text: 'x' }, FakeItem), false);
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

test('copied files are read from each platform clipboard', async () => {
  assert.deepEqual(await readFilePaths(webClipboard({ fileNameW: 'C:\\Users\\me\\보고서.pdf' }), 'win32'), ['C:\\Users\\me\\보고서.pdf']);
  assert.deepEqual(await readFilePaths(webClipboard({ fileNameW: 'relative.txt' }), 'win32'), []);
  assert.deepEqual(await readFilePaths({ read: async () => { throw new Error('no format'); } }, 'win32'), []);
  // The URLs are built from paths of the machine running the test, so the same check passes on every OS. macOS and Linux both give a text/uri-list.
  const [one, two] = [path.resolve('/tmp/a b.txt'), path.resolve('/tmp/b.txt')];
  assert.deepEqual(await readFilePaths(webClipboard({ uris: pathToFileURL(one).href }), 'darwin'), [one]);
  const list = `${pathToFileURL(one).href}\r\n# comment\r\nhttps://example.com/x\r\n${pathToFileURL(two).href}\r\n`;
  assert.deepEqual(await readFilePaths(webClipboard({ uris: list }), 'linux'), [one, two]);
  assert.deepEqual(await readFilePaths(webClipboard({}), 'linux'), []);
});

// A clipboard the test can change, a timer it can fire, and the places the sync reports to. Reads are async, so a test awaits `rig.settle()`
// (or the tick it fired) before it looks at what was staged.
function syncRig({ settings, running = true, platform = 'win32' } = {}) {
  const board = {};
  const clipboard = webClipboard(board);
  const files = new Map(settings ? [['/settings.json', JSON.stringify(settings)]] : []);
  const rig = { board, clipboard, staged: [], sent: [], states: [], running, ticks: null, files, settle: () => rig.sync.idle() };
  rig.sync = createClipboardSync({
    clipboard, platform, file: '/settings.json',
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

test('with auto-detect on a copy is made ready, and with send-at-once it is also sent', async () => {
  const rig = syncRig();
  rig.board.text = '이미 복사해 둔 글';
  rig.sync.setSettings({ auto: true });
  assert.ok(rig.ticks);
  await rig.settle();
  assert.deepEqual(lastStaged(rig), { summary: '이미 복사해 둔 글', clip: { kind: 'text', text: '이미 복사해 둔 글' } });
  assert.deepEqual(rig.sent, [], 'what was already copied is ready, never sent only because the switch turned on');
  const long = '새로 복사한 아주 긴 문장입니다';
  rig.board.text = long;
  await rig.ticks();
  assert.equal(lastStaged(rig).summary, `${Array.from(long).slice(0, 16).join('')}…`);
  assert.equal(lastStaged(rig).clip.text, long, 'the clip keeps the whole text');
  assert.deepEqual(rig.sent, []);
  const before = rig.staged.length;
  await rig.ticks();
  assert.equal(rig.staged.length, before, 'an unchanged clipboard is not staged again');
  rig.sync.setSettings({ instant: true });
  rig.board.text = '바로 보낼 글';
  await rig.ticks();
  assert.deepEqual(rig.sent, [{ kind: 'text', text: '바로 보낼 글' }]);
  assert.equal(rig.sync.state().sent, 1);
  rig.board.text = '';
  await rig.ticks();
  assert.equal(rig.sent.length, 1, 'an emptied clipboard sends nothing');
  rig.sync.setSettings({ auto: false });
  assert.equal(rig.ticks, null);
  assert.equal(lastStaged(rig), null, 'switching it off clears what was ready');
  assert.deepEqual(rig.sync.state(), { auto: false, instant: false, active: false, staged: null, sent: 1 });
});

test('a copied file or picture shows by name and size, and a file is never sent', async () => {
  const rig = syncRig({ settings: { auto: true, instant: true } });
  rig.sync.refresh();
  await rig.settle();
  rig.board.fileNameW = 'C:\\data\\big.zip';
  await rig.ticks();
  assert.deepEqual(lastStaged(rig), { summary: 'big.zip · 3.0 MB', clip: null });
  assert.deepEqual(rig.sync.state().staged, { summary: 'big.zip · 3.0 MB', sendable: false });
  assert.deepEqual(rig.sent, []);
  rig.board.fileNameW = '';
  rig.board.image = png;
  await rig.ticks();
  assert.equal(lastStaged(rig).summary, 'PNG 이미지 · 8 B');
  assert.equal(rig.sent.length, 1);
  assert.equal(rig.sent[0].kind, 'image');
});

test('auto-detect follows the remote plugin, and what the ADE wrote itself is not sent back', async () => {
  const rig = syncRig({ settings: { auto: true, instant: true }, running: false });
  rig.sync.refresh();
  assert.equal(rig.ticks, null, 'no plugin, no reading');
  rig.running = true;
  rig.sync.refresh();
  assert.ok(rig.ticks);
  await rig.settle();
  rig.board.text = '폰에서 받은 글';
  await rig.sync.wrote();
  await rig.ticks();
  assert.deepEqual(rig.sent, [], 'a clip that came from a device is not echoed back');
  assert.equal(lastStaged(rig).summary, '폰에서 받은 글');
  rig.running = false;
  rig.sync.refresh();
  assert.equal(rig.ticks, null);
  assert.deepEqual(rig.sync.state().staged, null);
  rig.sync.close();
});

test('a copied picture is told apart by its encoded bytes', async () => {
  const rig = syncRig({ settings: { auto: true }, platform: 'darwin' });
  rig.board.image = Buffer.concat([png, Buffer.alloc(200_000, 1)]);
  rig.sync.refresh();
  await rig.settle();
  const before = rig.staged.length;
  for (let i = 0; i < 5; i++) await rig.ticks();
  assert.equal(rig.staged.length, before, 'the same picture is not staged again');
  rig.board.image = Buffer.concat([png, Buffer.alloc(200_000, 2)]);
  await rig.ticks();
  assert.equal(rig.staged.length, before + 1, 'a new picture is');
});

test('on macOS a copied file shows by name (it also carries its name as text, which is not what is shown)', async () => {
  const file = path.resolve('/tmp/보고서.pdf');
  const rig = syncRig({ settings: { auto: true }, platform: 'darwin' });
  rig.board.uris = pathToFileURL(file).href;
  rig.board.text = '보고서.pdf';
  rig.sync.refresh();
  await rig.settle();
  assert.deepEqual(lastStaged(rig), { summary: '보고서.pdf · 100 B', clip: null });
});

// Electron 44's main-process clipboard is the web's: readText, read and has answer with a Promise, and readBuffer, readImage and availableFormats
// are gone. Reading it as if it were synchronous made every clipboard look empty ("클립보드가 비어 있습니다" with text copied, and nothing
// ever staged), and a Promise that reached the hash once failed every plugin update while a device was connected.
test('an Electron 44 clipboard with text on it reads as that text, and one that fails never throws out of auto-detect', async () => {
  const board = webClipboard({ text: '복사한 글' });
  assert.deepEqual(await readSystemClipboard(board), { kind: 'text', text: '복사한 글' });
  const staged = [], sent = [];
  let tick = null;
  const sync = createClipboardSync({
    clipboard: board, platform: 'win32', file: '/settings.json',
    fsApi: { readFileSync: () => JSON.stringify({ auto: true, instant: true }), writeFileSync: () => {}, mkdirSync: () => {}, statSync: () => ({ size: 1, isDirectory: () => false }) },
    send: clip => sent.push(clip), stage: item => staged.push(item), hostRunning: () => true,
    timers: { set: fn => { tick = fn; return { unref() {} }; }, clear: () => { tick = null; } },
  });
  sync.refresh();
  await sync.idle();
  assert.deepEqual(sync.state().staged, { summary: '복사한 글', sendable: true });
  assert.deepEqual(sent, []);
  board.board.text = '다음에 복사한 글';
  await tick();
  assert.deepEqual(sent, [{ kind: 'text', text: '다음에 복사한 글' }]);
  const broken = { readText: async () => { throw new Error('denied'); }, read: async () => { throw new Error('denied'); } };
  for (const platform of ['win32', 'darwin', 'linux']) assert.deepEqual(await readFilePaths(broken, platform), []);
  const dead = createClipboardSync({
    clipboard: broken, platform: 'darwin', file: '/s.json', fsApi: { readFileSync: () => JSON.stringify({ auto: true }), writeFileSync() {}, mkdirSync() {}, statSync() { throw new Error('none'); } },
    send() {}, stage() {}, hostRunning: () => true, timers: { set: fn => { tick = fn; return {}; }, clear() {} },
  });
  assert.doesNotThrow(() => dead.refresh());
  await dead.idle();
  await tick();
  assert.equal(dead.state().staged, null);
});
