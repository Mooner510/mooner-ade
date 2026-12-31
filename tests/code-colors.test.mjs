import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The chat's colours on a remote device (web/src/code-colors.ts), built the way the app builds them: Monaco's tokenizer without its editor.
const web = fileURLToPath(new URL('../apps/web/', import.meta.url));
test('code is coloured without the editor', async t => {
  const { build } = await import(pathToFileURL(createRequire(path.join(web, 'package.json')).resolve('vite')).href);
  const folder = await mkdtemp(path.join(tmpdir(), 'ade-colors-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const built = await build({ root: web, logLevel: 'error', build: { write: false, minify: false, copyPublicDir: false, lib: { entry: path.join(web, 'src/code-colors.ts'), formats: ['es'], fileName: 'colors' }, rollupOptions: { output: { inlineDynamicImports: true } } } });
  const code = [built].flat()[0].output.find(item => item.type === 'chunk').code;
  assert.ok(code.length < 2_000_000 && !code.includes('StandaloneDiffEditor'), `the editor must not come along (${code.length} characters)`);
  const file = path.join(folder, 'colors.mjs');
  await writeFile(file, code);
  const { colorizeCode } = await import(pathToFileURL(file).href);
  const plain = html => html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const colour = (html, text) => new RegExp(`style="([^"]*)">${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(html)?.[1];

  const ts = "import a from 'b'; // <hi> & bye\n\nconst x = 42;\r\nlet y = `z`;", html = await colorizeCode(ts, 'src/a.ts');
  assert.equal(plain(html), ts.replace('\r\n', '\n'), 'the text stays as it was, escaped');
  assert.equal(colour(html, 'import'), '--light:#0000ff;--dark:#569cd6');
  assert.match(colour(html, '// '), /--light:#008000/);
  assert.match(colour(await colorizeCode('{"a": "b"}', 'json'), '"a"'), /--light:#a31515;--dark:#9cdcfe/);
  assert.match(colour(await colorizeCode('for f in *; do echo; done', 'bash'), 'for'), /--light/);
  assert.match(colour(await colorizeCode('<p>x</p>\n<script>\nconst a = 1;\n</script>', 'html'), 'const'), /--light:#0000ff/, 'a language inside another one');
  assert.equal(await colorizeCode('x', 'no-such-language'), null);
});
