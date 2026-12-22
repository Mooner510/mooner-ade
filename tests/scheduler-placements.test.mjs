import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createSchedRoutes } from '../apps/local-server/src/scheduler/routes.js';
import { cleanPlacement, WIDGET } from '../apps/local-server/src/scheduler/placements.js';

// Where quick-run controls are placed (docs/SCHEDULER.md "빠른 실행"): through the routes, with a real store and an executor that is never asked.
function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-place-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let n = 0; const newId = () => `id-${String(++n).padStart(6, '0')}`;
  const store = createSchedulerStore({ root, newId }), changes = [];
  const route = createSchedRoutes({ store, executor: { summary: async () => ({}), stop: async () => ({}), procs: () => [], stopProc: async () => {} }, host: { shell: () => ({ id: 'pwsh', label: 'PowerShell 7', path: 'pwsh.exe' }), changed: change => changes.push(change) } });
  return { root, store, route, changes, newId };
}
const flow = name => ({ name, scope: { type: 'global' }, nodes: [{ id: 's', type: 'start' }], edges: [] });

test('a placement is checked: what, where, and a size that fits', () => {
  const ref = 'abcdefgh-1';
  assert.throws(() => cleanPlacement({ ref, where: 'roof' }), /where/);
  assert.throws(() => cleanPlacement({ ref: 'x', where: 'top' }), /id/);
  assert.equal(cleanPlacement({ kind: 'macro', ref, where: 'top' }, { newId: () => 'id-00000009' }).kind, 'workflow', 'a button always runs a workflow');
  const widget = cleanPlacement({ ref, where: 'widget', x: -5, w: 99999, h: 1 }, { newId: () => 'id-00000001' });
  assert.deepEqual([widget.x, widget.w, widget.h, widget.folded], [0, WIDGET.maxW, WIDGET.minH, false]);
  const tile = cleanPlacement({ ref, where: 'board', w: 9, h: 0 }, { newId: () => 'id-00000002' });
  assert.deepEqual([tile.w, tile.h, 'x' in tile], [4, 1, false]);
  assert.equal('w' in cleanPlacement({ ref, where: 'top' }, { newId: () => 'id-00000003' }), false, 'a bar button has no size');
  assert.throws(() => cleanPlacement({ ref: 'abcdefgh-2', where: 'top' }, { previous: cleanPlacement({ ref, where: 'top' }, { newId: () => 'id-00000004' }) }), /바꿀 수 없습니다/);
});

