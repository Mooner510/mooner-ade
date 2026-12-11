// Why a task waits (docs/ORCHESTRATOR.md, "멈춘 이유"): `blocked_on` on a task, set by the orchestrator (task_upsert) or by a runner (task_done). What only the
// user can do or decide is a card in 확인 필요, a time or someone else's answer is a recheck ADE queues, and a task that waits for nothing is marked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BLOCKED } from '../apps/local-server/src/orchestration/ledger.js';
import { NEGLECT, STUCK } from '../apps/local-server/src/orchestration/blocked.js';
import { QUEUE } from '../apps/local-server/src/orchestration/queue.js';
import { toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { ORCHESTRATOR_PROMPT, RUNNER_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { orchNotice } from '../apps/web/src/orchestration/notify.ts';
import { orchRig } from './orchestration-helpers.mjs';

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const iso = at => new Date(at).toISOString();
const task = async (r, id) => (await r.store.ledger(r.entry.id)).tasks.find(item => item.id === id);
const asks = async r => (await r.route('orch/inbox', { id: r.entry.id })).asks;
const made = (r, title = '뱃지 쇼케이스') => r.call('task_upsert', { title }).then(answer => answer.task);
const notices = r => r.changes.flat();
const told = r => r.chat.sent.map(item => item.text).join('\n');
const rechecks = async r => (await r.queue.board(r.entry.id)).filter(job => job.tool === 'task_recheck');

test('blocked_on: the tools say it, the kinds are checked, and it goes with status waiting', async t => {
  const r = await orchRig(t);
  const upsert = toolsFor('orchestrator').find(tool => tool.name === 'task_upsert'), done = toolsFor('runner').find(tool => tool.name === 'task_done');
  assert.deepEqual(upsert.inputSchema.properties.blocked_on.anyOf[0].properties.kind.enum, ['user_decision', 'user_action', 'until_time', 'external', 'error']);
  assert.deepEqual(done.inputSchema.properties.blocked_on.properties.kind.enum, BLOCKED.kinds);
  assert.match(upsert.description, /blocked_on/);
  assert.match(done.description, /the task then stays open on the board with that reason/);
  assert.match(ORCHESTRATOR_PROMPT, /## Tasks that stop/);
  assert.match(RUNNER_PROMPT, /call task_done with blocked_on/);

  const id = await made(r);
  for (const wrong of [{ kind: 'sleeping', what: 'x' }, { kind: 'user_action' }, { kind: 'user_action', what: '' }, { kind: 'until_time', what: 'x' }, { kind: 'until_time', what: 'x', recheck_at: 'soon' },
    { kind: 'until_time', what: 'x', recheck_at: iso(r.now() - HOUR) }, { kind: 'user_action', what: 'x', recheck_at: iso(r.now() + HOUR) }, { kind: 'external', what: 'x', recheck_at: iso(r.now() + (QUEUE.maxDays + 1) * 24 * HOUR) },
    { kind: 'user_decision', summary: '근거 한 줄', what: 'x', options: ['only one'] }, 'text', [], 7]) await assert.rejects(r.call('task_upsert', { task: id, blocked_on: wrong }), { code: 'INVALID_INPUT' }, JSON.stringify(wrong));
  await assert.rejects(r.call('task_upsert', { task: id, status: 'active', blocked_on: { kind: 'user_action', what: 'x' } }), { code: 'INVALID_INPUT' }, 'waiting is what it means');
  assert.equal((await task(r, id)).blockedOn, undefined, 'nothing was kept of a refused one');

  const set = await r.call('task_upsert', { task: id, blocked_on: { kind: 'error', what: '로그인이 만료됨' } });
  assert.deepEqual([set.status, set.blocked_on.kind, set.blocked_on.what], ['waiting', 'error', '로그인이 만료됨']);
  assert.equal((await task(r, id)).blockedOn.since, r.now());
  assert.equal((await r.call('overview')).tasks[0].blocked_on.what, '로그인이 만료됨', 'overview gives it back');
  assert.equal((await asks(r)).length, 0, 'an error is nobody\'s card');
  assert.equal((await rechecks(r)).length, 0, 'and has nothing to look at again');

  // Another status ends the wait; null ends it too; a closed task does not wait.
  assert.equal((await r.call('task_upsert', { task: id, status: 'active' })).blocked_on, undefined);
  assert.equal((await task(r, id)).blockedOn, undefined);
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'error', what: '다시' } });
  await r.call('task_upsert', { task: id, blocked_on: null });
  assert.deepEqual([(await task(r, id)).blockedOn, (await task(r, id)).status], [undefined, 'waiting'], 'cleared; the status is the orchestrator\'s to set');
  await r.call('task_upsert', { task: id, status: 'done', summary: '끝' });
  await assert.rejects(r.call('task_upsert', { task: id, blocked_on: { kind: 'error', what: 'x' } }), { code: 'CLOSED' });

  // A ledger from before blocked_on has none of it, and reads and draws the same.
  const old = await made(r, '예전 작업');
  await r.store.mutate(r.entry.id, ledger => { ledger.tasks.find(item => item.id === old).status = 'waiting'; });
  const board = await r.route('orch/board', { id: r.entry.id });
  assert.deepEqual([board.tasks.find(item => item.id === old).status, board.tasks.find(item => item.id === old).blockedOn], ['waiting', undefined]);
});

