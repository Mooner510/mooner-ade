import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { canCall, flatten } from '../apps/local-server/src/scheduler/tree.js';

// Sub-commands (docs/SCHEDULER.md "하위 Command"): stored on their parent, and a Command may run only
// depth 0, its own depth, its own subtree, and its parent one step up.
function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-kids-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root });
  const shell = (name, extra = {}) => store.upsert({ kind: 'shell', name, shell: { source: 'inline', script: 'echo ok' }, once: { concurrent: true }, ...extra });
  return { root, store, shell };
}
const step = (id, name, commandId) => ({ id, type: 'command', name, commandId });
const flow = (name, target, extra = {}) => ({ kind: 'workflow', name, once: { concurrent: true }, workflow: { nodes: [{ id: 's', type: 'start' }, step('a', 'run', target)], edges: [{ from: 's', to: 'a' }] }, ...extra });

test('a sub-command is stored inside its parent and reloads from disk', async t => {
  const { root, store, shell } = setup(t);
  const parent = await shell('부모');
  const child = await shell('자식', { parentId: parent.id });
  const again = await store.get(parent.id);
  assert.deepEqual(again.children.map(item => item.id), [child.id]);
  assert.equal((await store.list()).length, 1, 'the top list stays the parent');
  assert.equal((await store.all()).length, 2);
  const reloaded = createSchedulerStore({ root });
  assert.equal((await reloaded.get(child.id)).name, '자식');
  assert.equal((await reloaded.list())[0].children[0].id, child.id);
});

test('editing a parent without children leaves the sub-command', async t => {
  const { store, shell } = setup(t);
  const parent = await shell('부모');
  const child = await shell('자식', { parentId: parent.id });
  const { children, ...rest } = await store.get(parent.id);
  assert.equal(children.length, 1);
  await store.upsert({ ...rest, description: '고침' });
  assert.equal((await store.get(child.id)).name, '자식');
});

test('a stored command moves under another command with its own sub-commands, or back to the top', async t => {
  const { root, store, shell } = setup(t);
  const a = await shell('가'), b = await shell('나'), mover = await shell('옮길것'), inner = await shell('안쪽', { parentId: mover.id });
  const body = { kind: 'shell', name: '옮길것', shell: { source: 'inline', script: 'echo ok' }, once: { concurrent: true } };
  const moved = await store.upsert({ ...body, id: mover.id, parentId: a.id });
  assert.equal(moved.id, mover.id);
  const placed = flatten(await store.list()).map(item => [item.command.id, item.parent?.id ?? null, item.depth]);
  assert.deepEqual(placed.filter(item => [mover.id, inner.id].includes(item[0])).sort(), [[mover.id, a.id, 1], [inner.id, mover.id, 2]].sort());
  assert.equal((await store.list()).some(item => item.id === mover.id), false);
  // Leaving parentId out keeps the place; the move survives a reload.
  await store.upsert({ ...body, id: mover.id, description: '그대로' });
  assert.equal((await createSchedulerStore({ root }).subtree(a.id)).includes(mover.id), true);
  await store.upsert({ ...body, id: mover.id, parentId: b.id });
  assert.deepEqual(await store.subtree(a.id), [a.id]);
  assert.deepEqual((await store.subtree(b.id)).sort(), [b.id, mover.id, inner.id].sort());
  await store.upsert({ ...body, id: mover.id, parentId: '' });
  assert.equal((await store.list()).some(item => item.id === mover.id && item.children?.length === 1), true);
});

test('a move into itself, into its own sub-command, past the depth limit, or breaking a workflow call is refused', async t => {
  const { store, shell } = setup(t);
  const top = await shell('위'), child = await shell('아래', { parentId: top.id });
  const body = { kind: 'shell', name: '위', shell: { source: 'inline', script: 'echo ok' }, once: { concurrent: true } };
  await assert.rejects(store.upsert({ ...body, id: top.id, parentId: top.id }), /자기 자신/);
  await assert.rejects(store.upsert({ ...body, id: top.id, parentId: child.id }), /자기 자신/);
  await assert.rejects(store.upsert({ ...body, id: top.id, parentId: 'nowhere0' }), /상위 Command를 찾을 수 없습니다/);
  const deep = await nest(store, shell, 8);
  await assert.rejects(store.upsert({ ...body, id: top.id, parentId: deep.id }), /8단계/);
  assert.equal((await store.get(top.id)).children.length, 1);
  // A workflow in a deep place may not call a deeper Command of another branch; moving the target there is refused and nothing changes.
  const other = await shell('다른');
  const hidden = await shell('숨은', { parentId: other.id });
  const caller = await store.upsert(flow('호출', hidden.id, { parentId: other.id }));
  await assert.rejects(store.upsert({ kind: 'shell', id: hidden.id, name: '숨은', shell: { source: 'inline', script: 'echo ok' }, once: { concurrent: true }, parentId: child.id }), /호출할 수 없습니다/);
  assert.equal((await store.subtree(other.id)).includes(hidden.id), true);
  void caller;
});

