import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('plugin panel renders documents as text and provides masked secret inputs', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-plugin-tab-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'panel.cjs');
  await build({ stdin: { contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import { PluginPanel } from './PluginSettings';
    globalThis.window = { adeDesktop: { plugins: { action() {} } } };
    export const html = renderToStaticMarkup(<PluginPanel plugin={{ id:'example', folder:'example', name:'Example', state:'running', header:true, view:{ status:null, info:[], fields:[{key:'key',label:'API key',type:'password',value:'',placeholder:'',hint:''}], actions:[], document:{title:'Evidence',text:'<script>alert(1)</script>'} } }} wide={false} toggleWide={() => {}} onClose={() => {}} />);
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800;
  globalThis.document = { addEventListener() {} };
  const { html } = require(outfile);
  assert.match(html, /type="password"/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  delete globalThis.window; delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document;
});

test('a plugin starting again keeps its setup steps and does not make the restart the step to do', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-plugin-guide-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'guide.cjs');
  await build({ stdin: { contents: `export { guideSteps } from './PluginSettings';`, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) },
    bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['monaco-editor', 'monaco-editor/*'], outfile });
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800; globalThis.document = { addEventListener() {} };
  t.after(() => { delete globalThis.innerWidth; delete globalThis.innerHeight; delete globalThis.document; });
  const { guideSteps } = require(outfile);
  const stale = { status: null, info: [], fields: [], actions: [], setup: [{ id: 'server', status: 'done', fields: [], info: [], actions: [] }, { id: 'connect', status: 'todo', fields: [], info: [], actions: [] }] };
  const plugin = { id: 'demo', folder: 'demo', name: 'Demo', state: 'starting', view: null, builtin: true, builtinEnabled: true,
    setup: [{ id: 'server', label: '서버', detail: '' }, { id: 'connect', label: '연결', detail: '' }] };
  const restarting = guideSteps(plugin, stale);
  assert.deepEqual(restarting.map(step => step.status), ['done', 'active', 'done', 'todo']);
  assert.equal(restarting.find(step => step.id === 'ade-run').background, true);
  // Running again before its first view arrives: the steps still say what the last view said, not "실행 후 확인".
  assert.deepEqual(guideSteps({ ...plugin, state: 'running' }, stale).map(step => step.status), ['done', 'done', 'done', 'todo']);
  // Without a view from before (a first start) the plugin's own steps wait for it to run.
  const first = guideSteps(plugin);
  assert.deepEqual(first.map(step => step.status), ['done', 'active', 'pending', 'pending']);
  assert.ok(!first.find(step => step.id === 'ade-run').background);
});