test('user_action: a card in 확인 필요 with a done button; the click ends the wait and reaches the orchestrator as the user\'s word', async t => {
  const r = await orchRig(t);
  const id = await made(r);
  r.changes.length = 0;
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'user_action', what: '에디터에서 뱃지를 눈으로 확인' } });
  assert.deepEqual(notices(r), [{ kind: 'needs', orchId: r.entry.id, title: '오케', reason: 'action', detail: '에디터에서 뱃지를 눈으로 확인' }]);
  assert.deepEqual(orchNotice(notices(r)[0]), { title: '오케 - 직접 할 일', body: '에디터에서 뱃지를 눈으로 확인', sound: 'attention' });
  const [card] = await asks(r);
  assert.deepEqual([card.kind, card.task, card.question, card.from, card.options], ['action', '뱃지 쇼케이스', '에디터에서 뱃지를 눈으로 확인', { kind: 'orchestrator' }, []]);
  assert.equal(await r.inbox.count(r.entry.id), 1, 'it counts on the mode switch and the title');
  // The same wait said again is one card.
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'user_action', what: '에디터에서 뱃지를 눈으로 확인' } });
  assert.equal((await asks(r)).length, 1);

  for (const wrong of [[], ['done', 'done'], ['  ']]) await assert.rejects(r.route('orch/ask/answer', { id: r.entry.id, ask: card.id, answer: wrong }), { code: 'INVALID_INPUT' });
  await r.route('orch/ask/answer', { id: r.entry.id, ask: card.id, answer: ['done'] });
  assert.deepEqual([(await task(r, id)).status, (await task(r, id)).blockedOn], ['active', undefined], 'the task goes on');
  assert.deepEqual(await asks(r), []);
  const answer = r.chat.sent.at(-1).text;
  assert.match(answer, /^> The task "뱃지 쇼케이스" waited for you to do this: 에디터에서 뱃지를 눈으로 확인/);
  assert.match(answer, /Done\. I did it: go on with the task\.$/);
  assert.equal(r.chat.sent.at(-1).by, undefined, 'it is the user\'s own message, not an ADE notice');
  await assert.rejects(r.route('orch/ask/answer', { id: r.entry.id, ask: card.id, answer: ['done'] }), { code: 'NOT_FOUND' }, 'once');

  // Closing the card without doing it ends the wait as well, and the orchestrator is told it was closed.
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'user_action', what: '토큰 입력' } });
  const [second] = await asks(r);
  await r.route('orch/ask/dismiss', { id: r.entry.id, ask: second.id });
  assert.equal((await task(r, id)).blockedOn, undefined);
  assert.match(r.chat.sent.at(-1).text, /The user closed your question/);

  // The user's own words instead of "done" are an answer too: the orchestrator reads them as what they did instead.
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'user_action', what: '토큰 입력', steps: [{ text: '설정에서 토큰을 넣는다' }] } });
  const [third] = await asks(r);
  assert.equal(third.steps?.[0]?.text, '설정에서 토큰을 넣는다', 'the steps of the card are kept');
  await r.route('orch/ask/answer', { id: r.entry.id, ask: third.id, answer: ['토큰이 없어서 못 해요. 대신 키로 할게요'] });
  assert.equal((await task(r, id)).blockedOn, undefined);
  assert.match(r.chat.sent.at(-1).text, /I did not simply do it\. Instead: 토큰이 없어서 못 해요/);

  // What the user was asked does not vanish by another action: clearing it, changing its kind or going on is refused until the user answers.
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'user_action', what: '또 하나' } });
  for (const change of [{ blocked_on: null }, { status: 'active' }, { blocked_on: { kind: 'external', what: '답장' } }]) await assert.rejects(r.call('task_upsert', { task: id, ...change }), { code: 'CONFLICT' }, JSON.stringify(change));
  assert.equal((await asks(r)).length, 1, 'the card stays');
  // Only when the user told the orchestrator in chat, and it says what, the wait ends and the card goes without a word to itself.
  const before = r.chat.sent.length;
  await r.call('task_upsert', { task: id, blocked_on: null, user_said: '했다고 말했어요' });
  assert.deepEqual(await asks(r), []);
  assert.equal(r.chat.sent.length, before);
});

test('user_decision: a question card with the choices, and the answer reaches the orchestrator', async t => {
  const r = await orchRig(t);
  const id = await made(r, '배포 방식');
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'user_decision', summary: '근거 한 줄', what: '어느 브랜치로 올릴까요?', options: [{ label: 'develop', description: '권장' }, { label: 'main' }] } });
  const [card] = await asks(r);
  assert.deepEqual([card.kind, card.task, card.options.map(option => option.label)], ['question', '배포 방식', ['develop', 'main']]);
  await r.route('orch/ask/answer', { id: r.entry.id, ask: card.id, answer: ['develop'] });
  assert.match(r.chat.sent.at(-1).text, /어느 브랜치로 올릴까요\?\n\ndevelop$/);
  assert.equal((await task(r, id)).status, 'active');
});

test('a runner\'s task_done: done with blocked_on leaves the task open on its reason; blocked waits as an error', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '초안', new_task: { title: '공지 초안', steps: ['쓰기', '승인'] } });
  const runner = await r.runnerCall(r, start.runner);
  r.changes.length = 0;
  await runner('task_done', { check: [], status: 'done', summary: '초안을 만들었습니다. 승인만 남았습니다.', blocked_on: { kind: 'user_decision', summary: '근거 한 줄', what: '초안 승인' } });
  const open = await task(r, start.task);
  assert.deepEqual([open.status, open.blockedOn.kind, open.blockedOn.what, open.closedAt], ['waiting', 'user_decision', '초안 승인', undefined], 'not closed as done');
  assert.equal((await asks(r)).length, 1, 'the card follows');
  // The card says where it sits on the board: its task, and that task's topic (the screen puts it inside the topic's card).
  const card = (await asks(r))[0], ledger = await r.store.ledger(r.entry.id), topicId = ledger.tasks.find(item => item.id === start.task).topicId ?? ledger.runners[0].topicId;
  assert.equal(card.taskId, start.task);
  assert.ok(topicId, 'the runner works on a topic');
  assert.equal(card.topicId, topicId);
  assert.deepEqual(notices(r).map(event => event.kind), ['needs'], 'the user hears the card, not "done" or "blocked" besides');
  assert.equal((await r.store.ledger(r.entry.id)).runners[0].report.status, 'done', 'the runner\'s own part is done');
  await r.route('orch/ask/answer', { id: r.entry.id, ask: (await asks(r))[0].id, answer: ['승인'] });
  assert.equal((await task(r, start.task)).status, 'active');

  // Done without it closes, as before.
  const plain = await r.call('runner_start', { project: r.allowed, task: '다른 일', new_task: { title: '다른 일' } });
  await (await r.runnerCall(r, plain.runner))('task_done', { check: [], status: 'done', summary: '끝' });
  assert.equal((await task(r, plain.task)).status, 'done');

  // Blocked without a reason waits as an error: open, with the summary as the reason, and the old "blocked" notice.
  const stuck = await r.call('runner_start', { project: r.allowed, task: '막힐 일', new_task: { title: '막힐 일' } });
  r.changes.length = 0;
  await (await r.runnerCall(r, stuck.runner))('task_done', { check: [], status: 'blocked', summary: '테스트 계정이 없습니다.' });
  const waiting = await task(r, stuck.task);
  assert.deepEqual([waiting.status, waiting.blockedOn.kind, waiting.blockedOn.what], ['waiting', 'error', '테스트 계정이 없습니다.']);
  assert.deepEqual(notices(r).map(event => [event.kind, event.reason]), [['failed', 'blocked']]);
  assert.equal((await asks(r)).length, 0);

  // Blocked on the user: one card, not a card and a "blocked" notice.
  const needs = await r.call('runner_start', { project: r.allowed, task: '키 필요', new_task: { title: '키 필요' } });
  r.changes.length = 0;
  await (await r.runnerCall(r, needs.runner))('task_done', { check: [], status: 'blocked', summary: '토큰이 필요합니다.', blocked_on: { kind: 'user_action', what: '토큰을 입력' } });
  assert.deepEqual(notices(r).map(event => [event.kind, event.reason]), [['needs', 'action']]);
  assert.equal((await task(r, needs.task)).blockedOn.kind, 'user_action');
  // Blocked on a time or someone's answer: a plain wait, so no "runner blocked" failure notice either.
  for (const kind of ['until_time', 'external']) {
    const plain = await r.call('runner_start', { project: r.allowed, task: kind, new_task: { title: kind } });
    r.changes.length = 0;
    await (await r.runnerCall(r, plain.runner))('task_done', { check: [], status: 'blocked', summary: '기다립니다.', blocked_on: { kind, what: '대기', ...(kind === 'until_time' ? { recheck_at: new Date(r.now() + 3_600_000).toISOString() } : {}) } });
    assert.deepEqual(notices(r).filter(event => event.kind === 'failed'), [], kind);
    assert.equal((await task(r, plain.task)).blockedOn.kind, kind);
  }
  // failed takes none; the orchestrator is told what ADE did.
  await assert.rejects((await r.runnerCall(r, needs.runner))('task_done', { check: [], status: 'failed', summary: 'x', blocked_on: { kind: 'error', what: 'x' } }), { code: 'INVALID_INPUT' });
  r.runners.onChatEvent('p-allowed', needs.runner, { kind: 'result', status: 'success', costUsd: 0.1, seq: 1, at: r.now() });
  await r.settled(); await r.fire();
  assert.match(told(r), /is now on waiting on the board \(user_action: "토큰을 입력"\), not closed\. The user sees it as a card with a "done" button/);
});

