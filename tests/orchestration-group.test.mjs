import test from 'node:test';
import assert from 'node:assert/strict';
import { groupTotals } from '../apps/local-server/src/orchestration/group.js';
import { accountAllowed, orchestrationSettings, validOrchestrationSettings } from '../apps/local-server/src/orchestration/settings.js';

const t = (input, output) => ({ input, output, cacheRead: 0, cacheCreate: 0 });

test('the group cost adds every runner, retired ones too, and the tokens are summed over all models', () => {
  const view = groupTotals('claude', { costUsd: 0.5, tokens: t(10, 5), model: 'opus' }, [
    { runner: { agent: 'claude', model: 'sonnet', costUsd: 1, tokens: t(100, 50) }, state: undefined },
    { runner: { agent: 'claude', model: 'sonnet', costUsd: 0.2 }, state: { costUsd: 0.3, model: 'sonnet', tokens: t(1, 1) } },
    { runner: { agent: 'codex', costUsd: 2, tokens: t(7, 3) }, state: undefined }
  ]);
  assert.equal(view.costUsd, 3.8);
  assert.equal(view.ownCostUsd, 0.5);
  assert.ok(Math.abs(view.runnersCostUsd - 3.3) < 1e-9);
  assert.deepEqual(view.tokens, { input: 118, output: 59, cacheRead: 0, cacheCreate: 0 });
  assert.equal(view.runners, 3);
  const sonnet = view.models.find(row => row.model === 'sonnet');
  assert.equal(sonnet.chats, 2); assert.equal(sonnet.tokens.input, 101);
  assert.equal(view.models.length, 3);
});

test('runnerAccess: empty allows everything, a list limits providers and accounts', () => {
  assert.deepEqual(orchestrationSettings({}).runnerAccess, { providers: [], accounts: {} });
  assert.equal(accountAllowed({}, 'codex', 'a'), true);
  const rule = { runnerAccess: { providers: ['claude'], accounts: { claude: ['x'] } } };
  assert.equal(accountAllowed(rule, 'codex', undefined), false);
  assert.equal(accountAllowed(rule, 'claude', 'y'), false);
  assert.equal(accountAllowed(rule, 'claude', 'x'), true);
  assert.equal(accountAllowed(rule, 'claude', undefined), true);
  assert.equal(validOrchestrationSettings({ runnerAccess: rule.runnerAccess }), true);
  assert.equal(validOrchestrationSettings({ runnerAccess: { providers: ['nope'], accounts: {} } }), false);
});
