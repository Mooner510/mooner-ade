import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { accountBlock, accountKey, accountRotation, createAccountRotation, ROTATE_TEXT, validAccountRotation, validArtifactAccount } from '../apps/local-server/src/account-rotation.js';
import { SETTINGS_LOCKED, validateAppState } from '../apps/local-server/src/ui-state.js';

const HOUR = 3600_000, wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (predicate, what = 'chat did not settle') => { for (let i = 0; i < 800; i++) { if (predicate()) return; await wait(10); } assert.fail(what); };

test('the settings: off with no account until the user says so, and nothing but known values', () => {
  assert.deepEqual(accountRotation(undefined), { on: false, accounts: [] });
  assert.deepEqual(accountRotation({ on: 'yes', accounts: [] }), { on: false, accounts: [] }, 'a broken value turns nothing on');
  const good = { on: true, accounts: [{ id: 'l_a', session: 80, weekly: 100 }, { id: 'l_b', off: true }] };
  assert.equal(validAccountRotation(good), true); assert.deepEqual(accountRotation(good), good);
  assert.equal(validAccountRotation({ on: true, accounts: [{ id: 'l_a' }, { id: 'l_a', agent: 'codex', session: 70 }] }), true, 'accounts of both tools in one order');
  for (const bad of [null, [], 'on', {}, { on: true }, { on: true, accounts: {} }, { on: true, accounts: [{}] }, { on: true, accounts: [{ id: '../x' }] }, { on: true, accounts: [{ id: 'a' }, { id: 'a' }] },
    { on: true, accounts: [{ id: 'a', session: 0 }] }, { on: true, accounts: [{ id: 'a', weekly: 101 }] }, { on: true, accounts: [{ id: 'a', session: 1.5 }] }, { on: true, accounts: [{ id: 'a', note: 'x' }] }, { on: true, accounts: [{ id: 'a', agent: 'grok' }] }, { on: true, accounts: [{ id: 'a', agent: 'codex' }, { id: 'a', agent: 'codex' }] }, { on: true, accounts: [], extra: 1 }]) assert.equal(validAccountRotation(bad), false, JSON.stringify(bad));
  assert.equal(validArtifactAccount(''), true); assert.equal(validArtifactAccount('l_a'), true);
  for (const bad of [null, 3, 'a b', '../x']) assert.equal(validArtifactAccount(bad), false);
  const state = settings => ({ version: 1, openProjects: [], activeProjectId: '', settings });
  assert.deepEqual(validateAppState(state({ accountRotation: good, artifactAccount: 'l_a' })).settings, { accountRotation: good, artifactAccount: 'l_a' });
  assert.throws(() => validateAppState(state({ accountRotation: { on: 1, accounts: [] } })), { code: 'INVALID_INPUT' });
  assert.throws(() => validateAppState(state({ artifactAccount: {} })), { code: 'INVALID_INPUT' });
  assert.ok(SETTINGS_LOCKED.has('accountRotation') && SETTINGS_LOCKED.has('artifactAccount'), 'an agent does not choose the accounts it runs on');
});

test('what keeps an account from being used', () => {
  const now = 1_000_000_000_000, window = (key, percent, resetsAt = now + HOUR) => ({ key, percent, resetsAt });
  const block = (windows, item = {}, more = {}) => accountBlock({ item: { id: 'a', ...item }, reading: { windows }, now, ...more });
  assert.equal(block([window('session', 99.9), window('weekly', 50)]), null);
  assert.equal(accountBlock({ item: { id: 'a', session: 10 }, reading: null, now }), null, 'an account that cannot be read counts as free: the provider answers then');
  assert.deepEqual(block([window('session', 80)], { session: 80 }), { kind: 'rule', label: '5시간 사용량 80%', resetsAt: now + HOUR, rule: true });
  assert.equal(block([window('session', 79.9)], { session: 80 }), null);
  assert.deepEqual(block([window('session', 100)]), { kind: 'plan', label: '5시간 한도', resetsAt: now + HOUR, rule: false });
  assert.equal(block([window('session', 100, now - 1)]), null, 'its reset has passed since it was read');
  assert.equal(block([window('session', 90), window('weekly', 95, now + 50 * HOUR)], { session: 80, weekly: 90 }).resetsAt, now + 50 * HOUR, 'free only when the longest one is over');
  assert.deepEqual([block([window('session', 90), window('weekly', 100, now + 50 * HOUR)], { session: 80 })].map(item => [item.kind, item.rule]), [['plan', true]]);
  assert.equal(block([window('fable', 100)], {}, { model: 'claude-opus-5-6' }), null, 'a model\'s own limit is not another model\'s');
  assert.equal(block([window('fable', 100)], {}, { model: 'claude-fable-5-2' }).label, 'Fable 한도');
  const refusals = [{ label: '주간 한도', window: 'weekly', family: null, until: now + 5 * HOUR, at: now - 1000 }];
  assert.equal(accountBlock({ item: { id: 'a' }, reading: null, refusals, now }).resetsAt, now + 5 * HOUR);
  assert.equal(accountBlock({ item: { id: 'a' }, reading: null, refusals, now: now + 6 * HOUR }), null);
});

