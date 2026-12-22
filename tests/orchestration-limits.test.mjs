// What an orchestrator and its runners may spend (docs/ORCHESTRATOR.md, "사용량과 크레딧"): credit per account (off unless the user allowed it), the
// orchestrator's own rules over everything it spends and per account, the stop a reached rule becomes, and the `usage` tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupLimit } from '../apps/local-server/src/orchestration/limits.js';
import { orchConfig, patchConfig, orchestrationSettings } from '../apps/local-server/src/orchestration/settings.js';
import { toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { ORCHESTRATOR_PROMPT, RUNNER_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { isOrchEvent, orchNotice } from '../apps/web/src/orchestration/notify.ts';
import { orchRig } from './orchestration-helpers.mjs';

const HOUR = 3_600_000;
const reading = (r, session, weekly = 10, extra) => ({ plan: 'Max', windows: [{ key: 'session', label: '5시간', percent: session, resetsAt: r.now() + 2 * HOUR }, { key: 'weekly', label: '주간', percent: weekly, resetsAt: r.now() + 50 * HOUR }], ...(extra !== undefined && { credit: { used: extra, limit: 50 } }) });
const stops = async r => (await r.limits.view(r.entry.id)).stops.map(stop => [stop.id, stop.scope, stop.label]);
const usageEvents = r => r.changes.flat().filter(event => event.kind === 'usage');
const chatOf = (r, id) => r.projectAt(r.allowed).chats.get(id);

test('an orchestrator\'s rules are saved only as valid rules', () => {
  assert.equal(groupLimit(null), null);
  assert.equal(groupLimit({}), null, 'no rule at all');
  assert.deepEqual(groupLimit({ cost: 12.345, usage: { window: 'weekly', percent: 80 } }), { cost: 12.35, usage: { window: 'weekly', percent: 80 } });
  assert.deepEqual(groupLimit({ accounts: { 'claude:cli': { share: { window: 'session', percent: 30 } }, 'codex:cli': {} } }), { accounts: { 'claude:cli': { share: { window: 'session', percent: 30 } } } }, 'an account without a rule is dropped');
  for (const wrong of [{ cost: -1 }, { cost: 'much' }, { usage: { window: 'monthly', percent: 10 } }, { share: { window: 'session', percent: 0 } }, { compact: true, cost: 1, extra: 1 }, { accounts: [] }, { accounts: { 'gpt:cli': { cost: 1 } } }, { accounts: { 'claude:cli': { cost: 0 } } }, 'all', []]) assert.equal(groupLimit(wrong), undefined, JSON.stringify(wrong));

  assert.deepEqual(orchConfig({ limit: { cost: 5 } }).limit, { cost: 5 });
  assert.equal('limit' in orchConfig({ limit: { cost: -5 } }), false, 'what is on disk and wrong is dropped, not trusted');
  const current = orchConfig({ limit: { cost: 5 } });
  assert.deepEqual(patchConfig(current, { limit: { usage: { window: 'session', percent: 90 } } }).limit, { usage: { window: 'session', percent: 90 } });
  assert.equal('limit' in patchConfig(current, { limit: null }), false);
  assert.equal(patchConfig(current, { limit: { cost: 'x' } }), null, 'a wrong rule saves nothing');
  assert.deepEqual(patchConfig(current, { access: 'auto' }).limit, { cost: 5 }, 'another change keeps it');
});

test('an API key account is credit: no runner starts on it until the user allows it, and then up to the cap', async t => {
  const r = await orchRig(t);
  assert.ok(toolsFor('orchestrator').some(tool => tool.name === 'usage'));
  assert.equal(toolsFor('runner').some(tool => tool.name === 'usage'), false);
  assert.match(ORCHESTRATOR_PROMPT, /usage shows/);
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '키로', account: 'k_1' }), error => error.code === 'CREDIT_NOT_ALLOWED' && /has not allowed credit/.test(error.message));
  assert.equal((await r.store.ledger(r.entry.id)).runners.length, 0);
  assert.deepEqual(await stops(r), [], 'nothing is stopped: nothing ran there');

  r.settings.credit = orchestrationSettings({ credit: { claude: { k_1: { allow: true, capUsd: 2 } } } }).credit;
  const first = await r.call('runner_start', { project: r.allowed, task: '키로', account: 'k_1' });
  const chat = chatOf(r, first.runner);
  chat.work(); chat.cost.usd = 1.5;
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  chat.cost.usd = 2.1;
  await r.limits.tick();
  assert.deepEqual(await stops(r), [['credit:claude:k_1', 'claude:k_1', '크레딧 상한 $2.00']]);
  assert.equal(chat.interrupted, 1, 'its running turn is interrupted');
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '또 키로', account: 'k_1' }), { code: 'SPEND_LIMIT' });
  await assert.rejects(r.call('runner_send', { runner: first.runner, message: '계속' }), error => error.code === 'SPEND_LIMIT' && /credit cap \$2\.00 on account claude:k_1/.test(error.message));
  await assert.rejects(r.limits.guard(r.entry.id, first.runner), error => error.code === 'SPEND_LIMIT' && /크레딧 상한 \$2\.00/.test(error.message), 'the chat itself takes no message either');
  // The plan account is not touched by it.
  const other = await r.call('runner_start', { project: r.allowed, task: '플랜으로' });
  await r.limits.guard(r.entry.id, other.runner);

  // The user raises the cap: the stop ends with the next look.
  r.settings.credit = orchestrationSettings({ credit: { claude: { k_1: { allow: true, capUsd: 10 } } } }).credit;
  assert.equal((await r.call('runner_send', { runner: first.runner, message: '계속' })).runner, first.runner);
  assert.deepEqual(await stops(r), []);
  const journal = (await r.store.readJournal(r.entry.id)).filter(item => item.kind.startsWith('limit_')).map(item => [item.kind, item.id]);
  assert.deepEqual(journal, [['limit_stop', 'credit:claude:k_1'], ['limit_clear', 'credit:claude:k_1']]);
});

