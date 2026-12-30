// A task's steps as the work screen's 단계 tab reads them: who each is given to (owner), one line on what is done in it (note), the user's check of a
// result as a step of its own (kind review) that only the user's answer ends, steps nobody started not shown as done, and a runner's live subagents.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { markSeen, unreadOf } from '../apps/local-server/src/orchestration/seen.js';
import { liveSubagents } from '../apps/local-server/src/orchestration/subagents.js';

const states = task => task.steps.map(step => `${step.text}:${step.state}${step.kind ? `:${step.kind}` : ''}`);

test('steps are given to the runner that takes the task, carry a note, and keep both when the orchestrator sends the list again', async t => {
  const r = await orchRig(t), id = r.entry.id;
  const made = await r.call('runner_start', { project: r.allowed, task: '로그인 화면', new_task: { title: '로그인', steps: ['화면', '시험'] } });
  let [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(task.steps.map(step => step.owner), [made.runner, made.runner], 'the runner given the task alone has its steps before it marks one');
  const me = await r.runnerCall(r, made.runner);
  await me('task_step', { step: 1, state: 'doing', note: '로그인 폼을 새 컴포넌트로 옮기는 중' });
  await me('task_step', { step: 1, note: '폼을 옮겼고 검증 문구만 남음' });
  await assert.rejects(me('task_step', { step: 1 }), { code: 'INVALID_INPUT' }, 'a step needs a state or a note');
  await assert.rejects(me('task_step', { step: 2, state: 'doing', note: 'x'.repeat(400) }), { code: 'INVALID_INPUT' }, 'a note is one line');
  await me('task_step', { add: '접근성 점검', state: 'doing', note: '탭 순서 확인' });
  [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(task.steps.map(step => [step.text, step.state, step.note ?? '']), [['화면', 'doing', '폼을 옮겼고 검증 문구만 남음'], ['시험', 'todo', ''], ['접근성 점검', 'doing', '탭 순서 확인']]);
  assert.equal(task.steps[2].owner, made.runner);
  // The orchestrator sends the whole list again (one renamed, one new): the steps it names again keep who has them and what they say.
  await r.call('task_upsert', { task: task.id, steps: [{ text: '화면', state: 'doing' }, { text: '시험 추가' }, { text: '접근성 점검', state: 'doing' }] });
  [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(task.steps.map(step => [step.text, step.owner ?? '', step.note ?? '']), [['화면', made.runner, '폼을 옮겼고 검증 문구만 남음'], ['시험 추가', '', ''], ['접근성 점검', made.runner, '탭 순서 확인']]);
  // runner_send with steps on the task: the new steps are that runner's.
  await me('task_done', { check: [], summary: '중간 보고' });
  await r.call('runner_send', { runner: made.runner, message: '병합해 주세요', task_id: task.id, steps: ['병합'] });
  [task] = (await r.store.ledger(id)).tasks;
  assert.equal(task.steps.find(step => step.text === '병합').owner, made.runner);
});

test('a result with something to check is a review step until the user checks it; one with nothing to check asks nothing', async t => {
  const r = await orchRig(t), id = r.entry.id;
  await r.store.seen(id);
  const made = await r.call('runner_start', { project: r.allowed, task: '설정 화면', new_task: { title: '설정', steps: ['구현', '정리'] } });
  const me = await r.runnerCall(r, made.runner);
  await me('task_step', { step: 1, state: 'doing' });
  r.tick(1000);
  await me('task_done', { summary: '설정 화면을 바꿨습니다.', check: ['설정 > 일반 화면에서 새 토글 확인'] });
  let [task] = (await r.store.ledger(id)).tasks;
  assert.equal(task.status, 'done');
  assert.deepEqual(states(task), ['구현:done', '정리:skipped', '설정 > 일반 화면에서 새 토글 확인:todo:review'], 'the step it was on is done, the one nobody started is skipped, the check is the user\'s step');
  assert.equal(task.steps[2].owner, 'user');
  // The orchestrator reads that the result waits for the user's check.
  assert.match(JSON.stringify(await r.call('overview')), /"user_check":"open"/);
  // Opening the result reads its reports, and 모두 읽음 reads everything else: neither checks it.
  assert.deepEqual((await r.route('orch/seen', { id, all: true })).unread.tasks, [task.id], '모두 읽음 leaves a result still to check');
  [task] = (await r.store.ledger(id)).tasks;
  assert.equal(task.steps[2].state, 'todo');
  // 확인함 names it: the step is done and the result is no longer new.
  assert.deepEqual((await r.route('orch/seen', { id, tasks: [task.id] })).unread.tasks, []);
  [task] = (await r.store.ledger(id)).tasks;
  assert.equal(task.steps[2].state, 'done');

  // Nothing to check ([]): no review step, and 모두 읽음 clears it.
  const other = await r.call('runner_start', { project: r.allowed, task: '오타', new_task: { title: '오타 수정', steps: ['고치기'] } });
  const you = await r.runnerCall(r, other.runner);
  r.tick(1000);
  await you('task_done', { summary: '오타를 고쳤습니다.', check: [] });
  const typo = (await r.store.ledger(id)).tasks.find(item => item.title === '오타 수정');
  assert.ok(!typo.steps.some(step => step.kind === 'review'));
  assert.deepEqual((await r.route('orch/seen', { id, all: true })).unread.tasks, []);
});

test('the review step is the user\'s: a runner cannot mark it, the orchestrator cannot drop it, a new result replaces it', async t => {
  const r = await orchRig(t), id = r.entry.id;
  const made = await r.call('runner_start', { project: r.allowed, task: '문서', new_task: { title: '문서', steps: ['쓰기'] } });
  const me = await r.runnerCall(r, made.runner);
  await me('task_done', { summary: '문서를 썼습니다.', check: ['docs/A.md 읽어 보기'] });
  let [task] = (await r.store.ledger(id)).tasks;
  // A follow-up opens the task again: the old check goes with the old result, and the new close brings its own.
  await r.call('runner_send', { runner: made.runner, message: '표를 더해 주세요', task_id: task.id, steps: ['표 추가'] });
  [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(states(task), ['쓰기:skipped', 'docs/A.md 읽어 보기:skipped:review', '표 추가:todo']);
  await assert.rejects(me('task_step', { step: 2, state: 'done' }), { code: 'INVALID_INPUT' }, 'a runner does not end the user\'s check');
  await me('task_step', { step: 3, state: 'doing' });
  await me('task_done', { summary: '표를 더했습니다.', check: ['docs/A.md 표 확인'] });
  [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(states(task).slice(-2), ['표 추가:done', 'docs/A.md 표 확인:todo:review']);
  // The orchestrator rewrites the list without it: the open review stays (it ends with the user's answer only).
  await r.call('task_upsert', { task: task.id, steps: [{ text: '쓰기', state: 'done' }, { text: '표 추가', state: 'done' }] });
  [task] = (await r.store.ledger(id)).tasks;
  assert.deepEqual(states(task), ['쓰기:done', '표 추가:done', 'docs/A.md 표 확인:todo:review']);
  // The runner reads it as not its own.
  const text = await r.ledger.stepsText(id, task.id);
  assert.match(text, /3\. \[ \] the user's check of the result \(not yours\): docs\/A\.md 표 확인/);
});

test('the orchestrator is told which steps a closed task left unstarted, so it decides whether that work is still to do', async t => {
  const r = await orchRig(t), id = r.entry.id;
  const made = await r.call('runner_start', { project: r.allowed, task: '빌드', new_task: { title: '빌드', steps: ['빌드', '배포 확인'] } });
  const me = await r.runnerCall(r, made.runner);
  await me('task_step', { step: 1, state: 'doing' });
  await me('task_done', { summary: '빌드했습니다.', check: [] });
  r.runners.onChatEvent('p-allowed', made.runner, r.chatAt('p-allowed', made.runner).answer('빌드했습니다.'));
  const heard = () => r.chat.sent.find(item => /never started/.test(item.text));
  await r.until(async () => { await r.settled(); await r.fire(); return heard(); });
  const told = heard();
  assert.ok(told, 'the orchestrator is told');
  assert.match(told.text, /"배포 확인" were never started, so the board shows them skipped, not done/);
});

test('a "모두 읽음" from an older window still leaves a result to check (seen.js on its own)', () => {
  const T = 1000, review = { text: 'PR 확인', state: 'todo', kind: 'review', owner: 'user' };
  const ledger = { reports: [], tasks: [{ id: 'a', status: 'done', closedAt: T + 1, steps: [review] }, { id: 'b', status: 'done', closedAt: T + 2, steps: [] }] };
  const seen = markSeen(ledger, { since: T, reports: {}, tasks: {} }, { all: true });
  assert.deepEqual(unreadOf(ledger, seen).tasks, ['a']);
});

test('a runner\'s live subagents: what each was given, its model, what it does now; a finished one is not listed', () => {
  const events = [
    { kind: 'message', blocks: [{ type: 'tool_use', id: 'call-1', name: 'Agent', input: { description: '테스트 파일 찾기', model: 'haiku', prompt: '...' } }, { type: 'tool_use', id: 'call-2', name: 'Agent', input: { description: '문서 읽기' } }] },
    { kind: 'task', phase: 'start', toolUseId: 'call-1', description: '테스트 파일 찾기', agentType: 'Explore' },
    { kind: 'task', phase: 'start', toolUseId: 'call-2', description: '문서 읽기', agentType: '' },
    { kind: 'task', phase: 'progress', toolUseId: 'call-1', activity: 'Searching tests/**' },
    { kind: 'task', phase: 'progress', toolUseId: 'call-1', activity: 'Reading tests/a.test.mjs' },
    { kind: 'task', phase: 'end', toolUseId: 'call-2', status: 'completed' },
  ];
  assert.deepEqual(liveSubagents(events, ['call-1']), [{ id: 'call-1', text: '테스트 파일 찾기', type: 'Explore', model: 'haiku', now: 'Reading tests/a.test.mjs' }]);
  assert.deepEqual(liveSubagents(events, ['call-2']), [{ id: 'call-2', text: '문서 읽기' }], 'no model named: it runs on the runner\'s own');
  assert.deepEqual(liveSubagents(events, []), []);
  assert.deepEqual(liveSubagents(events, ['gone']), [{ id: 'gone', text: '' }], 'one whose start is not in the events is still counted');
});
