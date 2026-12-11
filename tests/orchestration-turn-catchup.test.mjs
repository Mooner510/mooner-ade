// A runner's turn that ended must never be left unheard, and a task nobody works on must never stay "in progress" in silence.
// Seen in a real ledger (2026-12-11): ADE restarted while four runners worked. Their agents kept running in the pty-host and the new server opened their
// chats by itself (index.js adoptChats) before the runners module looked at them, so it never followed them: every turn end after that was dropped
// (not counted, not parked, not told). Two tasks stayed active for good, one with a step "doing" whose runner had long finished, the other with all its
// steps done. The stuck check did not see them either: it only counted tasks whose runners were all retired.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NEGLECT, STUCK } from '../apps/local-server/src/orchestration/blocked.js';
import { orchRig } from './orchestration-helpers.mjs';

const MINUTE = 60_000;
const ledgerOf = r => r.store.ledger(r.entry.id);
const runnerOf = async (r, id) => (await ledgerOf(r)).runners.find(item => item.id === id);
const taskOf = async (r, id) => (await ledgerOf(r)).tasks.find(item => item.id === id);
const told = r => r.chat.sent.map(item => item.text).join('\n');
const asks = async r => (await r.route('orch/inbox', { id: r.entry.id })).asks;

// What a restart leaves: the ledger says the runner is live, and its chat is open (the server opened it because its agent kept running), but this server
// has never followed it. Made from a runner that was parked (its chat closed, its follow dropped) and opened again the way adoptChats does.
async function restarted(r, runnerId) {
  await r.call('runner_close', { runner: runnerId });
  const runner = await runnerOf(r, runnerId), project = r.projects.get(runner.projectId);
  await r.store.mutate(r.entry.id, ledger => { const item = ledger.runners.find(found => found.id === runnerId); item.state = 'live'; delete item.closedAt; });
  const chat = r.fakeChat(project, runner.chatId);
  await chat.setRole('runner', r.entry.id);
  return chat;
}

test('a turn that ended while the server was not following the chat is handled once it is: counted, parked when done, told to the orchestrator', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '범위 표 채우기', new_task: { title: '범위 표 채우기', steps: ['조사', '판정'] } });
  const chat = await restarted(r, start.runner);
  const before = (await runnerOf(r, start.runner)).turns ?? 0;
  // Its task_done failed while the server restarted (seen: "connection refused", then "no such tool"), and its turn ended with words only.
  const end = chat.answer('범위 표 판정은 완료다. 하지만 task_done 호출이 실패해서 오케스트레이터에게 알리지 못했다.');
  // The server hears the end, but it does not follow this chat: before the fix this was the end of it.
  r.runners.onChatEvent('p-allowed', start.runner, end);
  await r.settled();
  assert.equal((await runnerOf(r, start.runner)).turns ?? 0, before, 'an end of a chat nobody follows is not heard as it comes');
  // The start of the server (recover) follows it and handles the end it missed.
  await r.runners.recover();
  await r.until(async () => ((await runnerOf(r, start.runner)).turns ?? 0) > before);
  const runner = await runnerOf(r, start.runner);
  assert.equal(runner.turns, before + 1, 'counted once');
  assert.equal(runner.lastResultAt, end.at);
  await r.until(async () => { await r.fire(); return /sent no task_done and its task "범위 표 채우기" is still open/.test(told(r)); });
  assert.match(told(r), /Its last words: "범위 표 판정은 완료다/);
  // Again: nothing new to catch up, nothing counted twice.
  await r.runners.recover(); await r.runners.tick(); await r.settled();
  assert.equal((await runnerOf(r, start.runner)).turns, before + 1, 'not counted twice');
  // From now on its turns are followed as they come.
  chat.work();
  const next = chat.answer('이어서 끝냈다.');
  r.runners.onChatEvent('p-allowed', start.runner, next);
  await r.until(async () => (await runnerOf(r, start.runner)).turns === before + 2);
  assert.equal((await runnerOf(r, start.runner)).turns, before + 2);
});

test('a chat the server opens after the start (its agent kept running) is followed on the next tick, and a runner that reported done is parked', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '전수 대조', new_task: { title: '전수 대조' } });
  await r.runners.recover(); // the server started before the chat was opened
  const chat = await restarted(r, start.runner);
  chat.work();
  // It reported done with task_done (a tool call reaches the server whoever follows the chat), then its turn ended unheard.
  await (await r.runnerCall(r, start.runner))('task_done', { check: [], status: 'done', summary: '인용 6855개 전수 대조 완료' });
  const end = chat.answer('끝났습니다.');
  r.runners.onChatEvent('p-allowed', start.runner, end);
  await r.settled();
  assert.equal((await runnerOf(r, start.runner)).state, 'live', 'not heard yet: it stays live, holding a place');
  await r.runners.tick();
  await r.until(async () => (await runnerOf(r, start.runner)).state === 'parked');
  assert.equal((await runnerOf(r, start.runner)).state, 'parked', 'its end is handled: done and quiet, it is parked');
  assert.equal((await taskOf(r, start.task)).status, 'done');
});

