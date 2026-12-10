// Continue a runner that rests, or start a new one (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.3): the rule over the size of its conversation and its cache clock,
// shown in overview, recorded as a choice, held in contextMode pack until the orchestrator gives a reason; and in pack mode two sessions do not share a folder
// at once. contextMode off shows and holds nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { CONTINUE, adviceOf } from '../apps/local-server/src/orchestration/advice.js';

const MIN = 60_000;
const journalOf = async (r, kind) => (await r.store.readJournal(r.entry.id)).filter(line => line.kind === kind);
// A runner that did its task and rests, with a conversation of `tokens` and a cache that has `left` minutes of its hour left.
async function resting(r, { tokens = 50_000, left = 50, title = '앞단', topic } = {}) {
  const made = await r.call('runner_start', { project: r.allowed, task: `${title} 작업`, new_task: { title, steps: ['한 단계'] }, ...(topic && { topic }) });
  const chat = r.chatAt('p-allowed', made.runner);
  chat.contextTokens = tokens; chat.cache = { at: r.now() - (60 - left) * MIN, ttl: 3600 };
  const as = await r.runnerCall(r, made.runner);
  await as('task_done', { check: [], summary: '끝' });
  chat.rest();
  return { id: made.runner, chat, as, task: made.task, topic: made.topic };
}
// A runner that never had a task and rests: a message to it that is no new work (an answer) is taken as it is.
async function idleOnNoTask(r, { tokens = 300_000 } = {}) {
  const made = await r.call('runner_start', { project: r.allowed, task: '그냥 확인' });
  const chat = r.chatAt('p-allowed', made.runner);
  chat.contextTokens = tokens; chat.cache = { at: r.now() - 59 * MIN, ttl: 3600 }; chat.rest();
  return { id: made.runner, chat };
}
const lineOf = async (r, id) => (await r.call('overview')).runners.find(item => item.id === id);

test('the rule: a small conversation with a warm cache is continued; a big one, a cold cache, a closed session start anew', () => {
  const at = 1_000_000_000, state = (tokens, leftMin) => ({ status: 'idle', contextTokens: tokens, cache: { at: at - (60 - leftMin) * MIN, ttl: 3600 } });
  assert.deepEqual(adviceOf(state(50_000, 50), at), { advice: 'continue', why: adviceOf(state(50_000, 50), at).why, warm: 50, contextTokens: 50_000 });
  assert.equal(adviceOf(state(CONTINUE.maxTokens, 50), at).advice, 'continue', 'the limit itself is still fine');
  assert.equal(adviceOf(state(CONTINUE.maxTokens + 1, 50), at).advice, 'fresh');
  assert.match(adviceOf(state(200_000, 50), at).why, /200k tokens/);
  assert.equal(adviceOf(state(50_000, 12), at).advice, 'continue', 'exactly the share is enough');
  assert.equal(adviceOf(state(50_000, 11), at).advice, 'fresh');
  assert.match(adviceOf(state(50_000, 0), at).why, /0 minutes left/);
  assert.equal(adviceOf({ status: 'working', contextTokens: 900_000 }, at).advice, 'amend', 'a runner that works gets changes through its mailbox, whatever its size');
  assert.equal(adviceOf(null, at), null, 'nothing to go on');
  assert.equal(adviceOf(null, at, { parked: true }).advice, 'fresh');
  assert.equal(adviceOf({ status: 'idle' }, at), null, 'no size and no clock: no advice');
  assert.equal(adviceOf({ status: 'idle', contextTokens: 50_000 }, at, { agent: 'codex' }).advice, 'continue', 'another agent has no cache clock, only the size');
  assert.equal(adviceOf({ status: 'idle', contextTokens: 50_000, cache: { at: at - 3_599_000, ttl: 3600 } }, at, { agent: 'codex' }).advice, 'continue');
});

test('overview gives each runner that rests its advice and the reason; off gives none', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const small = await resting(r, { title: '작은 것' }), big = await resting(r, { title: '큰 것', tokens: 180_000 }), cold = await resting(r, { title: '식은 것', left: 5 });
  const [a, b, c] = [await lineOf(r, small.id), await lineOf(r, big.id), await lineOf(r, cold.id)];
  assert.deepEqual([a.advice, a.warm, a.contextTokens], ['continue', 50, 50_000]);
  assert.match(a.adviceWhy, /cache warm for 50 more minutes/);
  assert.deepEqual([b.advice, c.advice], ['fresh', 'fresh']);
  assert.match(b.adviceWhy, /180k tokens/);
  assert.match(c.adviceWhy, /5 minutes left/);
  small.chat.work();
  assert.equal((await lineOf(r, small.id)).advice, 'amend');
  r.settings.contextMode = 'off';
  const off = await lineOf(r, big.id);
  assert.deepEqual([off.advice, off.adviceWhy, off.warm], [undefined, undefined, undefined]);
});

