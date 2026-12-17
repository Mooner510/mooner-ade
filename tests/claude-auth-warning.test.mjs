import test from 'node:test';
import assert from 'node:assert/strict';
import { authSendWarning, authSendWarningText, authWords } from '../apps/web/src/claude-auth-warning.ts';

const chat = extra => ({ agent: 'claude', turns: 3, auth: 'key', lastAuth: 'login', contextTokens: 52_000, ...extra });
const idle = { working: false };

test('switching is silent; the first message on another login than the last turn ran on asks, in both directions', () => {
  assert.deepEqual(authSendWarning(chat(), idle), { from: 'login', to: 'key', tokens: 52_000, cache: true }); // CLI -> API
  assert.deepEqual(authSendWarning(chat({ auth: 'login', lastAuth: 'key' }), idle), { from: 'key', to: 'login', tokens: 52_000, cache: true }); // API -> CLI
  assert.equal(authSendWarning(chat({ agent: 'codex' }), idle).cache, false);
  assert.equal(authSendWarning(chat({ agent: 'grok' }), idle), undefined, 'Grok Build has no accounts to switch');
});

test('no question without a turn to lose, for the same login, or while a turn runs', () => {
  assert.equal(authSendWarning(chat({ turns: 0 }), idle), undefined); // a new or cleared chat has nothing to change
  assert.equal(authSendWarning(chat({ lastAuth: null }), idle), undefined);
  assert.equal(authSendWarning(chat({ lastAuth: 'key' }), idle), undefined); // same login as the last turn
  assert.equal(authSendWarning(chat(), { working: true }), undefined);
  assert.equal(authSendWarning({ agent: 'claude', turns: 2 }, idle), undefined); // a server without the choice
});

test('the question names both logins and what changes', () => {
  const toKey = authSendWarningText(authSendWarning(chat(), idle));
  assert.match(toKey, /지금까지 CLI 플랜으로 답했습니다/); assert.match(toKey, /API 키로 보내면 프롬프트 캐시를 이어 쓰지 못해/); assert.match(toKey, /약 52k 토큰/); assert.match(toKey, /API 요금이 청구됩니다/);
  const codex = authSendWarningText(authSendWarning(chat({ agent: 'codex' }), idle));
  assert.match(codex, /요금·한도를 쓰는 계정이 바뀝니다/); assert.doesNotMatch(codex, /프롬프트 캐시/);
  const toLogin = authSendWarningText(authSendWarning(chat({ auth: 'login', lastAuth: 'key', contextTokens: 400 }), idle));
  assert.match(toLogin, /지금까지 API 키로 답했습니다/); assert.match(toLogin, /CLI 플랜으로 보내면/); assert.match(toLogin, /플랜 한도/); assert.doesNotMatch(toLogin, /토큰\)/);
  assert.deepEqual(authWords, { login: 'CLI 플랜으로', key: 'API 키로' });
});

test('with accounts the question is about the account the last turn ran on, by name, even between two keys or two plans', () => {
  const account = extra => chat({ account: { id: 'k_b', label: '팀 키' }, lastAccount: 'k_a', lastAccountLabel: '회사 키', auth: 'key', lastAuth: 'key', ...extra });
  const warning = authSendWarning(account(), idle);
  assert.deepEqual(warning, { from: 'key', to: 'key', tokens: 52_000, cache: true, fromAccount: { id: 'k_a', label: '회사 키' }, toAccount: { id: 'k_b', label: '팀 키' } });
  const text = authSendWarningText(warning);
  assert.match(text, /지금까지 「회사 키」\(으\)로 답했습니다/); assert.match(text, /「팀 키」\(으\)로 보내면 프롬프트 캐시를/); assert.match(text, /다른 키로 API 요금/);
  assert.equal(authSendWarning(account({ lastAccount: 'k_b' }), idle), undefined); // the same account as the last turn
  assert.equal(authSendWarning(account({ turns: 0 }), idle), undefined);
  assert.match(authSendWarningText(authSendWarning(account({ auth: 'login', lastAuth: 'login', account: { id: 't_x', label: 'me@x.y' }, lastAccount: 'cli', lastAccountLabel: 'CLI 로그인' }), idle)), /다른 계정의 플랜 한도/);
});
