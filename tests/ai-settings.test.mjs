import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAppState } from '../apps/local-server/src/ui-state.js';

const state = settings => ({ openProjects: [], activeProjectId: '', settings });
const ok = settings => validateAppState(state(settings)).settings;

test('AI tool settings accept valid values', () => {
  const settings = { agentsOff: ['codex'], agentsMuted: ['grok'], claudeArgs: '--model opus', codexArgs: '', grokArgs: '--model grok-build', notifyLooking: true, cacheTimer: false, cacheWarn: 5, cacheColdWarn: false, cacheSendWarn: false, cacheSendWarnMinutes: 60, followUpQueue: false, usageRefresh: 600 };
  assert.deepEqual(ok(settings), settings);
});

test('usage display settings accept a provider list and reject unknown meters', () => {
  const shown = { claude: ['weekly', 'fable', 'credit'], codex: [], grok: ['weekly', 'period'] };
  assert.deepEqual(ok({ usageStyle: 'text', usageShown: shown }).usageShown, shown);
  assert.equal(ok({ usageStyle: 'bar' }).usageStyle, 'bar');
  for (const bad of [{ usageStyle: 'pill' }, { usageShown: [] }, { usageShown: { claude: ['monthly'] } }, { usageShown: { claude: ['weekly', 'weekly'] } }, { usageShown: { other: ['session'] } }])
    assert.throws(() => ok(bad), /잘못된 앱 상태/, JSON.stringify(bad));
});

test('AI tool settings reject out-of-range or unsafe values', () => {
  for (const bad of [{ cacheWarn: 4 }, { cacheWarn: 51 }, { cacheWarn: 10.5 }, { cacheSendWarnMinutes: 0 }, { cacheSendWarnMinutes: 61 }, { cacheSendWarnMinutes: 1.5 }, { cacheSendWarnMinutes: '10' }, { cacheColdWarn: 'yes' }, { cacheSendWarn: 'yes' }, { usageRefresh: 59 }, { usageRefresh: 601 }, { agentsOff: ['shell'] }, { agentsMuted: 'claude' },
    { claudeArgs: '--model opus\nrm -rf ~' }, { codexArgs: 'x'.repeat(513) }, { grokArgs: 5 }, { cacheTimer: 'yes' }, { followUpQueue: 1 }, { notifyLooking: null }])
    assert.throws(() => ok(bad), /잘못된 앱 상태/, JSON.stringify(bad).slice(0, 40));
});

test('what a saved file still holds for the retired Cursor is dropped, not refused', () => {
  const settings = ok({ agentsOff: ['codex', 'cursor'], agentsMuted: ['cursor'], cursorArgs: '--model auto', usageShown: { claude: ['weekly'], cursor: ['total'] }, claudeArgs: '--model opus' });
  assert.deepEqual([settings.agentsOff, settings.agentsMuted, settings.claudeArgs], [['codex'], [], '--model opus']);
  assert.deepEqual(settings.usageShown, { claude: ['weekly'] });
  assert.equal('cursorArgs' in settings, false);
});