test('who a command may call: depth 0, the same depth, its own subtree, its parent', async t => {
  const { store, shell } = setup(t);
  const top = await shell('꼭대기');
  const other = await shell('다른꼭대기');
  const left = await shell('왼쪽', { parentId: top.id });
  const right = await shell('오른쪽', { parentId: top.id });
  const cousin = await shell('사촌', { parentId: other.id });
  const deep = await shell('손자', { parentId: left.id });
  const deeper = await shell('증손', { parentId: deep.id });
  const flat = flatten(await store.list());
  const yes = (caller, target) => canCall(flat, caller, target);
  assert.equal(yes(deeper.id, top.id), true, 'depth 0 is open to everyone');
  assert.equal(yes(deeper.id, other.id), true, 'the other depth-0 command too');
  assert.equal(yes(left.id, right.id), true, 'siblings share a depth');
  assert.equal(yes(left.id, cousin.id), true, 'the same depth under another parent');
  assert.equal(yes(top.id, deeper.id), true, 'a command may run anything inside itself');
  assert.equal(yes(deep.id, left.id), true, 'the parent one step up');
  assert.equal(yes(deeper.id, left.id), false, 'a grandparent that is not depth 0');
  assert.equal(yes(deeper.id, cousin.id), false, 'a command at another depth in another branch');
  assert.equal(yes(right.id, deep.id), false, 'a sibling does not reach inside the other');
  assert.equal(await store.allows(deeper.id, left.id), false);
  assert.equal(await store.allows(top.id, deep.id), true);
});

test('a workflow cannot be saved calling a command the rules forbid, and can call its own child', async t => {
  const { store, shell } = setup(t);
  const top = await shell('꼭대기');
  const other = await shell('옆');
  const hidden = await shell('숨은', { parentId: other.id });
  const child = await shell('안', { parentId: top.id });
  await assert.rejects(store.upsert(flow('넘침', hidden.id)), /호출할 수 없습니다/);
  const made = await store.upsert(flow('안을 실행', child.id, { parentId: top.id }));
  assert.equal((await store.get(top.id)).children.some(item => item.id === made.id), true);
  await assert.rejects(store.upsert({ id: 'abcdefgh', kind: 'shell', name: '너무깊음', parentId: (await nest(store, shell, 8)).id, shell: { source: 'inline', script: 'echo ok' } }), /8단계/);
});

async function nest(store, shell, depth) {
  let parent = await shell('층0');
  for (let level = 1; level < depth; level++) parent = await shell(`층${level}`, { parentId: parent.id });
  return parent;
}

test('deleting a parent deletes its sub-commands and their schedules, and a workflow that uses one blocks the delete', async t => {
  const { store, shell } = setup(t);
  const parent = await shell('부모');
  const child = await shell('자식', { parentId: parent.id });
  await store.upsertSchedule({ commandId: child.id, cron: '@daily' });
  await store.remove(parent.id);
  assert.equal(await store.get(child.id), null);
  assert.equal((await store.schedules()).length, 0);
  const kept = await shell('남김');
  const inside = await shell('씀', { parentId: kept.id });
  await store.upsert(flow('사용', inside.id, { parentId: kept.id }));
  await assert.rejects(store.remove(inside.id), /이 Command를 씁니다/);
  assert.equal((await store.get(inside.id)).name, '씀');
});

test('a workflow runs a command stored inside it, and a hand-written step outside the rules fails', { skip: process.platform === 'win32' }, async t => {
  const { root, store, shell } = setup(t);
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  const until = async check => { const end = Date.now() + 10000; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 25)); } throw new Error('timed out'); };
  const parent = await shell('부모');
  const child = await shell('자식', { parentId: parent.id, shell: { source: 'inline', script: 'echo from-child', cwd: root } });
  const made = await store.upsert(flow('안을 실행', child.id, { parentId: parent.id }));
  const started = await executor.start(made.id);
  const done = await until(async () => { const now = await store.run(made.id, started.id); return now?.status !== 'running' && now; });
  assert.equal(done.status, 'done', done.error);
  assert.match(await store.readOutput(child.id, (await store.runs(child.id))[0].id), /from-child/);
  const other = await shell('옆');
  const mid = await shell('가운데', { parentId: other.id });
  const hidden = await shell('숨은', { parentId: mid.id });
  const roots = await store.list();
  const walk = list => { for (const item of list) { if (item.id === made.id) item.workflow.nodes.find(node => node.type === 'command').commandId = hidden.id; if (item.children) walk(item.children); } };
  walk(roots);
  writeFileSync(path.join(root, 'commands.json'), JSON.stringify(roots));
  const reloaded = createSchedulerStore({ root });
  const again = createExecutor({ store: reloaded, host, pollMs: 20 });
  t.after(() => again.shutdown());
  const second = await again.start(made.id);
  const failed = await until(async () => { const now = await reloaded.run(made.id, second.id); return now?.status !== 'running' && now; });
  assert.equal(failed.status, 'failed');
  assert.match(failed.nodes?.a?.error ?? failed.error ?? '', /호출할 수 없습니다/);
});
