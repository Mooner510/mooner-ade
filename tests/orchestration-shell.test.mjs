// The orchestration mode's shell (docs/ORCHESTRATOR.md): the one line an answer shows, the window's defaults against the server's, and the
// dev folder proposal. The screen itself is driven by scripts/verify/t-orchestration-shell.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { firstSentence } from '../apps/web/src/orchestration/digest.ts';
import { LEGACY_MODEL, LEGACY_RUNNER_MODEL, ORCH_DEFAULTS, orchestrationSettings, validOrchestrationSettings } from '../apps/local-server/src/orchestration/settings.js';
import { devFolderCandidates } from '../apps/local-server/src/orchestration/discover.js';

const read = file => fs.readFile(new URL(file, import.meta.url), 'utf8');

test('an answer is shown as its first sentence, as plain text', () => {
  assert.equal(firstSentence('로그인 버튼을 고쳤습니다. 자세한 내용은 아래와 같습니다.\n\n## 한 일'), '로그인 버튼을 고쳤습니다.');
  assert.equal(firstSentence('## **결과**: `v1.2.0`을 올렸어요! 다음은 배포입니다.'), '결과: v1.2.0을 올렸어요!');
  assert.equal(firstSentence('\n\n- [문서](https://example.com/a.b)를 고쳤습니다\n- 둘째'), '문서를 고쳤습니다');
  assert.equal(firstSentence('```ts\nconst a = 1.5;\n```\n| a | b |\n| --- | --- |\n---\n끝났습니다.'), '끝났습니다.', 'code, tables and rules are never the line');
  assert.equal(firstSentence('[[file:src/login.tsx:12]] 와 [[c:#ff0000]] 를 바꿨습니다. 끝.'), 'login.tsx 와 #ff0000 를 바꿨습니다.');
  assert.equal(firstSentence('Done？ 네。다음'), 'Done？');
  assert.equal(firstSentence(''), '');
  assert.equal(firstSentence('```\nonly code\n```'), '');
  const long = firstSentence('가'.repeat(400));
  assert.equal(long.length, 160); assert.ok(long.endsWith('…'));
});

test('the window starts from the server\'s defaults, and what it would save is accepted', async () => {
  const defaults = JSON.parse(await read('../apps/web/src/orchestration/defaults.json'));
  assert.deepEqual(defaults, ORCH_DEFAULTS);
  assert.deepEqual(orchestrationSettings(undefined), defaults);
  assert.equal(validOrchestrationSettings(defaults), true);
  assert.equal(validOrchestrationSettings({ ...defaults, devFolders: ['/Users/me/projects'], devFoldersSet: true }), true);
  // Nothing may be spent before the user turns it on (decision 19).
  assert.deepEqual(defaults.credit, {});
  assert.deepEqual(defaults.runners, { maxActive: 4, keepDays: 7 });
  assert.equal(defaults.compact.window, 388000);
});

test('a new orchestrator starts on sonnet with medium effort; an old saved default moves on, a picked model stays', async () => {
  assert.deepEqual(ORCH_DEFAULTS.model, { agent: 'claude', model: 'sonnet', effort: 'medium' });
  assert.deepEqual(ORCH_DEFAULTS.runnerModel.claude, { model: 'sonnet', effort: 'medium' });
  // What the window saved before: the whole value, with the old default in it.
  const saved = { ...ORCH_DEFAULTS, model: { ...LEGACY_MODEL } }; delete saved.modelPicked; delete saved.runnerModel;
  assert.deepEqual(orchestrationSettings(saved).model, ORCH_DEFAULTS.model, 'the server');
  const migrated = orchestrationSettings(saved);
  assert.equal(validOrchestrationSettings(migrated), true, 'what the window saves next is accepted');
  // The window does the same (it imports defaults.json, which node reads only with an import attribute, so its source is checked).
  const web = await read('../apps/web/src/orchestration/settings.ts');
  assert.match(web, /model\.agent === 'claude' && model\.model === 'opus' && model\.effort === 'high'/);
  assert.match(web, /!picked && legacy \? \{ \.\.\.base\.model \} : model/);
  assert.match(await read('../apps/web/src/orchestration/OrchSettings.tsx'), /modelPicked: true/, 'a model picked in the settings is marked as picked');
  const picked = { ...migrated, model: { ...LEGACY_MODEL }, modelPicked: true };
  assert.deepEqual(orchestrationSettings(picked).model, LEGACY_MODEL, 'opus picked in the settings stays');
  assert.equal(validOrchestrationSettings(picked), true);
  assert.deepEqual(orchestrationSettings({ model: { agent: 'claude', model: 'opus', effort: 'max' } }).model.effort, 'max', 'anything but the exact old default is a choice');
  assert.deepEqual(orchestrationSettings({ runnerModel: { claude: { model: 'haiku', effort: 'bad' } } }).runnerModel, { claude: { model: 'haiku', effort: 'medium' }, codex: ORCH_DEFAULTS.runnerModel.codex });
});

