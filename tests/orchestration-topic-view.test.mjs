// What the window reads of the topics (orchestration/topic-view.js, route `orch/topics`): one record per topic, read from the topic's own files and the board, in the shape the
// orchestration screen's `TopicRecord` (apps/web/src/orchestration/topics.ts) names. Read-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { orchRig } from './orchestration-helpers.mjs';

const topicDir = (r, id) => path.join(r.store.root, 'o', r.entry.id, 'topics', id);
async function started(t, options = {}) {
  const r = await orchRig(t, { contextMode: 'auto', ...options });
  r.chat.asked.push({ text: '로그인 화면 개편 부탁', at: 1 });
  const made = await r.call('runner_start', { project: r.allowed, task: '로그인 화면을 고쳐라', new_task: { title: '로그인 개편', steps: ['앞단', '뒷단'] }, topic: '로그인 개편' });
  return { r, made, topic: made.topic.id, records: async () => (await r.route('orch/topics', { id: r.entry.id })).topics };
}

test('a topic before its first fold: a record with no text and no version, and the tasks that belong to it', async t => {
  const { r, topic, records, made } = await started(t);
  const [record] = await records();
  assert.deepEqual(record, { id: topic, title: '로그인 개편', version: 0, understanding: '', taskIds: [(await r.store.ledger(r.entry.id)).tasks[0].id], createdAt: r.now(), pending: 0, versions: [], details: [], done: [] });
  assert.equal((await r.store.ledger(r.entry.id)).tasks[0].topicId, topic, 'the board\'s task names its topic too');
  assert.ok(made.runner);
});

test('the understanding, who wrote it and when, the versions with their authors, and the closeouts not folded yet', async t => {
  const { r, topic, records, made } = await started(t);
  r.tick(1000);
  await r.runners.topics.replace(r.entry.id, topic, '# 로그인 개편\n\n로그인 화면을 쿠키 세션으로 바꾼다.\n\n## Decided\n- 세션은 쿠키로 둔다\n', 0, 'orchestrator');
  const first = r.now();
  r.tick(5000);
  await r.runners.topics.replace(r.entry.id, topic, '# 로그인 개편\n\n로그인 화면을 쿠키 세션으로 바꾼다.\n\n## Decided\n- 세션은 쿠키로 둔다\n- 쿠키 이름은 sid\n', 1, 'user');
  const second = r.now();
  r.tick(5000);
  // A session of the topic ends: its closeout waits to be folded (one is below the fold count).
  await (await r.runnerCall(r, made.runner))('task_done', { check: [], summary: '앞단 끝', closeout: { decided: ['토큰은 쓰지 않는다'] } });
  const [record] = await records();
  assert.deepEqual([record.version, record.updatedBy, record.updatedAt, record.pending], [2, 'user', second, 1]);
  assert.match(record.understanding, /^# 로그인 개편\n\n로그인 화면을 쿠키 세션으로 바꾼다\.\n\n## Decided\n- 세션은 쿠키로 둔다\n- 쿠키 이름은 sid/);
  assert.deepEqual(record.versions, [{ version: 2, at: second, by: 'user' }, { version: 1, at: first, by: 'orchestrator' }], 'newest first; the earlier one with the time and the author it had');
  // The sidecar is no version of its own: the count of earlier texts is the number of `.md` files.
  assert.equal((await r.runners.topics.get(r.entry.id, topic)).versions, 1);
  assert.deepEqual((await fs.readdir(path.join(topicDir(r, topic), 'history'))).sort(), ['v1.json', 'v1.md']);
});

test('an earlier version kept before the author was recorded still lists, with the time of its file and no author', async t => {
  const { r, topic, records } = await started(t);
  await r.runners.topics.replace(r.entry.id, topic, '# 로그인 개편\n\n하나\n', 0, 'ade');
  await r.runners.topics.replace(r.entry.id, topic, '# 로그인 개편\n\n둘\n', 1, 'ade');
  await fs.unlink(path.join(topicDir(r, topic), 'history', 'v1.json'));
  const [record] = await records();
  assert.deepEqual(record.versions.map(item => [item.version, item.by]), [[2, 'ade'], [1, '']]);
  assert.ok(record.versions[1].at > 0);
});

test('the detail index as records: newest first, with the day, the title and the first line', async t => {
  const { r, topic, records } = await started(t);
  await fs.mkdir(path.join(topicDir(r, topic), 'details'), { recursive: true });
  await fs.writeFile(path.join(topicDir(r, topic), 'details', 'INDEX.md'), ['- d1 | 2026-12-01 | 첫 세션 | login.js | 포트를 0으로 두면 된다', '- d2 | 2026-12-03 | 둘째 세션 | 쿠키가 안 지워진다', 'not a line', ''].join('\n'));
  const [record] = await records();
  assert.deepEqual(record.details, [{ id: 'd2', at: Date.parse('2026-12-03T00:00:00Z'), title: '둘째 세션', line: '쿠키가 안 지워진다' }, { id: 'd1', at: Date.parse('2026-12-01T00:00:00Z'), title: '첫 세션', line: '포트를 0으로 두면 된다' }]);
});

test('a task joins its topic by its runner too, and a topic with no task has none', async t => {
  const { r, topic, records } = await started(t);
  const other = await r.call('runner_start', { project: r.allowed, task: '다른 주제', new_task: { title: '결제', steps: [] }, topic: '결제' });
  const list = await records(), ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(list.map(item => [item.title, item.taskIds.length]), [['로그인 개편', 1], ['결제', 1]], 'in the order the topics were made');
  assert.notEqual(list[0].taskIds[0], list[1].taskIds[0]);
  // A task the ledger does not mark but its runner does is still the topic's.
  await r.store.mutate(r.entry.id, draft => { for (const task of draft.tasks) delete task.topicId; });
  assert.deepEqual((await records()).map(item => item.taskIds.length), [1, 1]);
  assert.ok(ledger.runners.length === 2 && other.runner && topic);
});

test('contextMode off has no topics to list, and the route answers an empty list', async t => {
  const r = await orchRig(t, { contextMode: 'off' });
  assert.deepEqual(await r.route('orch/topics', { id: r.entry.id }), { topics: [] });
});

test('the overview writer\'s own lines and sections (the definition, Why, Look, Map) survive the folds of later closeouts', async t => {
  const { r, topic, records, made } = await started(t);
  await r.runners.topics.replace(r.entry.id, topic, '# 로그인 개편\n\n로그인 화면을 쿠키 세션으로 바꾼다.\n\n## Why\n- 토큰 갱신이 자주 깨진다\n\n## Look\n- 로그인 화면 시안 두 장\n\n## Map\n- src/login.js\n', 0, 'orchestrator');
  for (const n of [1, 2, 3]) await r.runners.topics.closeout(r.entry.id, { id: `x${n}`, title: `세션 ${n}`, topicId: topic }, { decided: [`결정 ${n}`] });
  const [record] = await records();
  assert.equal(record.pending, 0, 'three closeouts fold');
  assert.ok(record.version >= 2 && record.updatedBy === 'ade');
  for (const kept of ['로그인 화면을 쿠키 세션으로 바꾼다.', '## Why\n- 토큰 갱신이 자주 깨진다', '## Look\n- 로그인 화면 시안 두 장', '## Map\n- src/login.js', '## Decided\n- 결정 1\n- 결정 2\n- 결정 3']) assert.ok(record.understanding.includes(kept), kept);
  assert.ok(made.runner);
});
