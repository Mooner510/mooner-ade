import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyView, hideableModes, planApprovals, planVerdict, reduce, shownModes } from '../apps/web/src/chat-model.ts';
import { HINTS } from '../apps/web/src/chat-hints.ts';
import { validateAppState } from '../apps/local-server/src/ui-state.js';

const bundle = await createRequire(createRequire(import.meta.url).resolve('vite', { paths: ['apps/web'] }))('esbuild').build({ stdin: { contents: "export { defaultSettings, migrateSettings } from './apps/web/src/Editor';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, external: ['monaco-editor'], platform: 'neutral', format: 'esm', write: false, jsx: 'automatic' });
const { defaultSettings, migrateSettings } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('설정 › 권한 모드: only 기본 and 편집 허용 can be hidden, and never for Cursor', () => {
  assert.deepEqual(hideableModes('claude'), ['default', 'acceptEdits']);
  assert.deepEqual(hideableModes('codex'), ['default', 'acceptEdits']);
  assert.deepEqual(hideableModes('cursor'), []);
  const claude = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
  assert.deepEqual(shownModes(claude, 'claude', ['default', 'acceptEdits'], 'auto'), ['plan', 'auto', 'bypassPermissions']);
  assert.deepEqual(shownModes(claude, 'claude', ['acceptEdits'], 'default'), ['default', 'plan', 'auto', 'bypassPermissions']);
  assert.deepEqual(shownModes(claude, 'claude', ['default'], 'default'), claude, 'the mode the chat is in stays listed');
  assert.deepEqual(shownModes(claude, 'claude', ['plan', 'auto', 'bypassPermissions', 'bogus'], 'default'), claude, 'what cannot be hidden is never hidden');
  assert.deepEqual(shownModes(['default', 'plan', 'ask'], 'cursor', ['default', 'plan'], 'plan'), ['default', 'ask', 'plan']);
  assert.deepEqual(shownModes(claude, 'claude', undefined, 'plan'), claude);
});

test('모드 간소화: Claude and Codex list Auto, Plan, Bypass; Cursor and Grok list Agent, Ask, Plan; off restores every mode', () => {
  const claude = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
  for (const agent of ['claude', 'codex']) {
    assert.deepEqual(shownModes(claude, agent, undefined, 'auto', true), ['auto', 'plan', 'bypassPermissions']);
    assert.deepEqual(shownModes(claude, agent, ['default'], 'plan', true), ['auto', 'plan', 'bypassPermissions'], 'chatModesOff does not matter while simplified');
    assert.deepEqual(shownModes(claude, agent, undefined, 'default', true), ['default', 'auto', 'plan', 'bypassPermissions'], 'the mode the chat is in stays listed');
    assert.deepEqual(shownModes(claude, agent, undefined, 'auto', false), claude);
    assert.deepEqual(shownModes(claude, agent, ['default', 'acceptEdits'], 'auto', false), ['plan', 'auto', 'bypassPermissions']);
  }
  for (const agent of ['cursor', 'grok']) for (const simple of [true, false]) {
    assert.deepEqual(shownModes(['default', 'plan', 'ask'], agent, undefined, 'plan', simple), ['default', 'ask', 'plan']);
    assert.deepEqual(shownModes(['plan', 'ask', 'default'], agent, undefined, 'ask', simple), ['default', 'ask', 'plan']);
  }
  assert.deepEqual(shownModes(['plan', 'debug', 'default'], 'cursor', undefined, 'default'), ['default', 'plan', 'debug'], 'a mode ACP adds later is kept, after the three');
});

test('모드 간소화 leaves one plan approval (auto) and the full picker keeps both', () => {
  const claude = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
  assert.deepEqual(planApprovals(shownModes(claude, 'claude', undefined, 'plan', true)), { auto: true, edits: false });
  assert.deepEqual(planApprovals(shownModes(claude, 'claude', undefined, 'plan', false)), { auto: true, edits: true });
  assert.deepEqual(planApprovals(shownModes(claude, 'claude', ['acceptEdits'], 'plan', false)), { auto: true, edits: false });
  assert.deepEqual(planApprovals(['default', 'plan']), { auto: false, edits: true }, 'without auto mode the edit choice stays, as the primary one');
});

test('claudeSimpleModes and codexSimpleModes default to on and must be booleans', () => {
  assert.equal(defaultSettings.claudeSimpleModes, true);
  assert.equal(defaultSettings.codexSimpleModes, true);
  assert.equal(migrateSettings({}).claudeSimpleModes, true);
  assert.equal(migrateSettings({ codexSimpleModes: false }).codexSimpleModes, false);
  const app = settings => ({ openProjects: [], activeProjectId: '', settings });
  validateAppState(app({ claudeSimpleModes: false, codexSimpleModes: true }));
  for (const bad of [{ claudeSimpleModes: 'yes' }, { codexSimpleModes: 1 }]) assert.throws(() => validateAppState(app(bad)), { code: 'INVALID_INPUT' }, JSON.stringify(bad));
});

test('chatModesOff is a setting that defaults to nothing hidden and refuses what cannot be hidden', () => {
  assert.deepEqual(defaultSettings.chatModesOff, {});
  assert.deepEqual(migrateSettings({}).chatModesOff, {});
  assert.deepEqual(migrateSettings({ chatModesOff: { codex: ['default'] } }).chatModesOff, { codex: ['default'] });
  const app = settings => ({ openProjects: [], activeProjectId: '', settings });
  validateAppState(app({ chatModesOff: { claude: ['default', 'acceptEdits'], codex: ['acceptEdits'], cursor: [] } }));
  for (const bad of [{ chatModesOff: { claude: ['plan'] } }, { chatModesOff: { claude: ['auto'] } }, { chatModesOff: { claude: ['bypassPermissions'] } }, { chatModesOff: { cursor: ['default'] } }, { chatModesOff: { claude: ['default', 'default'] } }, { chatModesOff: { gemini: [] } }, { chatModesOff: [] }, { chatModesOff: { claude: 'default' } }])
    assert.throws(() => validateAppState(app(bad)), { code: 'INVALID_INPUT' }, JSON.stringify(bad));
});

test('the three new pointers exist and their ids are saved as hintsSeen entries', () => {
  for (const id of ['planauto', 'planhandoff', 'modeedit']) {
    assert.ok(HINTS[id]?.title && HINTS[id]?.text, id);
    validateAppState({ openProjects: [], activeProjectId: '', settings: { hintsSeen: [id] } });
  }
  assert.doesNotMatch(Object.values({ a: HINTS.planauto, b: HINTS.planhandoff, c: HINTS.modeedit }).map(item => item.title + item.text).join(' '), /·/);
});

test('a plan decided without a card is kept in the thread with its time, and a hand-off reads as approved', () => {
  let view = reduce(emptyView(), { kind: 'plan_flow', phase: 'auto', plan: '# 계획\n\n1. 구현', mode: 'auto', tool: 'ExitPlanMode', seq: 1, at: 1_800_000_000_000 });
  assert.deepEqual(view.items.map(item => [item.kind, item.phase, item.mode, item.at]), [['plan_flow', 'auto', 'auto', 1_800_000_000_000]]);
  view = reduce(view, { kind: 'plan_flow', phase: 'handoff', plan: '# 계획', target: { agent: 'codex', model: 'gpt-5.5' }, chatId: 'c1', seq: 2, at: 1_800_000_100_000 });
  assert.deepEqual(view.items[1].target, { agent: 'codex', model: 'gpt-5.5' });
  assert.equal(view.items[1].chatId, 'c1');
  assert.equal(reduce(emptyView(), { kind: 'plan_flow', phase: 'auto', plan: '  ', seq: 3 }).items.length, 0, 'nothing to show without a plan');
  assert.equal(reduce(emptyView(), { kind: 'plan_flow', phase: 'weird', plan: '# x', seq: 4 }).items.length, 0);
  assert.deepEqual(planVerdict('The user approved this plan and handed it off to another model, which carries it out in a new chat. Do not carry it out here and do not revise the plan.', true), { approved: true, handedOff: true });
  assert.deepEqual(planVerdict("The user doesn't want to proceed", true), { approved: false });
  assert.deepEqual(planVerdict('User has approved your plan', false), { approved: true });
});

test('the plan record, the switches and the model picker render', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-plan-flow-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'flow.cjs');
  await build({ stdin: { contents: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import { PlanFlowCard, PlanFlowControls, PlanHandoffModal, handoffLabel, planFlowTime } from './PlanFlow';
    import { effortChoices, fitEffort, modelChoices, modelSelectOptions } from './ModelSelect';
    const at = new Date(2026, 11, 6, 14, 5).getTime();
    export const auto = renderToStaticMarkup(<PlanFlowCard item={{ kind: 'plan_flow', key: 'a', phase: 'auto', plan: '# 로그인 고치기\\n\\n1. 구현', mode: 'auto', at }} />);
    export const handed = renderToStaticMarkup(<PlanFlowCard item={{ kind: 'plan_flow', key: 'b', phase: 'handoff', plan: '# 계획', target: { agent: 'codex', model: 'gpt-5.5' }, at }} />);
    export const off = renderToStaticMarkup(<PlanFlowControls auto={false} target={null} onAuto={() => {}} onTarget={() => {}} />);
    export const on = renderToStaticMarkup(<PlanFlowControls auto target={{ agent: 'cursor', model: 'composer-2' }} onAuto={() => {}} onTarget={() => {}} />);
    export const modal = renderToStaticMarkup(<PlanHandoffModal current={{ agent: 'claude', model: 'sonnet' }} source="claude" call={async () => ({})} onSave={() => {}} onClose={() => {}} />);
    export const fresh = renderToStaticMarkup(<PlanHandoffModal current={null} source="claude" call={async () => ({})} onSave={() => {}} onClose={() => {}} />);
    export const label = handoffLabel({ agent: 'codex', model: 'gpt-5.5' });
    export const cursorModal = renderToStaticMarkup(<PlanHandoffModal current={{ agent: 'cursor', model: 'composer-2' }} source="claude" call={async () => ({})} onSave={() => {}} onClose={() => {}} />);
    export const withEffort = handoffLabel({ agent: 'codex', model: 'gpt-5.5', effort: 'high' });
    export const claudeFallback = modelChoices('claude', null).map(item => item.value);
    const codex = { models: {}, catalog: [{ id: 'gpt-5.5-sol', name: 'GPT-5.5 Sol', family: 'sol', window: 0, main: true, efforts: ['high', 'low', 'xhigh'] }, { id: 'gpt-5.5-luna', name: 'GPT-5.5 Luna', family: 'luna', window: 0, main: false }] };
    export const codexList = modelChoices('codex', codex);
    export const codexOptions = modelSelectOptions('codex', codex, 'gpt-old', '기본 모델').map(item => item.value);
    export const codexEfforts = effortChoices('codex', codex, 'gpt-5.5-sol'), plainEfforts = effortChoices('claude', null, 'sonnet'), narrowed = effortChoices('codex', codex, 'gpt-5.5-sol', ['low', 'medium', 'high']), cursorEfforts = effortChoices('cursor', null, 'composer-2');
    export const kept = fitEffort('codex', codex, 'gpt-5.5-sol', 'xhigh', undefined), moved = fitEffort('codex', codex, 'gpt-5.5-sol', 'max', undefined), cleared = fitEffort('codex', codex, 'gpt-5.5-sol', 'max', undefined, ''), cursorFit = fitEffort('cursor', null, 'composer-2', 'high');
    export const today = planFlowTime(at, new Date(2026, 11, 6, 20, 0)), another = planFlowTime(at, new Date(2026, 11, 8, 9, 0));
  `, loader: 'tsx', resolveDir: fileURLToPath(new URL('../apps/web/src', import.meta.url)) }, bundle: true, external: ['monaco-editor'], platform: 'node', format: 'cjs', jsx: 'automatic', outfile,
    // FileIcon reads its icons with Vite's import.meta.glob and toast.ts listens on the document when it loads; neither is needed to draw these.
    plugins: [{ name: 'stub-browser-modules', setup: build => {
      const stubs = { FileIcon: 'export const FileIcon = () => null; export const FolderIcon = () => null;', toast: 'export const copyText = () => {}; export const toastAttached = () => {}; export const toastCopied = () => {}; export const toast = () => {}; export const toastFailed = () => {};' };
      build.onResolve({ filter: /\/(FileIcon|toast)$/ }, args => ({ path: args.path.split('/').pop(), namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' })); } }] });
  const out = require(outfile);
  assert.match(out.auto, /계획을 자동 승인했습니다/);
  assert.match(out.auto, /자동 모드로 시작했습니다/);
  assert.match(out.auto, /계획서 보기/);
  assert.match(out.auto, /<time[^>]*>/);
  assert.match(out.handed, /계획서를 Codex .*로 전달했습니다/);
  assert.match(out.handed, /새 채팅에서 이어서 진행합니다/);
  assert.match(out.off, /aria-pressed="false"[^>]*>자동 계획</);
  assert.match(out.off, />계획서 전달</);
  assert.match(out.on, /aria-pressed="true"[^>]*>자동 계획</);
  assert.match(out.on, /aria-pressed="true"[^>]*>전달: Cursor /);
  assert.match(out.modal, /전달 끄기/);
  assert.doesNotMatch(out.fresh, /전달 끄기/);
  assert.match(out.fresh, /disabled=""[^>]*>저장</);
  assert.match(out.modal, /aria-pressed="true"[^>]*>(?:<[^>]*>)*Claude/);
  assert.match(out.label, /^Codex /);
  assert.match(out.modal, /전달할 Effort/);
  assert.doesNotMatch(out.cursorModal, /전달할 Effort/);
  assert.match(out.withEffort, /^Codex .* \(높음\)$/);
  assert.deepEqual([...out.claudeFallback].sort(), ['claude-fable-5-2', 'haiku', 'opus', 'sonnet']);
  // every model the Provider lists, not only the main ones, in the chat's colors
  assert.deepEqual(out.codexList.map(item => item.value).sort(), ['gpt-5.5-luna', 'gpt-5.5-sol']);
  assert.ok(out.codexList.every(item => item.color));
  assert.deepEqual(out.codexOptions.slice(0, 2), ['', 'gpt-old']);
  assert.deepEqual(out.codexEfforts, ['low', 'high', 'xhigh']);
  assert.deepEqual(out.plainEfforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(out.narrowed, ['low', 'high']);
  assert.deepEqual(out.cursorEfforts, []);
  assert.equal(out.kept, 'xhigh');
  assert.equal(out.moved, 'low');
  assert.equal(out.cleared, '');
  assert.equal(out.cursorFit, '');
  assert.doesNotMatch(out.today, /월/);
  assert.match(out.another, /12월 6일/);
});
