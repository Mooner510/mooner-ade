// 새 작업 보내기 (docs/CHAT_MODE_FEATURES.md §3): the palette's project list and agent order, and the server's start of a sent task.
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentOrder, dispatchProjects, onBackgroundChat, pickDetail, queueBackgroundChat, takeBackgroundChats } from '../apps/web/src/task-dispatch.ts';
import { createTaskStarter, taskFields } from '../apps/local-server/src/task-dispatch.js';

test('the project list puts the open projects first, then the recent ones with the pinned first, each once', () => {
  const open = [{ root: '/w/b', id: 'B', name: 'bee' }, { root: '/w/a', id: 'A' }];
  const recent = [{ root: '/w/a', id: 'A' }, { root: '/w/c', id: 'C' }, { root: '/w/d/', id: 'D', pinned: true }, { root: '/w/b-link', id: 'B' }];
  assert.deepEqual(dispatchProjects(open, recent), [
    { root: '/w/b', id: 'B', name: 'bee', open: true },
    { root: '/w/a', id: 'A', name: 'a', open: true },
    { root: '/w/d/', id: 'D', name: 'd', open: false },
    { root: '/w/c', id: 'C', name: 'c', open: false },
  ], 'a closed project is offered by its folder name; the same project under another path (same id) once');
  assert.deepEqual(dispatchProjects([], []), []);
  assert.equal(dispatchProjects([], [{ root: 'C:\\code\\app' }])[0].name, 'app');
});

test('the agent sent to last comes first, so Enter skips the step; a hidden one is never offered', () => {
  assert.deepEqual(agentOrder(['claude', 'codex', 'grok'], 'codex'), ['codex', 'claude', 'grok']);
  assert.deepEqual(agentOrder(['claude', 'grok'], 'codex'), ['claude', 'grok']);
  assert.deepEqual(agentOrder(['claude', 'codex'], null), ['claude', 'codex']);
  const model = value => value.toUpperCase(), effort = value => `[${value}]`;
  assert.equal(pickDetail({ model: 'opus', effort: 'high' }, model, effort), 'OPUS [high]');
  assert.equal(pickDetail({ model: 'opus', effort: null }, model, effort), 'OPUS');
  assert.equal(pickDetail(undefined, model, effort), '기본 모델');
});

test('a started chat waits for its project workspace once, and tells whoever listens', () => {
  let heard = 0;
  const stop = onBackgroundChat(() => heard++);
  queueBackgroundChat('/w/a', { id: 'c1', agent: 'claude', cwd: '/w/a' });
  queueBackgroundChat('/w/a', { id: 'c1', agent: 'claude', cwd: '/w/a' });
  queueBackgroundChat('/w/a', { id: 'c2', agent: 'codex', cwd: '/w/a' });
  stop();
  assert.equal(heard, 3);
  assert.deepEqual(takeBackgroundChats('/w/a').map(chat => chat.id), ['c1', 'c2']);
  assert.deepEqual(takeBackgroundChats('/w/a'), [], 'taken once');
});

test('a task names an absolute folder, a known agent and some text', () => {
  assert.deepEqual(taskFields({ root: '/w/a', agent: 'claude', text: '고쳐 줘', extra: 1 }), { root: '/w/a', agent: 'claude', text: '고쳐 줘' });
  assert.deepEqual(taskFields({ root: '/w/a', agent: 'codex', model: 'gpt-5.5', effort: 'high', text: 'x' }), { root: '/w/a', agent: 'codex', model: 'gpt-5.5', effort: 'high', text: 'x' });
  for (const wrong of [{ root: 'w/a', agent: 'claude', text: 'x' }, { root: '/w/a', agent: 'cursor', text: 'x' }, { root: '/w/a', agent: 'claude', text: '  ' },
    { root: '/w/a', agent: 'claude', text: 'x', model: 'opus; rm -rf' }, { root: '/w/a', agent: 'claude', text: 'x'.repeat(100_001) }]) assert.throws(() => taskFields(wrong), { code: 'INVALID_INPUT' }, JSON.stringify(wrong).slice(0, 80));
});

const info = { root: '/w/a', projectId: 'P', chatId: 'C', agent: 'claude', cwd: '/w/a' };
const rig = send => {
  const seen = { discarded: 0, late: [], sent: [] };
  const start = createTaskStarter({
    open: async () => ({ chat: { send: text => { seen.sent.push(text); return send(); } }, info, discard: async () => { seen.discarded++; } }),
    onLateError: (where, error) => seen.late.push([where.chatId, error.message]),
    grace: 50, wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  });
  return { start, seen };
};

test('a send the chat took returns where the chat is', async () => {
  const { start, seen } = rig(async () => ({}));
  assert.deepEqual(await start({ root: '/w/a', agent: 'claude', text: '안녕' }), info);
  assert.deepEqual(seen, { discarded: 0, late: [], sent: ['안녕'] });
});

test('a send refused at once closes the empty chat and fails, so the text goes back', async () => {
  const { start, seen } = rig(async () => { throw Object.assign(new Error('API 키가 없습니다.'), { code: 'API_KEY_MISSING' }); });
  await assert.rejects(start({ root: '/w/a', agent: 'claude', text: '안녕' }), { code: 'API_KEY_MISSING' });
  assert.equal(seen.discarded, 1);
});

test('a send still starting after the grace keeps the chat; a later failure is told, not thrown', async () => {
  let fail;
  const { start, seen } = rig(() => new Promise((_, reject) => { fail = reject; }));
  assert.deepEqual(await start({ root: '/w/a', agent: 'claude', text: '안녕' }), info);
  fail(new Error('CLI를 시작하지 못했습니다.'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen.late, [['C', 'CLI를 시작하지 못했습니다.']]);
  assert.equal(seen.discarded, 0);
});

test('a project that cannot open (folder gone, 16 chats) fails before any chat exists', async () => {
  const start = createTaskStarter({ open: async () => { throw Object.assign(new Error('프로젝트당 최대 16개 채팅을 지원합니다.'), { code: 'CHAT_LIMIT' }); } });
  await assert.rejects(start({ root: '/w/a', agent: 'claude', text: 'x' }), { code: 'CHAT_LIMIT' });
});
