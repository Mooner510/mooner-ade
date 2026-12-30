// The start gate (orchestration/start-gate.js, docs/plan/ORCH_CONTEXT_PACK_20261208.md 10.6): sessions that share a prompt-cache prefix start one after the other until
// the first has put out its first output, so the prefix is written to the cache once. Another prefix never waits; a warm one passes at once; the wait has a ceiling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GATE, createStartGate, gateKeyOf } from '../apps/local-server/src/orchestration/start-gate.js';
import { orchRig } from './orchestration-helpers.mjs';

// A gate whose clock and ceiling timer the test moves by hand.
function manual(config = { maxWaitMs: 1000, ttlMs: 5000 }) {
  let clock = 1000; const timers = [];
  const gate = createStartGate({ now: () => clock, config, timer: (ms, fn) => { const item = { at: clock + ms, fn }; timers.push(item); return () => { item.dead = true; }; } });
  const tick = ms => { clock += ms; for (const item of timers) if (!item.dead && item.at <= clock) { item.dead = true; item.fn(); } };
  return { gate, tick };
}
const settled = async promise => { let state = 'pending'; promise.then(() => { state = 'done'; }, () => { state = 'failed'; }); await new Promise(resolve => setImmediate(resolve)); return state; };

test('the first session of a prefix goes at once; the next waits for its first output and then reads the cache', async () => {
  const { gate, tick } = manual();
  assert.deepEqual(await gate.enter('k', 'a'), { role: 'lead', waitedMs: 0 });
  const second = gate.enter('k', 'b'), third = gate.enter('k', 'c');
  assert.equal(await settled(second), 'pending');
  tick(700);
  assert.equal(gate.output('a'), true);
  assert.deepEqual(await second, { role: 'followed', waitedMs: 700 });
  assert.deepEqual(await third, { role: 'followed', waitedMs: 700 });
  assert.deepEqual(gate.view(), { warm: 1, leading: 0 });
});

test('a prefix that was written less than a cache lifetime ago is warm: no wait; after that it is cold again', async () => {
  const { gate, tick } = manual();
  await gate.enter('k', 'a'); gate.output('a');
  tick(4000);
  assert.deepEqual(await gate.enter('k', 'b'), { role: 'warm', waitedMs: 0 });
  tick(1500);
  assert.equal((await gate.enter('k', 'c')).role, 'lead', 'the cache has run out: the next one writes it again, and the others wait for that');
});

test('another prefix never waits for it', async () => {
  const { gate } = manual();
  await gate.enter('one', 'a');
  assert.equal((await gate.enter('two', 'b')).role, 'lead');
  assert.equal(await settled(gate.enter('one', 'c')), 'pending');
});

test('the wait has a ceiling: a first output that never comes lets the others start anyway', async () => {
  const { gate, tick } = manual();
  await gate.enter('k', 'a');
  const second = gate.enter('k', 'b');
  tick(1000);
  assert.deepEqual(await second, { role: 'timeout', waitedMs: 1000 });
  assert.equal(gate.output('a'), false, 'the late output of the first is nothing to wait for any more');
});

test('a first session that fails before any output hands the lead to the one waiting, which does not count as a saved write', async () => {
  const { gate } = manual();
  await gate.enter('k', 'a');
  const second = gate.enter('k', 'b'), third = gate.enter('k', 'c');
  gate.abandon('a');
  assert.equal((await second).role, 'lead');
  assert.equal(await settled(third), 'pending', 'the third waits for the new lead');
  gate.output('b');
  assert.equal((await third).role, 'followed');
});

test('the key is the agent, the model, the account and the instructions', () => {
  assert.equal(gateKeyOf('claude', 'haiku', 'a', 'text'), gateKeyOf('claude', 'haiku', 'a', 'text'));
  for (const other of [['codex', 'haiku', 'a', 'text'], ['claude', 'sonnet', 'a', 'text'], ['claude', 'haiku', 'b', 'text'], ['claude', 'haiku', 'a', 'text2']]) assert.notEqual(gateKeyOf(...other), gateKeyOf('claude', 'haiku', 'a', 'text'));
  assert.ok(GATE.maxWaitMs > 0 && GATE.ttlMs > GATE.maxWaitMs);
});

const startTwo = async (r, topic) => {
  const args = { project: r.allowed, task: '로그인 화면을 고쳐라', topic, new_task: { title: '로그인 개편', steps: [] } };
  return [r.call('runner_start', args), r.call('runner_start', { ...args, new_task: { title: '결제', steps: [] }, task: '결제도 고쳐라' })];
};

test('two runners started together on one topic: the second starts after the first has put something out, and the journal says it saved a write', async t => {
  const r = await orchRig(t, { contextMode: 'auto', packInstructions: true, gateWaitMs: 5000 });
  r.chat.asked.push({ text: '로그인 화면 개편 부탁', at: 1 });
  const [a, b] = await startTwo(r, '로그인 개편');
  const started = async () => (await r.store.ledger(r.entry.id)).runners, sentOf = list => list.map(runner => r.chatAt('p-allowed', runner.id)?.sent.length ?? 0);
  await r.until(async () => { const list = await started(); return list.length === 2 && sentOf(list).includes(1); });
  await new Promise(resolve => setTimeout(resolve, 150)); // time in which the other one would have gone too
  const runners = await started(), sent = sentOf(runners);
  assert.deepEqual(sent.slice().sort(), [0, 1], 'one went, the other is held at the gate: ' + JSON.stringify(sent));
  const lead = runners[sent.indexOf(1)];
  r.runners.onChatEvent('p-allowed', lead.id, { kind: 'delta', phase: 'text', text: '네' });
  const made = await Promise.all([a, b]);
  assert.ok(made.every(item => item.runner));
  assert.deepEqual(runners.map(runner => r.chatAt('p-allowed', runner.id).sent.length), [1, 1], 'both have their task now');
  const lines = (await r.store.readJournal(r.entry.id)).filter(line => line.kind === 'start_gate');
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].role, lines[0].avoided], ['followed', true]);
  const stats = (await r.route('orch/efficiency', { id: r.entry.id })).gate;
  assert.deepEqual([stats.waits, stats.avoided, stats.timeouts], [1, 1, 0]);
});

test('a session that never gives output does not hold the next one past the ceiling, and that is counted', async t => {
  const r = await orchRig(t, { contextMode: 'auto', packInstructions: true, gateWaitMs: 80 });
  r.chat.asked.push({ text: '로그인 화면 개편 부탁', at: 1 });
  const [a, b] = await startTwo(r, '로그인 개편');
  await Promise.all([a, b]);
  const lines = (await r.store.readJournal(r.entry.id)).filter(line => line.kind === 'start_gate');
  assert.deepEqual(lines.map(line => [line.role, line.avoided]), [['timeout', false]]);
  assert.equal((await r.route('orch/efficiency', { id: r.entry.id })).gate.timeouts, 1);
});

test('contextMode off has no gate: both start at once', async t => {
  const r = await orchRig(t, { contextMode: 'off', gateWaitMs: 5000 });
  const [a, b] = await startTwo(r, undefined);
  await Promise.all([a, b]);
  assert.equal((await r.store.readJournal(r.entry.id)).filter(line => line.kind === 'start_gate').length, 0);
});
