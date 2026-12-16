// runner_start and runner_send hand the first message over outside the orchestrator's turn (feedback #60, docs/plan/ORCH_PARALLEL_INPUT_20261216.md 1단계):
// the call returns once the runner and its task are on the ledger, the start gate and the send that starts the agent go on in the background, a failure
// reaches the orchestrator as a notice, and a later call about that runner waits for it. After the orchestrator's turn ends, the notices wait a short
// grace so a message the user queued during the turn starts the next turn first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { WAKE } from '../apps/local-server/src/orchestration/wake.js';

// A start gate that holds every session until the test lets it go: it stands for whatever makes a start slow (the gate, the process, the worktree).
function heldGate() {
  let release;
  const open = new Promise(resolve => { release = resolve; });
  return { release, gate: { enter: async () => { await open; return { role: 'lead', waitedMs: 0 }; }, output() {}, abandon() {} } };
}
const args = r => ({ project: r.allowed, task: '로그인 화면을 고쳐라', topic: '로그인 개편', new_task: { title: '로그인 개편', steps: ['고치기'] } });
const journalOf = async (r, kind) => (await r.store.readJournal(r.entry.id)).filter(line => line.kind === kind);
const later = () => new Promise(resolve => setTimeout(resolve, 30));

test('background: runner_start returns while the hand-over still waits, the runner shows as starting, and the message follows', async t => {
  const held = heldGate(), r = await orchRig(t, { contextMode: 'auto', packInstructions: true, launch: 'background', gate: held.gate });
  const made = await r.call('runner_start', args(r));
  assert.ok(made.runner && made.task, 'the runner and its task exist at once');
  assert.equal(made.starting, true);
  assert.match(made.note, /handing the task over now/);
  const chat = r.chatAt('p-allowed', made.runner);
  assert.equal(chat.sent.length, 0, 'nothing was sent yet: the call did not wait for it');
  assert.equal((await r.call('overview')).runners.find(item => item.id === made.runner).starting, true);
  held.release();
  await r.until(() => chat.sent.length === 1);
  assert.match(chat.sent[0].text, /로그인 화면을 고쳐라/);
  await r.until(async () => (await journalOf(r, 'launch')).length === 1);
  const [line] = await journalOf(r, 'launch');
  assert.deepEqual([line.runner, line.tool], [made.runner, 'runner_start']);
  assert.equal((await r.call('overview')).runners.find(item => item.id === made.runner).starting, undefined);
});

test('background: a runner_send right after the start waits for the hand-over, so the task goes first and the second message after it', async t => {
  const held = heldGate(), r = await orchRig(t, { contextMode: 'auto', packInstructions: true, launch: 'background', gate: held.gate });
  const made = await r.call('runner_start', args(r));
  const chat = r.chatAt('p-allowed', made.runner);
  let answered = false;
  const sending = r.call('runner_send', { runner: made.runner, message: '간격도 같이' }).then(answer => { answered = true; return answer; });
  await later();
  assert.equal(answered, false, 'held until the start has handed its task over');
  held.release();
  const answer = await sending;
  await r.until(() => chat.sent.length === 2);
  assert.match(chat.sent[0].text, /로그인 화면을 고쳐라/);
  assert.match(chat.sent[1].text, /간격도 같이/);
  assert.equal(answer.status, 'sent');
});

test('background: a start that fails after the call returned leaves no runner behind and tells the orchestrator, with the task kept', async t => {
  const held = heldGate(), r = await orchRig(t, { contextMode: 'auto', packInstructions: true, launch: 'background', gate: held.gate });
  const made = await r.call('runner_start', args(r));
  const chat = r.chatAt('p-allowed', made.runner);
  chat.send = async () => { throw Object.assign(new Error('worktree could not be made'), { code: 'WORKTREE' }); };
  held.release();
  await r.until(async () => (await journalOf(r, 'launch_failed')).length === 1);
  const ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.runners.some(item => item.id === made.runner), false, 'the runner is gone from the board');
  assert.ok(ledger.tasks.some(item => item.id === made.task), 'its task stays for task_id');
  assert.equal(r.chatAt('p-allowed', made.runner), undefined, 'its chat was closed');
  await r.fire();
  await r.until(() => r.chat.sent.some(item => /could not start after runner_start returned: worktree could not be made/.test(item.text)));
  const notice = r.chat.sent.find(item => /could not start/.test(item.text));
  assert.match(notice.text, new RegExp(`task_id "${made.task}"`));
  await assert.rejects(r.call('runner_send', { runner: made.runner, message: 'x' }), { code: 'NOT_FOUND' });
});

