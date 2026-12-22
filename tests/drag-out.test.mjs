import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { draggablePath, setupDragOut } from '../apps/desktop/src/drag-out.js';

// A home folder of our own with the shapes a run's artifact can have.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-drag-')));
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-drag-outside-')));
const zip = path.join(home, '작업', '[12월16일]와다다원정대_UI개발.zip');
fs.mkdirSync(path.dirname(zip), { recursive: true });
fs.writeFileSync(zip, 'PK');
fs.mkdirSync(path.join(home, '.ssh'));
fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'secret');
fs.writeFileSync(path.join(home, '.env'), 'TOKEN=1');
fs.writeFileSync(path.join(outside, 'other.zip'), 'PK');
fs.symlinkSync(path.join(outside, 'other.zip'), path.join(home, 'link.zip'));
test.after(() => { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });

test('a plain file in the home folder is handed over as it is, Korean and brackets included', () => {
  assert.equal(draggablePath(zip, home), zip);
});

test('a file inside a Claude Code worktree is handed over, though .claude starts with a dot', () => {
  const tree = path.join(home, 'repo', '.claude', 'worktrees');
  const make = file => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x'); return file; };
  const built = make(path.join(tree, 'fix-a', 'dist', 'a.zip'));
  assert.equal(draggablePath(built, home), built);
  for (const bad of [
    make(path.join(tree, 'fix-a', '.env')), make(path.join(tree, 'fix-a', '.git', 'config')), // a dot inside the worktree
    make(path.join(tree, '.hidden', 'a.zip')), make(path.join(tree, 'loose.zip')), // a dot name, a file beside the worktrees
    make(path.join(home, 'repo', '.claude', 'settings.json')), make(path.join(home, '.claude', 'projects', 'a.jsonl')) // the rest of .claude
  ]) assert.equal(draggablePath(bad, home), null, bad);
});

test('refuses what is not plainly the person\'s own file', () => {
  for (const bad of [
    path.join(home, '.ssh', 'id_ed25519'), path.join(home, '.env'), // behind a dot
    path.join(home, 'link.zip'), // a link that leaves the home folder
    path.join(outside, 'other.zip'), // outside home
    path.join(home, '작업'), home, // a folder, the home itself
    `${home}/작업/../작업/[12월16일]와다다원정대_UI개발.zip`, // not normalized (path.join would tidy it, so it is joined by hand)
    path.join(home, 'missing.zip'), '작업/x.zip', '', `${zip}\0`, 42, null, undefined, '/'
  ]) assert.equal(draggablePath(bad, home), null, String(bad));
});

function rig({ trusted = true, throws = false } = {}) {
  const listeners = {}, dragged = [], made = [];
  const ipcMain = { on: (channel, listener) => { listeners[channel] = listener; } };
  const nativeImage = { createFromPath: file => ({ resize: size => { made.push({ file, size }); return { icon: true }; } }) };
  const event = { sender: { startDrag: item => { if (throws) throw new Error('no drag'); dragged.push(item); } } };
  setupDragOut({ ipcMain, nativeImage, iconPath: '/app/icon.png', trusted: () => trusted, home });
  return { ask: file => listeners['ade:drag-out'](event, file), dragged, made };
}

test('the main window\'s request starts a native drag with the file and a small icon', () => {
  const { ask, dragged, made } = rig();
  ask(zip);
  ask(zip);
  assert.deepEqual(dragged, [{ file: zip, icon: { icon: true } }, { file: zip, icon: { icon: true } }]);
  assert.deepEqual(made, [{ file: '/app/icon.png', size: { width: 48, height: 48 } }], 'the icon is made once');
});

test('another page or a refused path starts nothing, and answers nothing', () => {
  const stranger = rig({ trusted: false });
  assert.equal(stranger.ask(zip), undefined);
  assert.deepEqual(stranger.dragged, []);
  const { ask, dragged } = rig();
  assert.equal(ask(path.join(home, '.env')), undefined);
  assert.equal(ask('../etc/hosts'), undefined);
  assert.deepEqual(dragged, []);
});

test('a drag the system refuses does not break the app', () => {
  assert.doesNotThrow(() => rig({ throws: true }).ask(zip));
});

// ---- the bridge: preload.cjs exposes startDrag, and it asks main.js on the channel main.js listens to ----
test('preload exposes adeDesktop.startDrag, which sends the path on the channel main.js handles', async () => {
  const { createRequire } = await import('node:module');
  const Module = createRequire(import.meta.url)('node:module');
  const sent = [], exposed = {};
  const fake = {
    contextBridge: { exposeInMainWorld: (key, value) => { exposed[key] = value; } },
    ipcRenderer: { send: (...args) => sent.push(args), sendSync: () => false, invoke: async () => null, on() {}, off() {} },
    webFrame: { setZoomFactor() {}, getZoomFactor: () => 1 },
    webUtils: { getPathForFile: () => '' }
  };
  const loader = Module._load;
  const saved = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { addEventListener() {} }; globalThis.document = { documentElement: { style: { setProperty() {} } } };
  Module._load = (request, ...rest) => request === 'electron' ? fake : loader(request, ...rest);
  try { createRequire(import.meta.url)('../apps/desktop/src/preload.cjs'); } finally { Module._load = loader; globalThis.window = saved.window; globalThis.document = saved.document; }
  assert.equal(typeof exposed.adeDesktop.startDrag, 'function');
  exposed.adeDesktop.startDrag('/Users/x/작업/a.zip');
  assert.deepEqual(sent, [['ade:drag-out', '/Users/x/작업/a.zip']]);
  const main = fs.readFileSync(new URL('../apps/desktop/src/main.js', import.meta.url), 'utf8');
  assert.match(main, /import \{ setupDragOut \} from '\.\/drag-out\.js'/);
  assert.match(main, /setupDragOut\(\{ ipcMain, nativeImage, iconPath, trusted: fromMainWindow,/, 'main.js sets it up with the main-window check');
  assert.match(fs.readFileSync(new URL('../apps/desktop/src/drag-out.js', import.meta.url), 'utf8'), /ipcMain\.on\('ade:drag-out'/);
});