test('placing, moving, ordering and removing, and a workflow takes its buttons with it', async t => {
  const { route, changes } = setup(t);
  const a = (await route('sched/workflow/upsert', { workflow: flow('a') })).workflow, b = (await route('sched/workflow/upsert', { workflow: flow('b') })).workflow;
  const top = (await route('sched/placement/upsert', { placement: { ref: a.id, where: 'top' } })).placement;
  assert.equal((await route('sched/placement/upsert', { placement: { ref: a.id, where: 'top' } })).placement.id, top.id, 'the same place twice is one button');
  const topB = (await route('sched/placement/upsert', { placement: { ref: b.id, where: 'top' } })).placement;
  assert.deepEqual([top.order, topB.order], [0, 1], 'a new button goes last');
  const w1 = (await route('sched/placement/upsert', { placement: { ref: a.id, where: 'widget' } })).placement;
  const w2 = (await route('sched/placement/upsert', { placement: { ref: a.id, where: 'widget', x: 300 } })).placement;
  assert.notEqual(w1.id, w2.id, 'a workflow can float in more than one widget');
  assert.deepEqual([w1.corner, w1.x, w1.y, w2.corner], ['tr', 16, 96, 'tl'], 'a new widget opens at the top right; one given a spot without a corner counts from the top left');
  const moved = (await route('sched/placement/upsert', { placement: { id: w1.id, x: 500, y: 40, folded: true } })).placement;
  assert.deepEqual([moved.x, moved.y, moved.folded, moved.ref, moved.where, moved.corner], [500, 40, true, a.id, 'widget', 'tr'], 'a move keeps the corner it does not name');
  assert.equal((await route('sched/placement/upsert', { placement: { id: w1.id, corner: 'bl' } })).placement.corner, 'bl');
  assert.equal((await route('sched/placement/upsert', { placement: { id: w1.id, corner: 'middle' } })).placement.corner, 'bl', 'an unknown corner keeps the saved one');
  await assert.rejects(route('sched/placement/upsert', { placement: { ref: 'nothing-here', where: 'top' } }), /찾을 수 없습니다/);

  await route('sched/placement/reorder', { where: 'top', ids: [topB.id] });
  assert.deepEqual((await route('sched/placements')).placements.filter(item => item.where === 'top').map(item => item.ref), [b.id, a.id]);
  assert.ok(changes.some(change => change.placements), 'a change is announced');
  assert.equal((await route('sched/list')).placements.length, 4, 'the list carries them');

  await route('sched/workflow/delete', { id: a.id });
  assert.deepEqual((await route('sched/placements')).placements.map(item => item.ref), [b.id], 'the deleted workflow\'s buttons are gone');
  await route('sched/placement/delete', { id: topB.id });
  await assert.rejects(route('sched/placement/delete', { id: topB.id }), /찾을 수 없습니다/);
  assert.deepEqual((await route('sched/placements')).placements, []);
  // A plugin the user installed reads and runs, it does not place.
  await assert.rejects(route('sched/placement/upsert', { placement: { ref: b.id, where: 'top' } }, 'some-plugin'), /지원하지 않는/);
  const byAgent = (await route('sched/placement/upsert', { placement: { ref: b.id, where: 'status' } }, 'scheduler')).placement;
  assert.equal((await route('sched/placements', {}, 'scheduler')).placements.some(item => item.id === byAgent.id), true, 'the built-in scheduler plugin (an agent\'s tools) may place buttons');
  await route('sched/placement/delete', { id: byAgent.id }, 'scheduler');
});

test('placements survive a new store on the same folder', async t => {
  const { root, route } = setup(t);
  const a = (await route('sched/workflow/upsert', { workflow: flow('a') })).workflow;
  await route('sched/placement/upsert', { placement: { ref: a.id, where: 'board', w: 3 } });
  const again = createSchedulerStore({ root });
  assert.deepEqual((await again.placements()).map(item => [item.where, item.w]), [['board', 3]]);
});

test('an agent\'s workflow list leaves out nodes and edges (sched_workflow_get has them); the window and plugins get them whole', async t => {
  const { route } = setup(t);
  const saved = (await route('sched/workflow/upsert', { workflow: { name: 'big', scope: { type: 'global' }, nodes: [{ id: 's', type: 'start' }, { id: 'sh', type: 'shell', script: 'echo hi' }], edges: [{ from: 's', to: 'sh' }] } })).workflow;
  const forAgent = (await route('sched/list', {}, 'scheduler')).workflows[0];
  assert.deepEqual([forAgent.id, forAgent.name, forAgent.nodeCount, forAgent.edgeCount, 'nodes' in forAgent, 'edges' in forAgent], [saved.id, 'big', 2, 1, false, false]);
  assert.equal((await route('sched/list', {})).workflows[0].nodes.length, 2, 'the window keeps the whole workflow');
  assert.equal((await route('sched/list', {}, 'some-plugin')).workflows[0].nodes.length, 2);
  // The agent is told which shell a node with no shell of its own runs in (feedback #71).
  assert.deepEqual((await route('sched/list', {}, 'scheduler')).shell, { id: 'pwsh', label: 'PowerShell 7' });
  assert.equal((await route('sched/list', {})).shell, undefined);
  assert.equal((await route('sched/workflow/get', { id: saved.id }, 'scheduler')).nodes.length, 2, 'an agent reads the nodes from sched_workflow_get');
});
