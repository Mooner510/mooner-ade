import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// A user message, a tool's prose or a plan shares the Markdown renderer with the assistant reply. Only the reply opts in to `ui`/`ade-ui`
// fences, `ade-media` fences and Markdown images: a reply copied into a user message shows its fences as code, not as a live form or frame.
test('ui, ade-ui and media fences render only in an assistant reply; elsewhere they stay code blocks', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-md-reply-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'md.cjs');
  await build({ stdin: { contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import { Markdown, LiveMarkdown } from './Markdown';
    import { ChatUiContext } from './UiFrame';
    const chat = { projectId: 'p', chatId: 'c', enabled: true, fileChipLabel: 'path' };
    const render = node => renderToStaticMarkup(<ChatUiContext.Provider value={chat}>{node}</ChatUiContext.Provider>);
    const fences = [
      '\`\`\`ui\\n["stats",["Uptime","99.9%"]]\\n\`\`\`',
      '\`\`\`ade-ui\\n<div class="card">hello-frame</div>\\n\`\`\`',
      '\`\`\`ade-media\\n{"type":"image","src":"https://example.com/a.png","alt":"shot"}\\n\`\`\`',
      '![shot](https://example.com/b.png)',
      '| ![head](https://example.com/head.png) | Notes |\\n| --- | --- |\\n| Before ![cell](https://example.com/cell.png "title") after | ![unsafe](javascript:invalid) |',
      '\`\`\`ade-compare\\n{"title":"홈","before":"https://example.com/old.png","after":"https://example.com/new.png"}\\n\`\`\`',
    ];
    export const reply = fences.map(text => render(<Markdown text={text} assistantReply />));
    export const other = fences.map(text => render(<Markdown text={text} />));
    export const liveReply = render(<LiveMarkdown text={fences[0]} live={false} assistantReply />);
    export const liveOther = render(<LiveMarkdown text={fences[0]} live={false} />);
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile,
    // FileIcon lists its icons with Vite's import.meta.glob, which esbuild does not know; file chips are not under test here.
    plugins: [{ name: 'no-file-icons', setup(b) { b.onLoad({ filter: /FileIcon\.tsx$/ }, () => ({ contents: 'export const FileIcon = () => null; export default FileIcon;', loader: 'tsx' })); } }] });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document = { addEventListener() {} };
  t.after(() => { delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document; });
  const { reply, other, liveReply, liveOther } = require(outfile);
  const codeBlock = /class="md-code"/;
  // Outside a reply each fence is the plain code block of its source, and an image is its alt text.
  for (const html of other.slice(0, 3)) assert.match(html, codeBlock);
  assert.match(other[0], /99\.9%/); assert.match(other[1], /hello-frame/); assert.match(other[2], /example\.com\/a\.png/);
  assert.doesNotMatch(other[3], /<img|<video/); assert.match(other[3], /shot/);
  assert.match(liveOther, codeBlock);
  // In a reply the same text is drawn: the stats card, the sandboxed frame, the media.
  assert.doesNotMatch(reply[0], codeBlock); assert.match(reply[0], /99\.9%/);
  assert.doesNotMatch(reply[1], codeBlock); assert.match(reply[1], /<iframe[^>]*sandbox="allow-scripts"/);
  assert.doesNotMatch(reply[2], codeBlock);
  assert.notEqual(reply[3], other[3]);
  // A pair is two pictures under chips and a mode switch; outside a reply it is the code of its fence.
  assert.match(other[5], codeBlock); assert.doesNotMatch(other[5], /<img/);
  assert.doesNotMatch(reply[5], codeBlock); assert.match(reply[5], /class="ba"/); assert.match(reply[5], /aria-pressed="true"[^>]*>나란히/);
  assert.match(reply[5], /old\.png/); assert.match(reply[5], /new\.png/); assert.match(reply[5], />이전<\/figcaption>/); assert.match(reply[5], />이후<\/figcaption>/);
  assert.match(reply[4], /<th[^>]*><figure[^>]*>.*?<img[^>]*src="https:\/\/example.com\/head.png"/);
  assert.match(reply[4], /Before .*?<img[^>]*src="https:\/\/example.com\/cell.png".*? after/);
  assert.match(reply[4], /<td[^>]*>unsafe<\/td>/);
  assert.doesNotMatch(other[4], /<img|<video/);
  assert.doesNotMatch(liveReply, codeBlock);
});
