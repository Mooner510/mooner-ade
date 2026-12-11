// The user's decisions as one line on the work's screen (web orchestration/decision-chain.ts, Progress.tsx). The frame comes from the ledger: a card the user
// answered is theirs word for word. The orchestrator only says what an answer settled and which pictures show what was chosen (decision_log settles, picked).
import test from 'node:test';
import assert from 'node:assert/strict';
import { toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { ORCHESTRATOR_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { chainOf, decidedCount } from '../apps/web/src/orchestration/decision-chain.ts';
import { orchRig } from './orchestration-helpers.mjs';

const REPORT = '11111111-2222-4333-8444-555555555555';
const answer = (r, ask, words) => r.route('orch/ask/answer', { id: r.entry.id, ask, answer: [words] });
const asked = async (r, task, question) => (await r.call('ask_user', { question, task, summary: '근거 한 줄', options: ['가', '나'] })).ask;
const asks = async r => (await r.route('orch/board', { id: r.entry.id })).asks;

test('decision_log settles: what an answer fixed and the pictures of what was chosen stay on the answered card', async t => {
  const r = await orchRig(t);
  const task = (await r.call('task_upsert', { title: '로비 시안' })).task;
  await assert.rejects(r.call('decision_log', { decision: '4차안으로 간다', settles: 'last' }), { code: 'NOT_FOUND' }, 'nothing answered yet');
  await assert.rejects(r.call('decision_log', { decision: 'x', picked: { report: REPORT, blocks: [1] } }), { code: 'INVALID_INPUT' }, 'pictures belong to a settled card');
  const first = await asked(r, task, '3차안으로 진행할지');
  r.tick(1000); await answer(r, first, '별로다. 길은 대칭이 낫다');
  const second = await asked(r, task, '4차안으로 진행할지');
  r.tick(1000); await answer(r, second, '4차안으로 구현 설계 진행');
  // The first answer sent the work back: nothing is logged for it. "last" is the card answered most recently.
  const logged = await r.call('decision_log', { decision: '배치는 4차 추상안으로 간다', task_id: task, settles: 'last', picked: { report: REPORT, blocks: [3, 3, 4] } });
  assert.equal(logged.settled, second);
  const kept = (await asks(r)).find(ask => ask.id === second).settled;
  assert.deepEqual({ text: kept.text, picked: kept.picked }, { text: '배치는 4차 추상안으로 간다', picked: { report: REPORT, blocks: [3, 4] } });
  // The next "last" is the one still unsettled; an id (or its start) names a card directly; an open card cannot be settled.
  assert.equal((await r.call('decision_log', { decision: '되돌림', settles: 'last' })).settled, first);
  await assert.rejects(r.call('decision_log', { decision: 'x', settles: 'last' }), { code: 'NOT_FOUND' }, 'every answer has its decision');
  assert.equal((await r.call('decision_log', { decision: '4차안 확정', settles: second.slice(0, 8) })).settled, second);
  const open = await asked(r, task, '컨셉 고르기');
  await assert.rejects(r.call('decision_log', { decision: 'x', settles: open }), { code: 'NOT_FOUND' });
  assert.equal((await r.call('overview')).decisions.at(-1).text, '4차안 확정', 'it is still a decision the orchestrator reads back');

  const tool = toolsFor('orchestrator').find(item => item.name === 'decision_log');
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['decision', 'task_id', 'settles', 'picked']);
  assert.match(tool.description, /settles[\s\S]*"last"[\s\S]*picked[\s\S]*only the chosen ones/);
  assert.match(ORCHESTRATOR_PROMPT, /settles "last"[\s\S]*picked \{ report, blocks \}[\s\S]*sends the work back for another round settles nothing/);
});

test('chainOf: decisions in order, each with the user\'s words; answers that settled nothing fold under the decision they led to', () => {
  const ask = (id, at, more = {}) => ({ id, kind: 'question', state: 'answered', taskId: 't1', question: `질문 ${id}`, answer: [`답 ${id}`], at, closedAt: at + 5, ...more });
  const list = [
    ask('c', 30, { settled: { text: '4차안으로 간다', at: 40, picked: { report: REPORT, blocks: [2] } } }),
    ask('a', 10), ask('b', 20),
    ask('d', 50, { taskId: undefined, about: 't2', settled: { text: 'C3와 B3를 섞는다', at: 60 } }),
    ask('e', 70),
    ask('x', 15, { taskId: 'other' }), ask('y', 16, { state: 'dismissed', answer: undefined }), ask('z', 17, { kind: 'rule' }), ask('w', 18, { state: 'open', answer: undefined }),
  ];
  const chain = chainOf(list, new Set(['t1', 't2']));
  assert.deepEqual(chain.map(node => [node.key, node.decided ?? null, node.before.map(item => item.key)]), [['c', '4차안으로 간다', ['a', 'b']], ['d', 'C3와 B3를 섞는다', []], ['e', null, []]]);
  assert.deepEqual(chain[0].said, ['답 c']);
  assert.deepEqual(chain[0].picked, { report: REPORT, blocks: [2] });
  assert.equal(chain[0].at, 35, 'when the user answered');
  assert.equal(decidedCount(chain), 2);
  // A ledger nobody marked yet: every answer is shown as the user's words, none hidden.
  assert.deepEqual(chainOf([ask('a', 10), ask('b', 20)], new Set(['t1'])).map(node => node.key), ['a', 'b']);
  assert.deepEqual(chainOf(undefined, new Set(['t1'])), []);
});
