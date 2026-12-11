// The overview an orchestrator reads stays a size it can read however many runners ever worked for it (orchestration/overview-fit.js).
// Seen: 141 runners that were not ended made a result of 250,000 characters, which the CLI refused; the orchestrator read no overview for two and a half days.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { FIT, fitOverview } from '../apps/local-server/src/orchestration/overview-fit.js';

const words = (text, count) => Array.from({ length: count }, () => text).join(' ');
// A runner as `overview` describes it: about 1,300 characters, like the real ones.
const runner = (index, more = {}) => ({ id: `runner-${String(index).padStart(4, '0')}-aaaa-bbbb-cccc-dddddddddddd`, title: `작업 ${index}`, state: 'parked', status: 'closed', account: 'cli', project: 'app', folder: `C:\\work\\app\\worktrees\\chat-${index}`,
  agent: 'claude', model: 'sonnet', effort: 'medium', flags: [], turns: 3, costUsd: 1.25, startedAt: 1_000 + index, lastEventAt: 2_000 + index, lastAnswer: words('마쳤습니다. 결과는 보고서에 있습니다.', 16),
  report: { status: 'done', summary: words('화면을 고치고 시험을 통과했습니다.', 10) }, git: { branch: `ade/chat-${index}`, dirty: 0, unpushed: 0, upstream: '', own: true }, task: `task-closed-${index}`, worktree: true, compactWindow: 388_000, idleCompact: true,
  advice: 'fresh', adviceWhy: 'its session is closed: continuing resumes the whole conversation with a cold prompt cache, and a new session starts from the topic\'s layers', ...more });
const overviewOf = runners => ({ orchestrator: { id: 'o1', title: '앱', access: 'auto', projects: [] }, limits: { maxActive: 4, live: 1 }, runners, topics: [{ id: 't1', title: '앱', version: 1, sessions: runners.length }], archived: 0,
  tasks: [{ id: 'task-open', title: '로그인 화면', status: 'active', steps: ['[x] 시안', '[~] 구현'] }], closed: [{ id: 'task-closed-1', title: '문서', status: 'done' }], decisions: [{ at: 1, text: '색은 파랑' }] });

test('resting runners with nothing waiting come as a line each, the newest few, and the older ones as a count: the size does not follow their number', () => {
  const working = runner(900, { state: 'live', status: 'working', task: 'task-open', advice: 'amend' });
  const sizeWith = count => JSON.stringify(fitOverview(overviewOf([...Array.from({ length: count }, (_, index) => runner(index)), working]))).length;
  const whole = JSON.stringify(overviewOf([...Array.from({ length: 140 }, (_, index) => runner(index)), working])).length;
  assert.ok(whole > 150_000, `the whole of it is what was refused (${whole})`);
  assert.ok(sizeWith(140) < FIT.chars, `it fits (${sizeWith(140)})`);
  assert.ok(sizeWith(1400) - sizeWith(140) < 50, `ten times the runners add nothing but the digits of the count (${sizeWith(140)} → ${sizeWith(1400)})`);
  const out = fitOverview(overviewOf([...Array.from({ length: 140 }, (_, index) => runner(index)), working]));
  assert.deepEqual(out.runners[0], working, 'the one at work comes first and whole');
  assert.equal(out.runners.length, 1 + FIT.resting);
  assert.deepEqual(out.runners.slice(1).map(item => item.title), Array.from({ length: FIT.resting }, (_, index) => `작업 ${139 - index}`), 'the newest of the resting ones');
  assert.deepEqual(Object.keys(out.runners[1]), ['id', 'title', 'state', 'project', 'agent', 'model', 'task', 'report', 'costUsd', 'lastEventAt', 'worktree', 'advice'], 'what going back to it needs, not what it said');
  assert.deepEqual(out.runners[1].report, { status: 'done' });
  assert.equal(out.resting.more, 140 - FIT.resting);
  assert.match(out.resting.note, /130 older runners that rest with nothing waiting are not listed\. Each still continues with runner_send/);
  assert.equal(out.cut, undefined);
  for (const key of ['orchestrator', 'limits', 'tasks', 'closed', 'decisions', 'archived']) assert.deepEqual(out[key], overviewOf([])[key], `${key} is as it was`);
});