test('a task with several runners is not put on waiting by one of them', async t => {
  const r = await orchRig(t);
  const one = await r.call('runner_start', { project: r.allowed, task: '앞단', new_task: { title: '둘이서' } });
  const two = await r.call('runner_start', { project: r.allowed, task: '뒷단', task_id: one.task });
  const answer = await (await r.runnerCall(r, one.runner))('task_done', { check: [], status: 'done', summary: '앞단 끝', blocked_on: { kind: 'user_decision', summary: '근거 한 줄', what: '승인' } });
  assert.match(answer.note, /other runners/);
  assert.deepEqual([(await task(r, one.task)).status, (await task(r, one.task)).blockedOn], ['active', undefined]);
  assert.equal(two.runner.length > 0, true);
  // The wait is held, not dropped: the orchestrator is told it in full and that the user has no card yet.
  assert.equal((await task(r, one.task)).heldWait.wait.what, '승인');
  assert.equal((await asks(r)).length, 0);
  r.runners.onChatEvent('p-allowed', one.runner, { kind: 'result', status: 'success', costUsd: 0.1, seq: 1, at: r.now() });
  await r.settled(); await r.fire();
  assert.match(told(r), /asked for its task "둘이서" to wait \(user_decision: "승인"\), but another runner is still on that task/);
  // The other runner reports: nobody works on the task any more, so it waits for the held decision (with its card) instead of closing.
  await (await r.runnerCall(r, two.runner))('task_done', { check: [], status: 'done', summary: '뒷단 끝' });
  const after = await task(r, one.task);
  assert.deepEqual([after.status, after.blockedOn?.kind, after.blockedOn?.what, after.heldWait], ['waiting', 'user_decision', '승인', undefined]);
  assert.equal((await asks(r)).length, 1, 'the card follows');
});

// Seen (beta27 배포): the task kept its two earlier runners, both finished, and its third runner's task_done blocked_on user_decision was dropped as
// "other runners"; the task stood active ("in progress") with no card for a day.
test('runners that already reported do not keep a later runner\'s wait off the task', async t => {
  const r = await orchRig(t);
  const one = await r.call('runner_start', { project: r.allowed, task: '배포', new_task: { title: 'beta 배포' } });
  await (await r.runnerCall(r, one.runner))('task_done', { check: [], status: 'done', summary: '배포 끝' });
  const two = await r.call('runner_start', { project: r.allowed, task: 'Hub 노트', task_id: one.task });
  await (await r.runnerCall(r, two.runner))('task_done', { check: [], status: 'blocked', summary: 'Hub 저장소를 못 찾음', blocked_on: { kind: 'user_decision', what: 'Hub 저장소 접근 방법 선택', summary: '소스가 없음', options: [{ label: '주소 알려주기' }, { label: '직접 추가' }] } });
  const open = await task(r, one.task);
  assert.deepEqual([open.status, open.blockedOn?.kind, open.blockedOn?.what], ['waiting', 'user_decision', 'Hub 저장소 접근 방법 선택']);
  const cards = await asks(r);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].options.map(option => option.label), ['주소 알려주기', '직접 추가']);
  // A runner sent more work on the waiting task does not end the user's wait, and its done does not close the task over the card.
  await r.call('runner_send', { runner: one.runner, message: '병합해 주세요', task_id: one.task });
  await (await r.runnerCall(r, one.runner))('task_done', { check: [], status: 'done', summary: '병합 끝' });
  assert.deepEqual([(await task(r, one.task)).status, (await asks(r)).length], ['waiting', 1]);
});

test('a held wait is dropped when its runner is given more work or the orchestrator says what the task waits for', async t => {
  const r = await orchRig(t);
  const one = await r.call('runner_start', { project: r.allowed, task: '앞단', new_task: { title: '둘이서' } });
  const two = await r.call('runner_start', { project: r.allowed, task: '뒷단', task_id: one.task });
  await (await r.runnerCall(r, one.runner))('task_done', { check: [], status: 'blocked', summary: '막힘', blocked_on: { kind: 'user_action', what: '토큰 입력' } });
  assert.ok((await task(r, one.task)).heldWait);
  await r.call('task_upsert', { task: one.task, blocked_on: { kind: 'external', what: '팀 답장' } });
  assert.equal((await task(r, one.task)).heldWait, undefined);
  await r.call('task_upsert', { task: one.task, blocked_on: null });
  await (await r.runnerCall(r, two.runner))('task_done', { check: [], status: 'done', summary: '뒷단 끝' });
  assert.equal((await task(r, one.task)).blockedOn, undefined, 'nothing stale comes back');
});

// Seen: a decision card refused for lacking evidence was set again as external with who "사용자". The task then waited with no card, no runner and no result.
test('external is never the user: a wait on the user is a card, and the prompt says so', async t => {
  const r = await orchRig(t);
  const id = await made(r);
  for (const who of ['사용자', 'user', 'The user', ' 사용자님 ', '본인']) await assert.rejects(r.call('task_upsert', { task: id, status: 'waiting', blocked_on: { kind: 'external', who, what: '페이지에서 A~D 고르기' } }), error => error.code === 'INVALID_INPUT' && /user_decision/.test(error.message), who);
  assert.equal((await task(r, id)).blockedOn, undefined);
  await r.call('task_upsert', { task: id, status: 'waiting', blocked_on: { kind: 'external', who: '사용자 지원팀', what: '답장' } });
  assert.equal((await task(r, id)).blockedOn.kind, 'external');
  assert.match(ORCHESTRATOR_PROMPT, /external is someone other than the user/);
  assert.match(ORCHESTRATOR_PROMPT, /you read \(report_read\) before you tell them it is there/);
});

