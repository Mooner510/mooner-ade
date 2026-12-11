// Topics and their context layers (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.1, 5.2, 5.9): a new session starts from the project's notes, what is understood
// about its topic and the state now, instead of from a long conversation; what it learns goes back as a closeout, which ADE folds without a model; what is too
// small for that is kept as detail records outside the context and found with topic_detail. contextMode off leaves all of it out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { orchRig } from './orchestration-helpers.mjs';
import { TOPIC, cleanCloseout } from '../apps/local-server/src/orchestration/topics.js';

const topicsDir = r => path.join(r.store.root, 'o', r.entry.id, 'topics');
const exists = target => fs.stat(target).then(() => true, () => false);
async function start(r, extra = {}) {
  const made = await r.call('runner_start', { project: r.allowed, task: '로그인 화면을 고쳐라', new_task: { title: '로그인 개편', steps: ['앞단', '뒷단'] }, ...extra });
  return { ...made, chat: r.chatAt('p-allowed', made.runner), as: await r.runnerCall(r, made.runner) };
}
const closeout = { decided: ['세션은 쿠키로 둔다'], learned: [{ fact: '로그인 시험은 느리다', evidence: 'tests/login.test.mjs 12초' }], pitfalls: ['mock 서버는 포트 3000을 쓴다'], open: ['모바일 화면'] };

test('contextMode off: no topic, no pack, the start is the one from before', async t => {
  const r = await orchRig(t, { contextMode: 'off' });
  await r.notes.set(r.allowed, '# 메모\n- 시험은 node --test');
  const made = await start(r, { topic: '로그인' });
  assert.equal(made.topic, undefined);
  assert.match(made.topicNote, /off for this project/);
  const first = made.chat.sent[0].text;
  assert.match(first, /Project notes kept by ADE/, 'the old excerpt');
  assert.doesNotMatch(first, /Context kept by ADE for this topic/);
  assert.equal(await exists(topicsDir(r)), false, 'nothing is written');
  assert.equal((await r.call('overview')).topics, undefined);
  assert.equal((await r.store.ledger(r.entry.id)).runners[0].topicId, undefined);
});