test('a plan account without credit stops when a window is used up or extra usage grows, and goes on after the reset', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', reading(r, 100));
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '가득 찬 계정' }), error => error.code === 'SPEND_LIMIT' && /session plan window used up/.test(error.message) && /resets at \d{4}-/.test(error.message));
  assert.deepEqual(await stops(r), [['credit:claude:cli', 'claude:cli', '5시간 한도 소진, 크레딧 허용 안 함']]);
  assert.equal((await r.store.ledger(r.entry.id)).runners.length, 0);
  const told = usageEvents(r);
  assert.equal(told.length, 1); assert.ok(isOrchEvent(told[0]));
  assert.deepEqual(orchNotice(told[0]), { title: '오케 - 사용 제한', body: '5시간 한도 소진, 크레딧 허용 안 함', sound: 'attention' });
  await r.fire();
  assert.match(r.chat.sent.at(-1).text, /a spending rule was reached: session plan window used up \(credit not allowed\) on account claude:cli\. No runner was working there/);
  assert.match(r.chat.sent.at(-1).text, /queue_add/);
  // Another agent's account is free.
  const codex = await r.call('runner_start', { project: r.allowed, task: '다른 계정으로', agent: 'codex' });
  assert.equal(codex.agent, 'codex');

  // The window reset: the stop ends by itself, and the orchestrator is told.
  r.usage.set('claude:cli', reading(r, 4, 10, 1));
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  r.tick(HOUR); await r.fire();
  assert.match(r.chat.sent.at(-1).text, /no longer holds: runners on that account take work again/);
  const runner = await r.call('runner_start', { project: r.allowed, task: '이제 됨' }), chat = chatOf(r, runner.runner);

  // Extra usage starts to grow as the 5-hour window is about to be used up: that window, not a later weekly reset, holds the account.
  chat.work();
  r.usage.set('claude:cli', reading(r, 99, 10, 1.4));
  await r.limits.tick();
  assert.deepEqual(await stops(r), [['credit:claude:cli', 'claude:cli', '5시간 99%, 추가 사용 시작, 크레딧 허용 안 함']]);
  assert.ok((await r.store.ledger(r.entry.id)).limit.stops[0].resetsAt - r.now() < 3 * HOUR, 'the 5-hour window resets in 2 hours');
  assert.equal(chat.interrupted, 1);
  await assert.rejects(r.limits.guard(r.entry.id, runner.runner), { code: 'SPEND_LIMIT' });
  await r.limits.guard(r.entry.id, codex.runner);
  await r.limits.tick();
  assert.equal((await stops(r)).length, 1, 'it rests until the busiest window resets, also when the number stops growing');
  assert.equal(usageEvents(r).length, 2, 'told once');
  r.tick(2 * HOUR + 1);
  await r.limits.tick();
  assert.deepEqual(await stops(r), [], 'then the count starts again from what was spent');
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);

  // Allowed with a cap: the provider's own number decides.
  r.settings.credit = orchestrationSettings({ credit: { claude: { cli: { allow: true, capUsd: 5 } } } }).credit;
  r.usage.set('claude:cli', reading(r, 100, 10, 4.9));
  await r.limits.tick();
  assert.deepEqual(await stops(r), [], 'a used-up window is fine where credit is allowed');
  r.usage.set('claude:cli', reading(r, 100, 10, 5));
  await r.limits.tick();
  assert.deepEqual(await stops(r), [['credit:claude:cli', 'claude:cli', '크레딧 상한 $5.00']]);
});