test('external: ADE looks again on a schedule, tells the orchestrator each time, and asks the user after the last check', async t => {
  const r = await orchRig(t);
  const id = await made(r, '노션 정리');
  const set = await r.call('task_upsert', { task: id, blocked_on: { kind: 'external', who: '준호', what: '권한 조치' } });
  assert.deepEqual([set.blocked_on.who, set.blocked_on.next_check, set.blocked_on.checks], ['준호', iso(r.now() + BLOCKED.defaultMinutes * MINUTE), `0/${BLOCKED.rechecks}`]);
  assert.deepEqual((await rechecks(r)).map(job => [job.status, job.dueAt, job.taskId, job.target]), [['waiting', r.now() + BLOCKED.defaultMinutes * MINUTE, id, id]], 'one recheck waits, on the board with the others');
  assert.equal((await asks(r)).length, 0, 'someone else\'s turn is not the user\'s card');
  assert.match((await r.call('queue_list')).waiting[0].does, /look again at a task that waits/);

  // Saying the same wait again moves the recheck instead of adding one, and keeps the count.
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'external', who: '준호', what: '권한 조치', recheck_at: iso(r.now() + 30 * MINUTE) } });
  assert.deepEqual((await rechecks(r)).map(job => job.dueAt), [r.now() + 30 * MINUTE]);
  assert.equal((await r.call('queue_list')).waiting.length, 1);

  let wait = (await task(r, id)).blockedOn;
  const since = wait.since;
  for (let check = 1; check <= BLOCKED.rechecks; check++) {
    r.tick((check === 1 ? 30 : wait.everyMs / MINUTE) * MINUTE);
    await r.queue.tick(); await r.fire();
    wait = (await task(r, id)).blockedOn;
    assert.equal(wait.checks, check);
    assert.equal(wait.since, since, 'the wait did not start over');
    assert.match(r.chat.sent.at(-1).text, new RegExp(`This is check ${check} of ${BLOCKED.rechecks}`));
    assert.equal((await rechecks(r)).length, 1, 'the next look is already waiting: the orchestrator needs no reminder');
    assert.equal((await task(r, id)).status, 'waiting');
  }
  assert.match(r.chat.sent.at(-1).text, /ADE looks again at .*, and asks the user then/);
  assert.match(r.chat.sent.at(-1).text, /Do not queue a reminder of your own/);

  // After the last check nothing came: the user decides whether to go on waiting.
  r.changes.length = 0;
  r.tick(wait.everyMs);
  await r.queue.tick();
  const escalated = await task(r, id);
  assert.deepEqual([escalated.status, escalated.blockedOn.kind], ['waiting', 'user_decision']);
  assert.match(escalated.blockedOn.what, new RegExp(`권한 조치.*준호.*${BLOCKED.rechecks}번 확인했지만`));
  assert.equal((await rechecks(r)).length, 0);
  const [card] = await asks(r);
  assert.deepEqual([card.kind, card.options.map(option => option.label)], ['question', ['계속 기다리기', '그만두기']]);
  assert.deepEqual(notices(r).map(event => event.kind), ['needs']);
  await r.route('orch/ask/answer', { id: r.entry.id, ask: card.id, answer: ['계속 기다리기'] });
  assert.equal((await task(r, id)).status, 'active');
  assert.match(r.chat.sent.at(-1).text, /계속 기다리기$/);
});

test('external: the answer comes, the orchestrator ends the wait, and the recheck is gone', async t => {
  const r = await orchRig(t);
  const id = await made(r);
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'external', who: '팀원 9명', what: '답장', recheck_at: iso(r.now() + 3 * HOUR) } });
  assert.equal((await rechecks(r)).length, 1);
  await r.call('task_upsert', { task: id, status: 'active' });
  assert.equal((await rechecks(r)).length, 0);
  assert.equal((await task(r, id)).blockedOn, undefined);
  r.tick(4 * HOUR);
  await r.queue.tick(); await r.fire();
  assert.doesNotMatch(told(r), /check 1 of/, 'nothing was left to run');
  // A recheck that finds the wait already over does nothing.
  const other = await made(r, '다른 일');
  await r.call('task_upsert', { task: other, blocked_on: { kind: 'external', what: '답장' } });
  await r.store.mutate(r.entry.id, ledger => { delete ledger.tasks.find(item => item.id === other).blockedOn; });
  r.tick(3 * HOUR);
  await r.queue.tick(); await r.fire();
  assert.doesNotMatch(told(r), /check 1 of/);
});

test('until_time: at that time ADE ends the wait, puts the task back on active and tells the orchestrator', async t => {
  const r = await orchRig(t);
  const id = await made(r, '유니티 MCP 전환');
  const at = r.now() + 2 * HOUR;
  const set = await r.call('task_upsert', { task: id, blocked_on: { kind: 'until_time', what: '기한까지 답장 대기', recheck_at: iso(at) } });
  assert.equal(set.blocked_on.until, iso(at));
  assert.equal((await rechecks(r))[0].dueAt, at);
  r.tick(HOUR);
  await r.queue.tick(); await r.fire();
  assert.equal((await task(r, id)).status, 'waiting', 'not yet');
  r.tick(HOUR);
  await r.queue.tick(); await r.fire();
  assert.deepEqual([(await task(r, id)).status, (await task(r, id)).blockedOn], ['active', undefined]);
  assert.match(r.chat.sent.at(-1).text, /the time the task "유니티 MCP 전환" waited for has come \(기한까지 답장 대기\)\. ADE ended the wait/);
  assert.equal((await rechecks(r)).length, 0);
});

test('a recheck costs the orchestrator a turn, so it does not run while a spending rule holds, and goes to the user when it never could', async t => {
  const r = await orchRig(t);
  const id = await made(r);
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'external', who: '민수', what: '검토', recheck_at: iso(r.now() + 10 * MINUTE) } });
  await r.store.mutate(r.entry.id, ledger => { ledger.limit = { base: {}, stops: [{ id: 'all-cost', scope: 'all', rule: 'cost limit $1.00', label: '비용 $1', at: r.now() }] }; });
  const sentBefore = r.chat.sent.length;
  for (let tries = 1; tries < QUEUE.tries; tries++) {
    r.tick(tries === 1 ? 10 * MINUTE : QUEUE.retryMs);
    await r.queue.tick(); await r.fire();
    assert.equal((await task(r, id)).blockedOn.kind, 'external', `try ${tries}: still waiting for its turn`);
    assert.equal((await task(r, id)).blockedOn.checks, 0, 'it did not count as a check');
  }
  assert.equal(r.chat.sent.length, sentBefore, 'the orchestrator was not woken');
  r.tick(QUEUE.retryMs);
  await r.queue.tick(); await r.fire();
  const escalated = await task(r, id);
  assert.equal(escalated.blockedOn.kind, 'user_decision');
  assert.match(escalated.blockedOn.what, /다시 확인하지 못했어요/);
  assert.equal((await asks(r)).length, 1);
});

test('a recheck is ADE\'s own job: it does not count against the orchestrator\'s waiting jobs and queue_add cannot make one', async t => {
  const r = await orchRig(t);
  await assert.rejects(r.call('queue_add', { action: 'task_recheck', args: { task: 'x' }, note: 'x', in_minutes: 5 }), { code: 'INVALID_INPUT' });
  for (let count = 0; count < QUEUE.waiting + 2; count++) await r.call('task_upsert', { title: `일 ${count}`, blocked_on: { kind: 'external', what: `답장 ${count}` } });
  assert.equal((await rechecks(r)).length, QUEUE.waiting + 2);
  const job = { action: 'runner_start', args: { project: r.allowed, task: '밤에 할 일' }, note: '예약', in_minutes: 5 };
  assert.equal(typeof (await r.call('queue_add', job)).job, 'string');
  // A recheck survives a restart of ADE like any queued job: it is in the queue file.
  const file = JSON.parse(await fs.readFile(path.join(r.data, 'orchestration', 'queue.json'), 'utf8'));
  assert.equal(file.filter(item => item.action.tool === 'task_recheck' && item.status === 'waiting').length, QUEUE.waiting + 2);
});

