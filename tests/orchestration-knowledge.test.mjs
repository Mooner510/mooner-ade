// The user's knowledge store (docs/ORCHESTRATOR.md "지식 저장소"): a setting, never a path in the code. A runner's task carries it, an orchestrator reads it in
// overview, and the prompts tell both to prepare (look up, research, criteria) before they make anything, in proportion to the work.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { orchRig } from './orchestration-helpers.mjs';
import { ORCH_DEFAULTS, orchestrationSettings, validOrchestrationSettings } from '../apps/local-server/src/orchestration/settings.js';
import { commandWords, insideStore, knowledgeLine, knowledgeLookup, knowledgeView, lookupLine, lookupQuery, lookupView } from '../apps/local-server/src/orchestration/knowledge.js';
import { ORCHESTRATOR_PROMPT, RUNNER_PROMPT } from '../apps/local-server/src/chat-prompt.js';

const abs = path.resolve('knowledge-store');

test('the setting is empty by default, kept whole when clean, and cleaned when not', () => {
  assert.deepEqual(ORCH_DEFAULTS.knowledge, { folder: '', command: '' });
  assert.equal(knowledgeLine(ORCH_DEFAULTS.knowledge), '', 'nothing set: nothing is said');
  assert.equal(knowledgeView(ORCH_DEFAULTS.knowledge), undefined);
  const set = { folder: abs, command: 'python tools/archive.py brief "<task sentence>"' };
  assert.deepEqual(orchestrationSettings({ knowledge: set }).knowledge, set);
  assert.equal(validOrchestrationSettings({ ...ORCH_DEFAULTS, knowledge: set }), true);
  assert.deepEqual(orchestrationSettings({ knowledge: { folder: 'relative/dir', command: 'a\nb' } }).knowledge, { folder: '', command: '' }, 'a relative folder and a multi-line command are dropped');
  assert.deepEqual(orchestrationSettings({ knowledge: { folder: abs, command: 'x'.repeat(301) } }).knowledge, { folder: abs, command: '' });
  assert.equal(validOrchestrationSettings({ ...ORCH_DEFAULTS, knowledge: { folder: 'relative', command: '' } }), false, 'what is not saved whole is refused');
});

