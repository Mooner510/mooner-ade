import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAppState, validateLayout, validateUi, withoutRetiredAgent } from '../apps/local-server/src/ui-state.js';

const app = settings => ({ openProjects: [], activeProjectId: '', settings });
const ui = pane => ({ gitRepositoryId: '', focus: '', activeTab: 't', rightVisible: false, paneTabs: [{ id: 't', pane }] });

test('a chat leaf survives validation', () => {
  for (const agent of ['claude', 'codex', 'grok', 'cursor']) assert.equal(validateUi(ui({ id: 'c1', kind: 'chat', agent })).paneTabs[0].pane.agent, agent, 'a saved Cursor chat leaf stays in the layout (it opens read-only)');
  assert.throws(() => validateUi(ui({ id: 'c1', kind: 'nope' })));
});

test('chat status settings accept a well-formed layout and reject a bad one', () => {
  validateAppState(app({ chatStatusItems: ['model'], chatStatusSeparator: '·' }));
  assert.throws(() => validateAppState(app({ chatStatusItems: ['Bad Id'] })));
  assert.throws(() => validateAppState(app({ chatStatusSeparator: '123456789' })));
});

test('chat, zoom and bell settings accept valid values and reject the rest', () => {
  const good = { chatSendKey: 'mod-enter', chatToolsOpen: true, chatToolDisplay: 'detail', chatThinkingOpen: 'always', chatAutoScroll: false, chatSmoothStream: false, chatFontSize: 15, chatWidth: 'wide', chatComposerMax: 400,
    chatDefaultPermission: 'bypassPermissions', chatDefaultEffort: 'high', chatModelPins: { grok: ['grok-4.7'] }, uiZoom: 110, diffFont: 'Fira Code', sidebarCompact: true, terminalBell: 'visual', diffComputeMs: 5000, confirmCloseChat: false, confirmCloseProject: false };
  assert.deepEqual(validateAppState(app(good)).settings, good);
  for (const bad of [{ chatSendKey: 'space' }, { chatThinkingOpen: 'yes' }, { chatWidth: 'huge' }, { chatDefaultPermission: 'unsupported' }, { chatDefaultEffort: 'ultra' }, { terminalBell: 'loud' },
    { chatFontSize: 10 }, { chatFontSize: 21 }, { chatComposerMax: 119 }, { chatComposerMax: 601 }, { uiZoom: 79 }, { uiZoom: 151 }, { uiZoom: 100.5 }, { diffComputeMs: 999 }, { diffComputeMs: 20001 },
    { diffFont: 3 }, { diffFont: 'x'.repeat(201) }, { chatToolsOpen: 'yes' }, { chatToolDisplay: 'compact' }, { sidebarCompact: 1 }, { confirmCloseChat: 'no' }, { chatModelPins: { bad: [] } }, { chatModelPins: { grok: ['x'.repeat(129)] } }])
    assert.throws(() => validateAppState(app(bad)), { code: 'INVALID_INPUT' }, JSON.stringify(bad));
});

test('the interactive UI setting must be a boolean', () => {
  validateAppState(app({ interactiveUi: false }));
  assert.throws(() => validateAppState(app({ interactiveUi: 'yes' })));
});

test('chat-only darkening is a boolean', () => {
  validateAppState(app({ chatDarker: true }));
  assert.throws(() => validateAppState(app({ chatDarker: 'yes' })));
});

test('what a saved app state still holds for the retired Cursor is dropped, not refused', () => {
  const kept = { agentsOff: ['codex'], agentsMuted: ['grok'], chatModelPins: { claude: ['opus'] }, mcpTrust: { claude: [{ server: 'a' }] }, claudeArgs: '--model opus' };
  const old = { ...kept, agentsOff: ['codex', 'cursor'], agentsMuted: ['grok', 'cursor'], cursorArgs: '--model auto',
    chatModelPins: { claude: ['opus'], cursor: ['gpt-5.4-sol'] }, mcpTrust: { claude: [{ server: 'a' }], cursor: [{ server: 'c' }] }, usageShown: { cursor: ['total'] }, chatModesOff: { cursor: ['default'] } };
  const { settings } = validateAppState(app(old));
  assert.deepEqual(settings, { ...kept, usageShown: {}, chatModesOff: {} });
  assert.ok(!('cursorArgs' in settings));
  assert.deepEqual(withoutRetiredAgent(old).agentsOff, ['codex']);
});

test('a plugin panel is a pane of the layout: it names its plugin and panel, and no other kind may', () => {
  const save = pane => validateLayout([{ id: 't', pane }])[0].pane, panel = { id: 'a', kind: 'panel', plugin: 'desk', panel: 'chats' };
  assert.deepEqual(save(panel), panel);
  assert.deepEqual(save({ direction: 'row', sizes: [1, 2], children: [panel, { id: 'b', kind: 'console', plugin: 'shell' }] }).children[0], panel);
  for (const bad of [{ ...panel, panel: undefined }, { ...panel, plugin: undefined }, { ...panel, panel: '../x' }, { id: 'b', kind: 'console', plugin: 'shell', panel: 'x' }, { id: 'c', panel: 'x' }]) assert.throws(() => save(bad), undefined, JSON.stringify(bad));
});