test('a task that waits for nothing for a long time is marked as neglected and its orchestrator is told once', async t => {
  const r = await orchRig(t);
  const lost = await made(r, '잊힌 작업'), reasoned = await made(r, '이유 있는 작업'), fresh = await made(r, '방금 멈춘 작업');
  const working = await r.call('runner_start', { project: r.allowed, task: '진행', new_task: { title: '진행 중' } }), active = working.task;
  r.chatAt('p-allowed', working.runner).work(); // its runner is at work (a task whose runners all rest is a stop of its own: orchestration-turn-catchup)
  // Waiting with no reason is refused when it is asked for; an old ledger may still hold one.
  await assert.rejects(r.call('task_upsert', { task: lost, status: 'waiting' }), { code: 'INVALID_INPUT' });
  await r.store.mutate(r.entry.id, ledger => { ledger.tasks.find(item => item.id === lost).status = 'waiting'; });
  await r.call('task_upsert', { task: reasoned, blocked_on: { kind: 'user_action', what: '확인' } });
  r.tick(NEGLECT.hours * HOUR - MINUTE);
  await r.store.mutate(r.entry.id, ledger => { ledger.tasks.find(item => item.id === fresh).status = 'waiting'; ledger.tasks.find(item => item.id === fresh).updatedAt = r.now(); });
  r.tick(MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.equal((await task(r, lost)).neglectedAt, r.now());
  for (const other of [reasoned, fresh, active]) assert.equal((await task(r, other)).neglectedAt, undefined, other);
  assert.match(r.chat.sent.at(-1).text, /the task "잊힌 작업" has been on waiting for 12 hours with no reason.*shows it as neglected/);
  const sent = r.chat.sent.length;
  r.tick(HOUR);
  await r.blocked.sweep(); await r.fire();
  assert.equal(r.chat.sent.length, sent, 'told once');
  // The orchestrator looking at it clears the mark.
  await r.call('task_upsert', { task: lost, blocked_on: { kind: 'external', what: '답장' } });
  assert.equal((await task(r, lost)).neglectedAt, undefined);
});

test('a stop nobody dealt with (an error wait, a failed report of a runner) is asked of the user after STUCK.minutes, once: retry or close', async t => {
  const r = await orchRig(t);
  // 1. a runner's blocked report with no reason waits as an error
  const a = await r.call('runner_start', { project: r.allowed, task: '막힐 일', new_task: { title: '막힐 일' } });
  await (await r.runnerCall(r, a.runner))('task_done', { check: [], status: 'blocked', summary: '테스트 계정이 없습니다.' });
  // 2. a runner's failed report: the task stays open
  const b = await r.call('runner_start', { project: r.allowed, task: '실패할 일', new_task: { title: '실패할 일' } });
  await (await r.runnerCall(r, b.runner))('task_done', { check: [], status: 'failed', summary: '빌드가 깨졌습니다.' });
  assert.equal((await task(r, b.task)).status, 'active');
  await r.blocked.sweep();
  assert.equal((await asks(r)).length, 0, 'not yet: the orchestrator has time to deal with it');
  r.tick(STUCK.minutes * MINUTE + MINUTE);
  await r.blocked.sweep();
  const cards = await asks(r);
  assert.equal(cards.length, 2, 'one card each');
  for (const card of cards) assert.deepEqual(card.options.map(option => option.label), ['다시 시도', '닫기']);
  assert.equal((await task(r, a.task)).blockedOn.kind, 'user_decision');
  assert.equal((await task(r, b.task)).blockedOn.kind, 'user_decision');
  // asked once: a second sweep adds nothing, and an answer does not bring the same failed report back as a new card
  await r.blocked.sweep();
  assert.equal((await asks(r)).length, 2);
  const card = cards.find(item => item.taskId === b.task);
  await r.route('orch/ask/answer', { id: r.entry.id, ask: card.id, answer: ['다시 시도'] });
  assert.equal((await task(r, b.task)).status, 'active');
  r.tick(HOUR);
  await r.blocked.sweep();
  assert.equal((await asks(r)).filter(item => item.taskId === b.task).length, 0, 'the report was asked about once');
});

test('a runner put on a task that waits for someone else goes on with it; one that waits for the user keeps its wait and card', async t => {
  const r = await orchRig(t);
  const id = await made(r, '이어갈 일'), asked = await made(r, '묻는 일');
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'external', what: '답장' } });
  await r.call('task_upsert', { task: asked, blocked_on: { kind: 'user_decision', summary: '근거 한 줄', what: '진행할까요?' } });
  assert.equal((await asks(r)).length, 1);
  const go = await r.call('runner_start', { project: r.allowed, task: '이어서', task_id: id });
  assert.equal(go.task, id);
  assert.deepEqual([(await task(r, id)).status, (await task(r, id)).blockedOn], ['active', undefined]);
  await r.call('runner_start', { project: r.allowed, task: '이어서', task_id: asked });
  assert.deepEqual([(await task(r, asked)).status, (await task(r, asked)).blockedOn?.kind], ['waiting', 'user_decision']);
  assert.equal((await asks(r)).length, 1, 'the card stays until the user answers');
});

test('a runner that blocked its own task on the user keeps the wait and its card when the orchestrator writes to it again', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '배포', new_task: { title: '배포' } });
  const id = start.task;
  await (await r.runnerCall(r, start.runner))('task_done', { check: [], status: 'blocked', summary: 'GitHub 로그인 만료', blocked_on: { kind: 'user_action', what: 'GitHub 로그인을 다시 해 주세요' } });
  assert.equal((await asks(r)).length, 1);
  await r.call('runner_send', { runner: start.runner, message: '이어서', task_id: id });
  assert.deepEqual([(await task(r, id)).status, (await task(r, id)).blockedOn?.kind], ['waiting', 'user_action']);
  assert.equal((await asks(r)).length, 1, 'the card stays');
});

test('user_action with outcomes as options is a question card with those choices; without them it is a thing to do with a box for words', async t => {
  const r = await orchRig(t);
  const id = await made(r);
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'user_action', what: '목록 화면 확인', summary: '근거 한 줄', options: [{ label: '잘 나와요' }, { label: '안 나와요' }] } });
  const [card] = await asks(r);
  assert.equal(card.kind, 'question');
  assert.deepEqual(card.options.map(option => option.label), ['잘 나와요', '안 나와요']);
  await r.route('orch/ask/answer', { id: r.entry.id, ask: card.id, answer: ['안 나와요'] });
  assert.match(r.chat.sent.at(-1).text, /안 나와요$/);
  await r.call('task_upsert', { task: id, blocked_on: { kind: 'user_action', what: '토큰 입력' } });
  const [plain] = await asks(r);
  assert.equal(plain.kind, 'action');
  await r.route('orch/ask/answer', { id: r.entry.id, ask: plain.id, answer: ['문제 있어요: 토큰 칸이 안 보여요'] });
  assert.match(r.chat.sent.at(-1).text, /I did not simply do it\. Instead: 문제 있어요: 토큰 칸이 안 보여요$/);
});

