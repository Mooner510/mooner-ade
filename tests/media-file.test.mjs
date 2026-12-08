import test from 'node:test';
import assert from 'node:assert/strict';
import { isSvgFile, mediaKind, projectMediaUrl } from '../apps/web/src/media-file.ts';

test('picture and video files open in the viewer, everything else in the text editor', () => {
  for (const name of ['a.png', 'dir/B.JPG', 'x.jpeg', 'x.gif', 'logo.svg', 'x.webp', 'x.avif', 'x.bmp', 'favicon.ico']) assert.equal(mediaKind(name), 'image', name);
  for (const name of ['clip.mp4', 'a/b.WEBM']) assert.equal(mediaKind(name), 'video', name);
  for (const name of ['a.ts', 'png', '.png', 'dir.png/readme', 'a.png.txt', 'Makefile']) assert.equal(mediaKind(name), null, name);
});

test('the viewer URL carries the project and path, and a version only after a change', () => {
  assert.equal(projectMediaUrl('p1', 'a b/미리.png'), '/project-media?projectId=p1&path=a+b%2F%EB%AF%B8%EB%A6%AC.png');
  assert.match(projectMediaUrl('p1', 'a.png', 3), /&v=3$/);
});

test('SVG is a previewable image with editable source', () => {
  for (const path of ['logo.svg', 'assets/logo.SVG']) {
    assert.equal(mediaKind(path), 'image');
    assert.equal(isSvgFile(path), true);
  }
  for (const path of ['logo.png', 'logo.svgz', 'logo.svg.png', '.svg']) assert.equal(isSvgFile(path), false);
});