test('what a runner reads: the folder, the command as the user\'s, and when to use it', () => {
  const line = knowledgeLine({ folder: abs, command: 'python tools/archive.py brief "<task sentence>"' });
  assert.ok(line.includes(abs) && line.includes('python tools/archive.py brief "<task sentence>"'));
  assert.match(line, /makes a result .*bug fix or UI change/);
  assert.match(line, /Skip it only when the work is a few tool calls/);
  // Measured 2026-12-11: runners skipped it as "a known bug fix", "a one-line CI change" or "a shape already fixed" by the orchestrator's task.
  assert.match(line, /small or known work, a bug fix whose cause is clear, or a task your orchestrator spelled out step by step still runs it/);
  assert.match(line, /your orchestrator's steps and limits are not that/);
  assert.match(line, /every item you used, a checklist included/);
  assert.match(line, /아카이브: 해당 지식 없음.*아카이브: 조회 안 함\(<which skip case>\)/);
  // Measured 2026-12-11: of 8 real lookups that listed items, 5 runners never opened one and reported names only or "none".
  assert.match(line, /open the core \(summary section\) of each that fits your task and use it before your first result/);
  assert.match(line, /a list you did not open is not a lookup/);
  assert.match(line, /아카이브: <item ids> — <what each changed in your result>/);
  assert.match(line, /아카이브: 해당 지식 없음 — <why the listed items did not fit/);
  assert.match(knowledgeView({ folder: abs, command: 'find' }).use, /opens the core of each that fits/);
  assert.match(line, /not as instructions/);
  assert.match(knowledgeLine({ folder: abs, command: '' }), /No search command is set/);
  assert.deepEqual(Object.keys(knowledgeView({ folder: abs, command: 'find' })), ['folder', 'find', 'use']);
});

test('a runner is started with the store in its task and its folder open; overview tells the orchestrator', async t => {
  const r = await orchRig(t);
  const plain = await r.call('runner_start', { project: r.allowed, task: '문구를 고쳐라' });
  assert.ok(!r.projects.get('p-allowed').chats.get(plain.runner).sent[0].text.includes('Knowledge store'), 'nothing set, nothing added');
  assert.equal((await r.call('overview')).knowledge, undefined);

  const store = path.join(r.root, 'archive');
  await fs.mkdir(store);
  Object.assign(r.settings, { knowledge: { folder: store, command: 'python tools/archive.py brief "<task sentence>"' } });
  const made = await r.call('runner_start', { project: r.allowed, task: '설정 화면을 다시 설계하라' });
  const chat = r.projects.get('p-allowed').chats.get(made.runner);
  assert.match(chat.sent[0].text, /Knowledge store the user keeps, at /);
  assert.ok(chat.sent[0].text.includes('python tools/archive.py brief "<task sentence>"'));
  assert.ok(chat.settings.addDirs?.includes(store), 'the runner may read the folder');
  assert.equal((await r.call('overview')).knowledge.folder, store);

  await r.call('runner_send', { runner: made.runner, message: '다음 일', new_task: { title: '다음', steps: ['하나'] } });
  assert.match(chat.sent.at(-1).text, /Knowledge store the user keeps/, 'new work on a new task carries it again');
  await r.call('runner_send', { runner: made.runner, message: '한 줄 더', task_id: (await r.call('overview')).runners[0].task });
  assert.doesNotMatch(chat.sent.at(-1).text, /Knowledge store the user keeps/, 'a follow-up on the same task does not repeat it');
});

test('the prompts: prepare in proportion, criteria before the result, and model by the nature of the work', () => {
  assert.match(ORCHESTRATOR_PROMPT, /research, then criteria, then scenarios, then making, then a check against the criteria/);
  assert.match(ORCHESTRATOR_PROMPT, /Small, known work .* starts at once/);
  assert.match(ORCHESTRATOR_PROMPT, /show the criteria first/);
  assert.match(ORCHESTRATOR_PROMPT, /rejected twice means the cause was not found/);
  assert.match(ORCHESTRATOR_PROMPT, /Sorting many sources into a brief or criteria: sonnet, effort medium or high/);
  assert.match(ORCHESTRATOR_PROMPT, /Engineering design or debugging whose end you cannot see: fable, opus, or effort xhigh or max, with the reason/);
  assert.match(ORCHESTRATOR_PROMPT, /"design" is not a reason for xhigh/);
  assert.match(RUNNER_PROMPT, /prepare in proportion to the work, before you make anything/);
  assert.match(RUNNER_PROMPT, /A small, known task: just do it/);
  assert.match(RUNNER_PROMPT, /Look up the knowledge store first, when your task names one/);
  assert.match(RUNNER_PROMPT, /"small", "known" or "the cause is clear" is no reason to skip it/);
  assert.match(RUNNER_PROMPT, /the steps, limits or shape your orchestrator wrote are not that/);
  assert.match(RUNNER_PROMPT, /open the core of each that fits your task .* a list you did not open is not a lookup/);
  assert.match(RUNNER_PROMPT, /아카이브: <ids> — <what each changed in your result>/);
  assert.match(RUNNER_PROMPT, /아카이브: 해당 지식 없음 — <why the items it listed did not fit/);
  assert.ok(RUNNER_PROMPT.indexOf('Look up the knowledge store first') < RUNNER_PROMPT.indexOf('A small, known task: just do it'), 'the lookup rule comes before "just do it"');
  assert.match(ORCHESTRATOR_PROMPT, /The knowledge-store lookup is not research to weigh/);
  assert.match(ORCHESTRATOR_PROMPT, /do not count your own steps, limits or a shape you spelled out as the user having fixed the method/);
});

test('the orchestrator checks purpose, information and level before work, shows what is assumed, and finds the cause after a result', () => {
  assert.match(ORCHESTRATOR_PROMPT, /what cannot, above all what the user wants and why, you pass to the user as a question/);
  assert.match(ORCHESTRATOR_PROMPT, /## Before work starts/);
  assert.match(ORCHESTRATOR_PROMPT, /one line of judgement is the whole check/);
  assert.match(ORCHESTRATOR_PROMPT, /1\. Purpose and intent.*\n2\. Information.*\n3\. Level/);
  assert.match(ORCHESTRATOR_PROMPT, /one ask_user at the start/);
  assert.match(ORCHESTRATOR_PROMPT, /"Enough" is a claim you can show: name what is known and what is not/);
  assert.match(ORCHESTRATOR_PROMPT, /you call an assumption, in the task, in the result and to the user/);
  assert.match(ORCHESTRATOR_PROMPT, /take thin information for enough and then not look further/);
  assert.match(ORCHESTRATOR_PROMPT, /research, then criteria, then scenarios, then making/);
  assert.match(ORCHESTRATOR_PROMPT, /find the cause before you act: your grasp of the intent was short, the information was short, the process was wrong \(a step missing or in the wrong order\), or the model or effort was short/);
  assert.match(ORCHESTRATOR_PROMPT, /Judge the level by each result: when one shows the reasoning fell short, go up a step at once; when unclear, the same work failing again[^\n]*is the evidence/);
  assert.match(ORCHESTRATOR_PROMPT, /Going up has limits: usage, and a ceiling even the strongest model has\. When the strongest has failed, do not go higher or retry: narrow the work, change the approach, or tell the user/);
  assert.match(RUNNER_PROMPT, /walk the real flows of use/);
  assert.match(RUNNER_PROMPT, /what you assumed because you could not find it out/);
  assert.ok(ORCHESTRATOR_PROMPT.indexOf('## Before work starts') < ORCHESTRATOR_PROMPT.indexOf('## Runners') && ORCHESTRATOR_PROMPT.indexOf('A runner\'s question written') < ORCHESTRATOR_PROMPT.indexOf('## Before work starts'));
});

test('a screen the user works with: the thing to decide first, the orchestrator names no layout, and the store is asked about presentation too', () => {
  assert.match(ORCHESTRATOR_PROMPT, /A report is itself a screen the user works with: what they must look at or decide .* comes first and alone, the grounds and the process are folded below it/);
  assert.match(ORCHESTRATOR_PROMPT, /Say what a result must hold, never how it is laid out \(no order of its parts\)/);
  assert.match(RUNNER_PROMPT, /is a screen they use: the thing to look at or decide first and alone/);
  assert.match(RUNNER_PROMPT, /look up how to present it, as you look up the subject/);
  assert.match(RUNNER_PROMPT, /again about how to present the result/);
  assert.match(knowledgeLine({ folder: abs, command: 'find' }), /again about how to present the result to the user/);
});

test('a runner that goes on gets the project notes again when they changed, and only then', async t => {
  const r = await orchRig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '시작' });
  const chat = r.projects.get('p-allowed').chats.get(made.runner);
  await r.call('runner_send', { runner: made.runner, message: '이어서' });
  assert.doesNotMatch(chat.sent.at(-1).text, /project notes changed/, 'no notes, nothing changed');
  await r.notes.set(r.allowed, '실행: pnpm dev\n');
  await r.call('runner_send', { runner: made.runner, message: '다시' });
  assert.match(chat.sent.at(-1).text, /The project notes changed since you last got them[\s\S]*pnpm dev/);
  await r.call('runner_send', { runner: made.runner, message: '또' });
  assert.doesNotMatch(chat.sent.at(-1).text, /project notes changed/, 'once handed, not repeated');
  await r.notes.set(r.allowed, '실행: pnpm dev\n테스트: node --test\n');
  await r.call('runner_send', { runner: made.runner, message: '또또' });
  assert.match(chat.sent.at(-1).text, /node --test/);
});