test('a login that ran out with no other account to take over puts a card before the user at once, and the click is the way on', async t => {
  const r = await orchRig(t);
  const { runner, task: id } = await r.call('runner_start', { project: r.allowed, task: '배포', new_task: { title: '배포' }, agent: 'codex' });
  const chat = r.projects.get('p-allowed').chats.get(runner);
  chat.storedEvents().push({ kind: 'user', text: '배포해 줘', at: r.now(), seq: 1 });
  r.runners.onChatEvent('p-allowed', runner, chat.answer('Not logged in · Please run /login', 'failed'));
  await r.settled(); await r.fire();
  const found = await task(r, id);
  assert.deepEqual([found.status, found.blockedOn?.kind], ['waiting', 'user_action'], 'the task waits for the user, with the reason');
  const cards = await asks(r);
  assert.deepEqual(cards.map(card => card.kind), ['action']);
  await r.route('orch/ask/answer', { id: r.entry.id, ask: cards[0].id, answer: ['done'] });
  assert.equal((await task(r, id)).status, 'active');
});

test('a runner that finishes the work of a task that waited for the user closes it and takes the card away', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '배포', new_task: { title: '배포' } });
  const mine = await r.runnerCall(r, start.runner);
  await mine('task_done', { check: [], status: 'blocked', summary: '로그인 만료', blocked_on: { kind: 'user_action', what: '로그인' } });
  assert.equal((await asks(r)).length, 1);
  await mine('task_done', { check: [], status: 'done', summary: '끝냈어요' });
  assert.equal((await task(r, start.task)).status, 'done');
  assert.deepEqual(await asks(r), [], 'no card is left for a task that is over');
});

test('a decision card holds what decides it: detail, numbers and pictures come through a task\'s wait, and a text that sends the user to a report is refused', async t => {
  const r = await orchRig(t);
  const id = await made(r, '병합 결정');
  const wait = { kind: 'user_decision', what: 'PR #7을 병합할까요?', options: [{ label: '병합 (권장)', description: 'master에 병합' }, { label: '보류' }] };
  await assert.rejects(r.call('task_upsert', { task: id, blocked_on: wait }), { code: 'INVALID_INPUT', message: /must hold what decides it/ }, 'choices and nothing to decide from');
  const grounds = { summary: '화면은 확인했고 원격은 못 봤어요', detail: '앞단 수정입니다. 원격 기기 화면은 확인하지 못했습니다.', facts: [{ label: '검사', value: '22/22' }] };
  await r.call('task_upsert', { task: id, blocked_on: { ...wait, ...grounds } });
  const [card] = await asks(r);
  assert.deepEqual([card.summary, card.detail, card.facts], [grounds.summary, grounds.detail, grounds.facts], 'the card carries them');
  assert.deepEqual(card.options.map(option => [option.label, option.recommended === true, option.description]), [['병합', true, 'master에 병합'], ['보류', false, undefined]], '"(권장)" in the words is the recommended flag');
  // The task has a report: words that send the user to it need its blocks in the card.
  await r.store.mutate(r.entry.id, ledger => { ledger.tasks.find(item => item.id === id).reportIds = ['rep-12345678']; });
  await assert.rejects(r.call('task_upsert', { task: id, blocked_on: { ...wait, ...grounds, detail: '전·후 화면은 보고서에 있습니다.' } }), { code: 'INVALID_INPUT', message: /Your text sends the user to a report/ });
  await r.call('task_upsert', { task: id, blocked_on: { ...wait, ...grounds, detail: '전·후 화면은 보고서에 있습니다.', evidence: { report: 'rep-12345678', blocks: [2, 3] } } });
  assert.deepEqual((await asks(r))[0].evidence, { report: 'rep-12345678', blocks: [2, 3] });
});

test('a runner put on another task leaves its open task with nobody: the tool result says so at once, and the sweep marks it and tells the orchestrator once', async t => {
  const r = await orchRig(t);
  const first = await r.call('runner_start', { project: r.allowed, task: '되돌리기', new_task: { title: '작업 한 층으로 되돌리기', steps: ['시안'] } });
  // Seen in a real ledger: the orchestrator sent the working runner a new_task; the first task stayed active with no runner, shown as waiting with no reason.
  const moved = await r.call('runner_send', { runner: first.runner, message: '이것도 해 줘', new_task: { title: '쪼개기 기준 점검' } });
  assert.deepEqual(moved.left_without_runner, [{ task: first.task, title: '작업 한 층으로 되돌리기', status: 'active' }]);
  assert.match(moved.left_note, /"작업 한 층으로 되돌리기" is still open with no runner now: .*close it .*or put a runner on it/);
  assert.deepEqual((await task(r, first.task)).runnerIds, []);
  // A move that leaves nothing open behind says nothing.
  const again = await r.call('runner_send', { runner: first.runner, message: '계속', task_id: moved.task });
  assert.equal(again.left_without_runner, undefined);
  r.chatAt('p-allowed', first.runner).work(); // and works on the task it went to
  // Not yet: a task that just lost its runner may get one in the same turn.
  r.tick(NEGLECT.idleMinutes * MINUTE - MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.equal((await task(r, first.task)).neglectedAt, undefined);
  const sent = r.chat.sent.length;
  r.tick(MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.equal((await task(r, first.task)).neglectedAt, r.now());
  assert.equal((await task(r, moved.task)).neglectedAt, undefined, 'the task its runner went to is not');
  assert.match(told(r), /the task "작업 한 층으로 되돌리기" has been open for 30 minutes with no runner on it.*close it/);
  const after = r.chat.sent.length;
  assert.ok(after > sent);
  r.tick(HOUR);
  await r.blocked.sweep(); await r.fire();
  assert.equal(r.chat.sent.length, after, 'told once');
  // Closing it (or anything the orchestrator does to it) clears the mark.
  await r.call('task_upsert', { task: first.task, status: 'cancelled', summary: '쪼개기 기준 점검으로 옮김' });
  assert.equal((await task(r, first.task)).neglectedAt, undefined);
});

test('a runner that stopped blocked and is told to go on works on its task again: the task is active, not left showing the stop', async t => {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '막힐 일', new_task: { title: '막힐 일' } });
  await (await r.runnerCall(r, start.runner))('task_done', { check: [], status: 'blocked', summary: '테스트 계정이 없습니다.' });
  assert.equal((await task(r, start.task)).status, 'waiting');
  const sent = await r.call('runner_send', { runner: start.runner, message: '계정은 test@example.com 을 써. 계속해.' });
  assert.equal(sent.task, start.task);
  const now = await task(r, start.task);
  assert.deepEqual([now.status, now.blockedOn], ['active', undefined]);
  // A wait for the user is not ended this way: the user's card ends it.
  const asked = await r.call('runner_start', { project: r.allowed, task: '물을 일', new_task: { title: '물을 일' } });
  await (await r.runnerCall(r, asked.runner))('task_done', { check: [], status: 'done', summary: '초안 완료, 승인 대기', blocked_on: { kind: 'user_decision', summary: '근거 한 줄', what: '초안 승인' } });
  await r.call('runner_send', { runner: asked.runner, message: '기다리는 동안 오타만 고쳐 줘' });
  assert.equal((await task(r, asked.task)).blockedOn.kind, 'user_decision');
});