test('a runner on a task starts from the topic\'s layers; a second one gets the same prefix', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  await r.notes.set(r.allowed, '# 메모\n- 시험은 node --test');
  r.chat.asked.push({ text: '로그인 화면 개편 부탁', at: 1 });
  const one = await start(r);
  assert.equal(one.topic.title, '로그인 개편');
  assert.equal(one.topic.created, true);
  const text = one.chat.sent[0].text;
  assert.match(text, /\[Context kept by ADE for this topic/);
  assert.match(text, /## L1 Project base[\s\S]*시험은 node --test/, 'the notes in full, not the excerpt');
  assert.match(text, /## L2 Topic: 로그인 개편[\s\S]*"로그인 화면 개편 부탁"/, 'the user\'s words, kept apart');
  assert.match(text, /## L3 State now[\s\S]*task "로그인 개편" \(active/);
  assert.ok(text.indexOf('## L3') < text.indexOf('로그인 화면을 고쳐라'), 'the task comes after the layers');
  assert.doesNotMatch(text, /Project notes kept by ADE/);
  // The same topic by its name: the layers up to the state are the same text.
  const two = await start(r, { topic: '로그인 개편', new_task: { title: '다른 일', steps: [] } });
  assert.equal(two.topic.id, one.topic.id);
  assert.equal(two.topic.created, undefined);
  const layers = value => value.slice(value.indexOf('[Context kept'), value.indexOf('## L3'));
  assert.equal(layers(two.chat.sent[0].text), layers(text), 'L1 and L2 are byte-identical while nothing was folded');
  const overview = await r.call('overview');
  assert.deepEqual(overview.topics.map(item => [item.title, item.version, item.sessions]), [['로그인 개편', 0, 0]]);
  const ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.runners[0].topicId, one.topic.id);
  assert.equal(ledger.runners[0].pack.l2, 0);
  assert.ok((await r.store.readJournal(r.entry.id)).some(line => line.kind === 'session_start' && line.topic === one.topic.id && line.pack.l1 > 0), 'the start is journaled with the sizes');
});

test('a runner on no task and no topic starts as before', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  await r.notes.set(r.allowed, '# 메모\n- 시험은 node --test');
  const made = await r.call('runner_start', { project: r.allowed, task: '그냥 확인' });
  assert.equal(made.topic, undefined);
  assert.match(r.chatAt('p-allowed', made.runner).sent[0].text, /Project notes kept by ADE/);
  assert.equal(await exists(topicsDir(r)), false);
});

test('task_done with a closeout: kept, shown in the next session\'s state, folded at three that add to it, none keeps the version and rides along', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  const done = await one.as('task_done', { check: [], summary: '앞단 끝', closeout });
  assert.equal(done.topic, one.topic.id);
  assert.equal(done.closeout, 'kept');
  const items = (await r.call('topic_read', { topic: one.topic.id })).closeouts;
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].decided, ['세션은 쿠키로 둔다']);
  assert.match(items[0].learned[0], /evidence: tests\/login\.test\.mjs 12초/);
  // The next session on the topic sees it in its state, before any fold.
  const next = await start(r, { topic: one.topic.id, new_task: { title: '뒷단', steps: [] } });
  assert.match(next.chat.sent[0].text, /session "로그인 개편" ended: decided 세션은 쿠키로 둔다/);
  // Nothing worth adding: the closeout says so and the version stays.
  const quiet = await next.as('task_done', { check: [], summary: '끝', closeout: { none: '바꾼 것 없음' } });
  assert.equal(quiet.closeout, 'kept');
  assert.equal((await r.call('overview')).topics[0].version, 0);
  // A closeout that adds nothing does not count toward a fold: after a third that adds to it, all still wait.
  const third = await start(r, { topic: one.topic.id, new_task: { title: '시험', steps: [] } });
  assert.equal((await third.as('task_done', { check: [], summary: '시험 끝', closeout: { decided: ['시험은 CI에서'] } })).closeout, 'kept');
  assert.equal((await r.call('overview')).topics[0].version, 0);
  // The third that adds to what is understood folds all four.
  const fourth = await start(r, { topic: one.topic.id, new_task: { title: '배포', steps: [] } });
  assert.match(fourth.chat.sent[0].text, /nothing to add \(바꾼 것 없음\)[\s\S]*decided 시험은 CI에서/, 'the state tells every closeout that waits');
  const folded = await fourth.as('task_done', { check: [], summary: '배포 끝', closeout: { open: ['배포 확인'] } });
  assert.equal(folded.closeout, 'kept and folded into what is understood');
  const read = await r.call('topic_read', { topic: one.topic.id });
  assert.equal(read.version, 1);
  assert.match(read.understanding, /## Decided\n- 세션은 쿠키로 둔다\n- 시험은 CI에서/);
  assert.match(read.understanding, /## Learned\n- 로그인 시험은 느리다 \(evidence: /);
  assert.match(read.understanding, /## Open\n- 모바일 화면\n- 배포 확인/, 'what is open is what the folded closeouts say');
  assert.ok(read.closeouts.every(item => item.folded));
  const fresh = await start(r, { topic: one.topic.id, new_task: { title: '또', steps: [] } });
  assert.match(fresh.chat.sent[0].text, /## L2 Topic: 로그인 개편 \(understanding v1\)[\s\S]*## Decided/);
  assert.match(fresh.chat.sent[0].text, /## L3 State now\n- task /, 'the state follows');
});

test('a closeout needs evidence for what it says it learned, and is refused before the report is recorded', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  await assert.rejects(one.as('task_done', { check: [], summary: '끝', closeout: { learned: ['증거 없는 사실'] } }), { code: 'INVALID_INPUT' });
  assert.equal((await r.store.ledger(r.entry.id)).runners[0].report, undefined, 'nothing was recorded');
  assert.throws(() => cleanCloseout({ decided: Array.from({ length: 12 }, () => 'x'.repeat(250)) }), /holds up to/);
  assert.throws(() => cleanCloseout([]), /is an object/);
  assert.equal(cleanCloseout(undefined), null);
  assert.equal(cleanCloseout({}), null, 'an empty one says nothing');
  // Without any closeout the session still leaves a line: what it reported.
  const done = await one.as('task_done', { check: [], summary: '앞단만 했다' });
  assert.equal(done.closeout, 'kept');
  const [item] = (await r.call('topic_read', { topic: one.topic.id })).closeouts;
  assert.deepEqual([item.auto, item.summary], [true, '앞단만 했다']);
  // A runner that is blocked goes on: no closeout yet.
  const two = await start(r, { topic: one.topic.id, new_task: { title: '둘째', steps: [] } });
  assert.equal((await two.as('task_done', { check: [], status: 'blocked', summary: '막혔다' })).closeout, undefined);
  assert.equal((await r.call('topic_read', { topic: one.topic.id })).closeouts.length, 1);
});

test('the understanding is replaced only at the version that was read; a stale write gets the current text back', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  for (let n = 0; n < TOPIC.foldAt; n++) await r.runners.topics.closeout(r.entry.id, { id: `r${n}`, title: '세션', topicId: one.topic.id }, { decided: [`결정 ${n}`] });
  const read = await r.call('topic_read', { topic: one.topic.id });
  assert.equal(read.version, 1);
  const written = await r.call('topic_write', { topic: one.topic.id, version: 1, text: `${read.understanding.trimEnd()}\n\n사용자가 직접 쓴 줄` });
  assert.deepEqual(written, { version: 2, changed: true });
  await assert.rejects(r.call('topic_write', { topic: one.topic.id, version: 1, text: '낡은 쓰기' }), error => error.code === 'CONFLICT' && /version 2, not 1/.test(error.message) && /사용자가 직접 쓴 줄/.test(error.current));
  assert.match((await r.call('topic_read', { topic: one.topic.id })).understanding, /사용자가 직접 쓴 줄/, 'the stale text did not win');
  assert.equal((await r.call('topic_write', { topic: one.topic.id, version: 2, text: (await r.call('topic_read', { topic: one.topic.id })).understanding })).changed, false, 'the same text keeps the version');
  // A fold that finds a user-written line keeps it.
  for (let n = 3; n < 6; n++) await r.runners.topics.closeout(r.entry.id, { id: `r${n}`, title: '세션', topicId: one.topic.id }, { decided: [`결정 ${n}`] });
  const after = await r.call('topic_read', { topic: one.topic.id });
  assert.equal(after.version, 3);
  assert.match(after.understanding, /사용자가 직접 쓴 줄/);
  assert.match(after.understanding, /결정 0[\s\S]*결정 5/);
  // The older version is kept for a revert.
  const reverted = await r.runners.topics.revert(r.entry.id, one.topic.id, 2);
  assert.equal(reverted.version, 4);
  assert.doesNotMatch((await r.call('topic_read', { topic: one.topic.id })).understanding, /결정 5/);
  await assert.rejects(r.runners.topics.revert(r.entry.id, one.topic.id, 99), { code: 'NOT_FOUND' });
});

test('## Next is the orchestrator\'s order: a fold keeps it whole and in order, numbered', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  for (let n = 0; n < TOPIC.foldAt; n++) await r.runners.topics.closeout(r.entry.id, { id: `r${n}`, title: '세션', topicId: one.topic.id }, { decided: [`결정 ${n}`] });
  const read = await r.call('topic_read', { topic: one.topic.id });
  await r.call('topic_write', { topic: one.topic.id, version: read.version, text: `${read.understanding.trimEnd()}\n\n## Next\n1. 병합 순서 정하기\n2. 아트 분야 채우기\n- 찾기 낱말 보강` });
  for (let n = 3; n < 6; n++) await r.runners.topics.closeout(r.entry.id, { id: `r${n}`, title: '세션', topicId: one.topic.id }, { decided: [`결정 ${n}`] });
  const after = await r.call('topic_read', { topic: one.topic.id });
  assert.equal(after.version, read.version + 2, 'written, then folded');
  assert.match(after.understanding, /## Next\n1\. 병합 순서 정하기\n2\. 아트 분야 채우기\n3\. 찾기 낱말 보강/);
  assert.match(after.understanding, /결정 5/);
});

test('the same closeouts fold to the same text, and a section never grows past its room', async t => {
  const make = async () => {
    const r = await orchRig(t, { contextMode: 'auto' });
    const one = await start(r);
    for (let n = 0; n < 21; n++) await r.runners.topics.closeout(r.entry.id, { id: `r${n}`, title: '세션', topicId: one.topic.id }, { decided: [`결정 ${n} ${'가'.repeat(200)}`], pitfalls: ['같은 함정', '같은 함정'] });
    return (await r.call('topic_read', { topic: one.topic.id })).understanding;
  };
  const [a, b] = [await make(), await make()];
  assert.equal(a, b, 'no model, no time in it');
  assert.equal((a.match(/같은 함정/g) ?? []).length, 1, 'a repeat is one line');
  const decided = a.split('## Decided\n')[1].split('\n\n')[0];
  assert.ok(decided.length <= TOPIC.section + 30, 'the oldest lines went first');
  assert.match(decided, /결정 20 /);
  assert.doesNotMatch(decided, /결정 0 /);
});

test('details go to records outside the context; the index and topic_detail find them', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  await one.as('task_done', { check: [], summary: '끝', closeout: { ...closeout, details: '로그인 mock 서버가 포트 3000을 잡고 있어 시험이 두 번 돌면 실패한다.\n해결: 포트를 0으로.' } });
  // It is not in the next session's context, only a hint when the task shares words with its index line.
  const next = await start(r, { topic: one.topic.id, task: 'mock 서버 포트 문제를 고쳐라', new_task: { title: '포트', steps: [] } });
  assert.doesNotMatch(next.chat.sent[0].text, /해결: 포트를 0으로/, 'only the index line (its title and first line) is a hint, never the body');
  assert.match(next.chat.sent[0].text, /Detail records that may concern this work[^\n]*\n- [^\n]*로그인 개편 \| 로그인 mock 서버/);
  assert.match(next.chat.sent[0].text, /topic_detail finds them/);
  const mine = await next.as('topic_detail', { query: '포트 3000' });
  assert.equal(mine.records.length, 1);
  assert.match(mine.records[0].passage, /두 번 돌면 실패한다/);
  const index = await next.as('topic_detail', {});
  assert.match(index.index, /로그인 개편 \| 로그인 mock 서버/);
  const whole = await next.as('topic_detail', { id: mine.records[0].id });
  assert.match(whole.text, /해결: 포트를 0으로/);
  assert.match(whole.text, /A hint, not a fact/);
  assert.deepEqual((await next.as('topic_detail', { query: '없는말' })).records, []);
  await assert.rejects(next.as('topic_detail', { id: '../etc' }), { code: 'INVALID_INPUT' });
  await assert.rejects(next.as('topic_detail', { id: 'nope' }), { code: 'NOT_FOUND' });
  // The orchestrator names the topic.
  assert.equal((await r.call('topic_detail', { topic: '로그인 개편', query: '포트' })).records.length, 1);
  await assert.rejects(r.call('topic_detail', { topic: '없는 주제' }), { code: 'NOT_FOUND' });
  // A runner without a topic has nothing to look up.
  const none = await r.call('runner_start', { project: r.allowed, task: '주제 없음' });
  await assert.rejects(r.runnerCall(r, none.runner).then(call => call('topic_detail', {})), { code: 'NOT_FOUND' });
});