test('a plan account with credit off is not stopped by a past extra-usage balance while both windows have room', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', reading(r, 68, 59, 12));
  const runner = await r.call('runner_start', { project: r.allowed, task: '한도 남음' });
  assert.deepEqual(await stops(r), [], 'the balance is already there on the first look');
  // The monthly total ticks while the 5-hour and weekly windows stay at 68% and 59%. That is not the plan running out.
  r.usage.set('claude:cli', reading(r, 68, 59, 12.4));
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  assert.equal((await r.call('runner_send', { runner: runner.runner, message: '계속' })).runner, runner.runner);
  // 99% with no growth is still the plan. Growth there is the moment extra usage starts, and the hold follows the 5-hour window.
  r.usage.set('claude:cli', reading(r, 99, 59, 12.4));
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  r.usage.set('claude:cli', reading(r, 99, 59, 12.5));
  await r.limits.tick();
  const held = (await r.store.ledger(r.entry.id)).limit.stops[0];
  assert.equal(held.label, '5시간 99%, 추가 사용 시작, 크레딧 허용 안 함');
  assert.equal(held.rule, 'session window 99% (extra usage starting, credit not allowed)');
  assert.deepEqual((await r.call('usage', { agent: 'claude' })).accounts[0].stopped, ['5시간 99%, 추가 사용 시작, 크레딧 허용 안 함']);
  assert.ok(held.resetsAt - r.now() < 3 * HOUR && held.resetsAt > r.now() + HOUR, 'until the 5-hour reset, not the weekly one');
  // The windows fall back while that hold is still in the future: the account is free, and the line no longer says extra usage.
  r.usage.set('claude:cli', reading(r, 40, 59, 12.5));
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  // A hold the old rule left until the weekly reset does not survive a reading that still has room.
  await r.store.mutate(r.entry.id, draft => {
    draft.limit = {
      base: { 'credit:claude:cli': 12, 'hold:claude:cli': r.now() + 50 * HOUR },
      stops: [{ id: 'credit:claude:cli', scope: 'claude:cli', rule: 'extra usage is being spent (credit not allowed)', label: '추가 사용량 발생, 크레딧 허용 안 함', at: r.now(), resetsAt: r.now() + 50 * HOUR }]
    };
  });
  r.usage.set('claude:cli', reading(r, 68, 59, 12.5));
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  assert.equal((await r.call('runner_start', { project: r.allowed, task: '다시 됨' })).agent, 'claude');
  const shown = await r.call('usage', { agent: 'claude' });
  assert.equal(shown.accounts[0].stopped, undefined);
  assert.deepEqual(shown.accounts[0].windows.map(item => item.usedPercent), [68, 59]);
});

