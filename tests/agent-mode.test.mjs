import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { launchersFor } from '../apps/web/src/launchers.ts';
import { chatModeTipDue, hintCandidates, TIPS_VERSION } from '../apps/web/src/tips.ts';
import { validateAppState } from '../apps/local-server/src/ui-state.js';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
const bundle = await build({ stdin: { contents: "export { defaultSettings, migrateSettings, restoreDefaultSettings, TOUR_VERSION } from './apps/web/src/Editor'; export { shellLabel } from './apps/web/src/shells';", resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', platform: 'browser', external: ['monaco-editor', 'monaco-editor/*'] });
const { defaultSettings, migrateSettings, restoreDefaultSettings, TOUR_VERSION, shellLabel } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const app = settings => ({ openProjects: [], activeProjectId: '', settings });

test('each mode has one launcher per provider and keeps the shell', () => {
  for (const mode of ['chat', 'cli']) {
    const items = launchersFor(mode);
    assert.deepEqual(items.map(item => item.label), ['터미널', 'Claude', 'Codex', 'Grok Build']);
    assert.equal(new Set(items.map(item => item.id)).size, 4);
    assert.ok(!items.some(item => item.id === 'cursor'), 'Cursor is no longer supported');
    assert.deepEqual(items.map(item => item.command), mode === 'chat'
      ? ['', 'ade:chat:claude', 'ade:chat:codex', 'ade:chat:grok'] : ['', 'claude', 'codex', 'grok']);
  }
});

test('a release that raises TIPS_VERSION brings every tip back once, and keeps the tips switch', () => {
  const seen = { onboarded: true, tourVersion: TOUR_VERSION, defaultMode: 'chat', chatTipPending: false, gitTipPending: false, hintsSeen: ['tochat', 'stats'], tips: false };
  const next = migrateSettings(seen);
  assert.deepEqual([next.hintsSeen, next.gitTipPending, next.chatTipPending, next.tips, next.tipsVersion], [[], true, true, false, TIPS_VERSION]);
  const again = migrateSettings({ ...next, hintsSeen: ['tochat'], gitTipPending: false, chatTipPending: false });
  assert.deepEqual([again.hintsSeen, again.gitTipPending, again.chatTipPending], [['tochat'], false, false], 'a second start does not reset again');
});

test('new users start in Chat and are invited until they open it; old users retain CLI on their first upgrade', () => {
  assert.equal(defaultSettings.defaultMode, 'chat');
  assert.equal(defaultSettings.chatTipPending, true, 'a new user who picks CLI has still never seen Chat');
  const old = migrateSettings({ theme: 'light' });
  assert.equal(old.defaultMode, 'cli');
  assert.equal(old.chatTipPending, true);
  assert.equal(old.theme, 'light');
  assert.equal(migrateSettings({ theme: 'nord' }).theme, 'nord');
  assert.equal(migrateSettings({ theme: 'nope' }).theme, 'dark');
  assert.equal(migrateSettings({ onboarded: false }).chatTipPending, false);
  assert.deepEqual(migrateSettings(old), old);
});

test('new chats default to auto mode; the old saved "cli" default moves once, a later explicit choice stays', () => {
  assert.equal(defaultSettings.chatDefaultPermission, 'auto');
  assert.equal(migrateSettings({ chatDefaultPermission: 'cli' }).chatDefaultPermission, 'auto', 'the old default, not a choice');
  assert.equal(migrateSettings({}).chatDefaultPermission, 'auto');
  assert.equal(migrateSettings({ chatDefaultPermission: 'plan' }).chatDefaultPermission, 'plan', 'an explicit pick is kept');
  const migrated = migrateSettings({ chatDefaultPermission: 'cli' });
  assert.equal(migrateSettings({ ...migrated, chatDefaultPermission: 'cli' }).chatDefaultPermission, 'default', 'following the CLI is gone as a choice: for Codex and Grok it meant asking every time');
});

test('a newer tutorial is due once more for everyone who finished an older one, then stays done', () => {
  assert.equal(migrateSettings({ onboarded: true, defaultMode: 'chat' }).onboarded, false, 'finished before tourVersion existed');
  assert.equal(migrateSettings({ onboarded: true, tourVersion: TOUR_VERSION - 1 }).onboarded, false);
  const finished = { ...migrateSettings({ onboarded: true }), onboarded: true, tourVersion: TOUR_VERSION };
  assert.deepEqual(migrateSettings(JSON.parse(JSON.stringify(finished))), finished, 'finishing it is kept');
  assert.equal(migrateSettings({ onboarded: true }).chatTipPending, true, 'still an old user for the Chat invitation');
});

test('the upgrade tip is limited to CLI providers, and dismissal survives saves and later migrations', () => {
  const old = migrateSettings({ onboarded: true });
  assert.equal(chatModeTipDue(old, 'terminal', 'cursor'), false, 'the retired Cursor CLI gets no tip');
  for (const agent of ['claude', 'codex']) {
    assert.equal(chatModeTipDue(old, 'terminal', agent), true);
    assert.equal(chatModeTipDue(old, undefined, agent), true, 'legacy terminal leaves have no kind');
    assert.equal(chatModeTipDue(old, 'chat', agent), false);
    assert.equal(chatModeTipDue(old, 'editor', agent), false);
  }
  assert.equal(chatModeTipDue(old, 'terminal', undefined), false);
  assert.equal(chatModeTipDue({ ...old, defaultMode: 'chat' }, 'terminal', 'claude'), true, 'a Chat default does not mean Chat was tried');
  assert.equal(chatModeTipDue({ ...old, tips: false }, 'terminal', 'claude'), false);
  const dismissed = validateAppState(app({ ...old, chatTipPending: false })).settings;
  assert.equal(chatModeTipDue(migrateSettings(JSON.parse(JSON.stringify(dismissed))), 'terminal', 'claude'), false);
  assert.equal(chatModeTipDue(defaultSettings, 'terminal', 'claude'), true);
});

test('button hints: one at a time, in order, never during the tour, and remembered once acknowledged', () => {
  const settings = { ...defaultSettings, onboarded: true };
  const candidates = [['tocli', true], ['stats', 'sid']];
  assert.deepEqual(hintCandidates(settings, candidates), candidates);
  assert.deepEqual(hintCandidates({ ...settings, hintsSeen: ['tocli'] }, candidates), [['stats', 'sid']]);
  assert.deepEqual(hintCandidates({ ...settings, hintsSeen: ['tocli', 'stats'] }, candidates), []);
  assert.deepEqual(hintCandidates({ ...settings, onboarded: false }, candidates), []);
  assert.deepEqual(hintCandidates({ ...settings, tips: false }, candidates), []);
  assert.deepEqual(validateAppState(app({ hintsSeen: ['tocli', 'stats', 'tochat'] })).settings.hintsSeen, ['tocli', 'stats', 'tochat']);
  const keys = ['keymodel', 'keyeffort', 'keymode', 'keystash']; // the composer's shortcut pointers (ChatPane)
  assert.deepEqual(validateAppState(app({ hintsSeen: keys })).settings.hintsSeen, keys);
  for (const hintsSeen of ['tocli', [1], ['<script>']]) assert.throws(() => validateAppState(app({ hintsSeen })), { code: 'INVALID_INPUT' });
});

test('restoring defaults preserves legacy tip history and the completed tour', () => {
  const state = { ...defaultSettings, fontSize: 24, onboarded: true, tourVersion: TOUR_VERSION, tipsVersion: TIPS_VERSION,
    hintsSeen: ['tocli'], chatTipPending: false, gitTipPending: true };
  const restored = migrateSettings(restoreDefaultSettings(state));
  assert.equal(restored.fontSize, defaultSettings.fontSize);
  assert.deepEqual([restored.onboarded, restored.tourVersion, restored.tipsVersion, restored.hintsSeen, restored.chatTipPending, restored.gitTipPending],
    [true, TOUR_VERSION, TIPS_VERSION, ['tocli'], false, true]);
});

test('mode and upgrade eligibility are validated at the persistence boundary', () => {
  for (const defaultMode of ['cli', 'chat']) assert.equal(validateAppState(app({ defaultMode, chatTipPending: true })).settings.defaultMode, defaultMode);
  for (const settings of [{ defaultMode: 'terminal' }, { defaultMode: null }, { chatTipPending: 'false' }]) assert.throws(() => validateAppState(app(settings)), { code: 'INVALID_INPUT' });
});


test('the launcher names the selected shell or the actual automatic fallback', () => {
  const list = { shells: [{ id: 'pwsh', label: 'PowerShell 7' }, { id: 'cmd', label: '명령 프롬프트 (cmd)' }], default: 'pwsh' };
  assert.equal(shellLabel(list, ''), 'PowerShell 7');
  assert.equal(shellLabel(list, 'cmd'), '명령 프롬프트 (cmd)');
  assert.equal(shellLabel(list, 'removed-shell'), 'PowerShell 7');
  assert.equal(shellLabel(null, ''), '');
  assert.equal(launchersFor('cli', shellLabel(list, 'cmd'))[0].detail, '명령 프롬프트 (cmd)');
});

test('the Git check interval is a safety net now: an old few-second value moves to the 30 s default, a chosen longer one stays', () => {
  assert.equal(defaultSettings.diffRefresh, 30);
  assert.equal(migrateSettings({ diffRefresh: 3 }).diffRefresh, 30);
  assert.equal(migrateSettings({ diffRefresh: 9 }).diffRefresh, 30);
  assert.equal(migrateSettings({ diffRefresh: 45 }).diffRefresh, 45);
  assert.equal(migrateSettings({}).diffRefresh, 30);
});

test('the cache warning before sending is off by default, and an old saved default moves to off once; turning it on again sticks', () => {
  assert.equal(defaultSettings.cacheSendWarn, false);
  const upgraded = migrateSettings({ theme: 'dark', cacheSendWarn: true });
  assert.deepEqual([upgraded.cacheSendWarn, upgraded.quietDefaultsSet], [false, true]);
  assert.equal(migrateSettings({ ...upgraded, cacheSendWarn: true }).cacheSendWarn, true, 'the user turned it on in Settings');
});

test('the warning for an expired cache is on by default, comes back once for settings the quiet move switched off, and then follows the user', () => {
  assert.equal(defaultSettings.cacheColdWarn, true);
  const upgraded = migrateSettings({ theme: 'dark', quietDefaultsSet: true, cacheSendWarn: false });
  assert.deepEqual([upgraded.cacheColdWarn, upgraded.coldWarnSet, upgraded.cacheSendWarn], [true, true, false]);
  assert.equal(migrateSettings({ ...upgraded, cacheColdWarn: false }).cacheColdWarn, false, 'switched off in Settings');
});