test('detail records stay within the topic\'s room: the oldest bodies go, their index lines stay', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r);
  const fat = '가'.repeat(TOPIC.details - 100);
  const count = Math.ceil(TOPIC.detailsTotal / (TOPIC.details * 3)) + 2;
  for (let n = 0; n < count; n++) await r.runners.topics.closeout(r.entry.id, { id: `r${n}`, title: `세션 ${n}`, topicId: one.topic.id }, { details: `${n} ${fat}` });
  const folder = path.join(topicsDir(r), one.topic.id, 'details');
  const bodies = (await fs.readdir(folder)).filter(name => name !== 'INDEX.md');
  let total = 0; for (const name of bodies) total += (await fs.stat(path.join(folder, name))).size;
  assert.ok(total <= TOPIC.detailsTotal + TOPIC.details * 3 + 2000, `the room holds: ${total}`);
  const lines = (await fs.readFile(path.join(folder, 'INDEX.md'), 'utf8')).trim().split('\n');
  assert.equal(lines.length, count, 'every record keeps its line');
});

test('the same layers on the same input are the same bytes, and a long topic stays within its size limits', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  await r.notes.set(r.allowed, `# 메모\n${'- 한 줄\n'.repeat(3000)}`.slice(0, 20_000));
  const one = await start(r);
  for (let n = 0; n < 12; n++) await r.runners.topics.closeout(r.entry.id, { id: `r${n}`, title: '세션', topicId: one.topic.id }, { decided: [`결정 ${n} ${'나'.repeat(250)}`], learned: [{ fact: `사실 ${n}`, evidence: '증거' }] });
  const get = () => r.runners.topics.assemble(r.entry.id, { topicId: one.topic.id, root: r.allowed, task: '아무 일' });
  const [a, b] = [await get(), await get()];
  assert.equal(a.text, b.text);
  assert.ok(a.sizes.l1 <= TOPIC.l1 + 100, `L1 ${a.sizes.l1}`);
  assert.ok(a.sizes.l2 <= TOPIC.understanding + TOPIC.requestsShown + 600, `L2 ${a.sizes.l2}`);
  assert.ok(a.sizes.l3 <= TOPIC.state + 500, `L3 ${a.sizes.l3}`);
});

