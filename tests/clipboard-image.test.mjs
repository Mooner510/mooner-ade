// 채팅의 "클립보드 이미지" 첨부와, 형식이 비어 온 사진 파일의 보정.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chatImageFile, clipImageFromApp, clipImageFromBrowser } from '../apps/web/src/clipboard-image.ts';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);

test('the app answer with a picture becomes a file of the same bytes', async () => {
  const found = clipImageFromApp({ clip: { kind: 'image', mime: 'image/png', data: png.toString('base64') } });
  assert.ok('file' in found);
  assert.equal(found.file.type, 'image/png');
  assert.match(found.file.name, /^clipboard-\d+\.png$/);
  assert.deepEqual(Buffer.from(await found.file.arrayBuffer()), png);
  const photo = clipImageFromApp({ clip: { kind: 'image', mime: 'image/jpeg', data: jpeg.toString('base64') } });
  assert.ok('file' in photo && photo.file.type === 'image/jpeg' && photo.file.name.endsWith('.jpg'));
});

test('an empty, text or unreadable clipboard says what to do instead of attaching', () => {
  for (const answer of [{ clip: null }, { clip: { kind: 'text', text: 'abc' } }, { clip: { kind: 'image', mime: 'image/png', data: jpeg.toString('base64') } }, {}])
    assert.match(clipImageFromApp(answer).message, /이미지가 없습니다/);
  assert.match(clipImageFromApp({ error: 'too-big' }).message, /너무 큽니다/);
  assert.match(clipImageFromApp({ error: 'gesture' }).message, /다시 한 번/);
  assert.match(clipImageFromApp({ error: 'read' }).message, /읽지 못했습니다/);
});

test('a browser clipboard picture is taken from the first item that has a chat image type', async () => {
  const items = [{ types: ['text/plain'], getType: async () => new Blob(['x']) }, { types: ['text/html', 'image/png'], getType: async type => new Blob([png], { type }) }];
  const found = await clipImageFromBrowser(async () => items);
  assert.ok('file' in found && found.file.type === 'image/png');
  assert.match((await clipImageFromBrowser(async () => [items[0]])).message, /이미지가 없습니다/);
  assert.match((await clipImageFromBrowser(async () => { throw new Error('denied'); })).message, /읽기 권한/);
  assert.match((await clipImageFromBrowser(undefined)).message, /읽을 수 없습니다/);
});

test('a picked photo without a type is named by its extension, a real other file stays a file', () => {
  const same = new File(['x'], 'a.png', { type: 'image/png' });
  assert.equal(chatImageFile(same), same);
  assert.equal(chatImageFile(new File(['x'], 'IMG_1.JPG', { type: '' }))?.type, 'image/jpeg');
  assert.equal(chatImageFile(new File(['x'], 'shot.webp', { type: 'application/octet-stream' }))?.type, 'image/webp');
  assert.equal(chatImageFile(new File(['x'], 'photo', { type: 'image/jpg' }))?.type, 'image/jpeg');
  assert.equal(chatImageFile(new File(['x'], 'notes.txt', { type: '' })), null);
  assert.equal(chatImageFile(new File(['x'], 'a.heic', { type: 'image/heic' })), null);
});

test('a picture the keyboard inserted becomes a file only for a chat image type and clean base64', async () => {
  const { keyboardImageFile } = await import('../apps/web/src/clipboard-image.ts');
  const file = keyboardImageFile({ mime: 'image/jpeg', data: jpeg.toString('base64') });
  assert.ok(file && file.type === 'image/jpeg' && file.name.endsWith('.jpg'));
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), jpeg);
  assert.equal(keyboardImageFile({ mime: 'image/heic', data: 'AAAA' }), null);
  assert.equal(keyboardImageFile({ mime: 'image/png', data: 'not base64!' }), null);
  assert.equal(keyboardImageFile({ mime: 'image/png', data: '' }), null);
  assert.equal(keyboardImageFile({ mime: 'image/png' }), null);
});
