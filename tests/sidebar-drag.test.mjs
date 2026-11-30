import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Start an isolated Chrome with --remote-debugging-port, then set ADE_TEST_CDP to its HTTP URL.
test('sidebar native mouse dragging and context menu', { skip: !process.env.ADE_TEST_CDP }, async t => {
  const require = createRequire(import.meta.url);
  const viteRequire = createRequire(require.resolve('vite', { paths: ['apps/web'] }));
  const { build } = viteRequire('esbuild');
  const bundle = await build({
    entryPoints: ['apps/web/src/main.tsx'], bundle: true, write: false, jsx: 'automatic', format: 'iife', define: { 'import.meta.env.DEV': 'false' }, nodePaths: ['apps/web/node_modules'],
    plugins: [{ name: 'sidebar-fixtures', setup(build) {
      build.onResolve({ filter: /^\.\/Workspace$/ }, () => ({ path: fileURLToPath(new URL('./fixtures/sidebar-drag/workspace.jsx', import.meta.url)) }));
      build.onResolve({ filter: /^\.\/(api|Editor|Settings|views|sound|Panes|Tutorial|FileIcon)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: {
        './api': `export const basename = path => path.split('/').pop(); export class ApiError extends Error {}; export const chooseFolder = async () => ''; export async function api(name) { if (name === 'app/state') return { openProjects: [{root:'/fixture', id:'project'}], activeProjectId:'project' }; if (name === 'recent') return []; return {}; }`,
        './Editor': `export const defaultSettings = { sidebarWidth:252, statusItems:[], theme:'dark', onboarded:true, tourVersion:2 }; export const TOUR_VERSION = 2; export const migrateSettings = saved => ({ ...defaultSettings, ...saved }); export const agentNames = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor CLI' }; export const syncMonacoTheme = () => {}; export const DiffView = () => null; export const usageHue = () => 0; export const chatStatusLayout = () => []; export const colorize = text => text;`,
        './Panes': `export const CacheTimer = () => null;`,
        './Settings': `export const SettingsModal = () => null; export const lookHover = () => {}; export const LookPreview = () => null; export const statusSamples = []; export const ThemePicker = () => null;`,
        './views': `export const Modal = () => null; export const Dropdown = () => null; export const ModelLabel = () => null; export const AppVersion = () => null;`,
        './sound': `export const playSound = () => {};`,
        './Tutorial': `export const Tutorial = () => null;`,
        './FileIcon': `export const FileIcon = () => null;`
      }[path] }));
      build.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'css' }));
    } }], outdir: '/tmp/ade-sidebar-test'
  });
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = await readFile(new URL('../apps/web/src/style.css', import.meta.url), 'utf8');
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/app.js' ? script : `<style>${css}</style><div id="root"></div><script>window.calls=[];window.events=[];for(const type of ['pointerdown','mousedown','mousemove','dragstart','drop','dragend','click'])document.addEventListener(type,e=>events.push({type,target:e.target.className,shift:e.shiftKey,buttons:e.buttons}),true);</script><script src="/app.js"></script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const endpoint = process.env.ADE_TEST_CDP;
  const { webSocketDebuggerUrl } = await (await fetch(`${endpoint}/json/version`)).json();
  const browser = new WebSocket(webSocketDebuggerUrl);
  t.after(() => browser.close());
  await new Promise((resolve, reject) => {
    browser.addEventListener('open', resolve, { once: true });
    browser.addEventListener('error', reject, { once: true });
  });
  const { targetId } = await new Promise((resolve, reject) => {
    browser.addEventListener('message', ({ data }) => {
      const reply = JSON.parse(data);
      if (reply.error) reject(new Error(reply.error.message));
      else resolve(reply.result);
    }, { once: true });
    browser.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank', background: true } }));
  });
  t.after(() => fetch(`${endpoint}/json/close/${targetId}`));
  const pages = await (await fetch(`${endpoint}/json/list`)).json();
  const page = pages.find(page => page.id === targetId);
  assert.ok(page, 'Sidebar test tab was created');
  const socket = new WebSocket(page.webSocketDebuggerUrl), pending = new Map();
  let sequence = 0;
  await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data), result = pending.get(message.id);
    if (result) { pending.delete(message.id); message.error ? result.reject(new Error(JSON.stringify(message.error))) : result.resolve(message.result); }
  });
  t.after(() => socket.close());
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  // Native mouse input needs a focused document. Emulate it without activating the Chrome tab.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const settle = () => evaluate('new Promise(resolve => setTimeout(resolve, 32))');
  const reset = async (reverse = false, extra = false) => {
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/${reverse ? 'reverse' : 'forward'}${extra ? '/extra' : ''}` });
    for (let i = 0; i < 100; i++) {
      if (await evaluate('!!document.querySelector(".group-pane")')) { await settle(); return; }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('Sidebar did not load');
  };
  const point = selector => evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+${selector === '.group-pane' ? '3' : 'r.width/2'},y:r.y+r.height/2}})()`);
  const drop = async target => { await mouse('mouseMoved', target); await mouse('mouseMoved', target); await mouse('mouseReleased', target); };
  let held = false;
  const mouse = async (type, p) => {
    if (type === 'mousePressed') held = true;
    await send('Input.dispatchMouseEvent', { type, ...p, button: held ? 'left' : 'none', buttons: held && type !== 'mouseReleased' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
    if (type === 'mouseReleased') held = false;
    await settle();
  };
  const mutations = () => evaluate('calls.filter(([name])=>["movePane","moveTab","mergeTabs"].includes(name))');
  const start = async selector => {
    const p = await point(selector);
    await mouse('mouseMoved', p); await mouse('mousePressed', p);
    await mouse('mouseMoved', { x: p.x + 12, y: p.y + 1 });
    return p;
  };
  // A terminal row inside a split drags just that terminal; no modifier key.
  for (const selector of ['.group-pane', '.group-pane .folder-tab-label', '.group-pane .icon', '.group-pane:nth-child(2) svg path']) {
    await t.test(`click selects the pane: ${selector}`, async () => {
      await reset(); const p = await point(selector);
      await mouse('mousePressed', p); await mouse('mouseReleased', p);
      assert.deepEqual(await mutations(), []);
      assert.equal(await evaluate('calls.filter(([name])=>name==="selectPane").length'), 1);
    });
    await t.test(`pane drag detaches only on drop: ${selector}`, async () => {
      await reset(); await start(selector);
      assert.equal(await evaluate('!!document.querySelector(".pane-drop-zone")'), true, JSON.stringify(await evaluate('events')));
      assert.deepEqual(await mutations(), []);
      await drop(await point('.pane-drop-zone'));
      assert.deepEqual(await mutations(), [['movePane', 'group', selector.includes('nth-child(2)') ? 'two' : 'one', null, 'after']]);
    });
    await t.test(`pane drag released inside its group stays put: ${selector}`, async () => {
      await reset(); const p = await start(selector);
      await mouse('mouseReleased', { x: p.x + 12, y: p.y + 1 });
      assert.deepEqual(await mutations(), []);
      assert.equal(await evaluate('!!document.querySelector(".pane-drop-zone, .tab-drop-line, .drop-merge")'), false);
    });
  }
  for (const reverse of [false, true]) {
    await t.test(`one insertion line across the ${reverse ? 'tab/group' : 'group/tab'} boundary`, async () => {
      await reset(reverse, true);
      await start('.folder-tabs > li:nth-child(3) .folder-tab-label');
      const { x, bottom, top } = await evaluate(`(()=>{
        const [above, below] = Array.from(document.querySelectorAll('.folder-tabs > li[draggable]'), row => row.getBoundingClientRect());
        return { x: above.x + above.width / 2, bottom: above.bottom, top: below.top };
      })()`);
      const boundary = (bottom + top) / 2;
      const markers = () => evaluate(`Array.from(document.querySelectorAll('.tab-drop-line'), line => {
        const box = line.getBoundingClientRect();
        return box.top + box.height / 2;
      })`);
      for (const y of [bottom - 2, boundary, top + 2]) {
        await mouse('mouseMoved', { x, y }); await mouse('mouseMoved', { x, y });
        const lines = await markers();
        assert.equal(lines.length, 1);
        assert.ok(Math.abs(lines[0] - boundary) < 0.1, `${lines[0]} vs ${boundary}`);
      }
      assert.deepEqual(await mutations(), []);
      await drop({ x, y: boundary });
      assert.deepEqual(await mutations(), [['moveTab', 'extra', reverse ? 'group' : 'other', false]]);
      assert.deepEqual(await markers(), []);
    });
  }
  await t.test('the gap next to the dragged tab does not offer a no-op reorder', async () => {
    await reset();
    await start('.folder-tab .folder-tab-label');
    const target = await evaluate(`(()=>{
      const box = document.querySelector('.folder-group').getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.bottom - 2 };
    })()`);
    await mouse('mouseMoved', target); await mouse('mouseMoved', target);
    assert.equal(await evaluate('!!document.querySelector(".tab-drop-line, .drop-merge")'), false);
    await mouse('mouseReleased', target);
    assert.deepEqual(await mutations(), []);
  });
  await t.test('pane dropped on the middle of another tab moves into it, with a label', async () => {
    await reset(); await start('.group-pane:nth-child(2) svg path');
    const target = await point('.folder-tab');
    await mouse('mouseMoved', target); await mouse('mouseMoved', target);
    assert.equal(await evaluate('document.querySelector(".drop-hint")?.textContent'), '이 탭으로 옮기기');
    await mouse('mouseReleased', target);
    assert.deepEqual(await mutations(), [['movePane', 'group', 'two', 'other', 'merge']]);
  });
  await t.test('dragging the split header moves the whole tab', async () => {
    await reset(); await start('.group-head .folder-tab-label');
    assert.equal(await evaluate('!!document.querySelector(".pane-drop-zone")'), false);
    const target = await point('.folder-tab');
    await mouse('mouseMoved', target); await mouse('mouseMoved', target);
    assert.equal(await evaluate('document.querySelector(".drop-hint")?.textContent'), '분할로 합치기');
    await mouse('mouseReleased', target);
    assert.deepEqual(await mutations(), [['mergeTabs', 'group', 'other']]);
  });
  for (const [source, target, edge, reverse, expected] of [
    ['.folder-tab .folder-tab-label', '.folder-group', 'top', false, ['moveTab', 'other', 'group', false]],
    ['.group-head .folder-tab-label', '.folder-tab', 'bottom', false, ['moveTab', 'group', 'other', true]],
    ['.folder-tab .folder-tab-label', '.folder-group', 'bottom', true, ['moveTab', 'other', 'group', true]],
    ['.group-head .folder-tab-label', '.folder-tab', 'top', true, ['moveTab', 'group', 'other', false]]
  ]) {
    for (const inset of [2, -1]) {
      await t.test(`reorder ${source} at ${target} ${edge} inset ${inset}`, async () => {
        await reset(reverse); await start(source);
        await drop(await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(target)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.${edge}${edge === 'top' ? '+' : '-'}(${inset})}})()`));
        assert.deepEqual(await mutations(), [expected], JSON.stringify(await evaluate('events')));
      });
    }
  }
  await t.test('dropping outside a target changes nothing and clears drag state', async () => {
    await reset(); await start('.group-pane .folder-tab-label');
    await drop({ x: 500, y: 300 });
    assert.deepEqual(await mutations(), []);
    assert.equal(await evaluate('!!document.querySelector(".pane-drop-zone")'), false);
  });
  await t.test('native drag cancellation changes nothing', async () => {
    await reset(); const p = await start('.group-pane .icon');
    await send('Input.cancelDragging');
    await mouse('mouseReleased', p);
    assert.deepEqual(await mutations(), []);
    assert.equal(await evaluate('!!document.querySelector(".pane-drop-zone")'), false);
  });
  await t.test('close button still clicks and cannot start a drag', async () => {
    await reset(); await mouse('mouseMoved', await point('.group-pane'));
    const p = await point('.group-pane .ptab-close');
    await mouse('mousePressed', p); await mouse('mouseReleased', p);
    assert.deepEqual(await evaluate('calls'), [['closePane', 'one', true]]);
    await reset(); await mouse('mouseMoved', await point('.group-pane'));
    await start('.group-pane .ptab-close .icon');
    assert.equal(await evaluate('!!document.querySelector(".pane-drop-zone")'), false);
    await mouse('mouseReleased', { x: 500, y: 300 });
    assert.deepEqual(await mutations(), []);
  });
  await t.test('right-click menu offers the everyday actions', async () => {
    await reset();
    const p = await point('.group-pane:nth-child(2)');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'right', buttons: 2, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'right', buttons: 0, clickCount: 1 }); await settle();
    assert.equal(await evaluate('!!document.querySelector(".tab-menu")'), true);
    await evaluate('[...document.querySelectorAll(".tab-menu button")].find(b=>b.textContent.includes("새 탭으로 분리")).click()'); await settle();
    assert.deepEqual(await mutations(), [['movePane', 'group', 'two', null, 'after']]);
    assert.equal(await evaluate('!!document.querySelector(".tab-menu")'), false);
  });
});
