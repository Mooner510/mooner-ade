// What the desk shows of a chat at work (live.js), and which Provider a new chat runs on (provider.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLive, doingOf, sayOf, LIVE } from '../apps/local-server/src/desk/live.js';
import { askedProvider, chooseProvider, roomOf } from '../apps/local-server/src/desk/provider.js';

const NOW = 1_800_000_000_000, H = 3_600_000;
const plan = (agent, session, weekly, { left = 4, days = 5, paid = false } = {}) => ({ agent, paid, windows: [...(session === null ? [] : [{ key: 'session', percent: session, resetsAt: NOW + left * H }]), ...(weekly === null ? [] : [{ key: 'weekly', percent: weekly, resetsAt: NOW + days * 24 * H }])] });
const pick = (options, text = '') => chooseProvider(options, { text, now: NOW });

test('the usual Provider is kept while its plan has room, however empty the others are', () => {
  assert.deepEqual(pick([plan('codex', 0, 0), plan('claude', 40, 30)]), { agent: 'claude' });
  assert.deepEqual(pick([plan('claude', 80, 30, { left: 0.5 }), plan('codex', 0, 0)]), { agent: 'claude' }); // 20% left for the last half hour is plenty
});
test('nearly used up, or used faster than it lasts: the next one with room takes the work, and the user is told why', () => {
  const full = pick([plan('claude', 90, 30, { left: 1.2 }), plan('codex', 0, 24), plan('grok', null, 0)]);
  assert.equal(full.agent, 'codex'); assert.equal(full.why, 'Claude 5시간 한도를 90% 써서 Codex에 맡겼습니다.');
  assert.match(pick([plan('claude', 10, 75, { days: 6 }), plan('codex', 0, 10)]).why, /주간 한도를 75%/);
  assert.equal(pick([plan('claude', 95, 30), plan('codex', 97, 24), plan('grok', null, 10)]).agent, 'grok');
});
test('with nothing better it stays; a paid key or an unread plan is never taken on its own', () => {
  assert.deepEqual(pick([plan('claude', 95, 30), plan('codex', 94, 30)]), { agent: 'claude' });
  assert.deepEqual(pick([plan('claude', 95, 30), plan('codex', null, null, { paid: true }), plan('grok', null, null)]), { agent: 'claude' });
  assert.deepEqual(pick([]), { agent: 'claude' });
  assert.deepEqual(pick([plan('codex', 50, 20)]), { agent: 'codex' }); // Claude is not installed
  assert.equal(roomOf([{ key: 'session', percent: 100, resetsAt: NOW - 1 }], NOW).left, 100); // read before the reset
});
test('the Provider the user names goes first; a word about it does not', () => {
  assert.equal(pick([plan('claude', 0, 0), plan('codex', 90, 90)], '이건 코덱스로 해줘').agent, 'codex');
  assert.equal(askedProvider('Codex한테 맡겨줘'), 'codex'); assert.equal(askedProvider('use grok for this'), 'grok');
  for (const text of ['클로드로 만든 페이지 고쳐줘', 'Codex 사용량 화면을 고쳐줘', '그록 로고 바꿔줘']) assert.equal(askedProvider(text), null, text);
  assert.equal(pick([plan('claude', 0, 0)], '코덱스로 해줘').agent, 'claude'); // not installed
});

test('a chat at work: its last words and what it does, in plain words; gone when the turn ends', () => {
  const live = createLive(), text = (value, more = {}) => ({ kind: 'delta', phase: 'text', text: value, ...more });
  live.take('k', { kind: 'delta', phase: 'start' }); live.take('k', text('결제 화면부터 ')); live.take('k', text('봅니다.'));
  assert.deepEqual(live.of('k'), { say: '결제 화면부터 봅니다.', doing: '답을 쓰는 중' });
  live.take('k', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: '결제 화면부터 봅니다.' }, { type: 'tool_use', name: 'Read', input: { file_path: '/w/web/src/Pay.tsx' } }] });
  assert.deepEqual(live.of('k'), { say: '결제 화면부터 봅니다.', doing: 'Pay.tsx 읽는 중' });
  live.take('k', { kind: 'message', role: 'assistant', parentToolUseId: 'a', blocks: [{ type: 'text', text: '하위 작업' }] });
  live.take('k', { kind: 'message', role: 'assistant', blocks: [{ type: 'tool_use', name: 'TodoWrite', input: {} }] });
  assert.equal(live.of('k').say, '결제 화면부터 봅니다.');
  live.take('k', { kind: 'delta', phase: 'start' }); live.take('k', text('이제 고칩니다.'));
  assert.equal(live.of('k').say, '이제 고칩니다.');
  live.take('k', { kind: 'result' }); assert.deepEqual(live.of('k'), { say: '', doing: '' });
});
test('a command is never shown by its text, a secret in the words is masked, a long text keeps its end', () => {
  assert.equal(doingOf('Bash', { command: 'curl -H "authorization: x"', description: 'Run tests' }), '명령 실행 중');
  assert.equal(doingOf('Bash', { command: 'x', description: '시험 실행' }), '시험 실행');
  assert.equal(doingOf('Patch', { changes: [{ path: 'a/b.ts' }, { path: 'c.ts' }] }), 'b.ts 외 1개 고치는 중');
  assert.ok(!sayOf('토큰은 ghp_abcdefghijklmnopqrstuvwxyz0123 입니다').includes('ghp_'));
  assert.ok(sayOf(`${'가'.repeat(900)}끝`).endsWith('끝') && sayOf('가'.repeat(2000)).length <= LIVE.say + 1);
});
test('files are called by their names, and one that is still being written is left out', () => {
  assert.equal(sayOf('[[file:/Users/a/data/worktrees/chat-1/src/Pay.tsx:12]]를 고칩니다. 다음은 [[file:/Users/a/da'), '`Pay.tsx`를 고칩니다. 다음은');
  assert.equal(sayOf('결과는 /Users/a/data/worktrees/chat-1/GLOSSARY.md 에 있습니다'), '결과는 GLOSSARY.md 에 있습니다');
  assert.equal(sayOf('읽기/쓰기 모두 https://example.com/a/b/c 를 봅니다'), '읽기/쓰기 모두 https://example.com/a/b/c 를 봅니다');
});