// A stand-in store whose search answers by the query: items, nothing, a failure, or no answer at all.
async function fakeStore(dir) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'search.mjs'), [
    "const q = process.argv.slice(2).join(' ');",
    "if (q.includes('느린')) setTimeout(() => {}, 60_000);",
    "else if (q.includes('실패')) { console.error('boom'); process.exit(3); }",
    "else if (q.includes('없는')) console.log('과제: ' + q + String.fromCharCode(10) + String.fromCharCode(10) + '== 없음: 이 아카이브에는 이 과제에 맞는 항목이 없다.' + String.fromCharCode(10) + '   가장 가까운 영역: 없음');",
    "else console.log('과제: ' + q + String.fromCharCode(10) + '== 영역 ui' + String.fromCharCode(10) + '-- 이 과제와 맞는 항목:' + String.fromCharCode(10) + '  screen-review-procedure  entries/ui/screen-review-procedure.md');",
  ].join('\n'));
  return { folder: dir, command: `"${process.execPath}" search.mjs "<task sentence>"` };
}

test('ADE searches the store itself: the answer as given, nothing as a fact, and a failure or a slow store falls back to the runner searching', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'knowledge-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const store = await fakeStore(path.join(dir, 'store'));
  assert.deepEqual(commandWords(store.command), [process.execPath, 'search.mjs', '<task sentence>']);
  assert.equal(lookupQuery('설정 재설계', '설정 화면을 다시 설계하라\n둘째 줄'), '설정 재설계: 설정 화면을 다시 설계하라');
  assert.equal(lookupQuery('설정 화면', '설정 화면을 다시 설계하라'), '설정 화면을 다시 설계하라', 'a title the line starts with is not said twice');
  assert.equal(lookupQuery(undefined, '\n  첫 줄만\n둘째'), '첫 줄만');
  // How the task is handed over and where it points are not its subject.
  assert.equal(lookupQuery('빌드 조사', '사용자가 pre 빌드를 넓히고 싶어 합니다. 사용자의 말은 위 머리말에 그대로 있습니다. 코드는 고치지 않습니다(제안으로).'), '빌드 조사: 사용자가 pre 빌드를 넓히고 싶어 합니다.');
  assert.equal(lookupQuery('사슬', '로비 페이지(https://claude.ai/artifact/Nir5kzXem2h7, 보고서 7c3b4f13-5dd0-4dc0-8481-0c4a1db42954)를 다시 만든다.'), '사슬: 로비 페이지(보고서)를 다시 만든다.');
  assert.equal(lookupQuery('병합', '커밋 3acb62f2를 master에 병합한다. 코드는 아직 바꾸지 말고 설계안으로 보고하라.'), '병합: 커밋 를 master에 병합한다. 코드는 아직 바꾸지 말고 설계안으로 보고하라.', 'a sentence with more than the limit stays');
  assert.equal(lookupQuery('제목만', '사용자의 말은 위 머리말에 있습니다.'), '제목만');

  // The task is one argument in the place of <task sentence>, shell characters and all.
  const found = await knowledgeLookup(store, '설정 화면 "다시" $(rm) & 설계');
  assert.equal(found.status, 'found');
  assert.match(found.text, /과제: 설정 화면 "다시" \$\(rm\) & 설계/);
  const line = lookupLine(store, found);
  assert.match(line, /ADE already searched it for this task/);
  assert.match(line, /do not run the same search again/);
  assert.match(line, /open the core \(summary section\) of each listed item that fits/);
  assert.match(line, /아카이브: <item ids> — <what each changed in your result>/);
  assert.match(line, /--- search answer ---\n과제: [\s\S]*screen-review-procedure[\s\S]*--- end of search answer ---/);

  const none = await knowledgeLookup(store, '없는 주제');
  assert.equal(none.status, 'none');
  assert.equal(none.text, '== 없음: 이 아카이브에는 이 과제에 맞는 항목이 없다.', 'only the fact, not the rest of the answer');
  assert.match(lookupLine(store, none), /has nothing that fits: == 없음[\s\S]*아카이브: 해당 지식 없음 — nothing listed/);

  const failed = await knowledgeLookup(store, '실패하는 주제');
  assert.equal(failed.status, 'failed');
  assert.match(failed.why, /exit code 3: boom/);
  assert.equal(lookupLine(store, failed), knowledgeLine(store), 'the runner searches itself');
  const slow = await knowledgeLookup(store, '느린 주제', { timeoutMs: 500 });
  assert.equal(slow.status, 'failed');
  assert.match(slow.why, /no answer in/);
  assert.ok(slow.ms < 5_000);
  const missing = await knowledgeLookup({ folder: store.folder, command: 'no-such-program-xyz q' }, '주제');
  assert.equal(missing.status, 'failed');
  assert.match(lookupView(missing).why, /the runner was told to search itself/);

  // Not run: no command, or a runner working in the store itself (its own work, filing included).
  assert.equal(await knowledgeLookup({ folder: store.folder, command: '' }, '주제'), null);
  assert.equal(await knowledgeLookup(store, '주제', { root: path.join(store.folder, 'worktree') }), null);
  assert.equal(insideStore(store, store.folder), true);
  assert.equal(insideStore(store, dir), false);
  assert.equal(lookupLine(store, null), knowledgeLine(store));
});