test('the orchestrator\'s own rules: a total cost, a window for every account it uses, and one account\'s own', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', reading(r, 20, 30));
  r.usage.set('codex:cli', reading(r, 10, 85));
  const claude = await r.call('runner_start', { project: r.allowed, task: '하나' }), codex = await r.call('runner_start', { project: r.allowed, task: '둘', agent: 'codex' });
  const a = chatOf(r, claude.runner), b = chatOf(r, codex.runner);

  // A weekly usage rule holds for each account apart.
  await r.route('orch/config/set', { id: r.entry.id, config: { limit: { usage: { window: 'weekly', percent: 80 } } } });
  a.work(); b.work();
  await r.limits.tick();
  assert.deepEqual(await stops(r), [['group:codex:cli', 'codex:cli', '주간 사용량 80%']]);
  assert.deepEqual([a.interrupted ?? 0, b.interrupted], [0, 1]);
  const board = await r.route('orch/board', { id: r.entry.id });
  assert.deepEqual(board.stops.map(stop => [stop.scope, stop.label, stop.rule, typeof stop.at, typeof stop.resetsAt]), [['codex:cli', '주간 사용량 80%', 'weekly window usage 80%', 'number', 'number']]);
  assert.deepEqual(board.config.limit, { usage: { window: 'weekly', percent: 80 } });

  // A share is counted from where the account stood when the rule was first looked at.
  await r.route('orch/config/set', { id: r.entry.id, config: { limit: { share: { window: 'session', percent: 15 }, accounts: { 'claude:cli': { cost: 3 } } } } });
  await r.limits.tick();
  assert.deepEqual(await stops(r), [], 'the usage rule is gone; the share starts at 20% and 10%');
  r.usage.set('claude:cli', reading(r, 34, 30));
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  r.usage.set('claude:cli', reading(r, 35, 30));
  await r.limits.tick();
  assert.deepEqual(await stops(r), [['group:claude:cli', 'claude:cli', '5시간 할당 15%']]);
  r.usage.set('claude:cli', reading(r, 2, 30));
  await r.limits.tick();
  assert.deepEqual(await stops(r), [], 'the window reset: counted anew');

  // One account's own cost, and the total over everything (the orchestrator's own chat included).
  a.cost.usd = 3; b.cost.usd = 1;
  await r.limits.tick();
  assert.deepEqual(await stops(r), [['own:claude:cli', 'claude:cli', '비용 $3.00']]);
  await r.route('orch/config/set', { id: r.entry.id, config: { limit: { cost: 5 } } });
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  r.chat.cost.usd = 1;
  b.work();
  await r.limits.tick();
  assert.deepEqual(await stops(r), [['cost', 'all', '비용 $5.00']]);
  assert.equal(b.interrupted, 2);
  await assert.rejects(r.call('runner_send', { runner: codex.runner, message: '계속' }), error => error.code === 'SPEND_LIMIT' && /for this orchestrator as a whole/.test(error.message));
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '셋', agent: 'grok' }), { code: 'SPEND_LIMIT' });
  for (const id of [claude.runner, codex.runner]) await assert.rejects(r.limits.guard(r.entry.id, id), { code: 'SPEND_LIMIT' });

  // Another orchestrator is not bound by it.
  const second = await r.orchestrator('둘째');
  assert.equal((await second.call('runner_start', { project: r.allowed, task: '남의 일' })).agent, 'claude');
  await r.route('orch/config/set', { id: r.entry.id, config: { limit: null } });
  assert.equal((await r.call('runner_send', { runner: codex.runner, message: '계속' })).runner, codex.runner);
  assert.deepEqual((await r.route('orch/board', { id: r.entry.id })).stops, []);
});