test('next_runner: a task a busy runner takes next is its plan, not neglect, and goes once that runner is on it, the task closes or the runner retires', async t => {
  const r = await orchRig(t);
  const upsert = toolsFor('orchestrator').find(tool => tool.name === 'task_upsert');
  assert.match(upsert.description, /next_runner: a runner that is busy with another task/);
  const busy = await r.call('runner_start', { project: r.allowed, task: '분석', new_task: { title: '프로젝트 분석' } });
  const later = await made(r, '프로젝트 평가');
  // Seen: R6 was on 프로젝트 분석 and 프로젝트 평가 waited for it as "응답 대기", with nobody on it. Now it may wait for that runner by name.
  const planned = await r.call('task_upsert', { task: later, status: 'waiting', next_runner: busy.runner.slice(0, 6) });
  assert.equal(planned.next_runner, busy.runner);
  assert.deepEqual([(await task(r, later)).status, (await task(r, later)).nextRunner, (await task(r, later)).runnerIds], ['waiting', busy.runner, []]);
  assert.equal((await r.store.ledger(r.entry.id)).runners.find(item => item.id === busy.runner).taskId, busy.task, 'the runner stays on its own task');
  assert.equal((await r.call('overview')).tasks.find(item => item.id === later).next_runner, busy.runner);
  // The sweep sees a reason: not neglected after the wait time, nor an open task nobody holds.
  const idle = await made(r, '다음 순서'); await r.call('task_upsert', { task: idle, next_runner: busy.runner });
  r.tick(NEGLECT.hours * HOUR + MINUTE);
  await r.blocked.sweep(); await r.fire();
  for (const id of [later, idle]) assert.equal((await task(r, id)).neglectedAt, undefined, id);
  // When the runner reports done, its orchestrator is reminded of the plan.
  await (await r.runnerCall(r, busy.runner))('task_done', { check: [], status: 'done', summary: '분석 끝' });
  r.runners.onChatEvent('p-allowed', busy.runner, { kind: 'result', status: 'success', costUsd: 0.1, seq: 1, at: r.now() });
  await r.until(async () => { await r.fire(); return /You planned its next task: "프로젝트 평가"/.test(told(r)); });
  assert.match(told(r), new RegExp(`runner_send task_id "${later}"`));
  // On the task: the plan is done.
  await r.call('runner_send', { runner: busy.runner, message: '평가해 줘', task_id: later });
  assert.deepEqual([(await task(r, later)).nextRunner, (await task(r, later)).status], [undefined, 'active']);
  // null clears it; a closed task drops it and takes none; a retired runner is no one's next.
  await r.call('task_upsert', { task: idle, next_runner: null });
  assert.equal((await task(r, idle)).nextRunner, undefined);
  await r.call('task_upsert', { task: idle, next_runner: busy.runner });
  await r.call('task_upsert', { task: idle, status: 'cancelled', summary: '필요 없음' });
  assert.equal((await task(r, idle)).nextRunner, undefined);
  await assert.rejects(r.call('task_upsert', { task: idle, next_runner: busy.runner }), { code: 'CLOSED' });
  const third = await made(r, '세 번째');
  await r.call('task_upsert', { task: third, next_runner: busy.runner });
  await r.call('runner_close', { runner: busy.runner, archive: true });
  assert.equal((await task(r, third)).nextRunner, undefined);
  await assert.rejects(r.call('task_upsert', { task: third, next_runner: busy.runner }), { code: 'INVALID_INPUT' });
  // Without it, a task on waiting still needs its reason.
  await assert.rejects(r.call('task_upsert', { task: third, status: 'waiting' }), { code: 'INVALID_INPUT' });
});

test('next_runner: a resting runner takes no plan (nothing would remind the orchestrator): it is given the task now', async t => {
  const r = await orchRig(t);
  const one = await r.call('runner_start', { project: r.allowed, task: '하나', new_task: { title: '하나' } });
  const two = await made(r, '둘');
  // Done: ADE ends the runner (its task closed and nothing waits for it); it is continued with runner_send like a parked one.
  await (await r.runnerCall(r, one.runner))('task_done', { check: [], status: 'done', summary: '끝' });
  r.runners.onChatEvent('p-allowed', one.runner, { kind: 'result', status: 'success', costUsd: 0.1, seq: 1, at: r.now() });
  await r.until(async () => (await r.store.ledger(r.entry.id)).runners.find(item => item.id === one.runner)?.state === 'archived');
  await assert.rejects(r.call('task_upsert', { task: two, next_runner: one.runner }), { code: 'INVALID_INPUT', message: /resting: give it the task now with runner_send/ });
  assert.equal((await task(r, two)).nextRunner, undefined);
});

test('next_runner: naming the runner in runners puts it on the task and ends the plan; naming its own task is no plan', async t => {
  const r = await orchRig(t);
  const one = await r.call('runner_start', { project: r.allowed, task: '하나', new_task: { title: '하나' } });
  const two = await made(r, '둘');
  await r.call('task_upsert', { task: two, next_runner: one.runner });
  await r.call('task_upsert', { task: two, runners: [one.runner] });
  assert.equal((await task(r, two)).nextRunner, undefined);
  await r.call('task_upsert', { task: two, next_runner: one.runner });
  assert.equal((await task(r, two)).nextRunner, undefined, 'it is on that task already');
});