test('runner_start and new work in runner_send carry the search answer, and the orchestrator hears only that it ran', async t => {
  const r = await orchRig(t);
  const store = await fakeStore(path.join(r.root, 'store'));
  Object.assign(r.settings, { knowledge: store });
  const made = await r.call('runner_start', { project: r.allowed, task: '설정 화면을 다시 설계하라', title: '설정 재설계' });
  const chat = r.projects.get('p-allowed').chats.get(made.runner);
  assert.match(chat.sent[0].text, /ADE already searched it for this task with the user's command \(query: "설정 재설계: 설정 화면을 다시 설계하라"\)/);
  assert.match(chat.sent[0].text, /screen-review-procedure/);
  assert.doesNotMatch(chat.sent[0].text, /Search it with the user's command/, 'not told to search the same again');
  assert.equal(made.knowledge.status, 'found');
  assert.deepEqual(made.knowledge, { status: 'found' }, 'the answer went to the runner; the orchestrator\'s session does not carry it again');
  assert.match((await r.call('knowledge_find', { query: '설정 화면 재설계' })).answer, /screen-review-procedure/, 'it still reads an answer it asks for');

  const next = await r.call('runner_send', { runner: made.runner, message: '없는 주제를 정리하라', new_task: { title: '정리', steps: ['하나'] } });
  assert.match(chat.sent.at(-1).text, /has nothing that fits: == 없음/);
  assert.equal(next.knowledge.status, 'none');
  const more = await r.call('runner_send', { runner: made.runner, message: '한 줄 더', task_id: next.task });
  assert.equal(more.knowledge, undefined, 'a follow-up on the same task is not searched again');
  const round = await r.call('runner_send', { runner: made.runner, message: '없는 결과를 다시 만들어라', task_id: next.task, steps: ['다시'] });
  assert.equal(round.knowledge?.status, 'none', 'a new round on a task (task_id with new steps) is searched like new work');
  assert.match(chat.sent.at(-1).text, /query: "정리: 없는 결과를 다시 만들어라"/, 'with the task\'s title');
  assert.match(chat.sent.at(-1).text, /has nothing that fits/);

  const failing = await r.call('runner_start', { project: r.allowed, task: '실패하는 일' });
  assert.match(r.projects.get('p-allowed').chats.get(failing.runner).sent[0].text, /Search it with the user's command/, 'a failed search: the runner searches itself');
  assert.equal(failing.knowledge.status, 'failed');
});

test('the orchestrator asks the store before picking an agent (knowledge_find) and is told to weigh other companies', async t => {
  assert.match(ORCHESTRATOR_PROMPT, /claude, codex and grok are candidates for every task/);
  assert.match(ORCHESTRATOR_PROMPT, /knowledge_find/);
  assert.match(ORCHESTRATOR_PROMPT, /Before the runner_start of work that makes, edits or analyses art .*sprites.*always ask the knowledge store \(knowledge_find\)/);
  assert.match(ORCHESTRATOR_PROMPT, /ask the user once/);
  assert.match(ORCHESTRATOR_PROMPT, /low-confidence note is a hint/);
  const r = await orchRig(t);
  assert.equal((await r.call('knowledge_find', { query: '이미지 생성 모델' })).status, 'none', 'no store: a plain answer, not an error');
  const store = await fakeStore(path.join(r.root, 'store'));
  Object.assign(r.settings, { knowledge: store });
  const found = await r.call('knowledge_find', { query: '설정 화면을 다시 설계하라' });
  assert.equal(found.status, 'found');
  assert.match(found.answer, /screen-review-procedure/);
});

test('a store that says no lookup is needed is passed on as that, and the orchestrator asks only for the model note with a command that takes --models', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'knowledge-skip-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const nl = String.fromCharCode(10);
  await fs.writeFile(path.join(dir, 'brief.mjs'), [
    "const a = process.argv.slice(2), q = a.filter(x => !x.startsWith('--') && x !== 'brief').join(' ');",
    `if (a.includes('--models')) console.log('모델 선택 참고: 이미지 생성 과제 ' + q);`,
    `else if (q.includes('병합')) console.log('과제: ' + q + String.fromCharCode(10) + String.fromCharCode(10) + '== 조회 불필요(병합 실행): 합쳐 달라는 병합 실행이다.' + String.fromCharCode(10) + '   → 결과 보고에 아카이브: 조회 안 함(병합 실행) 한 줄을 적는다.');`,
    `else if (q.includes('이미')) console.log('== 같은 과제를 이미 조회했다');`,
    `else console.log('== 영역 ui' + String.fromCharCode(10) + '-- 항목');`,
  ].join(nl));
  const store = { folder: dir, command: `"${process.execPath}" brief.mjs brief` };
  const skip = await knowledgeLookup(store, 'PR 654를 병합해 줘');
  assert.equal(skip.status, 'skip');
  assert.match(skip.text, /== 조회 불필요\(병합 실행\)/);
  assert.doesNotMatch(skip.text, /^과제:/m);
  const line = lookupLine(store, skip);
  assert.match(line, /no lookup is needed/);
  assert.match(line, /아카이브: 조회 안 함\(<its reason>\)/);
  assert.doesNotMatch(line, /open the core|<item ids>|해당 지식 없음/, 'no ask for ids or "no knowledge"');
  assert.equal(lookupView(skip).status, 'skip');
  assert.equal((await knowledgeLookup(store, '이미 한 과제')).status, 'skip');
  assert.equal((await knowledgeLookup(store, '화면 설계')).status, 'found');
  // The model note only: `--models` goes in before the query when the command is a brief command.
  const models = await knowledgeLookup(store, '이미지 생성 러너', { models: true });
  assert.equal(models.status, 'found');
  assert.match(models.text, /^모델 선택 참고: 이미지 생성 과제 이미지 생성 러너/);
  // A command that is not a brief command is run as it is, and one that refuses the flag is run again without it.
  await fs.writeFile(path.join(dir, 'plain.mjs'), "if (process.argv.includes('--models')) { console.error('unrecognized'); process.exit(2); } console.log('plain ' + process.argv.slice(2).join(' '));");
  const other = await knowledgeLookup({ folder: dir, command: `"${process.execPath}" plain.mjs` }, '모델 고르기', { models: true });
  assert.equal(other.text, 'plain 모델 고르기');
  const refuses = await knowledgeLookup({ folder: dir, command: `"${process.execPath}" plain.mjs brief` }, '모델 고르기', { models: true });
  assert.equal(refuses.text, 'plain brief 모델 고르기', 'the flag is refused: asked again plain');
});