// A rotation over stand-in accounts: `use` holds the percent of each one's windows.
function rig(settings, { kinds = {}, now } = {}) {
  const use = {}, reads = [];
  const rotation = createAccountRotation({ settings: () => settings, ...(now && { now }), waitMs: 200,
    account: id => kinds[id] === null ? undefined : { id, label: id.toUpperCase(), kind: 'claude-login', ...kinds[id] },
    readUsage: async id => { reads.push(id); if (use[id] === 'slow') await wait(2000); if (use[id] === 'broken') throw new Error('offline'); return { readAt: (now ?? Date.now)(), windows: Object.entries(use[id] ?? {}).map(([key, percent]) => ({ key, percent, resetsAt: (now ?? Date.now)() + (key === 'weekly' ? 40 : 2) * HOUR })) }; } });
  return { rotation, use, reads };
}

test('the next account is the first of the list with room', async () => {
  let clock = 1_000_000_000_000;
  const settings = { on: true, accounts: [{ id: 'a', session: 80 }, { id: 'key' }, { id: 'gone' }, { id: 'out' }, { id: 'skip', off: true }, { id: 'b' }, { id: 'c' }] };
  const { rotation, use, reads } = rig(settings, { now: () => clock, kinds: { key: { kind: 'key' }, gone: null, out: { signedOut: true }, c: { kind: 'token' } } });
  assert.equal(rotation.size(), 3, 'an API key, a removed, a signed-out and a switched-off account are not used');
  use.a = { session: 79 };
  assert.equal(await rotation.next('a'), null); assert.deepEqual(reads, ['a'], 'the others are not read while there is room');
  use.a = { session: 80 };
  assert.equal((await rotation.next('a')).to, 'b');
  assert.equal(await rotation.next('skip'), null, 'an account outside the list is the user\'s own choice');
  rotation.refuse('b', { limit: 'five_hour', resetsAt: clock + HOUR }, 'claude-opus-5-6');
  assert.equal((await rotation.next('a')).to, 'c', 'one that was refused a moment ago is passed over, whatever its last reading says');
  rotation.refuse('c', { limit: 'seven_day', resetsAt: clock + 30 * HOUR }, 'claude-opus-5-6');
  const none = await rotation.next('a');
  assert.deepEqual([none.to, none.resetsAt - clock, none.block.rule], [null, HOUR, true], 'nothing left: the first reset is what is waited for');
  clock += HOUR + 1;
  assert.equal((await rotation.next('a')).to, 'b');
  assert.equal(await rotation.above('b'), null); use.a = { session: 3 };
  assert.equal(await rotation.above('b'), 'a'); assert.equal(await rotation.above('a'), null);
});

test('accounts of both tools stand in one order, and what a chat cannot reach is passed over', async () => {
  const settings = { on: true, accounts: [{ id: 'a' }, { id: 'g', agent: 'codex' }, { id: 'b' }, { id: 'gk', agent: 'codex' }] }, use = {}, kinds = { a: 'claude-login', b: 'claude-login', g: 'codex-login', gk: 'key' };
  const rotation = createAccountRotation({ settings: () => settings, waitMs: 200, account: (id, agent = 'claude') => (agent === 'codex') === id.startsWith('g') ? { id, label: id, kind: kinds[id] } : undefined,
    readUsage: async (id, agent) => ({ readAt: Date.now(), windows: [{ key: 'session', percent: use[accountKey(agent, id)] ?? 0, resetsAt: Date.now() + HOUR }] }) });
  assert.equal(rotation.size(), 3, 'a key of Codex has no plan to use up either'); assert.equal(accountKey('claude', 'a'), 'a'); assert.equal(accountKey('codex', 'g'), 'codex:g');
  use.a = 100; assert.equal((await rotation.next('a')).to, 'codex:g'); assert.equal((await rotation.next('a', null, tool => tool === 'claude')).to, 'b'); use['codex:g'] = 100; assert.equal((await rotation.next('codex:g')).to, 'b'); use.a = 0; assert.equal((await rotation.next('codex:g')).to, 'a');
  rotation.refuse('codex:g', { limit: 'five_hour', resetsAt: Date.now() + HOUR }, 'gpt'); assert.equal((await rotation.room('codex', 'g', null)).label, '5시간 한도'); assert.equal(await rotation.room('claude', 'a', null), null);
});

