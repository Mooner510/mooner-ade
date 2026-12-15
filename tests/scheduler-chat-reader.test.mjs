import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSchedRoutes } from '../apps/local-server/src/scheduler/routes.js';

// An AI node's conversation is read in the scheduler (docs/SCHEDULER.md "대화 읽기"), not opened as a tab: the server opens the chat's project for the reader
// and lets go of it after. Only a chat a run's own node holds can be asked for.
const chat = { projectId: 'p1', chatId: 'c1', root: '/work/app' };
function setup({ running = false } = {}) {
  const calls = [];
  const store = { get: async id => id === 'wf' ? { id } : null, run: async (_workflow, runId) => runId === 'r1' ? { id: 'r1', nodes: { ai: { status: 'running', chat }, sh: { status: 'done' } } } : null };
  const host = { chatView: async value => { calls.push(['view', value]); return { projectId: value.projectId, chatId: value.chatId }; }, chatRest: async (value, options) => { calls.push(['rest', value, options]); return {}; } };
  return { calls, route: createSchedRoutes({ store, executor: { isRunning: () => running }, host }) };
}

test('the chat of a run\'s node is opened for reading, and let go with whether the run is still going', async () => {
  const { route, calls } = setup({ running: true });
  assert.deepEqual(await route('sched/chat/view', { id: 'wf', runId: 'r1', node: 'ai' }), { projectId: 'p1', chatId: 'c1' });
  await route('sched/chat/rest', { id: 'wf', runId: 'r1', node: 'ai' });
  assert.deepEqual(calls, [['view', chat], ['rest', chat, { running: true }]]);
});

test('a node without a chat, an unknown run, and an agent or plugin asking are all refused', async () => {
  const { route, calls } = setup();
  await assert.rejects(route('sched/chat/view', { id: 'wf', runId: 'r1', node: 'sh' }), /읽을 대화가 없습니다/);
  await assert.rejects(route('sched/chat/view', { id: 'wf', runId: 'nope', node: 'ai' }), /읽을 대화가 없습니다/);
  await assert.rejects(route('sched/chat/view', { id: 'missing', runId: 'r1', node: 'ai' }), /워크플로를 찾을 수 없습니다/);
  await assert.rejects(route('sched/chat/view', { id: 'wf', runId: 'r1', node: 'ai' }, 'scheduler'), /지원하지 않는 작업/);
  await assert.rejects(route('sched/chat/view', { id: 'wf', runId: 'r1', node: 'ai' }, 'some-plugin'), /지원하지 않는 작업/);
  assert.deepEqual(calls, [], 'nothing was opened');
});
