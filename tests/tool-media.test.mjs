import test from 'node:test';
import assert from 'node:assert/strict';
import { toolMedia, toolMediaKind } from '../apps/web/src/tool-media.ts';

// Fake files: the real signature bytes, padded past the 64-character minimum the parser asks for.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(80, 1)]).toString('base64');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(80, 2)]).toString('base64');

test('media tools are recognised by name', () => {
  assert.equal(toolMediaKind('imageGeneration'), 'image');
  assert.equal(toolMediaKind('image_gen'), 'image');
  assert.equal(toolMediaKind('video_gen'), 'video');
  assert.equal(toolMediaKind('image_to_video'), 'video');
  assert.equal(toolMediaKind('Bash'), null);
  assert.equal(toolMediaKind('Read'), null);
});

test('bare base64 PNG from Codex becomes an inline image, payload only', () => {
  const found = toolMedia('imageGeneration', `${PNG.slice(0, 40)}\n${PNG.slice(40)}\n`);
  assert.equal(found.payload, true);
  assert.deepEqual(found.media, [{ kind: 'inline', type: 'image', src: `data:image/png;base64,${PNG}` }]);
});

test('base64 MP4 from Grok becomes an inline video', () => {
  const found = toolMedia('video_gen', MP4);
  assert.deepEqual(found.media, [{ kind: 'inline', type: 'video', src: `data:video/mp4;base64,${MP4}` }]);
});

test('data URL is kept as is', () => {
  const found = toolMedia('image_gen', `data:image/png;base64,${PNG}`);
  assert.equal(found.media[0].src, `data:image/png;base64,${PNG}`);
});

test('an HTTPS video link in JSON output is a file, text still shown', () => {
  const found = toolMedia('video_gen', '{"url":"https://cdn.example.com/out/clip.mp4?sig=abc","duration":4}');
  assert.equal(found.payload, false);
  assert.equal(found.media.length, 1);
  assert.equal(found.media[0].kind, 'file');
  assert.equal(found.media[0].spec.type, 'video');
  assert.equal(found.media[0].spec.src, 'https://cdn.example.com/out/clip.mp4?sig=abc');
});

test('a single local picture path is a file and the whole output is the payload', () => {
  const found = toolMedia('imageGeneration', 'images/cat.png\n');
  assert.equal(found.payload, true);
  assert.equal(found.media[0].spec.src, 'images/cat.png');
  assert.equal(found.media[0].spec.type, 'image');
});

test('a picture in the chat media folder is a file even when its path has spaces', () => {
  const src = '/Users/a/Library/Application Support/mooner-ade/chat/c1/media/ig_1.png';
  const found = toolMedia('imageGeneration', src);
  assert.equal(found.payload, true);
  assert.equal(found.media[0].spec.src, src);
});

test('a sentence that ends in a picture path is not taken for a path', () => {
  assert.equal(toolMedia('image_edit', 'Edited image saved to /Users/a/x.png'), null);
  assert.equal(toolMedia('image_gen', 'C:\\Users\\a b\\out.png').media[0].spec.src, 'C:\\Users\\a b\\out.png');
  assert.equal(toolMedia('image_gen', './out dir/cat.png').media[0].spec.src, './out dir/cat.png');
});

test('a link that is not a media file is not picked up', () => {
  assert.equal(toolMedia('image_gen', 'https://example.com/archive.png.zip'), null);
});

test('non-media tools and empty or plain outputs give nothing', () => {
  assert.equal(toolMedia('Bash', PNG), null);
  assert.equal(toolMedia('image_gen', ''), null);
  assert.equal(toolMedia('image_gen', 'error: quota exceeded'), null);
});