test('a limit of one model leaves the account to the others, and a window given back early counts', async () => {
  let clock = 1_000_000_000_000;
  const { rotation, use } = rig({ on: true, accounts: [{ id: 'a' }, { id: 'b' }] }, { now: () => clock });
  rotation.refuse('a', { limit: 'seven_day_fable', resetsAt: clock + 30 * HOUR }, 'claude-fable-5-2');
  assert.equal((await rotation.next('a', 'claude-fable-5-2')).to, 'b'); assert.equal(await rotation.next('a', 'claude-opus-5-6'), null);
  rotation.refuse('b', { limit: 'seven_day', resetsAt: clock + 30 * HOUR }, 'claude-opus-5-6'); use.b = { weekly: 2 };
  assert.equal((await rotation.next('b')).to, 'a', 'a reading as old as the refusal does not undo it');
  clock += 10 * 60_000;
  assert.equal(await rotation.next('b'), null, 'the provider started the week over');
});

test('an account that cannot be read, or not in time, is tried', async () => {
  const { rotation, use } = rig({ on: true, accounts: [{ id: 'a', session: 50 }, { id: 'b' }] });
  use.a = { session: 60 }; use.b = 'broken'; assert.equal((await rotation.next('a')).to, 'b');
  const from = Date.now(); use.b = 'slow'; assert.equal((await rotation.next('a')).to, 'b'); assert.ok(Date.now() - from < 1500);
});

// ── in a chat ──
const script = fileURLToPath(new URL('./fixtures/fake-claude-plan-limit.mjs', import.meta.url));
async function open(t, { settings = { on: true, accounts: [{ id: 'a' }, { id: 'b' }] }, full = [], env = {}, ...extra } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-rotation-')), refusing = new Set(full), runs = [], events = [];
  const { rotation, use, reads } = rig(settings);
  const known = id => ['a', 'b', 'c'].includes(id) ? { id, label: `계정 ${id.toUpperCase()}`, kind: 'claude-login' } : undefined;
  const accounts = { get: known, legacyId: () => 'a', authOf: () => 'login', keyId: () => null, identity: () => null, prepare: async id => { runs.push(id); return {}; } };
  const options = { directory, id: 'rotate', cwd: directory, accounts, rotation, env: id => ({ ...env, FAKE_ALWAYS_LIMIT: refusing.has(id) ? '1' : '' }), executable: process.execPath, executableArgs: [script], onEvent: event => events.push(event),
    limitPollMs: 40, defaults: { account: 'a' }, readUsage: async () => ({ windows: [] }), ...extra };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { settings, refusing, runs, events, use, reads, meta: async () => JSON.parse(await readFile(path.join(directory, 'chat', 'rotate', 'meta.json'), 'utf8')), get session() { return session; }, get state() { return session.state(); },
    said: () => events.filter(event => event.kind === 'user').map(event => event.text), results: () => events.filter(event => event.kind === 'result').map(event => [event.account, event.status]),
    notes: () => events.filter(event => event.subtype === 'account_rotate').map(event => event.text), async reopen() { await session.close(); session = await openChatSession(options); return session; } };
}
const named = rotation => ({ ...rotation, accounts: rotation.accounts.map(account => account.id) });
const done = (chat, results) => until(() => chat.results().length >= results && chat.state.status === 'idle' && !chat.state.limitWait?.moving, `results: ${JSON.stringify(chat.results())}`);

test('off: a refused turn stays where it was, whatever accounts there are', async t => {
  const chat = await open(t, { settings: { on: false, accounts: [{ id: 'a' }, { id: 'b' }] }, full: ['a'] });
  await chat.session.send('work'); await done(chat, 1); await wait(120);
  assert.deepEqual(chat.results(), [['a', 'failed']]); assert.equal(chat.state.account.id, 'a'); assert.ok(chat.state.limitWait); assert.deepEqual(named(chat.state.rotation), { chat: null, on: false, accounts: ['a', 'b'] });
  assert.deepEqual(chat.reads, [], 'nothing is even read');
});

