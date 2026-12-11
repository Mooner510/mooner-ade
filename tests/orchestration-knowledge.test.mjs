// The user's knowledge store (docs/ORCHESTRATOR.md "지식 저장소"): a setting, never a path in the code. A runner's task carries it, an orchestrator reads it in
// overview, and the prompts tell both to prepare (look up, research, criteria) before they make anything, in proportion to the work.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { orchRig } from './orchestration-helpers.mjs';
import { ORCH_DEFAULTS, orchestrationSettings, validOrchestrationSettings } from '../apps/local-server/src/orchestration/settings.js';
import { knowledgeLine, knowledgeView } from '../apps/local-server/src/orchestration/knowledge.js';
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
