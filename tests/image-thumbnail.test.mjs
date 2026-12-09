import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// A picture button draws the same with or without an ImageGallery around it: outside one it brings its own (so a click opens the enlarged view
// wherever the app draws a picture), and the click itself is checked in the running app by scripts/verify/t-image-zoom.mjs.
test('a picture thumbnail renders inside and outside an ImageGallery, and a custom click handler is left alone', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-thumb-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'thumb.cjs');
  await build({ stdin: { contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ImageGallery, ImageThumbnail } from './ImageGallery';
    const photo = { src: '/a.png', alt: 'shot' };
    const thumb = props => <ImageThumbnail photo={photo} aria-label="shot 크게 보기" {...props}><img src="/a.png" alt="shot" /></ImageThumbnail>;
    export const alone = renderToStaticMarkup(thumb({}));
    export const inside = renderToStaticMarkup(<ImageGallery>{thumb({})}{thumb({})}</ImageGallery>);
    export const custom = renderToStaticMarkup(thumb({ onClick() {} }));
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile, logLevel: 'silent',
    plugins: [{ name: 'no-file-icons', setup(b) { b.onLoad({ filter: /FileIcon\.tsx$/ }, () => ({ contents: 'export const FileIcon = () => null; export default FileIcon;', loader: 'tsx' })); } }] });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document = { addEventListener() {} };
  t.after(() => { delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document; });
  const { alone, inside, custom } = require(outfile);
  const buttons = html => html.match(/<button[^>]*aria-label="shot 크게 보기"/g)?.length ?? 0;
  assert.equal(buttons(alone), 1);
  assert.equal(buttons(inside), 2);
  assert.equal(buttons(custom), 1);
  for (const html of [alone, inside, custom]) assert.doesNotMatch(html, /image-modal/);
});