test('a turn the plan limit cut off goes on with the next account, in the same conversation', async t => {
  const chat = await open(t, { full: ['a'] });
  await chat.session.send('work'); await done(chat, 2);
  assert.deepEqual(chat.results(), [['a', 'failed'], ['b', 'success']]); assert.deepEqual(chat.said(), ['work', ROTATE_TEXT]);
  assert.equal(chat.events.findLast(event => event.kind === 'user').by, 'ade', 'never quoted as the user\'s own words');
  assert.deepEqual(chat.notes(), ["'계정 A' 계정이 5시간 한도에 닿아 '계정 B' 계정으로 바꿨습니다."]);
  assert.equal(chat.state.limitWait, null); assert.equal(chat.state.account.id, 'b'); assert.equal(chat.state.lastAccount, 'b', 'the composer has nothing to ask about');
  await chat.session.send('more'); await done(chat, 3);
  assert.deepEqual(chat.results()[2], ['b', 'success'], 'it stays there: going back would write the whole conversation to the cache again');
  assert.deepEqual((await chat.meta()).account, 'b');
});

test('with every account used up the chat stops and waits for the first reset', async t => {
  const chat = await open(t, { full: ['a', 'b'], limitResume: () => true });
  await chat.session.send('work'); await until(() => chat.state.limitWait?.all); await wait(120);
  assert.deepEqual(chat.results(), [['a', 'failed'], ['b', 'failed']]); assert.equal(chat.notes().length, 1, 'no going round in circles');
  assert.equal(chat.state.limitWait.on, true, 'the setting for going on after a reset decides, as without rotation');
  await chat.reopen(); assert.equal(chat.state.limitWait.all, true); assert.equal(chat.state.limitWait.moving, undefined);
});

test('the user\'s own percent moves the chat before a message goes out, not in the middle of an answer', async t => {
  const settings = { on: true, accounts: [{ id: 'a', session: 80 }, { id: 'b' }] }, chat = await open(t, { settings });
  chat.use.a = { session: 40 };
  await chat.session.send('one'); await done(chat, 1);
  const running = chat.session.send('hang'); await running; chat.use.a = { session: 85 };
  await done(chat, 2);
  assert.deepEqual(chat.results().map(item => item[0]), ['a', 'a']);
  await chat.session.send('three'); await done(chat, 3);
  assert.equal(chat.results()[2][0], 'b'); assert.deepEqual(chat.notes(), ["'계정 A' 계정이 5시간 사용량 80%에 닿아 '계정 B' 계정으로 바꿨습니다."]);
  const order = chat.events.filter(event => event.kind === 'user' || event.subtype === 'account_rotate').map(event => event.text);
  assert.equal(order.at(-1), 'three', 'the move is told before the message it was for');
});

test('at the user\'s own limit on every account a message waits, and goes out when one has room', async t => {
  const settings = { on: true, accounts: [{ id: 'a', session: 50 }, { id: 'b', session: 50 }] }, chat = await open(t, { settings });
  chat.use.a = { session: 60 }; chat.use.b = { session: 70 };
  assert.deepEqual(await chat.session.send('later'), { steered: true, held: true });
  assert.equal(chat.events.find(event => event.kind === 'steer').held, '모든 계정의 한도'); assert.deepEqual(chat.said(), []);
  await assert.rejects(chat.session.send('/cost'), { code: 'CHAT_LIMIT' });
  await assert.rejects(chat.session.send('note', [], { by: 'plugin' }), { code: 'CHAT_LIMIT' });
  chat.use.b = { session: 1 }; await done(chat, 1);
  assert.deepEqual(chat.said(), ['later']); assert.deepEqual(chat.results(), [['b', 'success']]);
});

test('background work keeps its account: the chat moves when it is over', async t => {
  const chat = await open(t);
  await chat.session.send('limit in the background'); await until(() => chat.results().length === 1);
  assert.equal(chat.state.liveTasks.length, 1); assert.equal(chat.state.limitWait.moving, true); assert.equal(chat.state.account.id, 'a');
  await done(chat, 2);
  assert.deepEqual(chat.results()[1], ['b', 'success']);
  assert.ok(chat.events.findIndex(event => event.kind === 'task' && event.phase === 'end') < chat.events.findIndex(event => event.subtype === 'account_rotate'));
});

