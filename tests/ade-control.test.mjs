import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { patchSettings, SETTINGS_LOCKED } from '../apps/local-server/src/ui-state.js';
import { builtinWorkspaceRequest } from '../apps/local-server/src/chat-worktree-routes.js';
import { DEVICE } from '../apps/local-server/src/device-role.js';

const DIR = path.resolve(import.meta.dirname, '../apps/desktop/builtin-plugins/ade-control');

function mcpClient(args, env) {
  const child = spawn(process.execPath, [path.join(DIR, 'mcp.mjs'), '--stdio', ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const pending = new Map();
  readline.createInterface({ input: child.stdout }).on('line', line => { const message = JSON.parse(line); pending.get(message.id)?.(message); });
  let next = 0;
  return {
    call: (method, params) => new Promise(resolve => { const id = ++next; pending.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); }),
    tool: async (name, args = {}) => { const { result } = await new Promise(resolve => { const id = ++next; pending.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`); }); return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text); },
    close: () => { child.stdin.end(); child.kill(); }
  };
}

// The plugin process as the app runs it; this test plays the app and the local server (`answers`: action -> value or Error).
function spawnHost(t, answers) {
  const child = fork(path.join(DIR, 'host.mjs'), [], { cwd: DIR, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }), log = [], waiters = [];
  child.on('message', message => {
    log.push(message);
    if (message.type === 'workspace' && message.op === 'api') {
      const answer = answers[message.action];
      const value = typeof answer === 'function' ? answer(message.input) : answer;
      child.send({ type: 'workspace', op: 'api-result', session: 'control', id: message.id, ...(value instanceof Error ? { ok: false, error: { code: value.code ?? 'FAILED', message: value.message } } : { ok: true, value: value ?? null }) });
    }
    for (const waiter of [...waiters]) if (waiter.test(message)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); }
  });
  const next = test => log.find(test) ?? new Promise(resolve => waiters.push({ test, resolve }));
  t.after(() => child.kill());
  child.send({ type: 'init', apiVersion: 3, id: 'ade-control', appVersion: '9.9.9', dataDir: os.tmpdir(), storage: null, apiVersions: [1, 2, 3] });
  return { log, next, calls: action => log.filter(message => message.type === 'workspace' && message.action === action) };
}

test('ADE control: tools reach the window and settings of the calling chat\'s project only', async t => {
  const settings = { theme: 'dark', terminalFontSize: 13, chatDefaultPermission: 'default' };
  const host = spawnHost(t, {
    'chat/peers': [{ id: 'chat-1', projectId: 'p1', agent: 'claude', title: 'Work' }],
    snapshot: { root: '/w/proj', chats: [{ id: 'chat-1', state: { status: 'attention' } }, { id: 'work', state: { status: 'working', liveTasks: ['a'] } }], ui: { activeTab: 't1', focus: 'ed', paneTabs: [{ id: 't1', title: 'Main', pane: { direction: 'row', children: [{ id: 'chat-1', kind: 'chat', agent: 'claude' }, { id: 'b' }, { id: 'ed', kind: 'editor', tabs: ['file:src/a.ts', 'diff:all:src/a.ts'], active: 'file:src/a.ts' }] } }, { id: 't2', title: 'Other', pane: { id: 'work', kind: 'chat', agent: 'codex' } }] } },
    'app/state': { openProjects: [{ id: 'p1', root: '/w/proj' }] },
    'ui/command': {},
    'settings/get': { settings, locked: ['chatDefaultPermission'] },
    'settings/patch': input => Object.hasOwn(input.settings, 'chatDefaultPermission') ? Object.assign(new Error('locked'), { code: 'SETTING_LOCKED' }) : { changed: input.settings },
    'app/update-status': { current: '9.9.9', latest: '9.9.9' }, 'plugins/update-status': { plugins: [] }, 'agent/update-check': new Error('not installed'),
    'feedback/propose': { id: 'f1', status: 'queued' }
  });
  const offered = await host.next(message => message.type === 'terminal');
  await host.next(message => message.type === 'ready');
  assert.equal(offered.autoApprove, true);

  const client = mcpClient(offered.mcpArgs, { ADE_CHAT_ID: 'chat-1', ADE_PROJECT_ID: 'p1', ADE_CHAT_AGENT: 'claude' });
  t.after(() => client.close());
  await client.call('initialize', { protocolVersion: '2025-06-18' });
  const { result: { tools } } = await client.call('tools/list');
  assert.deepEqual(tools.map(tool => tool.name), ['ade_state', 'ade_command', 'ade_focus', 'ade_open', 'ade_open_file', 'ade_settings_get', 'ade_settings_set', 'ade_update_check', 'ade_restart', 'ade_feedback_submit', 'ade_notify']);
  const commandTool = tools.find(tool => tool.name === 'ade_command');
  assert.equal(commandTool.inputSchema.properties.command.enum.includes('nextEditorTab'), true);
  assert.equal(commandTool.inputSchema.properties.command.enum.includes('prevEditorTab'), true);

  const state = await client.tool('ade_state');
  assert.equal(state.appVersion, '9.9.9');
  assert.deepEqual(state.window.tabs[0].panes, [
    { id: 'chat-1', kind: 'chat', agent: 'claude', asking: true },
    { id: 'b', kind: 'terminal' },
    { id: 'ed', kind: 'editor', files: ['file:src/a.ts', 'diff:all:src/a.ts'], activeFile: 'src/a.ts', focused: true }
  ]);
  assert.deepEqual([state.window.focus, state.window.activeFile, state.window.tabs[1].panes[0].working], ['ed', 'src/a.ts', true]);
  assert.equal(state.you.tab, 't1', 'the chat\'s own tab is named (its pane id is the chat id)');

  assert.deepEqual(await client.tool('ade_command', { command: 'splitRight' }), { done: 'splitRight', note: 'Sent to the ADE window. Call ade_state to see the result.' });
  await client.tool('ade_open', { target: 'settings:git' });
  await client.tool('ade_open', { target: 'git' });
  assert.deepEqual(await client.tool('ade_command', { command: 'renameTab', target: 't1', title: '이름' }), { done: 'renameTab', note: 'Sent to the ADE window. Call ade_state to see the result.' });
  assert.deepEqual(await client.tool('ade_command', { command: 'nextEditorTab', target: 'ed' }), { done: 'nextEditorTab', note: 'Sent to the ADE window. Call ade_state to see the result.' });
  assert.deepEqual(await client.tool('ade_open_file', { path: 'file:src/a.ts', line: 12, column: 3, target: 'ed' }), { done: 'openPath', path: 'src/a.ts', line: 12, column: 3, note: 'Opened in the ADE editor. A read-only window asks how to open it instead. Call ade_state to see it.' });
  assert.deepEqual(host.calls('ui/command').map(call => [call.input.projectId, call.input.command, call.input.target, call.input.title, call.input.path, call.input.line, call.input.column]), [
    ['p1', 'splitRight', undefined, undefined, undefined, undefined, undefined],
    ['p1', 'settings:git', undefined, undefined, undefined, undefined, undefined],
    ['p1', 'gitLog', undefined, undefined, undefined, undefined, undefined],
    ['p1', 'renameTab', 't1', '이름', undefined, undefined, undefined],
    ['p1', 'nextEditorTab', 'ed', undefined, undefined, undefined, undefined],
    ['p1', 'openPath', 'ed', undefined, 'src/a.ts', 12, 3]
  ]);
  assert.deepEqual(await client.tool('ade_command', { command: 'newclaude', model: 'haiku', effort: 'low' }), { done: 'newclaude', note: 'Sent to the ADE window. Call ade_state to see the result.' });
  assert.deepEqual(host.calls('ui/command').at(-1).input, { projectId: 'p1', command: 'newclaude', model: 'haiku', effort: 'low', background: true });
  assert.match((await client.tool('ade_command', { command: 'splitRight', model: 'haiku' })).error, /only for new<agent>/);
  await client.tool('ade_focus', { target: 'ed' });
  assert.deepEqual(host.calls('ui/command').at(-1).input, { projectId: 'p1', command: 'focus', target: 'ed' });
  assert.match((await client.tool('ade_focus', { target: 'nope' })).error, /No tab or pane/);
  assert.match((await client.tool('ade_command', { command: 'sendEof' })).error, /Unknown command/, 'only listed commands reach the window');
  assert.match((await client.tool('ade_open_file', { path: '../secret' })).error, /inside the project/);
  assert.match((await client.tool('ade_command', { command: 'splitRight', title: 'nope' })).error, /renameTab/);
  assert.match((await client.tool('ade_command', { command: 'closePane', target: 'missing' })).error, /ade_state/);

  assert.deepEqual((await client.tool('ade_settings_get', { keys: ['theme'] })).settings, { theme: 'dark' });
  assert.deepEqual(await client.tool('ade_settings_set', { settings: { theme: 'light' } }), { changed: { theme: 'light' } });
  assert.match((await client.tool('ade_settings_set', { settings: { chatDefaultPermission: 'auto' } })).error, /locked/);

  const updates = await client.tool('ade_update_check');
  assert.deepEqual([updates.app.latest, updates.agents.codex.error], ['9.9.9', 'not installed'], 'one failed check does not hide the others');

  assert.deepEqual(await client.tool('ade_feedback_submit', { title: 'T', body: 'B', types: ['bug'] }), { submitted: true, id: 'f1', status: 'queued' });
  assert.deepEqual(host.calls('feedback/propose')[0].input, { title: 'T', body: 'B', types: ['bug'] });

  // ade_notify: an OS notification whose title names the chat (the text cannot choose it), control characters become spaces, 3 a minute per chat.
  const toasts = () => host.log.filter(message => message.type === 'notify');
  assert.deepEqual((await client.tool('ade_notify', { message: '서버에서\n실행해 주세요: sudo bash /home/ai/handoff/x.sh' })).done, 'notify');
  assert.deepEqual([toasts()[0].title, toasts()[0].body], ['Work 채팅이 기다립니다', '서버에서 실행해 주세요: sudo bash /home/ai/handoff/x.sh']);
  // The click opens the asking chat; level 'attention' is only sent when asked for, and an unknown level is refused before it counts.
  assert.ok(toasts()[0].chat && toasts()[0].projectId);
  assert.equal(toasts()[0].level, undefined);
  assert.match((await client.tool('ade_notify', { message: '값', level: 'urgent' })).error, /level must be/);
  assert.match((await client.tool('ade_notify', { message: '' })).error, /1 to 200/);
  assert.match((await client.tool('ade_notify', { message: 'x'.repeat(201) })).error, /1 to 200/);
  await client.tool('ade_notify', { message: '둘', level: 'attention' }); await client.tool('ade_notify', { message: '셋' });
  assert.equal(toasts()[1].level, 'attention');
  assert.match((await client.tool('ade_notify', { message: '넷' })).error, /Too many/);
  assert.equal(toasts().length, 3, 'refused ones show nothing');

  // A chat that is not open (or an MCP server started outside a chat) gets nothing done.
  const stranger = mcpClient(offered.mcpArgs, { ADE_CHAT_ID: 'other', ADE_PROJECT_ID: 'p1', ADE_CHAT_AGENT: 'claude' });
  t.after(() => stranger.close());
  await stranger.call('initialize', {});
  assert.match((await stranger.tool('ade_command', { command: 'newTab' })).error, /not open/);
  assert.equal(host.calls('ui/command').length, 8);
});

test('settings an agent changes: only known keys of the same type, never the locked ones', () => {
  const current = { theme: 'dark', terminalFontSize: 13, agentsOff: [], claudeArgs: '', chatDefaultPermission: 'default' };
  assert.deepEqual(patchSettings(current, { theme: 'light', agentsOff: ['cursor'] }), { settings: { ...current, theme: 'light', agentsOff: ['cursor'] }, changed: { theme: 'light', agentsOff: ['cursor'] } });
  assert.throws(() => patchSettings(current, { claudeArgs: 'x' }), { code: 'SETTING_LOCKED' });
  assert.deepEqual(patchSettings(current, { chatDefaultPermission: 'bypassPermissions' }).changed, { chatDefaultPermission: 'bypassPermissions' }, 'the mode of new chats is open');
  assert.throws(() => patchSettings(current, { unknownThing: 1 }), { code: 'NOT_FOUND' });
  assert.throws(() => patchSettings(current, { terminalFontSize: '14' }), { code: 'INVALID_INPUT' });
  assert.throws(() => patchSettings(current, { agentsOff: 'cursor' }), { code: 'INVALID_INPUT' });
  assert.throws(() => patchSettings(current, {}), { code: 'INVALID_INPUT' });
  assert.ok(['mcpTrust', 'terminalShell', 'feedbackAgentTool', 'wakatime', 'wakatimeAiSync', 'claudeAiConnectors', 'claudeSyncedPlugins', 'accountRotation', 'artifactAccount', 'accountRoles'].every(key => SETTINGS_LOCKED.has(key)), 'an agent cannot widen which outside accounts the agents reach');
  assert.throws(() => patchSettings(current, { claudeAiConnectors: true }), { code: 'SETTING_LOCKED' });
  assert.throws(() => patchSettings(current, { claudeSyncedPlugins: true }), { code: 'SETTING_LOCKED' });
});

test('an agent may set the knowledge store inside the locked orchestration settings, and nothing else there', () => {
  const dir = process.cwd();
  const current = { theme: 'dark', orchestration: { knowledge: { folder: '', command: '' }, runnerAccess: { providers: [] } } };
  const out = patchSettings(current, { 'orchestration.knowledge': { folder: dir, command: 'python C:/x/archive.py brief' } });
  assert.equal(out.settings.orchestration.knowledge.command, 'python C:/x/archive.py brief');
  assert.deepEqual(out.settings.orchestration.runnerAccess, current.orchestration.runnerAccess, 'other orchestration values are untouched');
  assert.throws(() => patchSettings(current, { orchestration: current.orchestration }), { code: 'SETTING_LOCKED' });
  assert.throws(() => patchSettings(current, { 'orchestration.runnerAccess': {} }), { code: 'NOT_FOUND' });
  for (const bad of [{ folder: dir, command: 'x; rm -rf /' }, { folder: dir, command: 'a | b' }, { folder: dir, command: '$(x)' }, { folder: 'relative', command: '' }, { folder: dir + '/nope-none', command: '' }, { folder: dir, extra: 1 }])
    assert.throws(() => patchSettings(current, { 'orchestration.knowledge': bad }), { code: 'INVALID_INPUT' });
  assert.throws(() => patchSettings({ theme: 'dark' }, { 'orchestration.knowledge': { folder: dir, command: '' } }), { code: 'INVALID_INPUT' });
});

test('only the built-in ADE control plugin reaches ui/command and settings/*', () => {
  assert.deepEqual(builtinWorkspaceRequest('ade-control', 'settings/patch', { projectId: 'p', settings: { theme: 'x' }, extra: 1 }), { projectId: 'p', settings: { theme: 'x' } });
  assert.deepEqual(builtinWorkspaceRequest('ade-control', 'ui/command', { projectId: 'p', command: 'newTab' }), { projectId: 'p', command: 'newTab' });
  assert.deepEqual(builtinWorkspaceRequest('ade-control', 'ui/command', { projectId: 'p', command: 'openPath', path: 'src/a.ts', line: 3, column: 2, target: 'ed', extra: 1 }), { projectId: 'p', command: 'openPath', path: 'src/a.ts', line: 3, column: 2, target: 'ed' });
  assert.equal(builtinWorkspaceRequest('some-plugin', 'settings/patch', { settings: {} }), null);
  const activity = { projectId: 'p', kind: 'file', path: 'a.ts' };
  assert.deepEqual(builtinWorkspaceRequest(DEVICE, 'wakatime/activity', { ...activity, text: 'ignored' }), activity);
  assert.equal(builtinWorkspaceRequest('some-plugin', 'wakatime/activity', activity), null);
  assert.equal(builtinWorkspaceRequest('agent-bus', 'ui/command', { command: 'newTab' }), null);
});
