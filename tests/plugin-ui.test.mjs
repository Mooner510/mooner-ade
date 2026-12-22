// A plugin's orchestration screen (plugin API v5 `ui.orchestration`): the server hands a window the files of an approved, enabled plugin's screen folder
// (apps/local-server/src/plugin-ui.js), and the frame page they run in is closed to the network (orch-stage-frame.js); a window of another PC gets the page too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginUi } from '../apps/local-server/src/plugin-ui.js';
import { createPanelState, MAX_ENTRIES, MAX_STATE } from '../apps/local-server/src/plugin-panel-state.js';
import { STAGE_FRAME_CSP, STAGE_FRAME_HTML, STAGE_BRIDGE } from '../apps/local-server/src/orch-stage-frame.js';
import { createRemoteUi } from '../apps/local-server/src/remote-ui.js';

const temp = t => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-plugin-ui-'))); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
function screen(root) {
  const dir = path.join(root, 'stage');
  fs.mkdirSync(path.join(dir, 'ui', 'characters'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), '{"secret":"never sent"}');
  fs.writeFileSync(path.join(dir, 'host.js'), '// never sent');
  fs.writeFileSync(path.join(dir, 'ui', 'stage.js'), 'ade.on("board", () => {});');
  fs.writeFileSync(path.join(dir, 'ui', 'layout.js'), 'var layout = 1;');
  fs.writeFileSync(path.join(dir, 'ui', 'stage.css'), 'body{color:red}');
  fs.writeFileSync(path.join(dir, 'ui', 'notes.md'), 'not a screen file');
  fs.writeFileSync(path.join(dir, 'ui', 'characters', 'claude-opus-idle.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return dir;
}

test('only a configured screen is read: its folder, the allowed kinds, pictures as data URLs, nothing outside it', async t => {
  const root = temp(t), dir = screen(root), ui = createPluginUi();
  await assert.rejects(ui.files({ id: 'stage' }), error => error.code === 'PLUGIN_UI_UNAVAILABLE');
  ui.configure([{ id: 'stage', dir, entry: 'ui/stage.js', name: '무대', hash: 'a'.repeat(64) }, { id: 'Bad Id', dir, entry: 'ui/stage.js', name: 'x', hash: 'b' }, { id: 'rel', dir: 'relative', entry: 'ui/stage.js', name: 'x', hash: 'c' }]);
  assert.deepEqual(ui.list(), [{ id: 'stage', name: '무대', version: 'a'.repeat(12) }]);
  const value = await ui.files({ id: 'stage' });
  assert.equal(value.entry, 'stage.js');
  assert.deepEqual(value.files.map(file => file.path), ['characters/claude-opus-idle.png', 'layout.js', 'stage.css', 'stage.js']);
  assert.match(value.files[0].data, /^data:image\/png;base64,/);
  assert.equal(value.files.find(file => file.path === 'stage.js').text, 'ade.on("board", () => {});');
  assert.ok(!JSON.stringify(value).includes('never sent'), 'nothing beside the screen folder');
  // A link inside the folder is left out (it could point anywhere).
  fs.symlinkSync(path.join(dir, 'plugin.json'), path.join(dir, 'ui', 'leak.json'));
  // configure says whether the windows' list changed (they are told to ask again): a new hash does, the same list again does not.
  assert.equal(ui.configure([{ id: 'stage', dir, entry: 'ui/stage.js', name: '무대', hash: 'd'.repeat(64) }]), true);
  assert.equal(ui.configure([{ id: 'stage', dir, entry: 'ui/stage.js', name: '무대', hash: 'd'.repeat(64) }]), false);
  assert.ok(!(await ui.files({ id: 'stage' })).files.some(file => file.path === 'leak.json'));
  // Turned off or no longer approved: gone from the list and refused.
  assert.equal(ui.configure([]), true);
  assert.deepEqual(ui.list(), []);
  await assert.rejects(ui.files({ id: 'stage' }), error => error.code === 'PLUGIN_UI_UNAVAILABLE');
});

test('an entry that climbs out or is missing is refused', async t => {
  const root = temp(t), dir = screen(root), ui = createPluginUi();
  ui.configure([{ id: 'stage', dir, entry: '../stage.js', name: '무대', hash: 'e'.repeat(64) }]);
  await assert.rejects(ui.files({ id: 'stage' }), error => error.code === 'INVALID_PATH');
  ui.configure([{ id: 'stage', dir, entry: 'ui/missing.js', name: '무대', hash: 'f'.repeat(64) }]);
  await assert.rejects(ui.files({ id: 'stage' }), error => error.code === 'NOT_FOUND');
  // A screen folder that is a link to elsewhere is refused.
  fs.mkdirSync(path.join(root, 'elsewhere')); fs.writeFileSync(path.join(root, 'elsewhere', 'x.js'), '');
  fs.symlinkSync(path.join(root, 'elsewhere'), path.join(dir, 'out'));
  ui.configure([{ id: 'stage', dir, entry: 'out/x.js', name: '무대', hash: '0'.repeat(64) }]);
  await assert.rejects(ui.files({ id: 'stage' }), error => error.code === 'INVALID_PATH');
});

test('the stage frame is closed: no network, no frames, sandboxed, and speaks only its bridge', () => {
  for (const part of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'", 'sandbox allow-scripts', "frame-ancestors 'self'"]) assert.ok(STAGE_FRAME_CSP.includes(part), part);
  assert.ok(!STAGE_FRAME_CSP.includes('allow-same-origin'));
  assert.ok(!/https?:/.test(STAGE_FRAME_CSP));
  assert.equal(STAGE_BRIDGE, 1);
  assert.match(STAGE_FRAME_HTML, /^<!doctype html>/);
  assert.match(STAGE_FRAME_HTML, /type: 'boot'/);
});

test('a window of another PC loads the stage frame page from the PC too', async t => {
  const root = temp(t), web = path.join(root, 'dist');
  fs.mkdirSync(web); fs.writeFileSync(path.join(web, 'index.html'), '<p>app</p>');
  const ui = createRemoteUi({ webRoot: web, frame: { csp: "default-src 'none'; font-src data:", html: '<p>frame</p>' }, stageFrame: { csp: STAGE_FRAME_CSP, html: STAGE_FRAME_HTML }, feedbackFile: () => '' });
  const listed = await ui.manifest();
  assert.ok(listed.files.some(file => file.path === '/orch-stage-frame.html'));
  const page = await ui.file({ path: '/orch-stage-frame.html' });
  assert.equal(Buffer.from(page.data, 'base64').toString(), STAGE_FRAME_HTML);
  assert.match(page.csp, /font-src data: %ORIGIN%/);
});

test('a plugin has several panels: each is read by its own id, without the entries of the others in its folder', async t => {
  const root = temp(t), dir = screen(root), ui = createPluginUi({ max: 128 }), hash = 'a'.repeat(64);
  const panel = (name, entry, skip) => ({ id: 'stage', panel: name, dir, entry, name, hash, skip });
  ui.configure([panel('one', 'ui/stage.js', ['ui/layout.js', 'other/x.js']), panel('two', 'ui/layout.js', ['ui/stage.js']), panel('Bad', 'ui/stage.js', [])]);
  assert.deepEqual(ui.list().map(item => [item.id, item.panel]), [['stage', 'one'], ['stage', 'two']]);
  const scripts = async name => (await ui.files({ id: 'stage', panel: name })).files.filter(file => file.path.endsWith('.js')).map(file => file.path);
  assert.deepEqual([await scripts('one'), await scripts('two')], [['stage.js'], ['layout.js']]);
  await assert.rejects(ui.files({ id: 'stage' }), error => error.code === 'PLUGIN_UI_UNAVAILABLE');
  await assert.rejects(ui.files({ id: 'stage', panel: 'three' }), error => error.code === 'PLUGIN_UI_UNAVAILABLE');
});

test('what a panel keeps is held per plugin, panel and project, limited in size and number, and survives a restart', async () => {
  let file = null;
  const make = () => createPanelState({ read: async () => file && JSON.parse(file), write: async value => { file = JSON.stringify(value); } });
  const state = make();
  await Promise.all([state.set('desk', 'a', 'p1', { text: '쓰던 글' }), state.set('desk', 'a', 'p2', 2), state.set('desk', 'b', 'p1', 3)]);
  const again = make();
  assert.deepEqual([await again.get('desk', 'a', 'p1'), await again.get('desk', 'a', 'p2'), await again.get('desk', 'b', 'p1'), await again.get('desk', 'b', 'p2')], [{ text: '쓰던 글' }, 2, 3, null]);
  assert.throws(() => again.set('desk', 'a', 'p1', 'x'.repeat(MAX_STATE)), error => error.code === 'PAYLOAD_TOO_LARGE');
  await again.set('desk', 'a', 'p2', null);
  assert.equal(await again.get('desk', 'a', 'p2'), null);
  for (let i = 0; i < MAX_ENTRIES; i++) await again.set('desk', 'c', `p${i}`, i);
  assert.equal(Object.keys(JSON.parse(file).entries).length, MAX_ENTRIES);
  assert.equal(await again.get('desk', 'a', 'p1'), null, 'the oldest write goes first');
});
