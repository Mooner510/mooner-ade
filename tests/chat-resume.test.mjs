import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { buildClaudeArgs } from '../apps/local-server/src/chat-claude.js';
import { createChatProtocol } from '../apps/local-server/src/chat-rpc.js';
import { cleanLimitWait, codexLimitEvent, limitRefusal, RESUME_LATE_MS, RESUME_MARGIN_MS, RESUME_TEXT, resumeStep } from '../apps/local-server/src/chat-resume.js';

const until = async (predicate, what = 'chat did not settle') => { for (let i = 0; i < 500; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(what); };
const script = fileURLToPath(new URL('./fixtures/fake-claude-plan-limit.mjs', import.meta.url));
async function open(t, { env = {}, ...extra } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-resume-'));
  const events = [], options = { directory, id: 'resume', cwd: directory, env, executable: process.execPath, executableArgs: [script], onEvent: event => events.push(event), resumeCheckMs: 20, ...extra };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { events, options, metaFile: path.join(directory, 'chat', 'resume', 'meta.json'), get session() { return session; }, async reopen(change) { await session.close(); await change?.(); session = await openChatSession(options); return session; } };
}
const idle = chat => until(() => chat.session.state().status === 'idle' && chat.events.some(event => event.kind === 'result'));
const sent = chat => chat.events.filter(event => event.kind === 'user').map(event => event.text);
// Moves the recorded reset into the past, as the clock would.
const passReset = (chat, ago) => chat.reopen(async () => { const meta = JSON.parse(await readFile(chat.metaFile, 'utf8')); meta.limitWait.resetsAt = Date.now() - ago; await writeFile(chat.metaFile, JSON.stringify(meta)); });

test('a refusal, its due time and the stored record', () => {
  const now = 1_000_000_000_000, event = { kind: 'limit', status: 'rejected', limit: 'five_hour', resetsAt: now / 1000 + 60 };
  assert.deepEqual(limitRefusal(event, now), { limit: 'five_hour', resetsAt: now + 60_000 });
  assert.equal(limitRefusal({ ...event, status: 'allowed_warning' }, now), null, 'a warning stops nothing');
  assert.equal(limitRefusal({ ...event, overage: true }, now), null, 'extra usage carries on');
  assert.equal(limitRefusal({ ...event, resetsAt: null }, now), null);
  assert.equal(limitRefusal({ ...event, resetsAt: now / 1000 - 1 }, now), null);
  const wait = { limit: null, resetsAt: now, on: true };
  assert.equal(resumeStep(wait, now + RESUME_MARGIN_MS - 1), 'wait');
  assert.equal(resumeStep(wait, now + RESUME_MARGIN_MS), 'go');
  assert.equal(resumeStep(wait, now + RESUME_LATE_MS + 1), 'late');
  assert.equal(resumeStep({ ...wait, on: false }, now + RESUME_MARGIN_MS), 'wait');
  assert.equal(resumeStep(undefined, now), 'wait');
  assert.equal(cleanLimitWait({ resetsAt: 'soon', on: true }), null);
  assert.deepEqual(cleanLimitWait({ resetsAt: 5, on: 'yes', extra: 1 }), { limit: null, resetsAt: 5, on: false });
});

test('Codex: the full window of the last reading is the one that refused the turn', () => {
  const window = (usedPercent, windowDurationMins, resetsAt) => ({ usedPercent, windowDurationMins, resetsAt });
  assert.equal(codexLimitEvent({ primary: window(80, 300, 10), secondary: window(20, 10080, 20) }), null);
  assert.equal(codexLimitEvent({ primary: window(100, 300, 10), secondary: window(20, 10080, 20) }).limit, 'five_hour');
  const both = codexLimitEvent({ primary: window(100, 300, 10), secondary: window(100, 10080, 20) });
  assert.deepEqual([both.limit, both.resetsAt, both.status], ['seven_day', 20, 'rejected'], 'the later one is what is waited for');
  const events = [], protocol = createChatProtocol('codex', { write: async () => {}, emit: event => events.push(event) });
  protocol.handle({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: window(100, 300, 99) } } });
  protocol.handle({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: null, secondary: window(3, 10080, 200) } } }); // a sparse update keeps the other window
  protocol.handle({ method: 'turn/completed', params: { turn: { status: 'failed', error: { message: 'limit', codexErrorInfo: 'usageLimitExceeded' } } } });
  assert.deepEqual(events.filter(event => event.kind === 'limit' || event.kind === 'result').map(event => [event.kind, event.resetsAt ?? event.status]), [['limit', 99], ['result', 'failed']]);
  protocol.handle({ method: 'thread/prediction/updated', params: { threadId: undefined, sourceTurnId: 't', result: { type: 'completed', text: '커밋해줘' } } });
  protocol.handle({ method: 'thread/prediction/updated', params: { sourceTurnId: 't', result: { type: 'failed' } } });
  assert.deepEqual(events.filter(event => event.kind === 'suggestion').map(event => event.text), ['커밋해줘']);
  protocol.dispose();
});

