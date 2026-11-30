import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { patchSettings, SETTINGS_LOCKED } from '../apps/local-server/src/ui-state.js';
import { builtinWorkspaceRequest } from '../apps/local-server/src/chat-worktree-routes.js';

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
    snapshot: { root: '/w/proj', ui: { activeTab: 't1', paneTabs: [{ id: 't1', title: 'Main', pane: { direction: 'row', children: [{ id: 'chat-1', kind: 'chat', agent: 'claude' }, { id: 'b' }] } }] } },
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
  assert.deepEqual(tools.map(tool => tool.name), ['ade_state', 'ade_command', 'ade_open', 'ade_settings_get', 'ade_settings_set', 'ade_update_check', 'ade_feedback_submit']);

  const state = await client.tool('ade_state');
  assert.deepEqual([state.appVersion, state.window.tabs[0].panes], ['9.9.9', [{ id: 'chat-1', kind: 'chat', agent: 'claude' }, { id: 'b', kind: 'terminal' }]]);
  assert.equal(state.you.tab, 't1', 'the chat\'s own tab is named (its pane id is the chat id)');

  assert.deepEqual(await client.tool('ade_command', { command: 'splitRight' }), { done: 'splitRight', note: 'Sent to the ADE window. Call ade_state to see the result.' });
  await client.tool('ade_open', { target: 'settings:git' });
  await client.tool('ade_open', { target: 'git' });
  assert.deepEqual(host.calls('ui/command').map(call => [call.input.projectId, call.input.command]), [['p1', 'splitRight'], ['p1', 'settings:git'], ['p1', 'gitLog']]);
  assert.match((await client.tool('ade_command', { command: 'sendEof' })).error, /Unknown command/, 'only listed commands reach the window');

  assert.deepEqual((await client.tool('ade_settings_get', { keys: ['theme'] })).settings, { theme: 'dark' });
  assert.deepEqual(await client.tool('ade_settings_set', { settings: { theme: 'light' } }), { changed: { theme: 'light' } });
  assert.match((await client.tool('ade_settings_set', { settings: { chatDefaultPermission: 'auto' } })).error, /locked/);

  const updates = await client.tool('ade_update_check');
  assert.deepEqual([updates.app.latest, updates.agents.codex.error], ['9.9.9', 'not installed'], 'one failed check does not hide the others');

  assert.deepEqual(await client.tool('ade_feedback_submit', { title: 'T', body: 'B', types: ['bug'] }), { submitted: true, id: 'f1', status: 'queued' });
  assert.deepEqual(host.calls('feedback/propose')[0].input, { title: 'T', body: 'B', types: ['bug'] });

  // A chat that is not open (or an MCP server started outside a chat) gets nothing done.
  const stranger = mcpClient(offered.mcpArgs, { ADE_CHAT_ID: 'other', ADE_PROJECT_ID: 'p1', ADE_CHAT_AGENT: 'claude' });
  t.after(() => stranger.close());
  await stranger.call('initialize', {});
  assert.match((await stranger.tool('ade_command', { command: 'newTab' })).error, /not open/);
  assert.equal(host.calls('ui/command').length, 3);
});

test('settings an agent changes: only known keys of the same type, never the locked ones', () => {
  const current = { theme: 'dark', terminalFontSize: 13, agentsOff: [], claudeArgs: '', chatDefaultPermission: 'default' };
  assert.deepEqual(patchSettings(current, { theme: 'light', agentsOff: ['cursor'] }), { settings: { ...current, theme: 'light', agentsOff: ['cursor'] }, changed: { theme: 'light', agentsOff: ['cursor'] } });
  for (const key of ['claudeArgs', 'chatDefaultPermission']) assert.throws(() => patchSettings(current, { [key]: 'x' }), { code: 'SETTING_LOCKED' });
  assert.throws(() => patchSettings(current, { unknownThing: 1 }), { code: 'NOT_FOUND' });
  assert.throws(() => patchSettings(current, { terminalFontSize: '14' }), { code: 'INVALID_INPUT' });
  assert.throws(() => patchSettings(current, { agentsOff: 'cursor' }), { code: 'INVALID_INPUT' });
  assert.throws(() => patchSettings(current, {}), { code: 'INVALID_INPUT' });
  assert.ok(['mcpTrust', 'terminalShell', 'feedbackAgentTool', 'wakatime'].every(key => SETTINGS_LOCKED.has(key)));
});

test('only the built-in ADE control plugin reaches ui/command and settings/*', () => {
  assert.deepEqual(builtinWorkspaceRequest('ade-control', 'settings/patch', { projectId: 'p', settings: { theme: 'x' }, extra: 1 }), { projectId: 'p', settings: { theme: 'x' } });
  assert.deepEqual(builtinWorkspaceRequest('ade-control', 'ui/command', { projectId: 'p', command: 'newTab' }), { projectId: 'p', command: 'newTab' });
  assert.equal(builtinWorkspaceRequest('some-plugin', 'settings/patch', { settings: {} }), null);
  assert.equal(builtinWorkspaceRequest('agent-bus', 'ui/command', { command: 'newTab' }), null);
});
