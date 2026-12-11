// What a piece of work has come to, as the work screen's 내용 tab reads it: each finished result says what is in place now (task_done "outcome", else the
// first sentence of its summary), ADE adds it as a dated line of the topic's "## Done" (shown at once from the closeouts waiting for a fold, folded with them),
// the orchestrator merges the lines when they pile up, and a new topic is asked for its one-line definition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { doneLine } from '../apps/local-server/src/orchestration/rich.js';
import { TOPIC, doneCount } from '../apps/local-server/src/orchestration/topics.js';
import { createTopicView } from '../apps/local-server/src/orchestration/topic-view.js';

const day = at => new Date(at).toISOString().slice(0, 10);
async function start(r, extra = {}) {
  const made = await r.call('runner_start', { project: r.allowed, task: '설정 화면을 고쳐라', new_task: { title: '설정 개편', steps: ['구현'] }, ...extra });
  return { ...made, chat: r.chatAt('p-allowed', made.runner), as: await r.runnerCall(r, made.runner) };
}
const recordOf = async (r, topicId) => (await createTopicView({ store: r.store, topics: r.runners.topics }).records(r.entry.id)).find(item => item.id === topicId);

test('the line a result adds: its outcome, else the first sentence of its summary', () => {
  assert.equal(doneLine({ outcome: '설정 화면에 다크 모드 토글이 있음', summary: '토글을 더했습니다. 시험도 했습니다.' }), '설정 화면에 다크 모드 토글이 있음');
  assert.equal(doneLine({ summary: '토글을 더했습니다. 시험도 했습니다.' }), '토글을 더했습니다.');
  assert.equal(doneLine({ summary: 'PR #12 merged' }), 'PR #12 merged');
  assert.equal(doneLine({ summary: 'v1.2 is out. Notes updated.' }), 'v1.2 is out.', 'a dot inside a version is no sentence end');
});

test('a finished result is a line of "## Done" at once, and stays one when the fold writes it into the understanding', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  assert.equal(one.topic.created, true);
  assert.match(one.topic.definition, /one-line definition/, 'a new topic is asked for its definition');
  await assert.rejects(one.as('task_done', { check: [], summary: '끝', outcome: 'x'.repeat(300) }), { code: 'INVALID_INPUT' }, 'an outcome is one line');
  await one.as('task_done', { check: [], summary: '토글을 더했습니다. 시험도 했습니다.', outcome: '설정 화면에 다크 모드 토글이 있음' });
  let record = await recordOf(r, one.topic.id);
  assert.deepEqual(record.done.map(item => item.text), ['설정 화면에 다크 모드 토글이 있음'], 'shown before any fold');
  assert.equal(record.version, 0, 'the understanding (and the prompt cache of the topic\'s sessions) is not rewritten for it');
  let [task] = (await r.store.ledger(r.entry.id)).tasks;
  assert.equal(task.outcome, '설정 화면에 다크 모드 토글이 있음', 'the task keeps it with its result');
  // Results alone do not fold (each fold makes the topic's next session write its instructions to the cache again): they wait, shown, and ride along
  // with the next fold.
  const two = await start(r, { topic: one.topic.id, new_task: { title: '언어 설정', steps: [] } });
  await two.as('task_done', { check: [], summary: '언어 목록을 바꿨습니다. 영어와 한국어입니다.' });
  const three = await start(r, { topic: one.topic.id, new_task: { title: '다시', steps: [] } });
  await three.as('task_done', { check: [], summary: '끝', outcome: '설정 화면에 다크 모드 토글이 있음' });
  record = await recordOf(r, one.topic.id);
  assert.equal(record.version, 0, 'three results alone wait');
  assert.equal(record.done.length, 3);
  await r.runners.topics.fold(r.entry.id, one.topic.id);
  record = await recordOf(r, one.topic.id);
  assert.deepEqual(record.done, [], 'all folded');
  const today = day(r.now());
  assert.match(record.understanding, new RegExp(`^# 설정 개편\\n\\n## Done\\n- ${today} 언어 목록을 바꿨습니다\\.\\n- ${today} 설정 화면에 다크 모드 토글이 있음\\n`), 'Done comes first; the same outcome again is one line, moved to the end');
  assert.equal(doneCount(record.understanding), 2);
  [task] = (await r.store.ledger(r.entry.id)).tasks;
  // The result moves to the task's results with its outcome when the task opens again.
  await r.call('runner_send', { runner: one.runner, message: '하나 더', task_id: task.id, steps: ['하나 더'] });
  [task] = (await r.store.ledger(r.entry.id)).tasks;
  assert.equal(task.outcome, undefined);
  assert.equal(task.results.at(-1).outcome, '설정 화면에 다크 모드 토글이 있음');
});

test('a failed result adds nothing to "## Done"; the closeout goes to the topic its task was moved to', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  await one.as('task_done', { status: 'failed', summary: '빌드가 깨졌습니다.' });
  assert.deepEqual((await recordOf(r, one.topic.id)).done, []);
  // The work turns out to belong to another topic: the orchestrator moves its task, and what the runner finds next goes there.
  const two = await start(r, { new_task: { title: '접근성', steps: [] }, topic: '접근성 점검' });
  const [, moved] = (await r.store.ledger(r.entry.id)).tasks;
  const target = await r.call('task_topic', { task: moved.id, topic: one.topic.id });
  assert.equal(target.topic, one.topic.id);
  await two.as('task_done', { check: [], summary: '탭 순서를 고쳤습니다.' });
  assert.deepEqual((await recordOf(r, one.topic.id)).done.map(item => item.text), ['탭 순서를 고쳤습니다.']);
  assert.deepEqual((await recordOf(r, two.topic.id)).done, []);
});

test('the orchestrator\'s own close adds its line only when it says what is in place or no runner did the work', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  await one.as('task_done', { check: [], summary: '앞단 끝.', status: 'done', blocked_on: { kind: 'external', what: 'CI', who: 'GitHub' } });
  const [task] = (await r.store.ledger(r.entry.id)).tasks;
  const before = (await recordOf(r, one.topic.id)).done.length;
  await r.call('task_upsert', { task: task.id, status: 'done', summary: 'CI 통과.', check: [] });
  assert.equal((await recordOf(r, one.topic.id)).done.length, before, 'the runner already gave its line');
  await r.call('task_upsert', { task: task.id, status: 'active' });
  await r.call('task_upsert', { task: task.id, status: 'done', summary: '배포함.', outcome: '설정 화면이 운영에 나가 있음', check: [] });
  assert.equal((await recordOf(r, one.topic.id)).done.at(-1).text, '설정 화면이 운영에 나가 있음');
});

test('past the merge mark, the orchestrator is told to merge "## Done"', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const first = await start(r);
  const lines = Array.from({ length: TOPIC.doneMerge + 1 }, (_, index) => `- 2026-12-0${(index % 9) + 1} 결과 ${index}`).join('\n');
  const read = await r.call('topic_read', { topic: first.topic.id });
  await r.call('topic_write', { topic: first.topic.id, version: read.version, text: `# 설정 개편\n설정 화면을 다시 짠다.\n\n## Done\n${lines}\n` });
  await first.as('task_done', { check: [], summary: '끝.' });
  r.runners.onChatEvent('p-allowed', first.runner, first.chat.answer('끝.'));
  await r.settled(); await r.fire();
  const told = r.chat.sent.find(item => /"## Done" has \d+ lines/.test(item.text));
  assert.ok(told, 'the orchestrator is told');
  assert.match(told.text, new RegExp(`"## Done" has ${TOPIC.doneMerge + 2} lines: merge`));
});