test('usage tells an orchestrator what is left on every account and what holds', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', reading(r, 40, 70, 2));
  r.settings.credit = orchestrationSettings({ credit: { claude: { k_1: { allow: true, capUsd: 20 } } } }).credit;
  await assert.rejects(r.call('usage', { agent: 'gpt' }), { code: 'INVALID_INPUT' });
  const all = await r.call('usage');
  assert.deepEqual(all.accounts.map(item => [item.agent, item.account, item.billing, item.default === true]), [['claude', 'cli', 'subscription', true], ['claude', 'k_1', 'api key (every use is credit)', false], ['codex', 'cli', 'subscription', true], ['grok', 'cli', 'subscription', true]]);
  const [plan, key, codex] = all.accounts;
  assert.deepEqual(plan.windows.map(item => [item.window, item.usedPercent, item.leftPercent, item.resetsInMinutes]), [['5시간', 40, 60, 120], ['주간', 70, 30, 3000]]);
  assert.match(plan.windows[0].resetsAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(plan.credit, { allowed: false, spentUsd: 2 });
  assert.deepEqual(key.credit, { allowed: true, capUsd: 20, spentUsd: 0 });
  assert.equal(codex.note, 'no plan numbers are known for this account');
  assert.equal(all.stops, undefined); assert.equal(all.limits, undefined);
  assert.match(all.note, /queue_add when_reset/);
  assert.deepEqual((await r.call('usage', { agent: 'codex' })).accounts.map(item => item.agent), ['codex']);
  r.usageReads.length = 0;
  await r.call('usage', { agent: 'claude', fresh: true });
  assert.deepEqual(r.usageReads, [{ agent: 'claude', account: 'cli', force: true }], 'a key account has no plan to read');

  await r.route('orch/config/set', { id: r.entry.id, config: { limit: { usage: { window: 'session', percent: 40 } } } });
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '막힘' }), { code: 'SPEND_LIMIT' });
  const held = await r.call('usage', { agent: 'claude' });
  assert.deepEqual(held.limits, { usage: { window: 'session', percent: 40 } });
  assert.deepEqual(held.stops.map(stop => [stop.scope, stop.rule]), [['claude:cli', 'session window usage 40%']]);
  assert.deepEqual(held.accounts.map(item => item.stopped), [['5시간 사용량 40%'], undefined], 'the line under the bars is the same words as the board');
});

test('a reading that fails does not end a stop; it ends when its window was due', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', reading(r, 100));
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '가득' }), { code: 'SPEND_LIMIT' });
  // The provider does not answer (no windows, no credit number): the stop stays, and nobody is told that it ended.
  r.usage.set('claude:cli', { windows: [], error: 'timeout' });
  await r.limits.tick();
  assert.deepEqual(await stops(r), [['credit:claude:cli', 'claude:cli', '5시간 한도 소진, 크레딧 허용 안 함']]);
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '아직' }), { code: 'SPEND_LIMIT' });
  assert.equal((await r.store.readJournal(r.entry.id)).filter(item => item.kind === 'limit_clear').length, 0);
  // Still nothing to read when the window was due to reset: the account is tried again.
  r.tick(2 * HOUR + 1);
  await r.limits.tick();
  assert.deepEqual(await stops(r), []);
  assert.equal((await r.call('runner_start', { project: r.allowed, task: '다시' })).agent, 'claude');
});

test('a stop is not carried by an orchestrator that is gone, and a restart keeps it', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', reading(r, 100));
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '가득' }), { code: 'SPEND_LIMIT' });
  // The ledger holds it: the next server reads the same stop, and a look that finds nothing new tells nobody again.
  const saved = (await r.store.ledger(r.entry.id)).limit;
  assert.deepEqual(saved.stops.map(stop => stop.id), ['credit:claude:cli']);
  await r.limits.tick();
  assert.equal(usageEvents(r).length, 1);
  await r.route('orch/update', { id: r.entry.id, archived: true });
  r.usage.set('claude:cli', reading(r, 1));
  await r.limits.tick();
  assert.deepEqual((await r.store.ledger(r.entry.id)).limit.stops.length, 1, 'an archived orchestrator is not looked at');
});