test('the old way stays: launch "wait" (the default) and wait: true return only once the runner has its message', async t => {
  const held = heldGate(), r = await orchRig(t, { contextMode: 'auto', packInstructions: true, launch: 'background', gate: held.gate });
  let done = false;
  const starting = r.call('runner_start', { ...args(r), wait: true }).then(answer => { done = true; return answer; });
  await later();
  assert.equal(done, false, 'wait: true holds the call');
  held.release();
  const made = await starting;
  assert.equal(made.starting, undefined);
  assert.equal(r.chatAt('p-allowed', made.runner).sent.length, 1);

  const plain = heldGate(), old = await orchRig(t, { contextMode: 'auto', packInstructions: true, gate: plain.gate });
  let back = false;
  const call = old.call('runner_start', args(old)).then(answer => { back = true; return answer; });
  await later();
  assert.equal(back, false, 'without the option the module waits as before');
  plain.release();
  assert.doesNotMatch((await call).note, /handing the task over now/);
});

test('background: runner_send to a resting runner returns before its process takes the message; a send that fails is told', async t => {
  const r = await orchRig(t, { launch: 'background' });
  const made = await r.call('runner_start', { project: r.allowed, task: '첫 일', new_task: { title: '첫 일', steps: [] } });
  const chat = r.chatAt('p-allowed', made.runner);
  await r.until(() => chat.sent.length === 1);
  let let_go;
  const slow = new Promise(resolve => { let_go = resolve; }), real = chat.send;
  chat.send = async (...input) => { await slow; return real(...input); };
  const answer = await r.call('runner_send', { runner: made.runner, task_id: made.task, steps: ['더'], message: '이어서 해라' });
  assert.equal(answer.status, 'sent');
  assert.match(answer.note, /handing it over now/);
  assert.equal(chat.sent.length, 1, 'the call came back before the runner took it');
  let_go();
  await r.until(() => chat.sent.length === 2);
  await r.until(async () => (await journalOf(r, 'launch')).some(line => line.tool === 'runner_send'));

  // The runner is busy working: that message is held in its mailbox at once, as before (nothing slow to hand over).
  chat.work();
  assert.equal((await r.call('runner_send', { runner: made.runner, message: '이것도' })).status, 'queued');
  chat.rest();

  chat.send = async () => { throw new Error('the agent did not start'); };
  await r.call('runner_send', { runner: made.runner, message: '한 번 더' });
  await r.until(async () => (await journalOf(r, 'launch_failed')).some(line => line.tool === 'runner_send'));
  await r.fire();
  await r.until(() => r.chat.sent.some(item => /did not get the message of your runner_send after the call returned: the agent did not start/.test(item.text)));
});

test('after the orchestrator\'s turn ends, the user\'s queued message goes before the notices that waited', async t => {
  const r = await orchRig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '일', new_task: { title: '일', steps: [] } });
  r.chat.work();
  r.runners.waker.note(r.entry.id, made.runner, 'runner a ended its turn');
  await r.fire();
  const before = r.chat.sent.length;
  // The turn ends; within the grace the composer sends what the user queued, and that opens the next turn.
  r.chat.rest(); r.runners.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  assert.ok(WAKE.userFirstMs >= 1000, 'a grace long enough for the window to see the turn end');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.chat.sent.length, before, 'no notice at the moment the turn ended');
  r.chat.work();
  await r.fire();
  assert.equal(r.chat.sent.length, before, 'the user\'s turn runs: the notice still waits');
  // That turn ends too, and no one queued anything: the notice goes out.
  r.chat.rest(); r.runners.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  await r.fire();
  await r.until(() => r.chat.sent.length > before);
  assert.match(r.chat.sent.at(-1).text, /runner a ended its turn/);
});

test('background: runner_close right after the start waits for the hand-over, so the runner is not parked before it got its task', async t => {
  const held = heldGate(), r = await orchRig(t, { contextMode: 'auto', packInstructions: true, launch: 'background', gate: held.gate });
  const made = await r.call('runner_start', args(r));
  const chat = r.chatAt('p-allowed', made.runner);
  let closed = false;
  const closing = r.call('runner_close', { runner: made.runner }).then(answer => { closed = true; return answer; });
  await later();
  assert.equal(closed, false, 'held until the task is handed over');
  held.release();
  await closing;
  assert.equal(chat.sent.length, 1, 'the task went out before the close');
});