test('words typed while it waits for background work go out instead of ADE\'s own', async t => {
  const chat = await open(t, { limitPollMs: 60_000 });
  await chat.session.send('limit in the background'); await until(() => chat.results().length === 1);
  assert.deepEqual(await chat.session.send('and then this'), { steered: true, held: true });
  assert.equal(chat.events.findLast(event => event.kind === 'steer').held, '백그라운드 작업');
  await done(chat, 2);
  assert.deepEqual(chat.said().slice(1), ['and then this']); assert.deepEqual(chat.results()[1], ['b', 'success']);
  // Moving replaces the CLI, which ends the background work's hold too: the words went out twice over once, and the second try failed in red.
  await wait(150); assert.equal(chat.results().length, 2); assert.deepEqual(chat.events.filter(event => event.kind === 'error').map(event => event.message), []);
});

test('an account higher in the list is taken for a new conversation, not for one the user picked an account for', async t => {
  const settings = { on: true, accounts: [{ id: 'b' }, { id: 'a' }] };
  const chat = await open(t, { settings }); await chat.session.send('hello'); await done(chat, 1);
  assert.deepEqual(chat.results(), [['b', 'success']]); assert.deepEqual(chat.notes(), [], 'nothing changed in a conversation that had not begun');
  const picked = await open(t, { settings, defaults: { account: 'a', accountPicked: true } }); await picked.session.send('hello'); await done(picked, 1);
  assert.deepEqual(picked.results(), [['a', 'success']]);
  await picked.session.set({ account: 'b' }); await picked.session.set({ account: 'a' }); await picked.session.send('again'); await done(picked, 2);
  assert.equal(picked.results()[1][0], 'a');
  picked.refusing.add('a'); await picked.reopen(); await picked.session.send('used up'); await done(picked, 4);
  assert.deepEqual(picked.results().slice(2).map(item => item[0]), ['a', 'b'], 'until it is used up');
});

test('a chat turns it on or off for itself', async t => {
  const settings = { on: false, accounts: [{ id: 'a' }, { id: 'b' }] }, chat = await open(t, { settings, full: ['a'] });
  await assert.rejects(chat.session.setRotation('yes'), { code: 'INVALID_INPUT' });
  assert.deepEqual(named(await chat.session.setRotation(true)), { chat: true, on: true, accounts: ['a', 'b'] });
  assert.ok(chat.state.rotation.accounts.every(account => account.kind && account.label), 'the page names each of them (its usage in the status bar)');
  await chat.reopen(); assert.equal(chat.state.rotation.on, true, 'kept with the chat');
  await chat.session.send('work'); await done(chat, 2); assert.equal(chat.state.account.id, 'b');
  settings.on = true; assert.deepEqual(named(await chat.session.setRotation(false)), { chat: false, on: false, accounts: ['a', 'b'] });
  assert.deepEqual(named(await chat.session.setRotation(null)), { chat: null, on: true, accounts: ['a', 'b'] });
});

test('chats of the orchestration mode and the scheduler, and other agents, are left alone', async t => {
  const chat = await open(t, { full: ['a'] }); await chat.session.forceSchedulerCompact();
  assert.equal(chat.state.rotation, undefined); await assert.rejects(chat.session.setRotation(true), { code: 'CHAT_UNSUPPORTED' });
  await chat.session.send('work'); await done(chat, 1); await wait(100); assert.deepEqual(chat.results(), [['a', 'failed']]);
});

test('sending the refused message again, and going on from the card, use an account with room', async t => {
  const settings = { on: false, accounts: [{ id: 'a' }, { id: 'b' }] }, chat = await open(t, { settings, full: ['a'] });
  await chat.session.send('work'); await done(chat, 1); settings.on = true;
  await chat.session.retry(); await done(chat, 2); assert.deepEqual(chat.results()[1], ['b', 'success']);
  const card = await open(t, { settings: { on: false, accounts: settings.accounts }, full: ['a'] });
  await card.session.send('work'); await done(card, 1); await card.session.setRotation(true);
  await card.session.limitResume({ now: true }); await done(card, 2); assert.deepEqual(card.results()[1], ['b', 'success']); assert.equal(card.said().at(-1), ROTATE_TEXT);
});