test('what the user asked is kept in their words, once, from the orchestrator\'s own record', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  r.chat.asked.push({ text: '첫 요청', at: 1 }, { text: '둘째 요청', at: 2 });
  const one = await start(r);
  await start(r, { topic: one.topic.id, new_task: { title: '또', steps: [] } });
  const read = await r.call('topic_read', { topic: one.topic.id });
  assert.deepEqual(read.requests.trim().split('\n'), ['- 첫 요청', '- 둘째 요청'], 'no repeat');
});

test('the layers stay fixed until the next fold: the user\'s new words and new note lines are told in the state, then move up with the fold', async t => {
  const r = await orchRig(t, { contextMode: 'auto', maxActive: 10 });
  await r.notes.set(r.allowed, '# 메모\n- 시험은 node --test');
  r.chat.asked.push({ text: '첫 요청', at: 1 });
  const one = await start(r);
  const layers = value => value.slice(value.indexOf('[Context kept'), value.indexOf('## L3'));
  const first = one.chat.sent[0].text;
  // The user says more and a runner adds a note line: the next session's instructions are the same bytes, and its state has both.
  r.chat.asked.push({ text: '캐시도 다시 봐 달라', at: 2 });
  await r.notes.set(r.allowed, '# 메모\n- 시험은 node --test\n- 새 메모 줄');
  const two = await start(r, { topic: one.topic.id, new_task: { title: '둘', steps: [] } });
  const text = two.chat.sent[0].text;
  assert.equal(layers(text), layers(first), 'L1 and L2 did not change');
  assert.match(text, /## L3 State now\nWhat the user asked since the context above was written[^\n]*\n- "캐시도 다시 봐 달라"\nLines added to the project's notes since then:\n- 새 메모 줄/);
  assert.match((await r.call('topic_read', { topic: one.topic.id })).requests, /캐시도 다시 봐 달라/, 'the words are kept with the topic at once');
  // A fold fixes the layers again: the words and the line are in L2 and L1 now, and no longer in the state.
  for (let n = 0; n < TOPIC.foldAt; n++) await r.runners.topics.closeout(r.entry.id, { id: `r${n}`, title: '세션', topicId: one.topic.id }, { decided: [`결정 ${n}`] });
  const three = (await start(r, { topic: one.topic.id, new_task: { title: '셋', steps: [] } })).chat.sent[0].text;
  assert.match(layers(three), /## L1 Project base[\s\S]*새 메모 줄[\s\S]*## L2 Topic: 로그인 개편 \(understanding v1\)[\s\S]*"캐시도 다시 봐 달라"/);
  assert.doesNotMatch(three.slice(three.indexOf('## L3')), /What the user asked since|Lines added to the project/);
  // What came after that would not fit the state any more fixes them at once.
  const long = from => Array.from({ length: 3 }, (_, n) => ({ text: `긴 요청 ${from + n} ${'다'.repeat(390)}`, at: 10 + from + n }));
  r.chat.asked.push(...long(0));
  const four = (await start(r, { topic: one.topic.id, new_task: { title: '넷', steps: [] } })).chat.sent[0].text;
  assert.equal(layers(four), layers(three));
  assert.match(four.slice(four.indexOf('## L3')), /What the user asked since[\s\S]*긴 요청 2/);
  r.chat.asked.push(...long(3));
  const five = (await start(r, { topic: one.topic.id, new_task: { title: '다섯', steps: [] } })).chat.sent[0].text;
  assert.match(layers(five), /긴 요청 5/);
  assert.doesNotMatch(five.slice(five.indexOf('## L3')), /What the user asked since/);
});

test('the orchestrator finds its own earlier words with history_search', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  r.chat.storedEvents().push({ kind: 'user', text: '결제 모듈은 건드리지 말고 로그인만 해라', at: 5 }, { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: '알겠습니다. 로그인만 고치겠습니다.' }], at: 6 });
  const found = await r.call('history_search', { query: '결제 로그인' });
  assert.equal(found.hits.length, 1);
  assert.equal(found.hits[0].from, 'user');
  assert.match(found.hits[0].text, /건드리지 말고/);
  assert.equal((await r.call('history_search', { query: '로그인만' })).hits.length, 2);
  assert.deepEqual((await r.call('history_search', { query: '없는말' })).hits, []);
});