test('Codex: with no full window reported, the time in the words of the refusal is the reset', () => {
  const now = new Date(2026, 11, 29, 20, 41, 37).getTime(), said = text => codexLimitEvent({}, { message: `You’ve hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again ${text}`, now });
  const at = (...parts) => new Date(...parts).getTime() / 1000;
  assert.deepEqual([said('at 10:41 PM.').resetsAt, said('at 10:41 PM.').limit, said('at 10:41 PM.').status], [at(2026, 11, 29, 22, 42), null, 'rejected'], 'the minute it is cut to has passed by then');
  assert.equal(said('at 8:41 PM.').resetsAt, at(2026, 11, 29, 20, 42), 'within this minute');
  assert.equal(said('at Jan 2nd, 2027 12:05 AM.').resetsAt, at(2027, 0, 2, 0, 6));
  assert.equal(said('at Dec 31st, 2026 12:59 PM.').resetsAt, at(2026, 11, 31, 13, 0));
  for (const text of ['later.', 'at 7:00 PM.', 'at Foo 2nd, 2027 1:00 PM.', 'at ane 2nd, 2027 1:00 PM.']) assert.equal(said(text), null, text);
  assert.equal(codexLimitEvent({}, {}), null);
  const events = [], protocol = createChatProtocol('codex', { write: async () => {}, emit: event => events.push(event) });
  protocol.handle({ method: 'turn/completed', params: { turn: { status: 'failed', error: { message: 'You’ve hit your usage limit. Try again at Jan 2nd, 2099 12:05 AM.', codexErrorInfo: 'usageLimitExceeded' } } } });
  assert.deepEqual(events.map(event => event.kind).filter(kind => kind === 'limit' || kind === 'result'), ['limit', 'result']);
  protocol.dispose();
});

test('a turn the plan limit cut off waits for the reset only when asked to, and goes on once by itself', async t => {
  const chat = await open(t);
  await chat.session.send('limit please'); await idle(chat);
  const wait = chat.session.state().limitWait;
  assert.equal(wait.limit, 'five_hour'); assert.equal(wait.on, false, 'off unless the setting or the user turns it on'); assert.ok(wait.resetsAt > Date.now());
  await chat.session.limitResume({ on: true });
  assert.equal(chat.session.state().limitWait.on, true);
  assert.equal(chat.session.atWork(), true, 'the PC stays awake for a reset within hours');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(sent(chat), ['limit please'], 'nothing goes out before the reset');
  await passReset(chat, RESUME_MARGIN_MS + 1000); // the choice survives a restart of ADE
  await until(() => sent(chat).length === 2);
  assert.equal(sent(chat)[1], RESUME_TEXT);
  assert.equal(chat.events.findLast(event => event.kind === 'user').by, 'ade', 'never quoted as the user\'s own words');
  await until(() => chat.session.state().status === 'idle');
  assert.equal(chat.session.state().limitWait, null);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(sent(chat).length, 2);
});

test('a message of the user takes the place of the wait, and a reset long past is left to a button', async t => {
  const chat = await open(t, { limitResume: () => true });
  await chat.session.send('limit please'); await idle(chat);
  assert.equal(chat.session.state().limitWait.on, true, 'the setting turns it on from the start');
  await chat.session.send('hello'); await until(() => chat.session.state().status === 'idle');
  assert.equal(chat.session.state().limitWait, null);
  await assert.rejects(chat.session.limitResume({ on: true }), error => error.code === 'NOT_FOUND');
  await chat.session.send('limit again'); await until(() => chat.session.state().limitWait);
  await passReset(chat, RESUME_LATE_MS + 60_000);
  await until(() => chat.session.state().limitWait?.on === false);
  assert.equal(sent(chat).length, 3, 'nothing started hours late');
  await chat.session.limitResume({ now: true });
  assert.equal(sent(chat).at(-1), RESUME_TEXT);
  await until(() => chat.session.state().status === 'idle');
});

test('ADE goes on at most twice in a row without a word from the user', async t => {
  const chat = await open(t, { limitResume: () => true, env: { FAKE_ALWAYS_LIMIT: '1' } });
  await chat.session.send('work'); await idle(chat);
  for (const round of [1, 2]) {
    assert.equal(chat.session.state().limitWait.on, true, `round ${round}`);
    await passReset(chat, RESUME_MARGIN_MS + 1000);
    await until(() => sent(chat).length === round + 1 && chat.session.state().status === 'idle' && chat.session.state().limitWait?.resetsAt > Date.now());
  }
  assert.equal(chat.session.state().limitWait.on, false);
});

test('sending the refused message again takes the wait away', async t => {
  const chat = await open(t);
  await chat.session.send('limit please'); await idle(chat);
  assert.ok(chat.session.state().limitWait);
  const retried = chat.session.retry(); await until(() => chat.session.state().status === 'working' || chat.events.filter(event => event.kind === 'result').length === 2);
  await retried; await until(() => chat.events.filter(event => event.kind === 'result').length === 2 && chat.session.state().status === 'idle');
  assert.ok(chat.session.state().limitWait.resetsAt > Date.now(), 'refused again: a wait of its own');
});

test('extra usage leaves no wait', async t => {
  const chat = await open(t, { limitResume: () => true });
  await chat.session.send('limit with extra usage'); await idle(chat);
  assert.equal(chat.session.state().limitWait, null);
});

test('the next-message guess is shown while the chat rests and is gone when a turn starts', async t => {
  const chat = await open(t, { suggestions: () => true });
  await chat.session.send('hello'); await until(() => chat.session.state().suggestion);
  assert.equal(chat.session.state().suggestion, '테스트도 돌려줘');
  assert.equal(chat.session.state().status, 'idle', 'the guess is not a turn');
  assert.ok(!chat.session.replay().events?.some?.(event => event.kind === 'suggestion'), 'nothing of it is stored');
  await chat.session.send('limit'); assert.equal(chat.session.state().suggestion, '');
  await until(() => chat.session.state().status === 'idle');
  await chat.session.send('hello'); await until(() => chat.session.state().suggestion);
  await chat.session.reset(); assert.equal(chat.session.state().suggestion, '');
  assert.ok(buildClaudeArgs({ suggestions: true }).includes('--prompt-suggestions'));
  assert.ok(!buildClaudeArgs({}).includes('--prompt-suggestions'));
});