test('a turn under way is not caught up, and an end the server already handles is not counted twice', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '긴 일', new_task: { title: '긴 일' } });
  const chat = r.chatAt('p-allowed', start.runner);
  chat.work();
  await r.runners.tick();
  assert.equal((await runnerOf(r, start.runner)).turns ?? 0, 0, 'working: its turn is not over');
  const end = chat.answer('한 단계 끝.');
  r.runners.onChatEvent('p-allowed', start.runner, end);
  await r.runners.tick(); // while the live end is being handled
  await r.until(async () => (await runnerOf(r, start.runner)).turns === 1);
  await r.runners.tick(); await r.settled();
  assert.equal((await runnerOf(r, start.runner)).turns, 1);
});

test('a task whose runners all rest is told to the orchestrator after the idle time and goes to the user when nothing moves; its "doing" step is not shown in progress', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: 'code-review 범위', new_task: { title: '아카이브 수집 온전성 개선', steps: ['code-review 범위 표 세우고 조사·수록', 'code-review 범위 표 판정'] } });
  const chat = r.chatAt('p-allowed', start.runner), call = await r.runnerCall(r, start.runner);
  chat.work();
  await call('task_step', { step: 1, state: 'doing' });
  // While it works the step is in progress on the board.
  let board = await r.route('orch/board', { id: r.entry.id });
  assert.equal(board.tasks.find(item => item.id === start.task).steps[0].state, 'doing');
  // Its turn ends with no task_done: the runner rests (live, idle), the task stays active.
  r.runners.onChatEvent('p-allowed', start.runner, chat.answer('작업자 둘이 끝나면 이어서 하겠습니다.'));
  await r.until(async () => (await runnerOf(r, start.runner)).turns === 1);
  await r.fire();
  board = await r.route('orch/board', { id: r.entry.id });
  const shown = board.tasks.find(item => item.id === start.task).steps[0];
  assert.deepEqual([shown.state, shown.stopped], ['todo', true], 'nobody works on it: not shown 진행 중');
  assert.equal((await taskOf(r, start.task)).steps[0].state, 'doing', 'the ledger keeps what the runner marked');
  // Before the fix the sweep skipped it: its runner is live, not retired.
  r.tick(NEGLECT.idleMinutes * MINUTE - MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.equal((await taskOf(r, start.task)).neglectedAt, undefined, 'not before the idle time');
  const sent = r.chat.sent.length;
  r.tick(MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.equal((await taskOf(r, start.task)).neglectedAt, r.now());
  assert.ok(r.chat.sent.length > sent);
  assert.match(told(r), /the task "아카이브 수집 온전성 개선" has been open for 30 minutes and none of its runners works on it/);
  assert.match(told(r), /Steps still open: "code-review 범위 표 세우고 조사·수록", "code-review 범위 표 판정"/);
  // The orchestrator left it: after STUCK.minutes the user is asked (a card), once.
  r.tick(STUCK.minutes * MINUTE);
  await r.blocked.sweep(); await r.fire();
  const task = await taskOf(r, start.task);
  assert.deepEqual([task.status, task.blockedOn?.kind], ['waiting', 'user_decision']);
  const [card] = await asks(r);
  assert.match(card.question ?? card.what ?? '', /할 단계 2개가 남았는데 일하는 러너 없이 멈춰 있어요/);
  assert.deepEqual(card.options.map(option => option.label), ['이어서 진행', '닫기']);
  r.tick(STUCK.minutes * MINUTE);
  await r.blocked.sweep();
  assert.equal((await asks(r)).length, 1, 'asked once');
});

test('a task whose steps are all done but which was left open, with its runner resting, is caught the same way', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '병합', new_task: { title: '아카이브 실제 조회율 올리기', steps: ['PR 검사', 'master에 병합'] } });
  const chat = r.chatAt('p-allowed', start.runner), call = await r.runnerCall(r, start.runner);
  chat.work();
  await call('task_step', { step: 1, state: 'done' }); await call('task_step', { step: 2, state: 'done' });
  r.runners.onChatEvent('p-allowed', start.runner, chat.answer('PR #607을 병합했습니다. 보드에 알리지 못했습니다.'));
  await r.until(async () => (await runnerOf(r, start.runner)).turns === 1);
  r.tick(NEGLECT.idleMinutes * MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.match(told(r), /"아카이브 실제 조회율 올리기" has been open for 30 minutes and none of its runners works on it.*All its steps are marked, but it is still open/);
});

test('a task with a runner at work, or one that asks the user, or one the orchestrator changed, is not called stopped', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '오래 걸리는 일', new_task: { title: '오래 걸리는 일', steps: ['빌드'] } });
  const chat = r.chatAt('p-allowed', start.runner);
  chat.work();
  r.tick(2 * NEGLECT.idleMinutes * MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.equal((await taskOf(r, start.task)).neglectedAt, undefined, 'a runner at work');
  // Told once, then the orchestrator changes the task: the mark is gone and the clock starts again.
  chat.rest();
  r.tick(NEGLECT.idleMinutes * MINUTE);
  await r.blocked.sweep();
  assert.equal((await taskOf(r, start.task)).neglectedAt, r.now());
  await r.call('task_upsert', { task: start.task, steps: [{ text: '빌드', state: 'doing' }] });
  assert.equal((await taskOf(r, start.task)).neglectedAt, undefined);
  r.tick(STUCK.minutes * MINUTE);
  await r.blocked.sweep();
  assert.equal((await taskOf(r, start.task)).status, 'active', 'not asked: the orchestrator moved it');
});
