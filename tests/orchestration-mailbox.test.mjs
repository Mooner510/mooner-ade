// The mailbox (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.4): what an orchestrator tells a runner that works is held until the runner reads it at its next
// task_step or at the start of its next turn, and only after the delay (or with impact "stops") is it folded into the running turn. contextMode off keeps the
// behavior from before: the message is folded in at once. Notices to the orchestrator wait for its turn to end the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { MAIL, frame } from '../apps/local-server/src/orchestration/mailbox.js';
import { orchestrationSettings } from '../apps/local-server/src/orchestration/settings.js';
import { toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { ORCHESTRATOR_PROMPT } from '../apps/local-server/src/chat-prompt.js';

// A runner on a task with three steps that works.
async function working(r, { agent } = {}) {
  const made = await r.call('runner_start', { project: r.allowed, task: '로그인 개편', new_task: { title: '로그인 개편', steps: ['앞단', '뒷단', '시험'] }, ...(agent && { agent }) });
  const chat = r.chatAt('p-allowed', made.runner);
  chat.work();
  return { id: made.runner, chat, as: await r.runnerCall(r, made.runner), task: made.task };
}
const journalOf = async (r, kind) => (await r.store.readJournal(r.entry.id)).filter(line => line.kind === kind);

test('an amendment to a working runner is held: nothing is folded into its turn, and it shows in overview', async t => {
  const r = await orchRig(t);
  const { id, chat } = await working(r);
  r.chat.asked.push('로그인 화면도 같이 고쳐 줘');
  const sentBefore = chat.sent.length;
  const answer = await r.call('runner_amend', { runner: id, message: '로그인 화면의 간격도 고쳐라', impact: 'adds' });
  assert.equal(answer.status, 'queued');
  assert.match(answer.note, /did not break into its turn/);
  assert.equal(chat.sent.length, sentBefore, 'nothing went into the running turn');
  assert.equal((await r.call('overview')).runners.find(item => item.id === id).mail, 1, 'the orchestrator sees what waits');
  const [item] = (await r.store.ledger(r.entry.id)).mail;
  assert.deepEqual([item.runner, item.impact, item.state, item.users], [id, 'adds', 'unread', ['로그인 화면도 같이 고쳐 줘']], 'the user\'s words ride with it');
  assert.deepEqual((await journalOf(r, 'amend')).map(line => [line.runner, line.impact]), [[id, 'adds']]);
  assert.deepEqual(await journalOf(r, 'steer'), [], 'no steer was written');
  // runner_send does the same to a working runner: the habit of using it no longer breaks into the turn.
  assert.equal((await r.call('runner_send', { runner: id, message: '이것도' })).status, 'queued');
  assert.equal(chat.sent.length, sentBefore);
  await assert.rejects(r.call('runner_amend', { runner: id, message: 'x', impact: 'sometimes' }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('runner_amend', { runner: id, message: 'x' }), { code: 'INVALID_INPUT' });
});

test('the runner reads its mail in the result of task_step, once', async t => {
  const r = await orchRig(t);
  const { id, as, chat } = await working(r);
  await r.call('runner_amend', { runner: id, message: '시험 단계에 접근성 검사도 넣어라', impact: 'changes' });
  const first = await as('task_step', { step: 1, state: 'doing' });
  assert.equal(first.steps, '0/3');
  assert.deepEqual(first.amendments, [{ impact: 'changes', text: '시험 단계에 접근성 검사도 넣어라' }]);
  assert.match(first.note, /does not cancel what you were doing/);
  assert.deepEqual(await as('task_step', { step: 1, state: 'done' }), { steps: '1/3' }, 'read once');
  const [item] = (await r.store.ledger(r.entry.id)).mail;
  assert.deepEqual([item.state, item.via], ['read', 'task_step']);
  assert.equal((await journalOf(r, 'amend_read'))[0].via, 'task_step');
  assert.equal((await r.call('overview')).runners.find(entry => entry.id === id).mail, undefined);
  assert.equal(chat.sent.filter(sent => sent.steer).length, 0);
  // Its turn ends with nothing left unread: no extra turn.
  const before = chat.sent.length; chat.rest(); r.runners.onChatEvent('p-allowed', id, { kind: 'result', status: 'success', costUsd: 0.1 }); await r.until(async () => (await r.store.ledger(r.entry.id)).runners[0].turns === 1);
  assert.equal(chat.sent.length, before);
});

test('mail the runner did not read becomes its next turn, with the notice saying so, and the runner is not parked', async t => {
  const r = await orchRig(t);
  const { id, as, chat } = await working(r);
  await r.call('runner_amend', { runner: id, message: '버튼 색도 바꿔라', impact: 'adds' });
  await as('task_done', { check: [], status: 'done', summary: '끝냈다' }); // it reports done in the same turn that the amendment arrived in
  chat.rest(); r.runners.onChatEvent('p-allowed', id, { kind: 'result', status: 'success', costUsd: 0.2 });
  await r.until(async () => chat.sent.length > 1);
  const next = chat.sent.at(-1);
  assert.equal(next.steer, undefined, 'a turn that starts by itself, not a steer');
  assert.match(next.text, /Amendment from your orchestrator\. ADE held it until you reached a place to read it/);
  assert.match(next.text, /\n- \(adds\) 버튼 색도 바꿔라$/);
  assert.match(next.text, /^\[ADE agent bus #tag-/, 'under ADE\'s verified header');
  await r.until(async () => (await r.store.ledger(r.entry.id)).mail[0]?.state === 'read'); // the send is recorded by the chat before ADE marks the mail read
  const [item] = (await r.store.ledger(r.entry.id)).mail;
  assert.deepEqual([item.state, item.via], ['read', 'turn']);
  await r.until(() => r.runners.waker.mailbox === undefined);
  await r.until(async () => !(await r.store.ledger(r.entry.id)).runners[0].report); // the runner is patched after the mail is marked read
  const runner = (await r.store.ledger(r.entry.id)).runners[0];
  assert.deepEqual([runner.state, runner.report], ['live', undefined], 'the report is no longer its word');
  assert.equal(r.chatAt('p-allowed', id), chat, 'not parked: it has work again');
  const told = () => r.chat.sent.map(sent => sent.text).join('\n');
  await r.until(async () => { await r.fire(); return /ADE then gave it/.test(told()); }); // the notice is noted last
  assert.match(told(), /ADE then gave it the 1 amendment you sent while it worked, as its next turn/);
});

test('after the delay a held amendment is folded into the turn as an amendment; stops goes in at once; a grok runner waits for its turn end', async t => {
  const r = await orchRig(t);
  const { id, chat } = await working(r);
  await r.call('runner_amend', { runner: id, message: '로그인 말고 가입 화면부터', impact: 'changes' });
  await r.call('runner_amend', { runner: id, message: '가입 화면은 이메일만', impact: 'adds' });
  r.tick(MAIL.delayMs + 1000); // the rig's timers have no clock: the delay is the clock's, the timer fires when asked
  await r.fire();
  await r.until(async () => (await r.store.ledger(r.entry.id)).mail.every(item => item.state === 'read'));
  const late = chat.sent.at(-1);
  assert.equal(late.steer, true);
  assert.match(late.text, /Amendment from your orchestrator\. ADE held it for 3 minutes so it would not break into your work and sends it now/);
  assert.match(late.text, /It does not cancel what you were doing/);
  assert.match(late.text, /가입 화면은 이메일만/, 'both items went in together');
  await r.until(async () => (await journalOf(r, 'steer')).length > 0); // written after the mail is marked read
  assert.deepEqual((await journalOf(r, 'steer')).map(line => [line.why, line.items]), [['amend-late', 2]], 'one break-in, however many items it carried');
  assert.equal((await r.store.ledger(r.entry.id)).mail[0].via, 'steer');

  const stop = await r.call('runner_amend', { runner: id, message: '테스트 서버를 끄지 말고 DB 정리만 멈춰라', impact: 'stops' });
  assert.equal(stop.status, 'steered');
  const stopped = chat.sent.at(-1);
  assert.equal(stopped.steer, true);
  assert.match(stopped.text, /It asks you to stop something\. Finish the edit you are in/);
  assert.deepEqual((await journalOf(r, 'steer')).map(line => line.why), ['amend-late', 'amend-stop']);

  // A grok runner takes no message mid-turn: an amendment waits for its turn to end, a stop must use runner_stop.
  const grok = await working(r, { agent: 'grok' });
  assert.equal((await r.call('runner_amend', { runner: grok.id, message: '이것도', impact: 'adds' })).status, 'queued');
  await assert.rejects(r.call('runner_amend', { runner: grok.id, message: '멈춰', impact: 'stops' }), { code: 'CHAT_BUSY' });
  const before = grok.chat.sent.length; r.tick(MAIL.delayMs + 1000); await r.fire();
  assert.equal(grok.chat.sent.length, before, 'a late amendment is not steered into a grok turn');
  grok.chat.rest(); r.runners.onChatEvent('p-allowed', grok.id, { kind: 'result', status: 'success', costUsd: 0 });
  await r.until(() => grok.chat.sent.length > before);
  assert.match(grok.chat.sent.at(-1).text, /\(adds\) 이것도/);
});

test('contextMode off keeps the old behavior: a message to a working runner is folded into its turn at once, and nothing is held', async t => {
  for (const how of ['app setting', 'project switch']) {
    const r = await orchRig(t, how === 'app setting' ? { contextMode: 'off' } : {});
    if (how === 'project switch') await r.notes.setPrefs(r.allowed, { contextMode: 'off' });
    const { id, chat } = await working(r);
    const sent = await r.call('runner_send', { runner: id, message: '방향 수정' });
    assert.equal(sent.status, 'steered', how);
    assert.equal(chat.sent.at(-1).steer, true);
    assert.equal((await r.call('runner_amend', { runner: id, message: '더', impact: 'adds' })).status, 'steered', 'runner_amend is runner_send there');
    assert.equal((await r.store.ledger(r.entry.id)).mail, undefined, 'nothing was held');
    assert.deepEqual((await journalOf(r, 'steer')).map(line => line.why), ['send', 'send'], 'the steers are counted');
    await assert.rejects(working(r, { agent: 'grok' }).then(grok => r.call('runner_send', { runner: grok.id, message: 'x' })), { code: 'CHAT_BUSY' }, 'a grok runner still takes nothing mid-turn');
  }
});

test('a project\'s own switch wins over the app-wide one; inherit follows it', async t => {
  const r = await orchRig(t, { contextMode: 'off' });
  const { id } = await working(r);
  assert.equal((await r.call('runner_send', { runner: id, message: 'a' })).status, 'steered', 'inherits off');
  await r.notes.setPrefs(r.allowed, { contextMode: 'auto' });
  assert.equal((await r.call('runner_send', { runner: id, message: 'b' })).status, 'queued', 'the project turned it on');
  assert.equal((await r.call('notes_read', { project: r.allowed })).contextMode, 'auto');
  await r.notes.setPrefs(r.allowed, { contextMode: 'inherit' });
  assert.equal((await r.call('runner_send', { runner: id, message: 'c' })).status, 'steered');
  assert.deepEqual(await r.notes.setPrefs(r.allowed, { worktree: 'never' }), { root: r.allowed, worktree: 'never', contextMode: 'inherit' }, 'either rule alone; the other stays');
  await assert.rejects(r.notes.setPrefs(r.allowed, { contextMode: 'fast' }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.notes.setPrefs(r.allowed, {}), { code: 'INVALID_INPUT' });
  assert.equal(orchestrationSettings({ contextMode: 'nonsense' }).contextMode, 'auto', 'the default is auto');
  assert.equal(orchestrationSettings({ contextMode: 'off' }).contextMode, 'off');
});

test('a runner that rests is continued with what was held for it; the frame names stops differently', async t => {
  const r = await orchRig(t);
  const { id, chat } = await working(r);
  await r.call('runner_amend', { runner: id, message: '푸터도', impact: 'adds' });
  chat.rest(); // its turn ended some other way (no result event): the held mail is not lost
  const sent = await r.call('runner_send', { runner: id, message: '이어서 테스트를 돌려라' });
  assert.equal(sent.status, 'sent');
  assert.match(chat.sent.at(-1).text, /Amendment from your orchestrator[\s\S]*- \(adds\) 푸터도[\s\S]*이어서 테스트를 돌려라$/);
  assert.equal((await r.store.ledger(r.entry.id)).mail[0].state, 'read');
  assert.match(frame([{ impact: 'stops', text: 'x' }]), /asks you to stop something/);
  assert.doesNotMatch(frame([{ impact: 'adds', text: 'x' }]), /asks you to stop/);
});

test('notices to the orchestrator wait for its turn to end instead of breaking into it; an approval wait or off folds them in as before', async t => {
  const r = await orchRig(t);
  const { id } = await working(r);
  r.chat.work();
  const before = r.chat.sent.length;
  r.runners.waker.note(r.entry.id, id, 'runner a ended its turn');
  await r.fire();
  assert.equal(r.chat.sent.length, before, 'the orchestrator is in a turn: nothing is folded into it');
  r.runners.waker.note(r.entry.id, 'b', 'runner b ended its turn');
  await r.fire();
  assert.equal(r.chat.sent.length, before, 'asked again, still held (and no place of the hourly cap was used up)');
  // Its turn ends: after a short grace (the user's queued words go first, feedback #60) the held lines go out as one notice, as a new turn.
  r.chat.rest(); r.runners.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.chat.sent.length, before, 'not at the very moment the turn ended');
  await r.fire();
  await r.until(() => r.chat.sent.length > before);
  const notice = r.chat.sent.at(-1);
  assert.equal(notice.steer, undefined);
  assert.match(notice.text, /- runner a ended its turn\n- runner b ended its turn/);

  // A turn that waits on an approval is not a turn to leave alone: the notice goes in as before.
  const waits = await orchRig(t), real = waits.chat.state;
  waits.chat.state = () => ({ ...real(), status: 'attention' });
  const mark = waits.chat.sent.length;
  waits.runners.waker.note(waits.entry.id, 'a', 'runner a asked for approval'); await waits.fire();
  await waits.until(() => waits.chat.sent.length > mark);
  assert.equal(waits.chat.sent.at(-1).steer, true);

  // Off: as before.
  const off = await orchRig(t, { contextMode: 'off' });
  off.chat.work(); const base = off.chat.sent.length;
  off.runners.waker.note(off.entry.id, 'a', 'runner a ended its turn'); await off.fire();
  await off.until(async () => (await off.store.readJournal(off.entry.id)).some(line => line.kind === 'steer'));
  assert.equal(off.chat.sent.length, base + 1); assert.equal(off.chat.sent.at(-1).steer, true);
  assert.deepEqual((await off.store.readJournal(off.entry.id)).filter(line => line.kind === 'steer').map(line => [line.runner, line.why]), [['orchestrator', 'notice']]);
});

test('held mail survives a restart: it is armed again and still goes in after the delay', async t => {
  const r = await orchRig(t);
  const { id, chat } = await working(r);
  await r.call('runner_amend', { runner: id, message: '푸터도', impact: 'adds' });
  r.tick(60_000);
  await r.runners.recover(); // the server started again: the timers are gone, the ledger kept the mail
  r.tick(MAIL.delayMs); await r.fire();
  await r.until(async () => (await r.store.ledger(r.entry.id)).mail[0].state === 'read');
  assert.equal(chat.sent.at(-1).steer, true);
  assert.match(chat.sent.at(-1).text, /\(adds\) 푸터도/);
});

// Measured (12-09 to 12-11): of 32 requests lined up on one runner, 16 needed nothing from the work before them; those sent to a working runner waited
// 10 to 29 minutes with places free. A new task for a runner that works now needs its reason, or starts apart.
test('a new task for a runner that works is refused without what it waits for; more of its own work and a job from the queue still go in', async t => {
  const r = await orchRig(t);
  const { id, task } = await working(r);
  const refused = await r.call('runner_send', { runner: id, message: '설정 화면에 토글을 더해라', new_task: { title: '설정 토글', steps: ['토글'] } }).catch(error => error);
  assert.equal(refused.code, 'RUNS_APART');
  assert.match(refused.message, /would wait behind what it is doing[^]*runner_start[^]*places free[^]*"wait_reason"[^]*runner_amend/);
  assert.equal((await r.store.ledger(r.entry.id)).tasks.length, 1, 'no task was made for the refused work');
  // With what it needs from the work before it, it waits behind it as before, and the reason is kept.
  const waited = await r.call('runner_send', { runner: id, message: '앞단이 끝나면 그 위에 토글을 더해라', new_task: { title: '설정 토글', steps: ['토글'] }, wait_reason: '앞단이 만드는 설정 구조 위에 얹는다' });
  assert.equal(waited.status, 'queued');
  assert.deepEqual((await journalOf(r, 'behind')).map(line => [line.runner, line.reason]), [[id, '앞단이 만드는 설정 구조 위에 얹는다']]);
  // More of the task it is on is not separate work: it goes in, with the reminder where steps were added.
  const more = await r.call('runner_send', { runner: id, message: '시험 이름은 한국어로' });
  assert.equal(more.status, 'queued'); assert.doesNotMatch(more.note, /runner of their own/);
  const steps = await r.call('runner_send', { runner: id, message: '병합도 해라', task_id: task, steps: ['병합'] });
  assert.equal(steps.status, 'queued'); assert.match(steps.note, /separate work that does not need what it is doing now[^]*runner_start with task_id/);
  // A job the orchestrator queued earlier was decided then.
  const later = await r.runners.send(r.entry.id, { runner: id, message: '나중 일', new_task: { title: '나중 일' } }, { queued: true });
  assert.equal(later.status, 'queued');
  assert.match(toolsFor('orchestrator').find(tool => tool.name === 'runner_send').description, /A new_task for a runner that works is refused without "wait_reason"/);
  // The words that tilt the choice: one test (does it need the other's result), the same for a request that comes while a runner works, and the card apart from the runner.
  assert.match(ORCHESTRATOR_PROMPT, /Work runs at the same time unless one piece needs another's result[^\n]*never behind the one that works[^\n]*The same files, the same screen or the same subject is not a reason to wait where runners have worktrees/);
  assert.match(ORCHESTRATOR_PROMPT, /Which card the work goes on and which runner does it are two choices/);
  assert.match(ORCHESTRATOR_PROMPT, /Work that only shares its files or subject with a runner's is not the same work/);
  assert.doesNotMatch(ORCHESTRATOR_PROMPT, /touches the same files or topic/);
});
