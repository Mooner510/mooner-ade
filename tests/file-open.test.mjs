// The menu a clicked file chip opens (apps/web/src/file-open.ts), shared by a project's chat (Workspace.tsx: always asks) and the orchestration
// screen (orchestration/chips.ts): a click asks on both.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function load(t, { remote = false } = {}) {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-file-open-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const outfile = join(directory, 'file-open.cjs');
  const stubs = {
    transport: `export const isRemote = ${remote};`,
    toast: 'export const copied = []; export function copyText(text) { copied.push(text); }',
    api: 'export const api = () => Promise.reject(new Error("no server"));'
  };
  await build({ stdin: { contents: `export * from './file-open'; export { copied } from './toast';`, resolveDir: 'apps/web/src', loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
    plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: /^\.\/(transport|toast|api)$/ }, args => ({ path: args.path.slice(2), namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    } }] });
  const store = new Map();
  globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  t.after(() => { delete globalThis.localStorage; });
  return require(outfile);
}

const editors = Promise.resolve({ ides: [{ id: 'vscode', label: 'VS Code', kind: 'vscode' }], fileManager: '탐색기' });
const resolved = { path: 'C:/p/src/a.ts', editor: { file: 'src/a.ts' }, open: { browser: false, program: true } };
function rig(answer) {
  const asked = [], opened = [], ade = [];
  return { asked, opened, ade, pick: async (title, items) => { asked.push({ title, ids: items.map(item => item.id) }); return answer; }, openWith: async ide => { opened.push(ide); }, inAde: () => { ade.push('ade'); } };
}

test('a chat chip always asks where; ADE comes first and opens there', async t => {
  const { openFileTarget } = await load(t);
  const r = rig('ade');
  await openFileTarget({ target: { path: 'src/a.ts' }, resolved, pick: r.pick, editors, inAde: r.inAde, openWith: r.openWith });
  assert.equal(r.asked.length, 1);
  assert.match(r.asked[0].title, /^파일을 열까요\?\nC:\/p\/src\/a\.ts$/);
  assert.deepEqual(r.asked[0].ids, ['ade', 'ide:vscode', 'default', 'files', 'copy', 'cancel']);
  assert.deepEqual(r.ade, ['ade']);
});

test('a click asks on every screen: the board too, and an HTML page offers the browser (no way to skip the menu)', async t => {
  const { openFileTarget } = await load(t);
  const r = rig('browser');
  const page = { path: 'C:/Users/a/Documents/ade-reports/initial-context.html', editor: { folder: 'C:/Users/a/Documents/ade-reports', file: 'initial-context.html' }, open: { browser: true, program: true } };
  // Whatever a caller passes (an old `direct` included), the click asks first and never opens the file in ADE by itself.
  await openFileTarget({ target: { path: page.path }, resolved: page, pick: r.pick, editors, inAde: r.inAde, openWith: r.openWith, direct: true });
  assert.equal(r.asked.length, 1); assert.deepEqual(r.ade, []);
  assert.deepEqual(r.asked[0].ids, ['ade', 'ide:vscode', 'browser', 'default', 'files', 'copy', 'cancel']);
  assert.deepEqual(r.opened, ['browser']);
  await openFileTarget({ target: { path: 'src', folder: true }, resolved, pick: r.pick, editors, inAde: r.inAde, openWith: r.openWith });
  assert.match(r.asked[1].title, /^폴더를 열까요\?/);
  // Without a way into ADE the menu has no ADE line.
  await openFileTarget({ target: { path: 'src/a.ts' }, resolved, pick: r.pick, editors, openWith: r.openWith });
  assert.equal(r.asked[2].ids[0], 'ide:vscode');
});

test('an editor picked is remembered and opened; a missing file offers its path', async t => {
  const { openFileTarget, copied } = await load(t);
  const r = rig('ide:vscode');
  await openFileTarget({ target: { path: 'src/a.ts' }, resolved, pick: r.pick, editors, inAde: r.inAde, openWith: r.openWith });
  assert.deepEqual(r.opened, ['vscode']);
  assert.equal(globalThis.localStorage.getItem('ade-last-ide'), 'vscode');
  const c = rig('copy');
  await openFileTarget({ target: { path: 'gone.ts' }, resolved: { path: 'C:/p/gone.ts', missing: true }, pick: c.pick, editors, inAde: c.inAde, openWith: c.openWith, direct: true });
  assert.deepEqual(c.asked[0].ids, ['copy', 'cancel']); assert.match(c.asked[0].title, /^알 수 없는 파일이에요/);
  assert.deepEqual(copied, ['C:/p/gone.ts']); assert.deepEqual(c.ade, [], 'a missing file never opens');
});

test('a remote device gets ADE and the path only', async t => {
  const { openFileTarget } = await load(t, { remote: true });
  const r = rig('cancel');
  await openFileTarget({ target: { path: 'src/a.ts' }, resolved, pick: r.pick, inAde: r.inAde, openWith: r.openWith, direct: true });
  assert.deepEqual(r.asked[0].ids, ['ade', 'copy', 'cancel']); assert.deepEqual(r.ade, []);
});
