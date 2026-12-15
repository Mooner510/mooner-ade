import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { validateAppState } from '../apps/local-server/src/ui-state.js';
import { LEAN_SETTINGS, LEAN_SKILLS, claudeAiConnectorsEnv, leanClaudeEnv, syncedOffSettings } from '../apps/local-server/src/claude-lean.js';

const gitbash = [{ id: 'pwsh', path: 'pwsh.exe' }, { id: 'gitbash', path: 'C:\Program Files\Git\bin\bash.exe' }];
const none = async () => null;
const OFF = { CLAUDE_CODE_USE_POWERSHELL_TOOL: '0' };

test('the skill overrides only use values Claude Code accepts, and never hide a skill ADE chats can use from the user', () => {
  assert.deepEqual(LEAN_SETTINGS, { skillOverrides: LEAN_SKILLS });
  for (const [name, value] of Object.entries(LEAN_SKILLS)) assert.ok(['off', 'name-only'].includes(value), name);
  assert.deepEqual(Object.entries(LEAN_SKILLS).filter(([, value]) => value === 'off').map(([name]) => name).sort(), ['built-in-browser', 'computer-use'],
    'only the skills whose tools exist only in the Claude desktop app are hidden');
});

test('Windows with Git Bash: the PowerShell tool is turned off', async () => {
  assert.deepEqual(await leanClaudeEnv({ platform: 'win32', env: {}, shells: gitbash, configDir: 'C:\cfg', read: none }), OFF);
  assert.deepEqual(await leanClaudeEnv({ platform: 'win32', env: { CLAUDE_CODE_GIT_BASH_PATH: 'D:\git\bash.exe' }, shells: [], read: none }), OFF, 'a Git Bash Claude Code is pointed at counts');
});

test('the PowerShell tool stays when there is no Bash to fall back on, off Windows, or when the user chose', async () => {
  assert.deepEqual(await leanClaudeEnv({ platform: 'win32', env: {}, shells: [{ id: 'pwsh' }], read: none }), {}, 'no Git Bash');
  assert.deepEqual(await leanClaudeEnv({ platform: 'darwin', env: {}, shells: gitbash, read: none }), {});
  assert.deepEqual(await leanClaudeEnv({ platform: 'win32', env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' }, shells: gitbash, read: none }), {}, 'set in the environment');
  const settings = (json, at) => async file => (file === at ? json : null);
  const user = path.join('C:\cfg', 'settings.json'), project = path.join('C:\repo', '.claude', 'settings.local.json');
  assert.deepEqual(await leanClaudeEnv({ platform: 'win32', env: {}, shells: gitbash, configDir: 'C:\cfg', read: settings({ env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' } }, user) }), {}, 'set in the user settings');
  assert.deepEqual(await leanClaudeEnv({ platform: 'win32', env: {}, shells: gitbash, configDir: 'C:\cfg', cwd: 'C:\repo', read: settings({ sandbox: { windows: { backend: 'mxc' } } }, project) }), {},
    'a sandbox backend that runs PowerShell only would stop Claude Code from starting');
  assert.deepEqual(await leanClaudeEnv({ platform: 'win32', env: {}, shells: gitbash, configDir: 'C:\cfg', read: settings({ sandbox: { windows: { backend: 'sandboxuser' } } }, user) }), OFF, 'the Git Bash backend is fine');
});

test('claude.ai connectors: off adds the switch for Claude only, on or unknown adds nothing (a value of the user\'s own stays)', () => {
  assert.deepEqual(claudeAiConnectorsEnv('claude', false), { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' });
  assert.deepEqual(claudeAiConnectorsEnv('claude', true), {});
  assert.deepEqual(claudeAiConnectorsEnv('claude', undefined), {}, 'an unread setting never turns them off');
  for (const agent of ['codex', 'cursor', 'grok']) assert.deepEqual(claudeAiConnectorsEnv(agent, false), {}, `${agent} has no claude.ai connectors`);
});

test('the claude.ai connectors setting is saved only as a true or false', () => {
  const state = settings => ({ version: 1, openProjects: [], activeProjectId: '', settings });
  assert.equal(validateAppState(state({ claudeAiConnectors: false })).settings.claudeAiConnectors, false);
  assert.equal(validateAppState(state({ claudeAiConnectors: true })).settings.claudeAiConnectors, true);
  for (const bad of ['false', 0, null, {}]) assert.throws(() => validateAppState(state({ claudeAiConnectors: bad })), { code: 'INVALID_INPUT' }, JSON.stringify(bad));
});

test('the claude.ai synced plugins and skills setting is saved only as a true or false', () => {
  const state = settings => ({ version: 1, openProjects: [], activeProjectId: '', settings });
  assert.equal(validateAppState(state({ claudeSyncedPlugins: false })).settings.claudeSyncedPlugins, false);
  assert.equal(validateAppState(state({ claudeSyncedPlugins: true })).settings.claudeSyncedPlugins, true);
  for (const bad of ['false', 0, null, {}]) assert.throws(() => validateAppState(state({ claudeSyncedPlugins: bad })), { code: 'INVALID_INPUT' }, JSON.stringify(bad));
});

test('synced off: the plugin and skill names every account folder holds are turned off, and only those', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-synced-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const put = async (file, json) => { await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true }); await fs.writeFile(path.join(dir, file), typeof json === 'string' ? json : JSON.stringify(json)); };
  // two accounts' folders: the plugin folders next to their `<id>.meta.json` files, a plugin without a readable manifest, and a skills bundle with a manifest
  await put('plugins/synced/acct-a/p1/.claude-plugin/plugin.json', { name: 'engineering' });
  await put('plugins/synced/acct-a/p1.meta.json', {});
  await put('plugins/synced/acct-a/p2/.claude-plugin/plugin.json', { name: 'data' });
  await put('plugins/synced/acct-b/p3/.claude-plugin/plugin.json', { name: 'design' });
  await put('plugins/synced/acct-b/p4/.claude-plugin/plugin.json', '{broken');
  await put('plugins/synced/acct-b/p5/.claude-plugin/plugin.json', { name: 'bad name@x' });
  await put('skills/synced/acct-a/manifest.json', { skills: [{ skillId: 'pdf', name: 'pdf' }, { name: 'docs' }, {}] });
  await put('skills/synced/acct-b/manifest.json', { skills: [{ skillId: 'pdf' }, { skillId: 'android-widget-builder' }] });
  await put('plugins/cache/org/own/1/.claude-plugin/plugin.json', { name: 'mine' });
  await put('skills/own-skill/SKILL.md', 'x');
  assert.deepEqual(await syncedOffSettings(dir), {
    enabledPlugins: { 'data@synced': false, 'design@synced': false, 'engineering@synced': false },
    skillOverrides: { 'android-widget-builder': 'off', docs: 'off', pdf: 'off' }
  }, 'the user\'s own plugins and skills are not listed');
  assert.deepEqual(await syncedOffSettings(path.join(dir, 'nothing-here')), {}, 'an account that synced nothing');
  assert.deepEqual(await syncedOffSettings(''), {}, 'no config folder');
});
