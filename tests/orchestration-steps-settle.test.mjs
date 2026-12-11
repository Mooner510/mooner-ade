// A task that closes leaves no step waiting: whoever closes it (the orchestrator's task_upsert, a merge of two jobs, its runner's task_done), the steps
// left to do are skipped and marked as left (unmarked), one being done is done (done) or skipped (failed, cancelled). Seen in a real ledger: 3 of 124 tasks
// closed by the orchestrator kept "todo"/"doing" steps that the work screen drew as still waiting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { settleSteps } from '../apps/local-server/src/orchestration/ledger.js';

const states = task => task.steps.map(step => `${step.text}:${step.state}${step.unmarked ? ':left' : ''}${step.kind ? `:${step.kind}` : ''}`);

test('settleSteps: done finishes the step being done; failed and cancelled skip it; steps nobody started are skipped as left; a review stays', () => {
  const make = () => ({ steps: [{ text: 'a', state: 'done' }, { text: 'b', state: 'doing' }, { text: 'c', state: 'todo' }, { text: 'd', state: 'skipped' }, { text: 'r', state: 'todo', kind: 'review' }] });
  const done = make();
  assert.deepEqual(settleSteps(done, 'done'), ['c']);
  assert.deepEqual(states(done), ['a:done', 'b:done', 'c:skipped:left', 'd:skipped', 'r:todo:review']);
  for (const status of ['cancelled', 'failed']) {
    const task = make();
    assert.deepEqual(settleSteps(task, status), ['b', 'c']);
    assert.deepEqual(states(task), ['a:done', 'b:skipped:left', 'c:skipped:left', 'd:skipped', 'r:todo:review']);
  }
});

test('the orchestrator cancelling a task leaves no step open, and it is told which steps were left', async t => {
  const r = await orchRig(t), id = r.entry.id;
  const made = await r.call('task_upsert', { title: '회의 정리본', steps: [{ text: '정리본 찾기', state: 'doing' }, { text: '보고서로 올리기' }] });
  const closed = await r.call('task_upsert', { task: made.task, status: 'cancelled', summary: '잘못 쓴 요청이라 중단' });
  assert.deepEqual(closed.skipped_steps, ['정리본 찾기', '보고서로 올리기']);
  assert.match(closed.skipped_note, /skipped/);
  const [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(states(task), ['정리본 찾기:skipped:left', '보고서로 올리기:skipped:left']);
});

test('the orchestrator closing a task done finishes the step being done and skips the rest; a later change does not settle again', async t => {
  const r = await orchRig(t), id = r.entry.id;
  const made = await r.call('task_upsert', { title: '프리셋 버튼', steps: [{ text: '원인 확인', state: 'doing' }, { text: '수정' }, { text: 'PR' }] });
  const closed = await r.call('task_upsert', { task: made.task, status: 'done', summary: '다른 PR에서 함께 고침' });
  assert.deepEqual(closed.skipped_steps, ['수정', 'PR']);
  let [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(states(task), ['원인 확인:done', '수정:skipped:left', 'PR:skipped:left']);
  // A change to the closed task (its summary) is not a close: nothing is said about steps again.
  const again = await r.call('task_upsert', { task: made.task, summary: '다른 PR #497에서 함께 고침' });
  assert.equal(again.skipped_steps, undefined);
  // Opened again for more of the same work: the old steps stay as they closed, new ones go below.
  await r.call('task_upsert', { task: made.task, status: 'active', steps: [{ text: '원인 확인', state: 'done' }, { text: '수정', state: 'skipped' }, { text: 'PR', state: 'skipped' }, { text: '다시 확인' }] });
  [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(task.steps.map(step => `${step.text}:${step.state}`), ['원인 확인:done', '수정:skipped', 'PR:skipped', '다시 확인:todo']);
});

test('a task folded into another (two jobs merged) is cancelled with no step open; its open steps go on in the other', async t => {
  const r = await orchRig(t), id = r.entry.id;
  const from = await r.call('task_upsert', { title: '가', steps: [{ text: '하나', state: 'doing' }, { text: '둘' }] });
  const into = await r.call('task_upsert', { title: '나', steps: [{ text: '셋' }] });
  await r.ledger.fold(id, from.task, into.task);
  const ledger = await r.store.ledger(id), a = ledger.tasks.find(task => task.id === from.task), b = ledger.tasks.find(task => task.id === into.task);
  assert.equal(a.status, 'cancelled');
  assert.ok(a.steps.every(step => step.state === 'skipped'));
  assert.deepEqual(b.steps.map(step => `${step.text}:${step.state}`), ['셋:todo', '하나:doing', '둘:todo']);
});

test('tasks closed before closing settled their steps are settled by the sweep, once; open tasks and an open review are left alone', async t => {
  const r = await orchRig(t), id = r.entry.id;
  const open = await r.call('task_upsert', { title: '열린 일', steps: [{ text: '하는 중', state: 'doing' }, { text: '할 일' }] });
  const done = await r.call('task_upsert', { title: '끝난 일', steps: [{ text: '확인' }] });
  const cancelled = await r.call('task_upsert', { title: '취소한 일', steps: [{ text: '찾기' }] });
  // As an older app left them: closed with steps still open (the ledger is written directly, as it was on disk).
  await r.store.mutate(id, ledger => {
    const a = ledger.tasks.find(task => task.id === done.task), b = ledger.tasks.find(task => task.id === cancelled.task);
    Object.assign(a, { status: 'done', closedAt: 1 }); a.steps = [{ text: '원인', state: 'doing' }, { text: '수정', state: 'todo' }, { text: '건넘', state: 'skipped', unmarked: true }, { text: '검수', state: 'todo', kind: 'review' }];
    Object.assign(b, { status: 'cancelled', closedAt: 1 }); b.steps = [{ text: '찾기', state: 'doing' }, { text: '올리기', state: 'todo' }];
  });
  await r.ledger.sweep();
  const ledger = await r.store.ledger(id), find = taskId => ledger.tasks.find(task => task.id === taskId);
  assert.deepEqual(states(find(done.task)), ['원인:done', '수정:skipped:left', '건넘:skipped:left', '검수:todo:review']);
  assert.deepEqual(states(find(cancelled.task)), ['찾기:skipped:left', '올리기:skipped:left']);
  assert.deepEqual(states(find(open.task)), ['하는 중:doing', '할 일:todo']);
  // Nothing left to settle: the ledger is not written again.
  const rev = (await r.store.ledger(id)).rev;
  await r.ledger.sweep();
  assert.equal((await r.store.ledger(id)).rev, rev);
});