test('a resting runner something waits on stays whole: a question, mail, a flag, claims, a pin, an open task, work that is not pushed', () => {
  const kept = [runner(1, { asked: [{ question: '어느 쪽?' }] }), runner(2, { mail: { held: 1 } }), runner(3, { flags: ['error'] }), runner(4, { claims: 2 }), runner(5, { pinned: true }), runner(6, { task: 'task-open' }), runner(7, { state: 'live', status: 'idle' })];
  const dirty = runner(8, { git: { branch: 'x', dirty: 2, unpushed: 1, upstream: '', own: true } });
  const out = fitOverview(overviewOf([runner(0), ...kept, dirty]));
  assert.deepEqual(out.runners.slice(0, kept.length), kept);
  assert.deepEqual(out.runners.slice(kept.length).map(item => [item.title, item.lastAnswer, item.git]), [['작업 8', undefined, dirty.git], ['작업 0', undefined, undefined]], 'the rest in a line: what is not committed or pushed still shows');
  assert.equal(out.resting, undefined, 'all of them are listed');
});

test('few runners: nothing is taken away but the words of the resting ones; an overview without runners is left alone', () => {
  const live = runner(1, { state: 'live', status: 'idle' }), out = fitOverview(overviewOf([live]));
  assert.deepEqual(out, overviewOf([live]));
  assert.deepEqual(fitOverview({ orchestrator: { id: 'o1' } }), { orchestrator: { id: 'o1' } });
  assert.equal(fitOverview(undefined), undefined);
});

test('when the runners that stay whole do not fit either, each comes with less, then in a line unless it works: the result is never over its size', () => {
  const live = count => Array.from({ length: count }, (_, index) => runner(index, { state: 'live', status: index ? 'idle' : 'working', lastAnswer: words('긴 답입니다.', 60) }));
  const some = fitOverview(overviewOf([...live(30), runner(99)]));
  assert.ok(JSON.stringify(some).length <= FIT.chars, String(JSON.stringify(some).length));
  assert.match(some.cut, /runner_read shows what one said/);
  assert.equal(some.runners.length, 30, 'every runner that holds a session is still there');
  assert.equal(some.resting.more, 1, 'and the resting one is counted');
  assert.ok(some.runners[0].lastAnswer.length <= FIT.answer && some.runners[0].lastAnswer.startsWith('…'), 'the end of what it said');
  assert.equal(some.runners[0].adviceWhy, undefined);
  const many = fitOverview(overviewOf(live(60)));
  assert.ok(JSON.stringify(many).length <= FIT.chars, String(JSON.stringify(many).length));
  assert.ok(many.runners[0].lastAnswer, 'the one at work keeps its last words');
  assert.deepEqual([many.runners[1].lastAnswer, many.runners[1].state, many.runners.length], [undefined, 'live', 60]);
});

test('the overview tool returns the fitted result; the primer of a swapped session still reads all of it', async t => {
  const r = await orchRig(t, { maxActive: 16 });
  const made = [];
  for (let index = 0; index < 14; index++) made.push(await r.call('runner_start', { project: r.allowed, task: `작업 ${index}`, title: `작업 ${index}` }));
  for (const item of made.slice(0, 13)) await r.call('runner_close', { runner: item.runner }); // parked and pinned by its orchestrator: still whole
  await r.store.mutate(r.entry.id, draft => { for (const item of draft.runners) if (item.state === 'parked') delete item.keep; }); // what an older version left: resting, nothing waiting
  const seen = await r.call('overview'), whole = await r.runners.overview(r.entry.id);
  assert.equal(whole.runners.length, 14);
  assert.equal(seen.runners.length, 1 + FIT.resting);
  assert.equal(seen.runners[0].id, made[13].runner, 'the live one first');
  assert.equal(seen.resting.more, 13 - FIT.resting);
  assert.equal(seen.runners[1].lastAnswer, undefined);
});