test('a plan window that fills is told to the orchestrator once per level and period', async t => {
  const r = await orchRig(t);
  const told = () => r.chat.sent.flatMap(item => item.text.split(String.fromCharCode(10))).filter(line => /plan window of account/.test(line));
  r.usage.set('claude:cli', reading(r, 20, 50));
  const first = await r.call('runner_start', { project: r.allowed, task: '여유' });
  await r.fire();
  assert.equal(told().length, 0, 'below the first level nothing is said');
  r.usage.set('claude:cli', reading(r, 20, 72));
  await r.limits.tick(); await r.fire();
  assert.equal(told().length, 1);
  assert.match(told()[0], /the 주간 plan window of account claude:cli is 72% used, resets at \d{4}-/);
  assert.match(told()[0], /no runner on a stronger model or a higher effort than its task needs/);
  assert.match(told()[0], /queue_add when_reset/);
  assert.doesNotMatch(told()[0], /nearly used up/);
  // The same level is not said again; a higher one is, once.
  r.usage.set('claude:cli', reading(r, 20, 80));
  await r.limits.tick(); await r.fire();
  assert.equal(told().length, 1);
  r.usage.set('claude:cli', reading(r, 20, 91));
  await r.limits.tick(); await r.fire();
  assert.equal(told().length, 2);
  assert.match(told()[1], /91% used.*nearly used up: start only what cannot wait/);
  await r.limits.tick(); await r.fire();
  assert.equal(told().length, 2);
  // The window resets and fills again: told again. Another window of the same account is told by itself.
  r.usage.set('claude:cli', reading(r, 20, 10));
  await r.limits.tick();
  r.usage.set('claude:cli', reading(r, 75, 71));
  await r.limits.tick(); await r.fire();
  assert.deepEqual(told().slice(2).map(line => line.match(/the (\S+) plan window/)[1]).sort(), ['5시간', '주간']);
  // It is a notice, not a stop: nothing is held back by it.
  assert.deepEqual(await stops(r), []);
  assert.equal((await r.call('runner_send', { runner: first.runner, message: '계속' })).runner ?? first.runner, first.runner);
});

test('a reading the provider could not renew is said to be old, and a running turn counts in what a runner cost', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', reading(r, 30, 60));
  assert.equal((await r.call('usage', { agent: 'claude' })).accounts[0].stale, undefined, 'a clean reading is not marked');
  r.usage.set('claude:cli', { ...reading(r, 30, 60), error: '사용량 조회 한도에 걸렸습니다.', readAt: r.now() - 7 * 60_000 });
  const [plan] = (await r.call('usage', { agent: 'claude' })).accounts;
  assert.equal(plan.stale, true); assert.equal(plan.readMinutesAgo, 7);
  assert.match(plan.note, /these numbers are 7 minutes old: the provider did not answer this time.*at least this high and may be higher/);
  assert.deepEqual(plan.windows.map(item => item.usedPercent), [30, 60], 'the numbers stay, flagged');
  r.usage.set('claude:cli', { windows: [], error: 'timeout' });
  const [none] = (await r.call('usage', { agent: 'claude' })).accounts;
  assert.equal(none.stale, undefined, 'no numbers at all is a different thing: nothing old is shown');

  // A rule over the cost of all runners looks at the turn in flight too, not only at the turns that ended.
  r.usage.set('claude:cli', reading(r, 10, 10));
  await r.route('orch/config/set', { id: r.entry.id, config: { limit: { cost: 10 } } });
  const runner = await r.call('runner_start', { project: r.allowed, task: '길게' }), chat = chatOf(r, runner.runner);
  chat.work(); chat.cost.usd = 4; chat.cost.live = 5;
  await r.limits.tick();
  assert.deepEqual(await stops(r), [], '$9 of $10');
  chat.cost.live = 6.5;
  await r.limits.tick();
  assert.deepEqual((await stops(r)).map(stop => stop[0]), ['cost']);
  assert.equal(chat.interrupted, 1);
  const overview = await r.call('overview');
  assert.equal(overview.runners.find(item => item.id === runner.runner).costUsd, 10.5, 'the board and overview show the same running total');
});

test('fable needs a reason like opus, also where the user\'s runner default is already that strong', async t => {
  const r = await orchRig(t);
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: 'x', model: 'claude-fable-5-2' }), { code: 'INVALID_INPUT', message: /claude-fable-5-2 costs several times the default/ });
  r.settings.runnerModel = { claude: { model: 'fable', effort: 'medium' }, codex: { model: '', effort: 'medium' } };
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: 'x', model: 'fable' }), { code: 'INVALID_INPUT', message: /fable costs several times the default/ }, 'not above that default, still costly');
  await r.call('runner_start', { project: r.allowed, task: 'x', model: 'fable', reason: '끝을 알 수 없는 설계' });
  await r.call('runner_start', { project: r.allowed, task: 'x', model: 'sonnet', effort: 'low' }); // cheaper: no reason
  // The spending principle and the rule for subagents are said where each reads them (docs/ORCHESTRATOR.md "사용량과 크레딧").
  assert.match(ORCHESTRATOR_PROMPT, /the best result at the lowest total cost: the price of one run plus the runs that fail[^\n]*the user's time/);
  assert.match(ORCHESTRATOR_PROMPT, /the level that succeeds at once is cheaper, in money and in time/);
  assert.match(ORCHESTRATOR_PROMPT, /a model the user's words or a project's rules name for them is the most they may use, not a quota/);
  assert.match(RUNNER_PROMPT, /Subagents cost like runners[^\n]*cheapest model that does its part[^\n]*at most three running at once/);
});

