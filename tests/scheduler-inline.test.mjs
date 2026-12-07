import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createSchedRoutes } from '../apps/local-server/src/scheduler/routes.js';
import { createInlineStore, INLINE_LIMITS, STARTER } from '../apps/local-server/src/scheduler/inline.js';
import { UI_FRAME_HTML } from '../apps/local-server/src/ui-frame.js';

// Inline plugins (docs/SCHEDULER.md "인라인 플러그인"): pages kept as files, through the routes with a real store; an outside edit is announced.
function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-inline-'));
  let n = 0; const newId = () => `id-${String(++n).padStart(6, '0')}`;
  const outside = [];
  const inline = createInlineStore({ root: path.join(root, 'inline'), newId, onChange: id => outside.push(id) });
  t.after(() => { inline.stop(); rmSync(root, { recursive: true, force: true }); });
  const store = createSchedulerStore({ root, newId }), changes = [];
  const route = createSchedRoutes({ store, executor: { summary: async () => ({}), stop: async () => ({}) }, inline, host: { changed: change => changes.push(change) } });
  return { root, inline, store, route, changes, outside };
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('making, reading, renaming, placing and deleting an inline plugin', async t => {
  const { root, route, changes } = setup(t);
  const made = (await route('sched/inline/upsert', { plugin: { name: '배포 단추' } })).plugin;
  assert.equal(made.html, STARTER, 'a new one starts from the example');
  assert.equal(made.name, '배포 단추');
  assert.equal(readFileSync(path.join(root, 'inline', `${made.id}.html`), 'utf8'), STARTER, 'kept as a plain file');
  assert.deepEqual(changes.at(-1), { inline: made.id });

  const saved = (await route('sched/inline/upsert', { plugin: { id: made.id, html: '<b>새 화면</b>' } })).plugin;
  assert.deepEqual([saved.name, saved.html], ['배포 단추', '<b>새 화면</b>'], 'the name stays when only the page changes');
  assert.equal((await route('sched/inline/get', { id: made.id })).html, '<b>새 화면</b>');
  assert.deepEqual((await route('sched/list')).inline.map(item => [item.id, item.name]), [[made.id, '배포 단추']]);

  await assert.rejects(route('sched/inline/upsert', { plugin: { id: made.id, html: 'x'.repeat(INLINE_LIMITS.bytes + 1) } }), /KB/);
  await assert.rejects(route('sched/inline/upsert', { plugin: { id: 'id-999999', html: 'x' } }), /찾을 수 없습니다/);
  await assert.rejects(route('sched/inline/upsert', { plugin: { name: '   ' } }), /이름/);

  const tile = (await route('sched/placement/upsert', { placement: { kind: 'inline', ref: made.id, where: 'board' } })).placement;
  assert.deepEqual([tile.w, tile.h], [2, 1], 'an inline tile starts two cells wide');
  const widget = (await route('sched/placement/upsert', { placement: { kind: 'inline', ref: made.id, where: 'widget' } })).placement;
  assert.deepEqual([widget.w, widget.h], [320, 200]);
  await assert.rejects(route('sched/placement/upsert', { placement: { kind: 'inline', ref: 'id-999999', where: 'top' } }), /찾을 수 없습니다/);

  assert.deepEqual(await route('sched/inline/delete', { id: made.id }), { removed: made.id });
  assert.deepEqual((await route('sched/placements')).placements, [], 'its buttons go with it');
  assert.deepEqual((await route('sched/inline/list')).inline, []);
  await assert.rejects(route('sched/inline/get', { id: made.id }), /찾을 수 없습니다/);
});

test('a page edited or dropped in outside ADE is seen and announced once', async t => {
  const { root, inline, route, outside } = setup(t);
  await inline.start();
  const made = (await route('sched/inline/upsert', { plugin: { name: '상태판', html: '<p>1</p>' } })).plugin;
  await wait(700);
  assert.deepEqual(outside, [], 'its own save is not announced twice');
  writeFileSync(path.join(root, 'inline', `${made.id}.html`), '<p>2</p>');
  for (let i = 0; i < 40 && !outside.length; i++) await wait(50);
  assert.deepEqual(outside, [made.id]);
  assert.equal((await route('sched/inline/get', { id: made.id })).html, '<p>2</p>');
  // A file copied into the folder: named after its <title>.
  writeFileSync(path.join(root, 'inline', 'dropped-in-1.html'), '<title>가져온 화면</title><p>x</p>');
  assert.equal((await route('sched/inline/list')).inline.find(item => item.id === 'dropped-in-1')?.name, '가져온 화면');
  writeFileSync(path.join(root, 'inline', 'not an id.html'), 'x');
  assert.ok(!(await route('sched/inline/list')).inline.some(item => item.id.includes(' ')), 'a name that is not an id is left alone');
});

test('a plugin the user installed reads and runs, never edits, and sees no buttons or inline plugins', async t => {
  const { route } = setup(t);
  const list = await route('sched/list', {}, 'some-plugin');
  assert.deepEqual(Object.keys(list).sort(), ['commands', 'summary']);
  await assert.rejects(route('sched/inline/upsert', { plugin: { name: 'x' } }, 'some-plugin'), /지원하지 않는/);
  await assert.rejects(route('sched/command/upsert', { command: {} }, 'some-plugin'), /지원하지 않는/);
  assert.ok('inline' in await route('sched/list', {}, 'mooner-remote'), 'the remote plugin shows the phone everything');
});

test('the frame page carries the scheduler bridge, used only when the app asks for it', () => {
  assert.match(UI_FRAME_HTML, /data\.bridge === true/);
  assert.match(UI_FRAME_HTML, /subscribe/);
});

test('the built-in scheduler plugin (an agent\'s tools) makes and deletes inline plugins, an installed plugin may not', async t => {
  const { route } = setup(t);
  const made = (await route('sched/inline/upsert', { plugin: { name: '에이전트 화면', html: '<b>hi</b>' } }, 'scheduler')).plugin;
  assert.equal((await route('sched/inline/get', { id: made.id }, 'scheduler')).html, '<b>hi</b>');
  assert.equal((await route('sched/inline/starter', {}, 'scheduler')).html, STARTER);
  await assert.rejects(route('sched/inline/upsert', { plugin: { name: 'x' } }, 'some-plugin'), /지원하지 않는/);
  await route('sched/inline/delete', { id: made.id }, 'scheduler');
  assert.deepEqual((await route('sched/inline/list', {}, 'scheduler')).inline, []);
});