// The real case (2026-12-11, task f6f04f60 "라이트 서버 로비 구조 계획도"), in the order its ledger and its orchestrator's conversation show:
//   14:20 runner A reports blocked with a card for the user, the user answers it (the task is active again, A rests with that report)
//   15:08 runner B is started on the same task and ends its turn; the orchestrator asks the user about B's result (a card about the task)
//   15:26:43 the user answers: "무시하고 원래 갈래로". 15:26:47 the orchestrator rewrites the steps (two left to do), asks what to do next in words and ends its turn.
//   15:40 the user: "진행중으로 표시되는데 단계들은 모두 대기고 러너는 쉬는 중". Nothing was due to tell anyone until 15:56 (30 minutes of quiet).
test('an open task its orchestrator left with every step to do and its runners resting is not in progress: the tool result says so, the board marks it at once, and the orchestrator is told after minutes, not half an hour', async t => {
  const r = await orchRig(t);
  const board = async () => (await r.route('orch/board', { id: r.entry.id })).tasks.find(item => item.id === a.task);
  const a = await r.call('runner_start', { project: r.allowed, task: '저장 검증', new_task: { title: '로비 구조 계획도', steps: ['저장·표시 검증'] } });
  const chatA = r.chatAt('p-allowed', a.runner);
  await (await r.runnerCall(r, a.runner))('task_done', { check: [], status: 'blocked', summary: '저장 실패 원인은 못 찾음', blocked_on: { kind: 'user_action', what: '페이지에서 저장 상태 문구 확인', summary: '오류 문구로만 알 수 있음', steps: [{ text: '새로고침하고 문구를 알려 주세요' }] } });
  r.runners.onChatEvent('p-allowed', a.runner, chatA.answer('멈춥니다.'));
  await r.until(async () => (await asks(r)).length === 1);
  await r.route('orch/ask/answer', { id: r.entry.id, ask: (await asks(r))[0].id, answer: ['문제 있어요: 3-3도 선택했던 것 같다'] });
  assert.equal((await task(r, a.task)).status, 'active', 'the answer ended the wait');
  r.tick(40 * MINUTE);
  const b = await r.call('runner_start', { project: r.allowed, task: '3-3 다시 그리기', task_id: a.task, steps: ['3-3 빛의 고리 다시 그리기'] });
  const chatB = r.chatAt('p-allowed', b.runner);
  chatB.work(); r.tick(17 * MINUTE);
  r.runners.onChatEvent('p-allowed', b.runner, chatB.answer('다시 그렸습니다.'));
  await r.settled();
  r.chat.work(); // the orchestrator's turn for B's result: it asks the user, and its turn ends
  const asked = await r.call('ask_user', { question: '3-3 빛의 고리 7안 중 고를 안', summary: '3-3을 다시 그려 올렸어요.', options: [{ label: '고름' }, { label: '아쉬움' }], task: a.task });
  r.chat.rest(); r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  await r.settled();
  assert.equal((await board()).idle, undefined, 'a question about it is open: it waits for the user');
  r.tick(MINUTE);
  await r.route('orch/ask/answer', { id: r.entry.id, ask: asked.ask, answer: ['빛의 고리는 무시하고 원래 하던 갈래로 돌아오면 될듯.'] });
  r.chat.work(); // the orchestrator takes the answer up: it only rewrites the steps
  r.tick(4000);
  const upsert = await r.call('task_upsert', { task: a.task, steps: [{ text: '저장·표시 검증', state: 'done' }, { text: '3-3 빛의 고리 다시 그리기', state: 'skipped' }, { text: '내·외부 상세 구조도와 시안 확정', state: 'todo' }, { text: '모두 갖춰진 뒤 시공', state: 'todo' }] });
  // In the turn that leaves it so, the result of the call says that nothing moves the task and what to do before the turn ends.
  assert.match(upsert.nothing_moves, /Nothing moves this task now: none of its runners has a turn under way .*Steps still open: "내·외부 상세 구조도와 시안 확정", "모두 갖춰진 뒤 시공"\. Before you end this turn, send a runner on .*a question in your reply is not a card/);
  assert.equal((await board()).idle, undefined, 'the orchestrator is still in its turn: it may put a runner on it');
  r.tick(2000);
  r.chat.rest(); r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  await r.settled();
  // The moment its turn ends, the board says the task stands still (the window draws 멈춤, tests/orch-topics.test.mjs), with nothing else changed in the ledger.
  const shown = await board();
  assert.deepEqual([shown.status, shown.idle, shown.steps.filter(step => step.state === 'todo').length], ['active', true, 2]);
  // The orchestrator is told after NEGLECT.leftMinutes, not after the 30 minutes of a task whose notice may still be on its way.
  assert.ok(NEGLECT.leftMinutes <= 5 && NEGLECT.everyMs <= 2 * MINUTE);
  await r.fire(); // the notices of the turns that ended above
  const before = r.chat.sent.length;
  r.tick(NEGLECT.leftMinutes * MINUTE - MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.equal(r.chat.sent.length, before, 'not in the first minutes: ' + r.chat.sent.slice(before).map(item => item.text).join(' / '));
  r.tick(MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.equal((await task(r, a.task)).neglectedAt, r.now());
  assert.match(r.chat.sent.slice(before).map(item => item.text).join('\n'), /the task "로비 구조 계획도" has been open for 5 minutes and none of its runners works on it .*Steps still open: "내·외부 상세 구조도와 시안 확정", "모두 갖춰진 뒤 시공"\. Decide now: send a runner on/);
  // Told and still left: the user is asked (as before), and the task waits for their decision, so it is no longer marked.
  r.chat.work(); r.chat.rest(); r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  r.tick(STUCK.minutes * MINUTE);
  await r.blocked.sweep(); await r.fire();
  assert.deepEqual([(await task(r, a.task)).status, (await task(r, a.task)).blockedOn.kind], ['waiting', 'user_decision']);
  assert.equal((await board()).idle, undefined);
});

test('a task is not marked stopped while something moves it: a runner at work or waiting for its own background work, the orchestrator in its turn, or no turn of the orchestrator since it went quiet', async t => {
  const r = await orchRig(t);
  const board = async id => (await r.route('orch/board', { id: r.entry.id })).tasks.find(item => item.id === id);
  const endTurn = async () => { r.chat.rest(); r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' }); await r.settled(); };
  const start = await r.call('runner_start', { project: r.allowed, task: '일', new_task: { title: '일', steps: ['하나', '둘'] } });
  const chat = r.chatAt('p-allowed', start.runner);
  chat.work();
  r.tick(MINUTE); await endTurn();
  assert.equal((await board(start.task)).idle, undefined, 'its runner works');
  // The runner's turn ends with steps open: its orchestrator has not had a turn since, so the notice of that end is still its to take up.
  r.tick(MINUTE);
  r.runners.onChatEvent('p-allowed', start.runner, chat.answer('하나는 했어요.'));
  await r.settled();
  assert.equal((await board(start.task)).idle, undefined, 'the orchestrator has not had its turn yet');
  r.tick(MINUTE); r.chat.work();
  assert.equal((await board(start.task)).idle, undefined, 'the orchestrator is in its turn');
  // A task that stays active after a change, with its runner waiting for its own background work, gets no note and no mark.
  chat.liveTasks = ['bg-1'];
  assert.equal((await r.call('task_upsert', { task: start.task, summary: '진행 중' })).nothing_moves, undefined);
  r.tick(1000); await endTurn();
  assert.equal((await board(start.task)).idle, undefined, 'its runner waits for its own background work');
  delete chat.liveTasks;
  assert.equal((await board(start.task)).idle, true, 'the orchestrator had its turn and nothing moves it');
  // A new task is not told off for having no runner yet, and one with a stated reason to wait is not stopped.
  assert.equal((await r.call('task_upsert', { title: '새 일' })).nothing_moves, undefined);
  await r.call('task_upsert', { task: start.task, blocked_on: { kind: 'until_time', what: '내일 아침', recheck_at: iso(r.now() + HOUR) } });
  assert.equal((await board(start.task)).idle, undefined);
});