test('a runner has a budget from its start; spending it stops the runner, tells the orchestrator what went, and a raise lets it go on', async t => {
  const r = await orchRig(t);
  const first = await r.call('runner_start', { project: r.allowed, task: '기본' });
  assert.deepEqual(first.budget, { usd: 20, capUsd: 20 }, 'a start without a budget gets the default');
  const short = await r.call('runner_start', { project: r.allowed, task: '짧게', budget_usd: 5 });
  assert.deepEqual(short.budget, { usd: 5, capUsd: 5 });
  for (const wrong of [0, -1, 'x', 100_000]) await assert.rejects(r.call('runner_start', { project: r.allowed, task: '잘못', budget_usd: wrong }), { code: 'INVALID_INPUT', message: /budget_usd/ });
  assert.equal((await r.call('overview')).limits.budgetStart, 20);

  // The budget counts from now on, and the turn in flight counts too: a long turn that fans out is stopped inside the turn, not after it.
  const chat = chatOf(r, short.runner);
  chat.cost.usd = 3; chat.cost.live = 1.5;
  const mine = async () => (await r.call('overview')).runners.find(item => item.id === short.runner);
  assert.deepEqual((await mine()).budget, { capUsd: 5, leftUsd: 0.5 });
  chat.cost.live = 2.4; chat.limitStop('비용 $5.00');
  assert.equal((await mine()).budget.reached, true);
  r.runners.onChatEvent(r.projectAt(r.allowed).id, short.runner, { kind: 'result', status: 'interrupted' });
  await r.settled(); await r.fire();
  const told = r.chat.sent.map(item => item.text).filter(text => /its budget of \$5\.00/.test(text)).at(-1) ?? '';
  assert.match(told, /was stopped: its budget of \$5\.00 \(counted from \d{4}-[^)]*\) is spent, \$5\.40 in all over \d+ turns/);
  assert.match(told, /Read its last messages \(runner_read\)[^]*runner_set budget_usd, then runner_send[^]*Never raise it without having read what it did/);

  // Nothing is sent to it until the one who gave the work gives more, here or with runner_set.
  await assert.rejects(r.call('runner_send', { runner: short.runner, message: '계속' }), { code: 'BUDGET_REACHED', message: /runner_read[^]*budget_usd/ });
  const more = await r.call('runner_set', { runner: short.runner, budget_usd: 4 });
  assert.deepEqual(more.budget, { usd: 4, capUsd: 9.4 }, 'counted from what it has cost now');
  assert.equal((await r.call('runner_send', { runner: short.runner, message: '계속' })).status, 'sent');
  // A runner that already has a budget keeps it on a plain message; one asked for more gets it from now on.
  chat.limits = 0;
  await r.call('runner_send', { runner: short.runner, message: '또' });
  assert.equal(chat.limits, 0);
  assert.deepEqual((await r.call('runner_send', { runner: short.runner, message: '더', budget_usd: 2 })).budget, { usd: 2, capUsd: 7.4 }, 'always from what it has cost now');
  await assert.rejects(r.call('runner_set', { runner: short.runner }), { code: 'INVALID_INPUT', message: /budget_usd/ });
});

test('a full reading whose reset time is already past does not stop the account (feedback #69)', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', { plan: 'Max', windows: [{ key: 'session', label: '5시간', percent: 100, resetsAt: r.now() - 60_000 }, { key: 'weekly', label: '주간', percent: 10, resetsAt: r.now() + 50 * HOUR }] });
  const runner = await r.call('runner_start', { project: r.allowed, task: '초기화 뒤 이어 가기' });
  assert.equal((await r.call('runner_send', { runner: runner.runner, message: '계속' })).runner, runner.runner);
  assert.deepEqual(await stops(r), []);
});