test('auto: continuing against the advice is allowed and recorded as a choice; starting new on a topic records the other choice', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const big = await resting(r, { tokens: 180_000 });
  const sent = await r.call('runner_send', { runner: big.id, message: '이어서 해라', new_task: { title: '이어진 일', steps: [] } });
  assert.equal(sent.status, 'sent');
  assert.deepEqual((await journalOf(r, 'choice')).map(line => [line.chose, line.advice, line.runner, line.contextTokens]), [['continue', 'fresh', big.id, 180_000]]);
  // A small follow-up with a warm cache: advised, recorded.
  const small = await resting(r, { title: '작은 것' });
  await r.call('runner_send', { runner: small.id, message: '작은 후속', new_task: { title: '후속', steps: [] }, budget_usd: 5 });
  const lines = await journalOf(r, 'choice');
  assert.deepEqual(lines.at(-1).advice, 'continue');
  // A new runner on the topic of a runner that rests: the other choice, with what the rule said about the one it did not continue.
  const third = await resting(r, { title: '또 하나', topic: '로그인', tokens: 30_000 });
  await r.call('runner_start', { project: r.allowed, task: '새로 시작', new_task: { title: '새 일', steps: [] }, topic: third.topic.id });
  const fresh = (await journalOf(r, 'choice')).filter(line => line.chose === 'fresh');
  assert.deepEqual(fresh.map(line => [line.runner, line.advice]), [[third.id, 'continue']]);
  // A message that is no new work (an answer) is no choice.
  const before = (await journalOf(r, 'choice')).length, plain = await idleOnNoTask(r);
  await r.call('runner_send', { runner: plain.id, message: '답: 네' });
  assert.equal((await journalOf(r, 'choice')).length, before);
});

test('pack: continuing a runner the rule advises against is held until the orchestrator gives a reason', async t => {
  const r = await orchRig(t, { contextMode: 'pack' });
  const big = await resting(r, { tokens: 180_000 });
  await assert.rejects(r.call('runner_send', { runner: big.id, message: '이어서', new_task: { title: '이어진 일', steps: [] } }), error => error.code === 'FRESH_BETTER' && /180k tokens/.test(error.message) && /runner_start/.test(error.message));
  assert.equal(big.chat.sent.length, 1, 'nothing was sent');
  assert.equal((await r.store.ledger(r.entry.id)).tasks.length, 1, 'no task was made by the refused call');
  const sent = await r.call('runner_send', { runner: big.id, message: '이어서', new_task: { title: '이어진 일', steps: [] }, continue_reason: '이 러너가 DB 마이그레이션 상태를 쥐고 있다' });
  assert.equal(sent.status, 'sent');
  assert.equal((await journalOf(r, 'choice'))[0].reason, '이 러너가 DB 마이그레이션 상태를 쥐고 있다');
  // The advice "continue" needs no reason, and an answer is no new work.
  const small = await resting(r, { title: '작은 것' });
  assert.equal((await r.call('runner_send', { runner: small.id, message: '이어서', new_task: { title: '후속', steps: [] }, budget_usd: 5 })).status, 'sent');
  const answered = await idleOnNoTask(r);
  assert.equal((await r.call('runner_send', { runner: answered.id, message: '답: 네' })).status, 'sent');
});

test('pack: a closed (parked) runner is advised against too; auto and off hold nothing', async t => {
  for (const [mode, held] of [['pack', true], ['auto', false], ['off', false]]) {
    const r = await orchRig(t, { contextMode: mode });
    const old = await resting(r, { tokens: 30_000 });
    await r.call('runner_close', { runner: old.id });
    const attempt = r.call('runner_send', { runner: old.id, message: '이어서', new_task: { title: '이어진 일', steps: [] } });
    if (held) await assert.rejects(attempt, { code: 'FRESH_BETTER' }); else await attempt;
  }
});