test('a runner starts on sonnet with medium effort; the old saved default (sonnet, high) moves on, a picked one stays', async () => {
  // What the window saved with beta9: the whole value, the runner default in it, no `runnerModelPicked`.
  const saved = { ...ORCH_DEFAULTS, runnerModel: { claude: { ...LEGACY_RUNNER_MODEL }, codex: { model: '', effort: 'medium' } } }; delete saved.runnerModelPicked;
  const migrated = orchestrationSettings(saved);
  assert.deepEqual(migrated.runnerModel.claude, ORCH_DEFAULTS.runnerModel.claude, 'the server');
  assert.equal(migrated.runnerModelPicked, false);
  assert.equal(validOrchestrationSettings(migrated), true, 'what the window saves next is accepted');
  assert.equal(validOrchestrationSettings(saved), false, 'the old default is not saved back as it was');
  const picked = { ...migrated, runnerModel: { ...migrated.runnerModel, claude: { ...LEGACY_RUNNER_MODEL } }, runnerModelPicked: true };
  assert.deepEqual(orchestrationSettings(picked).runnerModel.claude, LEGACY_RUNNER_MODEL, 'high picked in the settings stays');
  assert.equal(validOrchestrationSettings(picked), true);
  assert.deepEqual(orchestrationSettings({ runnerModel: { claude: { model: 'opus', effort: 'high' } } }).runnerModel.claude, { model: 'opus', effort: 'high' }, 'anything but the exact old default is a choice');
  // The window does the same, and marks a runner model or effort picked in the settings.
  const web = await read('../apps/web/src/orchestration/settings.ts');
  assert.match(web, /claude\.model === 'sonnet' && claude\.effort === 'high'/);
  assert.match(web, /!picked && legacy \? \{ \.\.\.base\.runnerModel\.claude \} : claude/);
  assert.equal((await read('../apps/web/src/orchestration/OrchSettings.tsx')).match(/runnerModelPicked: true/g)?.length, 2, 'both the model and the effort row mark it');
});

test('the dev folder proposal: where the known projects lie and the usual folders that hold repositories', async t => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-dev-')));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const make = async (...parts) => { const folder = path.join(home, ...parts); await fs.mkdir(folder, { recursive: true }); return folder; };
  const work = await make('work'), a = await make('work', 'a'), b = await make('work', 'b');
  await make('Documents', 'projects', 'one', '.git'); await make('Documents', 'projects', 'two', '.git'); await make('Documents', 'projects', 'notes');
  const nested = await make('work', 'clients', 'c');        // its parent lies inside `work`: the outer folder covers it
  await make('code', 'empty');                               // a usual name without a repository is not proposed
  const lone = await make('lone');                           // a project directly under the home folder: the home folder is never proposed
  const found = await devFolderCandidates({ home, recent: [a, b, nested, lone, path.join(home, 'gone'), 'relative/path', 42] });
  assert.deepEqual(found, [{ path: work, projects: 3 }, { path: path.join(home, 'Documents', 'projects'), projects: 2 }]);
  assert.deepEqual(await devFolderCandidates({ home, recent: [a, b], exclude: [work] }), [{ path: path.join(home, 'Documents', 'projects'), projects: 2 }], 'ADE\'s own folders can be left out');
  assert.deepEqual((await devFolderCandidates({ home, recent: [a], max: 1 })).length, 1);
  assert.deepEqual(await devFolderCandidates({ home: path.join(home, 'none') }), []);
});

test('the shell: one switch, the projects stay mounted, and a remote window has them only when its PC lets it ask', async () => {
  const main = await read('../apps/web/src/main.tsx'), view = await read('../apps/web/src/orchestration/OrchestrationView.tsx'), css = await read('../apps/web/src/orchestration/orchestration.css');
  assert.match(main, /const mode = orchHere \? settings\.appMode : 'ade'/, 'a remote window whose PC\'s plugin does not allow orch/state stays on the ADE screen');
  assert.match(main, /useOrchestration\(booted && orchHere\)/);
  assert.match(main, /active=\{!orchestrating && entry\.root === current\}/, 'a project is hidden, not unmounted: terminals and chats keep running');
  assert.match(main, /<div className="folders" hidden=\{orchestrating\}/);
  assert.match(css, /\.folders\[hidden\] \{ display: none; \}/, 'the tree\'s own display rule would beat the attribute');
  assert.match(view, /embed="orchestrator"/, 'the conversation is the real chat pane, not a copy of it');
  // The turn snapshot of a chat follows its folder up to the repository around it; an orchestrator's folder is ADE's own.
  assert.match(await read('../apps/local-server/src/chat.js'), /if \(!turnSnaps \|\| closed \|\| meta\.role === 'orchestrator' \|\| turnOpen === snapTurn\) return;/);
});
