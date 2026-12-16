import test from 'node:test';
import assert from 'node:assert/strict';
import { usageAccountView } from '../apps/web/src/usage-account.ts';
import { accountUse, chipAccounts, chipWindows } from '../apps/web/src/orchestration/status-model.ts';
import { foldOrder } from '../apps/web/src/status-fit.ts';

test('only a registered account is named on the usage chip; the CLI login (and a terminal, which has no chat account) is what a bare chip means', () => {
  assert.equal(usageAccountView(undefined).chip, '');
  assert.equal(usageAccountView(undefined).name, 'CLI 로그인');
  assert.equal(usageAccountView({ kind: 'cli', label: 'CLI 로그인', hint: '' }).chip, '');
  assert.equal(usageAccountView({ kind: 'missing', label: '지운 계정', hint: '' }).chip, '', 'a removed account reads the CLI login, so it is not named');
  const work = usageAccountView({ kind: 'claude-login', label: '회사', hint: 'me@corp.com' });
  assert.deepEqual(work, { name: '회사', chip: '회사', kind: '구독', hint: 'me@corp.com' });
  assert.equal(usageAccountView({ kind: 'key', label: '', hint: '••••1234' }).name, 'API 키');
});

const account = (agent, id, extra = {}) => ({ agent, account: id, name: id, billing: 'subscription', ...extra });
const accounts = [account('claude', 'cli', { default: true }), account('claude', 'work'), account('claude', 'spare'), account('codex', 'cli', { default: true }),
  account('claude', 'key1', { billing: 'api key (every use is credit)', credit: { allowed: false } }), account('cursor', 'cli', { default: true })];

test('the orchestration bar gives a chip to the accounts working runners use and to each agent\'s default, no other', () => {
  const board = { runners: [{ state: 'live', status: 'working', agent: 'claude', account: 'work' }, { state: 'parked', agent: 'claude', account: 'spare' }, { state: 'live', status: 'working', agent: 'codex' }, { state: 'live', status: 'idle', agent: 'claude', account: 'rest' }] };
  const use = accountUse(accounts, board);
  assert.deepEqual([...use], [['claude:work', 1], ['codex:cli', 1]], 'a runner with no account of its own counts on its agent\'s default');
  assert.deepEqual(chipAccounts(accounts, use).map(item => `${item.agent}:${item.account}`), ['claude:cli', 'claude:work', 'codex:cli', 'cursor:cli']);
  assert.deepEqual(chipAccounts(accounts, accountUse(accounts, null)).map(item => `${item.agent}:${item.account}`), ['claude:cli', 'codex:cli', 'cursor:cli']);
});

test('an API key without allowed credit never gets a chip, even in use', () => {
  const use = accountUse(accounts, { runners: [{ state: 'live', status: 'working', agent: 'claude', account: 'key1' }] });
  assert.ok(!chipAccounts(accounts, use).some(item => item.account === 'key1'));
});

test('the orchestration chip follows the meters the user left on, and the 5-hour one only where the plan has it', () => {
  const line = (key, used) => ({ window: key, key, usedPercent: used, leftPercent: 100 - used });
  const windows = [line('session', 0), line('weekly', 40), line('fable', 8)];
  assert.deepEqual(chipWindows(windows, { meters: ['session', 'weekly', 'fable'], sessionOn: true }).map(item => item.key), ['session', 'weekly', 'fable']);
  assert.deepEqual(chipWindows(windows, { meters: ['session', 'weekly', 'fable'], sessionOn: false }).map(item => item.key), ['weekly', 'fable']);
  assert.deepEqual(chipWindows(windows, { meters: ['fable'], sessionOn: true }).map(item => item.key), ['fable']);
  assert.deepEqual(chipWindows(windows, { meters: ['credit'], sessionOn: true }).map(item => item.key), ['session', 'weekly'], 'nothing chosen is on the reading: the plan windows');
});

test('the orchestration bar folds an idle default account\'s chip before one in use, the later chip first', () => {
  const rank = { 'claude:cli': 1, 'claude:work': 2, 'codex:cli': 1 };
  assert.deepEqual(foldOrder(['claude:cli', 'claude:work', 'codex:cli'], rank), ['codex:cli', 'claude:cli', 'claude:work']);
});

test('the usage detail groups accounts by provider (default first), rounds percents and shows credit only where it may be spent', async () => {
  const { accountsByProvider, percentText, creditLine } = await import('../apps/web/src/orchestration/status-model.ts');
  const groups = accountsByProvider([account('cursor', 'cli'), account('codex', 'a'), account('claude', 'b'), account('claude', 'cli', { default: true }), account('codex', 'c', { default: true })]);
  assert.deepEqual(groups.map(group => group.agent), ['claude', 'codex', 'cursor']);
  assert.deepEqual(groups[0].accounts.map(item => item.account), ['cli', 'b']);
  assert.deepEqual(groups[1].accounts.map(item => item.account), ['c', 'a']);
  assert.equal(percentText(30.700000000000003), '30.7');
  assert.equal(percentText(29.53), '29.5');
  assert.equal(percentText(10), '10');
  assert.equal(creditLine(account('claude', 'x', { credit: { allowed: false, spentUsd: 5 } })), null);
  assert.equal(creditLine(account('claude', 'x')), null);
  assert.deepEqual(creditLine(account('claude', 'x', { credit: { allowed: true, capUsd: 100, spentUsd: 25 } })), { spent: 25, cap: 100, percent: 25 });
  assert.deepEqual(creditLine(account('claude', 'x', { credit: { allowed: true, spentUsd: 3 } })), { spent: 3, cap: undefined, percent: undefined });
});
