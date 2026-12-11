// A runner whose turn ended while its own background work still runs is waiting, not stopped: the end of that work starts its next turn by itself.
// Seen in a real ledger (2026-12-06 to 12-11): 134 notices "ended its turn. It sent no task_done" reached the orchestrator, 132 of them while the
// runner still had subagents or a background shell running. 107 times the runner went on by itself minutes later, so the orchestrator's turn could
// only say "still waiting"; 15 times it sent the runner on in the middle of its own wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';

const MINUTE = 60_000;
const ledgerOf = r => r.store.ledger(r.entry.id);
const runnerOf = async (r, id) => (await ledgerOf(r)).runners.find(item => item.id === id);
const told = r => r.chat.sent.map(item => item.text).join('\n');
const journal = async (r, kind) => (await r.store.readJournal(r.entry.id)).filter(line => line.kind === kind);

async function started(t) {
  const r = await orchRig(t);
  const start = await r.call('runner_start', { project: r.allowed, task: '항목 쓰기', new_task: { title: '항목 쓰기', steps: ['조사', '검증'] } });
  const chat = r.projects.get('p-allowed').chats.get(start.runner);
  return { r, start, chat };
}
const end = async (r, chat, runnerId, text) => { chat.work(); const event = chat.answer(text); r.runners.onChatEvent('p-allowed', runnerId, event); await r.settled(); return event; };

test('a turn that ends while the runner waits for its own background work wakes nobody; the turn after it is told as usual', async t => {
  const { r, start, chat } = await started(t);
  chat.liveTasks = ['toolu_1', 'toolu_2'];
  await end(r, chat, start.runner, '검증 에이전트 둘을 기다린다.');
  await r.fire(); await r.settled();
  assert.doesNotMatch(told(r), /ended its turn/, 'the orchestrator is not woken for a wait');
  assert.equal((await runnerOf(r, start.runner)).turns, 1, 'the turn is counted all the same');
  assert.deepEqual((await journal(r, 'turn_waiting')).map(line => line.tasks), [2]);
  // Long after, still waiting: no "idle with steps open" reminder either.
  r.tick(60 * MINUTE); await r.runners.tick(); await r.fire(); await r.settled();
  assert.doesNotMatch(told(r), /has been idle for|ended its turn/);
  // The background work ended and started its next turn; that one ends with nothing running.
  chat.liveTasks = [];
  await end(r, chat, start.runner, '검증 결과를 반영했다. 남은 것은 병합이다.');
  await r.until(async () => { await r.fire(); return /sent no task_done and its task "항목 쓰기" is still open/.test(told(r)); });
  assert.match(told(r), /Its last words: "검증 결과를 반영했다/);
  assert.doesNotMatch(told(r), /검증 에이전트 둘을 기다린다/, 'the wait itself was never told');
});

test('background work that ends without a turn of the runner: the end that was kept back is told then, once', async t => {
  const { r, start, chat } = await started(t);
  chat.liveTasks = ['toolu_1'];
  await end(r, chat, start.runner, '백그라운드 조사를 기다린다.');
  await r.runners.tick(); await r.fire(); await r.settled();
  assert.doesNotMatch(told(r), /ended its turn/, 'still running: still held');
  chat.liveTasks = []; // given up on, or stopped: nothing will start its next turn
  await r.runners.tick();
  await r.until(async () => { await r.fire(); return /ended its turn\. It sent no task_done/.test(told(r)); });
  assert.match(told(r), /Its last words: "백그라운드 조사를 기다린다\."/);
  assert.equal((await runnerOf(r, start.runner)).turns, 1, 'told late, not counted twice');
  const before = r.chat.sent.length;
  await r.runners.tick(); await r.fire(); await r.settled();
  assert.equal(r.chat.sent.filter(item => /It sent no task_done/.test(item.text)).length, 1, 'told once');
  assert.ok(r.chat.sent.length >= before);
});

test('a report is news even while something still runs in the background', async t => {
  const { r, start, chat } = await started(t);
  chat.liveTasks = ['toolu_server'];
  await (await r.runnerCall(r, start.runner))('task_done', { summary: '항목 12개를 썼다', check: [] });
  await end(r, chat, start.runner, '끝냈다.');
  await r.until(async () => { await r.fire(); return /reported done: "항목 12개를 썼다"/.test(told(r)); });
  assert.equal((await journal(r, 'turn_waiting')).length, 0);
});