test('a continued runner is told what changed on its topic meanwhile, once', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const first = await resting(r, { title: '첫째', topic: '로그인' });
  const other = await r.call('runner_start', { project: r.allowed, task: '둘째 일', new_task: { title: '둘째', steps: [] }, topic: first.topic.id });
  r.tick(5000);
  await (await r.runnerCall(r, other.runner))('task_done', { check: [], summary: '끝', closeout: { decided: ['세션은 쿠키로 둔다'], open: ['모바일'] } });
  r.tick(5000);
  await r.call('runner_send', { runner: first.id, message: '이어서', new_task: { title: '셋째', steps: [] } });
  const text = first.chat.sent.at(-1).text;
  assert.match(text, /What changed on your topic since you started or last read it[\s\S]*session "둘째" ended: decided 세션은 쿠키로 둔다/);
  assert.ok(text.indexOf('What changed') < text.indexOf('이어서'), 'before the message');
  // Told once.
  first.chat.rest();
  await (await r.runnerCall(r, first.id))('task_done', { check: [], summary: '또 끝' });
  await r.call('runner_send', { runner: first.id, message: '한 번 더', new_task: { title: '넷째', steps: [] } });
  assert.doesNotMatch(first.chat.sent.at(-1).text, /What changed on your topic/);
  // Someone rewrites the understanding (an orchestrator, the user): that is told too, with the new text.
  first.chat.rest();
  await (await r.runnerCall(r, first.id))('task_done', { check: [], summary: '다시 끝' });
  const read = await r.call('topic_read', { topic: first.topic.id });
  r.tick(5000);
  await r.call('topic_write', { topic: first.topic.id, version: read.version, text: `${read.understanding.trimEnd()}

사용자가 바로잡은 줄` });
  r.tick(5000);
  await r.call('runner_send', { runner: first.id, message: '다섯째', new_task: { title: '다섯째', steps: [] } });
  assert.match(first.chat.sent.at(-1).text, /rewritten by orchestrator; it reads now:[\s\S]*사용자가 바로잡은 줄/);
  // A runner on no topic has no such note.
  const plain = await r.call('runner_start', { project: r.allowed, task: '주제 없음' });
  r.chatAt('p-allowed', plain.runner).rest();
  await r.call('runner_send', { runner: plain.runner, message: '이어서', new_task: { title: '이어짐', steps: [] } });
  assert.doesNotMatch(r.chatAt('p-allowed', plain.runner).sent.at(-1).text, /What changed/);
});

test('pack: a second session does not start in a folder where another works without a worktree of its own; it starts when that one ends', async t => {
  for (const mode of ['auto', 'pack']) {
    const r = await orchRig(t, { contextMode: mode });
    const one = await r.call('runner_start', { project: r.allowed, task: '첫째 일', new_task: { title: '첫째', steps: [] } });
    r.chatAt('p-allowed', one.runner).work();
    const two = await r.call('runner_start', { project: r.allowed, task: '둘째 일', new_task: { title: '둘째', steps: [] } });
    if (mode === 'auto') { assert.ok(two.runner, 'as before: it starts at once'); continue; }
    assert.equal(two.queued, true);
    assert.match(two.note, /works in this folder without a worktree of its own/);
    assert.equal((await r.store.ledger(r.entry.id)).runners.length, 1);
    // Another folder is no obstacle.
    const elsewhere = await r.call('runner_start', { project: r.other, task: '다른 폴더', new_task: { title: '다른', steps: [] } }).catch(error => error);
    assert.ok(elsewhere.runner || elsewhere.code === 'FORBIDDEN' || elsewhere.queued !== true, 'a different folder does not wait for this one');
    // The first one ends: the waiting start runs.
    const chat = r.chatAt('p-allowed', one.runner);
    chat.rest();
    await (await r.runnerCall(r, one.runner))('task_done', { check: [], summary: '끝' });
    r.runners.onChatEvent('p-allowed', one.runner, { kind: 'result', status: 'success', costUsd: 0.1 });
    await r.until(async () => (await r.store.ledger(r.entry.id)).runners.length === 2);
    assert.equal((await r.store.ledger(r.entry.id)).runners.length, 2, 'it started by itself');
    await r.settled();
  }
});

test('a message from another chat over the agent bus to an orchestrator is written in its journal (who and how long, never the words)', async t => {
  const r = await orchRig(t, {});
  const home = r.projects.get('home').chats.get(r.entry.chatId);
  const text = '[ADE agent bus] Message from "아카이브" (claude), chat id 3d71abd4-0000.\nAnother AI agent sent this.\n---\n비밀 내용';
  r.runners.onChatEvent('home', r.entry.chatId, { kind: 'user', text, by: 'plugin' });
  r.runners.onChatEvent('home', r.entry.chatId, { kind: 'user', text: '그냥 사용자의 말', by: undefined });
  r.runners.onChatEvent('home', r.entry.chatId, { kind: 'user', text, by: undefined });
  await r.settled();
  const lines = await journalOf(r, 'bus_in');
  assert.ok(home);
  assert.deepEqual(lines.map(line => [line.from, line.chars]), [['3d71abd4-0000', text.length]]);
  assert.ok(!JSON.stringify(lines).includes('비밀'));
});