test('a Claude runner gets the project base and the understanding as its instructions and only the state in its message; another agent gets all of it in the message', async t => {
  const r = await orchRig(t, { contextMode: 'auto', packInstructions: true });
  await r.notes.set(r.allowed, '# 메모\n- 시험은 node --test');
  const one = await start(r);
  assert.match(one.chat.packPrompt, /^# Context kept by ADE for this topic/);
  assert.match(one.chat.packPrompt, /## L1 Project base[\s\S]*시험은 node --test[\s\S]*## L2 Topic: 로그인 개편/);
  assert.doesNotMatch(one.chat.packPrompt, /## L3/, 'what differs per session is not in the instructions');
  const text = one.chat.sent[0].text;
  assert.doesNotMatch(text, /## L1|## L2/);
  assert.match(text, /\[State kept by ADE for this topic\. The project base and the topic's understanding are in your instructions/);
  assert.match(text, /## L3 State now[\s\S]*로그인 화면을 고쳐라/);
  // The next session of the topic gets the same instructions text, whatever its state.
  await one.as('task_done', { check: [], summary: '끝', closeout });
  const two = await start(r, { topic: one.topic.id, new_task: { title: '다음', steps: [] } });
  assert.equal(two.chat.packPrompt, one.chat.packPrompt, 'byte-identical: the cache can share it');
  assert.notEqual(two.chat.sent[0].text, text, 'the state is its own');
  assert.ok((await r.store.readJournal(r.entry.id)).some(line => line.kind === 'session_start' && line.where === 'instructions' && line.tagIn === 'message'));
  // Another agent has no instructions of ADE's to put it in: all in the first message.
  const codex = await start(r, { agent: 'codex', topic: one.topic.id, new_task: { title: '코덱스', steps: [] } });
  assert.equal(codex.chat.packPrompt, undefined);
  assert.match(codex.chat.sent[0].text, /## L1 Project base[\s\S]*## L2 Topic[\s\S]*## L3 State now/);
  // A topic with understanding folded in changes the instructions: a new text, and only then.
  for (const n of [1, 2]) await r.runners.topics.closeout(r.entry.id, { id: `x${n}`, title: '세션', topicId: one.topic.id }, { decided: [`결정 ${n}`] });
  const three = await start(r, { topic: one.topic.id, new_task: { title: '셋째', steps: [] } });
  assert.notEqual(three.chat.packPrompt, one.chat.packPrompt);
  assert.match(three.chat.packPrompt, /\(understanding v1\)[\s\S]*## Decided/);
});

test('a runner that started from the layers goes on: told what changed on its topic, and the project notes only when they changed since it was handed them', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  await r.notes.set(r.allowed, '# 메모\n- 시험은 node --test');
  const one = await start(r);
  assert.match(one.chat.sent[0].text, /## L1 Project base/, 'the notes came in the layers');
  assert.equal((await r.store.ledger(r.entry.id)).runners[0].notesSeen !== undefined, true, 'what it was handed is kept, though the layers carry the notes in full');
  await r.call('runner_send', { runner: one.runner, message: '이어서' });
  assert.doesNotMatch(one.chat.sent.at(-1).text, /project notes changed/, 'the notes did not change');
  // The notes change and another session of the topic ends: the runner is told both, each once.
  await r.notes.set(r.allowed, '# 메모\n- 시험은 pnpm test');
  r.tick(5000);
  await r.runners.topics.closeout(r.entry.id, { id: 'other', title: '다른 세션', topicId: one.topic.id }, { decided: ['세션은 쿠키로 둔다'] });
  r.tick(5000);
  one.chat.rest(); // resting: new work is a choice against a new session, and what changed on its topic comes with it
  await r.call('runner_send', { runner: one.runner, message: '새 일', new_task: { title: '다음 일', steps: [] } });
  const sent = one.chat.sent.at(-1).text;
  assert.match(sent, /What changed on your topic since you started or last read it[\s\S]*세션은 쿠키로 둔다/);
  assert.match(sent, /The project notes changed since you last got them[\s\S]*pnpm test/);
  await r.call('runner_send', { runner: one.runner, message: '또' });
  assert.doesNotMatch(one.chat.sent.at(-1).text, /project notes changed|What changed on your topic/, 'once each');
});

test('the orchestrator keeps a topic\'s name true: a new "# title" renames it, and task_topic moves a task that does not belong to another topic', async t => {
  const r = await orchRig(t);
  // Seen in a real ledger: a card named after its first piece of work ("시안과 다른 점 점검") held a whole redesign, and nothing could rename it or move work out.
  const first = await start(r, { topic: '시안과 다른 점 점검', new_task: { title: '시안과 다른 점 점검' } });
  const second = await start(r, { topic: '시안과 다른 점 점검', new_task: { title: '이미지 확대 버그' } });
  const topicId = first.topic.id;
  assert.equal(second.topic.id, topicId);
  const read = await r.call('topic_read', { topic: topicId });
  const written = await r.call('topic_write', { topic: topicId, version: read.version, text: '# 오케스트레이션 UI 재설계\n\n보드와 결정 카드를 시안 7차대로 다시 만든다.' });
  assert.deepEqual([written.title, written.was], ['오케스트레이션 UI 재설계', '시안과 다른 점 점검']);
  const records = async () => (await r.route('orch/topics', { id: r.entry.id })).topics;
  assert.ok((await records()).some(item => item.id === topicId && item.title === '오케스트레이션 UI 재설계'), 'the card shows the new name');
  // The same text again does not rename or bump anything; a name another topic has is refused.
  const other = await start(r, { topic: '이미지 보기', new_task: { title: '확대 비율' } });
  const again = await r.call('topic_read', { topic: topicId });
  await assert.rejects(r.call('topic_write', { topic: topicId, version: again.version, text: '# 이미지 보기\n\n다른 이름' }), { code: 'CONFLICT' });
  assert.equal((await r.call('topic_read', { topic: topicId })).version, again.version, 'nothing was written');
  // A task under the wrong topic moves to the one it belongs to; its card goes with it.
  const moved = await r.call('task_topic', { task: second.task, topic: '이미지 보기' });
  assert.deepEqual([moved.topic, moved.title, moved.created], [other.topic.id, '이미지 보기', undefined]);
  const now = await records();
  assert.ok(now.find(item => item.id === other.topic.id).taskIds.includes(second.task));
  assert.ok(!now.find(item => item.id === topicId).taskIds.includes(second.task), 'not listed under the old one through its runner');
  // The board carries each topic's name and tasks, so a window that could not read the records still titles the card right.
  const board = await r.route('orch/board', { id: r.entry.id });
  assert.deepEqual(board.topics.find(item => item.id === topicId), { id: topicId, title: '오케스트레이션 UI 재설계', taskIds: [first.task] });
  assert.deepEqual(board.topics.find(item => item.id === other.topic.id).taskIds.sort(), [second.task, other.task].sort());
  // A name that matches none makes a new topic.
  const fresh = await r.call('task_topic', { task: first.task, topic: '시안 대조' });
  assert.equal(fresh.created, true);
});

test('a follow-up given to a runner of a topic stays in that topic, and a finished task is carried on by its id, not by a new card', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r, { topic: '로그인 개편' });
  const first = (await r.store.ledger(r.entry.id)).tasks[0];
  assert.equal(first.topicId, one.topic.id);
  // Its task is done: a message with no task is refused, and the refusal names the finished task first (a merge or a fix of it goes on that card).
  await one.as('task_done', { check: [], summary: '앞단과 뒷단 끝' });
  one.chat.rest();
  await assert.rejects(r.call('runner_send', { runner: one.runner, message: '병합해 줘' }), error => error.message.includes(`"task_id": "${first.id}"`) && error.message.indexOf('task_id') < error.message.indexOf('new_task'));
  await r.call('runner_send', { runner: one.runner, message: '병합해 줘', task_id: first.id });
  let ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.tasks.length, 1, 'the merge is no new card');
  assert.equal(ledger.tasks[0].status, 'active', 'the finished task opened again');
  // Different work given to the same runner gets its own task, in the runner's topic (it used to have none and stood apart on the board).
  await one.as('task_done', { check: [], summary: '병합함' });
  one.chat.rest();
  const sent = await r.call('runner_send', { runner: one.runner, message: '비밀번호 찾기도', new_task: { title: '비밀번호 찾기', steps: [] } });
  ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.tasks.find(task => task.id === sent.task).topicId, one.topic.id);
  const [record] = (await r.route('orch/topics', { id: r.entry.id })).topics;
  assert.deepEqual(new Set(record.taskIds), new Set([first.id, sent.task]), 'the topic lists both, also after the runner moved on');
  // A task that already has a topic keeps it.
  const other = await start(r, { topic: '결제', new_task: { title: '결제 화면', steps: [] } });
  await other.as('task_done', { check: [], summary: '끝' });
  other.chat.rest();
  const pay = (await r.store.ledger(r.entry.id)).tasks.find(task => task.title === '결제 화면');
  await r.call('runner_send', { runner: one.runner, message: '결제 쪽도 봐 줘', task_id: pay.id });
  assert.equal((await r.store.ledger(r.entry.id)).tasks.find(task => task.id === pay.id).topicId, other.topic.id);
});

test('more of the same work goes on the same task as steps: a finished one opens again with its result kept, and the runner reads the new steps', async t => {
  const r = await orchRig(t, { contextMode: 'auto' });
  const one = await start(r, { topic: '로그인 개편' });
  const [first] = (await r.store.ledger(r.entry.id)).tasks;
  await one.as('task_done', { check: ['로그인 화면'], summary: '앞단과 뒷단 끝' });
  one.chat.rest();
  // steps go with task_id only: a new task takes its steps in new_task.
  await assert.rejects(r.call('runner_send', { runner: one.runner, message: '병합해 줘', steps: ['병합'] }), /task_id/);
  await r.call('runner_send', { runner: one.runner, message: '병합하고 비밀번호 찾기 링크도 붙여 줘', task_id: first.id, steps: ['병합', '비밀번호 찾기 링크'] });
  const ledger = await r.store.ledger(r.entry.id), [task] = ledger.tasks;
  assert.equal(ledger.tasks.length, 1, 'one piece of work, one card');
  assert.equal(task.status, 'active');
  // The first result's check was the user's step; the work going on leaves it behind (skipped) and the next result brings its own.
  assert.deepEqual(task.steps.map(step => step.text), ['앞단', '뒷단', '로그인 화면', '병합', '비밀번호 찾기 링크']);
  assert.deepEqual(task.results.map(item => item.summary), ['앞단과 뒷단 끝'], 'the first result is kept');
  assert.match(one.chat.sent.at(-1).text, /3\. \[.\] the user's check of the result \(not yours\): 로그인 화면\n4\. \[ \] 병합\n5\. \[ \] 비밀번호 찾기 링크/);
  // What it was given to do now is what the next result card says it was asked.
  assert.match(ledger.runners.find(item => item.id === one.runner).task, /^병합하고 비밀번호 찾기/);
});
