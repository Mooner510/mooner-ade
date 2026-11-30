// The three copies of the clipboard check (desktop, the page, the remote plugin) accept the same clips and refuse the same ones.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CLIP_IMAGE_MAX, CLIP_TEXT_MAX, readSystemClipboard, validClip, writeSystemClipboard } from '../apps/desktop/src/clipboard-share.js';
import { clipSummary, clipTargets, validClip as validWeb } from '../apps/web/src/clipboard-share.ts';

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
