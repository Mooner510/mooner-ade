// What the window reads of a topic (orchestration/topic-view.js, docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.1): the cards of the list and one topic's overview page, read from the topic's
// own files, the board and the reports of its tasks; the cover the user picks is the only thing written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { createTopicView, overviewOf } from '../apps/local-server/src/orchestration/topic-view.js';

test('the overview text is read apart: the free lines, and each section as a list', () => {
  const out = overviewOf('# 로그인 개편\n\n사용자가 쓰는 로그인 화면을 쿠키 세션으로 바꾸는 일.\n\n## Decided\n- 세션은 쿠키로 둔다\n- 토큰은 쓰지 않는다\n\n## Open\n- 모바일 화면\n\n## Touched\n- login.js\n');
  assert.equal(out.head, '사용자가 쓰는 로그인 화면을 쿠키 세션으로 바꾸는 일.');
  assert.deepEqual([out.decided, out.open, out.touched, out.learned, out.pitfalls], [['세션은 쿠키로 둔다', '토큰은 쓰지 않는다'], ['모바일 화면'], ['login.js'], [], []]);
  assert.deepEqual(overviewOf(undefined), { text: '', head: '', decided: [], learned: [], pitfalls: [], open: [], touched: [] });
});

// A rig with a topic, its task and runner on the board, and reports (their blocks are held here: the reports module is not in the rig).
async function seeded(t, options = {}) {
  const r = await orchRig(t, { contextMode: 'auto', ...options });
  r.chat.asked.push({ text: '로그인 화면 개편 부탁', at: 1 });
  const made = await r.call('runner_start', { project: r.allowed, task: '로그인 화면을 고쳐라', new_task: { title: '로그인 개편', steps: ['앞단', '뒷단'] }, topic: '로그인 개편' });
  const body = new Map(), at = { n: 1000 };
  const reports = { read: async (orchId, id) => { if (!body.has(id)) throw new Error('no report'); return body.get(id); } };
  const view = createTopicView({ store: r.store, topics: r.runners.topics, reports });
  const task = (await r.store.ledger(r.entry.id)).tasks[0];
  // A report on the topic's task: a head in the ledger, its blocks held here.
  const report = async (id, title, blocks) => {
    at.n += 10;
    const head = { id, taskId: task.id, title, by: { kind: 'runner', id: made.runner }, createdAt: at.n, updatedAt: at.n, blocks: blocks.length };
    body.set(id, { ...head, blocks });
    await r.store.mutate(r.entry.id, draft => { draft.reports = [...(draft.reports ?? []).filter(item => item.id !== id), head]; });
  };
  return { r, made, view, task, report, topic: made.topic.id };
}

test('a topic card: its progress, who works on it, what waits for the user, and a cover chosen by itself', async t => {
  const { r, made, view, report, topic, task } = await seeded(t);
  await r.runners.topics.replace(r.entry.id, topic, '# 로그인 개편\n\n로그인 화면을 쿠키 세션으로 바꾼다.\n\n## Decided\n- 세션은 쿠키로 둔다\n', 0, 'orchestrator');
  const empty = (await view.cards(r.entry.id)).topics[0];
  assert.deepEqual([empty.title, empty.version, empty.summary, empty.cover], ['로그인 개편', 1, '로그인 화면을 쿠키 세션으로 바꾼다.', null], 'no media yet: no cover');
  assert.deepEqual(empty.progress, { tasks: 1, open: 1, done: 0, steps: { done: 0, total: 2 }, now: ['로그인 개편'] });
  assert.deepEqual([empty.runners, empty.waiting, empty.sessions], [{ live: 1, total: 1 }, 0, 0]);
  await report('rep-1', '첫 보고', [{ type: 'text', text: '글' }, { type: 'media', kind: 'image', asset: 'aaaa.png', alt: '첫 시안' }]);
  await report('rep-2', '둘째 보고', [{ type: 'media', kind: 'video', asset: 'bbbb.mp4' }, { type: 'media', kind: 'image', url: 'https://example.com/c.png', alt: '밖의 그림' }, { type: 'media', kind: 'image', asset: 'dddd.png' }]);
  const card = (await view.cards(r.entry.id)).topics[0];
  assert.deepEqual(card.cover && [card.cover.report, card.cover.kind, card.cover.url, card.cover.auto], ['rep-2', 'image', 'https://example.com/c.png', true], 'the newest report\'s first picture; a video only where there is no picture');
  // A question of the topic's runner is a decision that waits.
  await (await r.runnerCall(r, made.runner))('ask_user', { question: '쿠키를 쓸까요?', options: [{ label: '예' }, { label: '아니오' }] });
  assert.equal((await view.cards(r.entry.id)).topics[0].waiting, 1);
  // The task is done: the card says so.
  await r.store.mutate(r.entry.id, draft => { const item = draft.tasks.find(found => found.id === task.id); item.status = 'done'; item.steps.forEach(step => { step.state = 'done'; }); });
  assert.deepEqual((await view.cards(r.entry.id)).topics[0].progress, { tasks: 1, open: 0, done: 1, steps: { done: 2, total: 2 }, now: [] });
});

