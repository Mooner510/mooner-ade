import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// A chat's words drawn outside the chat (the orchestration screen's stream over the composer, project notes, cards, reports) get the chat they belong
// to from ChatSurface. Without it a picture vanished and a ui fence stayed code; the chat itself builds the same value with the same hook.
test('text inside a ChatSurface shows its pictures and ui fences as the chat does; without one they do not', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-chat-surface-')); t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const outfile = join(directory, 'surface.cjs');
  await build({ stdin: { contents: `
    import { useContext } from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { Markdown } from './Markdown';
    import { ChatSurface, useChatUi } from './ChatSurface';
    import { ChatUiContext } from './UiFrame';
    const text = '\`\`\`ade-media\\n{"type":"image","src":"shots/a.png","alt":"shot"}\\n\`\`\`\\n\\n\`\`\`ui\\n["stats",["Uptime","99.9%"]]\\n\`\`\`';
    const on = { interactiveUi: true, chatFileChipLabel: 'path' }, off = { interactiveUi: false, chatFileChipLabel: 'path' };
    export const bare = renderToStaticMarkup(<Markdown text={text} assistantReply />);
    export const inside = renderToStaticMarkup(<ChatSurface source={{ projectId: 'p1', chatId: 'c1' }} settings={on}><Markdown text={text} assistantReply /></ChatSurface>);
    export const uiOff = renderToStaticMarkup(<ChatSurface source={{ projectId: 'p1', chatId: 'c1' }} settings={off}><Markdown text={text} assistantReply /></ChatSurface>);
    export const unknown = renderToStaticMarkup(<ChatUiContext.Provider value={{ projectId: 'x', chatId: 'y', enabled: true, fileChipLabel: 'path' }}><ChatSurface source={null} settings={on}><Markdown text={text} assistantReply /></ChatSurface></ChatUiContext.Provider>);
    function Show({ source, sendTo }) { const value = useChatUi(source, on, sendTo); return <i>{JSON.stringify(value)}</i>; }
    export const chatValue = renderToStaticMarkup(<Show source={{ projectId: 'p1', chatId: 'c1' }} />);
    export const reportValue = renderToStaticMarkup(<Show source={{ projectId: 'p1', chatId: 'c1' }} sendTo="o1" />);
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile, logLevel: 'silent',
    plugins: [{ name: 'no-file-icons', setup(b) { b.onLoad({ filter: /FileIcon\.tsx$/ }, () => ({ contents: 'export const FileIcon = () => null; export default FileIcon;', loader: 'tsx' })); } }] });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document = { addEventListener() {} };
  t.after(() => { delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document; });
  const { bare, inside, uiOff, unknown, chatValue, reportValue } = require(outfile);
  const picture = /<img src="\/chat-media\?projectId=p1&amp;chatId=c1&amp;path=shots%2Fa\.png"/;
  assert.match(inside, picture, 'the picture is read in the chat that wrote it');
  assert.doesNotMatch(inside, /class="md-code"/, 'the ui fence is drawn, not shown as code');
  assert.doesNotMatch(bare, /<img/, 'without a chat the picture cannot be read');
  assert.match(bare, /class="md-code"/);
  assert.match(uiOff, picture); assert.match(uiOff, /class="md-code"/, 'interactive UI off keeps the fence as code, as in the chat');
  assert.doesNotMatch(unknown, /<img/, 'no chat known: a parent chat is not borrowed');
  // The chat's own value is unchanged: no sendTo unless one is given.
  assert.equal(chatValue.replace(/&quot;/g, '"'), '<i>{"projectId":"p1","chatId":"c1","enabled":true,"fileChipLabel":"path"}</i>');
  assert.equal(reportValue.replace(/&quot;/g, '"'), '<i>{"projectId":"p1","chatId":"c1","enabled":true,"fileChipLabel":"path","sendTo":"o1"}</i>');
});

// Every orchestration screen that draws a chat's words names whose they are; none builds the context by hand but the report's own pictures (orch-media).
test('the orchestration screens draw chat text inside a ChatSurface', async () => {
  const read = file => readFile(new URL(`../apps/web/src/${file}`, import.meta.url), 'utf8');
  const [view, notes, cards, blocks, rich, pane] = await Promise.all(['orchestration/OrchestrationView.tsx', 'orchestration/ProjectPanel.tsx', 'orchestration/Decisions.tsx', 'orchestration/ReportBlocks.tsx', 'orchestration/Rich.tsx', 'ChatPane.tsx'].map(read));
  assert.match(view, /<ChatSurface source=\{home\} settings=\{settings\}><HudStream /);
  assert.match(notes, /<ChatSurface source=\{notesSource\(board, project\.root\)\} settings=\{settings\}><Markdown /);
  assert.match(cards, /<ChatSurface source=\{source\} settings=\{settings\} sendTo=\{orch\.chatId\}><Card /);
  assert.match(blocks, /<ChatSurface source=\{author\} settings=\{settings\} sendTo=\{sendTo\}>/);
  assert.match(rich, /author=\{author\}/); assert.doesNotMatch(rich, /projectId: ''/, 'evidence is read in the chat that wrote its report');
  assert.match(pane, /const uiBlocks = useChatUi\(\{ projectId: ctx\.projectId, chatId: id \}, ctx\.settings\);/);
  for (const source of [view, notes, cards, rich]) assert.doesNotMatch(source, /ChatUiContext\.Provider/);
});