test('the overview page: the fixed layer, the state layer, the results with their media and what ended', async t => {
  const { r, made, view, report, topic } = await seeded(t);
  await r.runners.topics.replace(r.entry.id, topic, '# 로그인 개편\n\n로그인 화면을 쿠키 세션으로 바꾼다.\n\n## Decided\n- 세션은 쿠키로 둔다\n\n## Open\n- 모바일 화면\n', 0, 'orchestrator');
  await report('rep-1', '첫 보고', [{ type: 'media', kind: 'image', asset: 'aaaa.png', alt: '첫 시안' }]);
  await report('rep-2', '둘째 보고', [{ type: 'media', kind: 'video', asset: 'bbbb.mp4' }]);
  r.tick(5000);
  await (await r.runnerCall(r, made.runner))('task_done', { summary: '앞단 끝', closeout: { decided: ['쿠키 이름은 sid'], files: ['login.js'] } });
  await (await r.runnerCall(r, made.runner))('ask_user', { question: '배포할까요?' });
  const page = await view.page(r.entry.id, topic);
  assert.deepEqual([page.title, page.version, page.updatedBy, page.overview.head, page.overview.decided, page.overview.open], ['로그인 개편', 1, 'orchestrator', '로그인 화면을 쿠키 세션으로 바꾼다.', ['세션은 쿠키로 둔다'], ['모바일 화면']]);
  assert.ok(page.overview.text.startsWith('# 로그인 개편'));
  assert.deepEqual(page.requests, ['로그인 화면 개편 부탁'], 'the user\'s words');
  assert.equal(page.state.tasks.length, 1);
  assert.deepEqual([page.state.tasks[0].title, page.state.tasks[0].status, page.state.tasks[0].steps, page.state.tasks[0].runners.map(item => item.id)], ['로그인 개편', 'done', { done: 2, total: 2 }, [made.runner]]);
  assert.deepEqual(page.state.waiting.map(item => [item.question, item.runner]), [['배포할까요?', page.state.tasks[0].runners[0].title]]);
  assert.deepEqual(page.results.map(item => [item.report, item.media]), [['rep-2', 1], ['rep-1', 1]], 'the newest report first');
  assert.deepEqual(page.media.map(item => [item.report, item.kind, item.asset]), [['rep-2', 'video', 'bbbb.mp4'], ['rep-1', 'image', 'aaaa.png']]);
  assert.equal(page.cover.asset, 'aaaa.png', 'a picture before a video');
  assert.equal(page.closeouts.length, 1);
  assert.deepEqual([page.closeouts[0].decided, page.closeouts[0].runner], [1, '로그인 개편']);
  await assert.rejects(view.page(r.entry.id, 'nope'), { code: 'NOT_FOUND' });
});

test('the user picks the cover: only a picture or video of this topic\'s reports; it stays until they pick again, and goes when its report goes', async t => {
  const { r, view, report, topic } = await seeded(t);
  await report('rep-1', '첫 보고', [{ type: 'media', kind: 'image', asset: 'aaaa.png' }]);
  await report('rep-2', '둘째 보고', [{ type: 'media', kind: 'image', asset: 'bbbb.png' }, { type: 'media', kind: 'video', asset: 'cccc.mp4' }]);
  const cover = async () => (await view.cards(r.entry.id)).topics[0].cover;
  assert.deepEqual([(await cover()).asset, (await cover()).auto], ['bbbb.png', true]);
  assert.deepEqual((await view.setCover(r.entry.id, topic, { report: 'rep-1', asset: 'aaaa.png' })).cover, { report: 'rep-1', asset: 'aaaa.png' });
  assert.deepEqual([(await cover()).asset, (await cover()).auto], ['aaaa.png', false]);
  r.tick(1000);
  await report('rep-3', '셋째 보고', [{ type: 'media', kind: 'image', asset: 'eeee.png' }]);
  assert.equal((await cover()).asset, 'aaaa.png', 'a newer picture does not take the cover back');
  for (const bad of [{ report: 'rep-1', asset: 'zzzz.png' }, { report: 'rep-9', asset: 'aaaa.png' }, { report: 'rep-1', asset: 'aaaa.png', url: 'https://x.test/a.png' }, { report: 'rep-1' }]) await assert.rejects(view.setCover(r.entry.id, topic, bad), { code: bad.url || !bad.asset ? 'INVALID_INPUT' : 'NOT_FOUND' });
  // The report goes (its task was dropped, or the oldest of closed tasks went): the cover is automatic again.
  await r.store.mutate(r.entry.id, draft => { draft.reports = draft.reports.filter(item => item.id !== 'rep-1'); });
  assert.deepEqual([(await cover()).asset, (await cover()).auto], ['eeee.png', true]);
  assert.equal((await view.setCover(r.entry.id, topic, null)).cover, null);
  assert.equal((await r.runners.topics.get(r.entry.id, topic)).topic.cover, undefined, 'back to the automatic one');
  assert.equal((await r.runners.topics.get(r.entry.id, topic)).topic.version, 0, 'the cover is no part of the understanding: no new version, the sessions\' prefix is the same');
});

test('the routes: orch/topics, orch/topic and orch/topic/cover; contextMode off has no topics to list', async t => {
  const r = await orchRig(t, { contextMode: 'off' });
  const got = await r.route('orch/topics', { id: r.entry.id });
  assert.deepEqual(got, { topics: [] });
  await assert.rejects(r.route('orch/topic', { id: r.entry.id, topic: 'nope' }), { code: 'NOT_FOUND' });
});
