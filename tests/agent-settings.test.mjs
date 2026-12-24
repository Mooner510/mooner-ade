import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { alignCopies, createAgentSettings, effortOf, readClaudeValues, readCodexValues, writeClaudeValues, writeCodexValue } from '../apps/local-server/src/agent-settings.js';
import { concreteModel, savedEffort, startModeOptions } from '../apps/web/src/agent-defaults-model.ts';

const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));
async function rig(t, { claude, codex, record } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-agent-settings-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  const folders = { claude: path.join(dir, 'claude'), codex: path.join(dir, 'codex') }, files = { claude: path.join(folders.claude, 'settings.json'), codex: path.join(folders.codex, 'config.toml'), record: path.join(dir, 'agent-settings.json') };
  for (const folder of Object.values(folders)) await fs.mkdir(folder);
  if (claude) await fs.writeFile(files.claude, typeof claude === 'string' ? claude : JSON.stringify(claude));
  if (codex) await fs.writeFile(files.codex, codex);
  if (record) await fs.writeFile(files.record, JSON.stringify(record));
  const told = [], make = async () => { const made = createAgentSettings({ file: files.record, folderOf: agent => folders[agent], homes: path.join(dir, 'homes'), onChange: agent => told.push(agent) }); await made.load(); return made; };
  return { dir, folders, files, told, make, settings: await make() };
}

test('one value: what is set here is in the CLI file, and what the CLI writes is here at the next look', async t => {
  const { settings, files, told } = await rig(t, { claude: { theme: 'dark', permissions: { allow: ['Bash(ls)'] }, env: { KEEP: '1' } } });
  await settings.set('claude', { model: 'opus', permissionMode: 'plan', cacheTtl: '1h', connectors: false, idleCompact: true, idleCompactMinK: 100 });
  const saved = await json(files.claude);
  assert.deepEqual(saved, { theme: 'dark', permissions: { allow: ['Bash(ls)'], defaultMode: 'plan' }, env: { KEEP: '1', CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '100000' }, model: 'opus', promptCacheTtl: '1h', subagentPromptCacheTtl: '1h', disableClaudeAiConnectors: true, idleCompaction: true });
  // The CLI's /model, and a hand edit.
  told.length = 0;
  await fs.writeFile(files.claude, JSON.stringify({ ...saved, model: 'sonnet', permissions: { defaultMode: 'acceptEdits' }, promptCacheTtl: '5m', disableClaudeAiConnectors: false }));
  await settings.refresh();
  assert.deepEqual(told, ['claude']);
  const now = settings.status().claude;
  assert.deepEqual([now.model, now.permissionMode, now.startMode, now.cacheTtl, now.connectors, now.idleCompact, now.idleCompactMinK], ['sonnet', 'acceptEdits', 'acceptEdits', '5m', true, true, 100]);
  // Taking a choice back leaves nothing behind.
  await settings.set('claude', { model: null, cacheTtl: 'auto', connectors: true });
  const back = await json(files.claude);
  for (const key of ['model', 'promptCacheTtl', 'subagentPromptCacheTtl', 'disableClaudeAiConnectors']) assert.equal(key in back, false, key);
});

test('a file that is not JSON is not touched, and what was known stays until it reads again', async t => {
  const { settings, files } = await rig(t, { claude: { model: 'opus' } });
  await fs.writeFile(files.claude, '{ "model": "son');
  await settings.refresh();
  assert.equal(settings.values('claude').model, 'opus');
  await assert.rejects(settings.set('claude', { model: 'haiku' }), { code: 'INVALID_INPUT' });
  assert.equal(await fs.readFile(files.claude, 'utf8'), '{ "model": "son');
  for (const bad of [{ permissionMode: 'dontAsk' }, { effort: 'max' }, { cacheTtl: '2h' }, { model: 'a b' }, { connectors: 'no' }, { idleCompactMinK: 5 }]) await assert.rejects(settings.set('claude', bad), { code: 'INVALID_INPUT' }, JSON.stringify(bad));
});

test('a link to the settings file stays a link', { skip: process.platform === 'win32' }, async t => {
  const { settings, files, dir } = await rig(t);
  await fs.writeFile(path.join(dir, 'dotfiles.json'), '{"theme":"dark"}');
  await fs.symlink(path.join(dir, 'dotfiles.json'), files.claude);
  await settings.set('claude', { model: 'opus' });
  assert.equal((await fs.lstat(files.claude)).isSymbolicLink(), true);
  assert.deepEqual(await json(path.join(dir, 'dotfiles.json')), { theme: 'dark', model: 'opus' });
});

test('effort is kept per model, as Claude Code does: its own id, then the alias, the old single level for older models only', () => {
  const settings = { model: 'opus', effortLevel: 'low', modelSettings: { opus: { effortLevel: 'high', autoCompactWindow: 250000 } } };
  assert.equal(effortOf(settings, 'opus', 'claude-opus-5-6'), 'high');
  assert.equal(effortOf(settings, 'claude-opus-5-5'), null, 'an id is not answered by the alias');
  assert.equal(effortOf(settings, 'claude-sonnet-4-6'), 'low');
  assert.equal(effortOf(settings, 'claude-fable-5-2[1m]'), null);
  writeClaudeValues(settings, { effort: 'medium', effortModel: 'claude-opus-5-6' });
  assert.deepEqual(settings.modelSettings, { opus: { autoCompactWindow: 250000 }, 'claude-opus-5-6': { effortLevel: 'medium' } });
  assert.equal(savedEffort(readClaudeValues(settings), 'claude-opus-5-6'), 'medium');
  writeClaudeValues(settings, { effort: null, effortModel: 'claude-opus-5-6' });
  assert.deepEqual([settings.modelSettings, settings.effortLevel], [{ opus: { autoCompactWindow: 250000 } }, undefined]);
});

test('an alias goes by the model behind it, so the settings page shows and changes the value the CLI saved', () => {
  const list = { models: { '': 'claude-sonnet-5-6', opus: 'claude-opus-5-6[1m]' }, catalog: [{ id: 'claude-fable-5-2', family: 'fable', main: true }] };
  assert.deepEqual(['opus', 'opus[1m]', null, 'fable', 'haiku', 'claude-opus-5-5'].map(model => concreteModel(model, list)), ['claude-opus-5-6', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2', 'haiku', 'claude-opus-5-5']);
  assert.deepEqual([concreteModel('opus', null), concreteModel(null, null)], ['opus', '']);
  // No model list (signed out, or not loaded yet): the newest saved entry of the family is the one shown and changed.
  const settings = { model: 'opus', modelSettings: { 'claude-opus-4-8': { effortLevel: 'low' }, 'claude-opus-5-6': { effortLevel: 'xhigh' }, 'claude-sonnet-5-6': { effortLevel: 'high' } } };
  assert.deepEqual([savedEffort(readClaudeValues(settings), 'opus'), effortOf(settings, 'opus')], ['xhigh', 'xhigh']);
  writeClaudeValues(settings, { effort: 'medium', effortModel: 'opus' });
  assert.deepEqual(settings.modelSettings, { 'claude-opus-4-8': { effortLevel: 'low' }, 'claude-opus-5-6': { effortLevel: 'medium' }, 'claude-sonnet-5-6': { effortLevel: 'high' } });
});

test('the older switches in env count too, and go when the setting is changed', () => {
  const settings = { env: { FORCE_PROMPT_CACHING_5M: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '50000' } };
  const read = readClaudeValues(settings);
  assert.deepEqual([read.cacheTtl, read.connectors, read.idleCompact, read.idleCompactMinK], ['5m', false, null, 100]);
  writeClaudeValues(settings, { cacheTtl: '1h', connectors: true });
  assert.deepEqual(settings.env, { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '50000' });
  assert.equal(readClaudeValues(settings).cacheTtl, '1h');
});

test('a chat starts in the mode the file names, Bypass too, and in auto while nothing is chosen', async t => {
  const { settings, files } = await rig(t);
  assert.equal(settings.startMode(), 'auto');
  for (const [mode, start] of [['bypassPermissions', 'bypassPermissions'], ['dontAsk', 'auto'], ['default', 'default'], ['plan', 'plan']]) {
    await fs.writeFile(files.claude, JSON.stringify({ permissions: { defaultMode: mode } })); await settings.refresh();
    assert.equal(settings.startMode(), start, mode);
  }
  assert.deepEqual(startModeOptions({ permissionMode: 'bypassPermissions', startMode: 'auto' }).options[0], { value: 'mixed', label: '자동 (터미널은 Bypass)' });
  assert.equal(startModeOptions({ permissionMode: 'bypassPermissions', startMode: 'bypassPermissions' }).options.at(-1).value, 'bypassPermissions');
  assert.equal(startModeOptions({ permissionMode: null, startMode: 'auto' }).options[0].label, '자동 (터미널은 기본)');
  assert.equal(startModeOptions({ permissionMode: 'plan', startMode: 'plan' }).value, 'plan');
});

test('a mode picked in a project gives way to a default changed after it, on either side', async t => {
  const { settings, files, make } = await rig(t, { claude: { permissions: { defaultMode: 'auto' } } });
  const picked = Date.now();
  assert.equal(settings.pickStands(undefined), true, 'a pick from before the update stands until something changes');
  await fs.writeFile(files.claude, JSON.stringify({ permissions: { defaultMode: 'plan' } }));
  await new Promise(resolve => setTimeout(resolve, 5)); await settings.refresh();
  assert.deepEqual([settings.pickStands(undefined), settings.pickStands(picked), settings.pickStands(Date.now() + 1)], [false, false, true]);
  assert.equal((await make()).pickStands(picked), false, 'after a restart too');
});

test('the move: what was set in ADE goes to the CLI file where the CLI says nothing, a mode is never written', async t => {
  const old = { chatDefaultPermission: 'default', chatDefaultEffort: 'high', claudeAiConnectors: false, idleCompact: true, idleCompactMinK: 150 };
  const { settings, files, make } = await rig(t, { claude: { permissions: { defaultMode: 'auto' } } });
  await settings.adopt(old, { cacheTtl: '1h' });
  const saved = await json(files.claude);
  assert.deepEqual([saved.permissions.defaultMode, saved.disableClaudeAiConnectors, saved.idleCompaction, saved.env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS, saved.promptCacheTtl], ['auto', true, true, '150000', '1h']);
  assert.equal(await fs.readFile(files.codex, 'utf8'), 'model_reasoning_effort = "high"\n');
  assert.equal(settings.startMode(), 'default', 'the stricter mode ADE had stays in force');
  await settings.adoptEffort(async () => null);
  await settings.adoptEffort(async () => 'claude-opus-5-6');
  assert.equal((await json(files.claude)).modelSettings['claude-opus-5-6'].effortLevel, 'high');
  // Once only: a later start does not bring the old values back.
  await settings.set('claude', { connectors: true });
  const again = await make(); await again.adopt(old, { cacheTtl: '1h' });
  assert.equal(again.values('claude').connectors, true);
  assert.equal(again.startMode(), 'default');
  // A change on either side ends what was kept.
  await fs.writeFile(files.claude, JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } })); await again.refresh();
  assert.equal(again.startMode(), 'acceptEdits');
});

test('the move leaves what the CLI already says, and ADE defaults are not written', async t => {
  const claude = { model: 'opus', promptCacheTtl: '5m', idleCompaction: false, disableClaudeAiConnectors: true, modelSettings: { opus: { effortLevel: 'low' } }, permissions: { defaultMode: 'bypassPermissions' } };
  const { settings, files } = await rig(t, { claude, codex: 'model_reasoning_effort = "low"\n' });
  await settings.adopt({ chatDefaultPermission: 'auto', chatDefaultEffort: 'high', claudeAiConnectors: true, idleCompact: true }, { cacheTtl: '1h' });
  await settings.adoptEffort(async () => 'claude-opus-5-6');
  assert.deepEqual(await json(files.claude), claude);
  assert.equal(settings.startMode(), 'auto');
  const fresh = await rig(t); await fresh.settings.adopt({ chatDefaultPermission: 'auto', chatDefaultEffort: 'auto', claudeAiConnectors: true, idleCompact: false, idleCompactMinK: 200 });
  await assert.rejects(fs.stat(fresh.files.claude), { code: 'ENOENT' });
});

test('the idle compact threshold is 110K when nothing says otherwise, and the old default of 200K is not carried over', async t => {
  assert.equal(readClaudeValues({}).idleCompactMinK, 110);
  const { settings, files } = await rig(t);
  await settings.adopt({ idleCompact: true, idleCompactMinK: 200 });
  assert.equal((await json(files.claude)).env?.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS, undefined);
  assert.deepEqual([settings.values('claude').idleCompact, settings.values('claude').idleCompactMinK], [true, 110]);
});

test('trusted MCP servers and tools are the CLI allow rules', async t => {
  const { settings, files } = await rig(t, { claude: { permissions: { allow: ['Bash(ls)', 'mcp__files', 'mcp__mail__send'], deny: ['Read(x)'] } } });
  assert.deepEqual(settings.values('claude').trusted, [{ server: 'files' }, { server: 'mail', tool: 'send' }]);
  await settings.trust({ server: 'files', tool: 'read' }, true); // covered already
  await settings.trust({ server: 'web', tool: 'get_page' }, true);
  await settings.trust({ server: 'mail', tool: 'send' }, false);
  assert.deepEqual((await json(files.claude)).permissions, { allow: ['Bash(ls)', 'mcp__files', 'mcp__web__get_page'], deny: ['Read(x)'] });
  for (const bad of [{ server: '' }, { server: '*' }, { server: 'a', tool: '*' }, { server: 'a b' }, { server: 'a__b' }]) await assert.rejects(settings.trust(bad, true), { code: 'INVALID_INPUT' }, JSON.stringify(bad));
});

test('Codex config.toml: one line changes, the rest of the file stays', async t => {
  const text = ['# mine', 'model = "gpt-6" # work', 'notify = [', '  "x"', ']', 'instructions = """', '[not a table]', 'model_reasoning_effort = "no"', '"""', '', '[mcp_servers.a]', 'command = "npx"', 'model = "not this"', ''].join('\n');
  assert.deepEqual(readCodexValues(text), { model: 'gpt-6', effort: null });
  const { settings, files } = await rig(t, { codex: text });
  await settings.set('codex', { model: 'gpt-6.2', effort: 'high' });
  const saved = await fs.readFile(files.codex, 'utf8');
  assert.equal(saved, text.replace('model = "gpt-6" # work', 'model = "gpt-6.2" # work').replace('[mcp_servers.a]', 'model_reasoning_effort = "high"\n[mcp_servers.a]'));
  await settings.set('codex', { model: null, effort: null });
  assert.equal(await fs.readFile(files.codex, 'utf8'), text.replace('model = "gpt-6" # work\n', ''));
  // An older file whose profile is in use.
  const profile = 'model = "a"\nprofile = "p"\n[profiles.p]\nmodel = "b"\n';
  assert.equal(readCodexValues(profile).model, 'b');
  assert.equal(writeCodexValue(profile, 'model', 'c'), profile.replace('"b"', '"c"'));
  assert.equal(writeCodexValue('', 'model', 'a"b'), 'model = "a\\"b"\n');
  assert.deepEqual(readCodexValues('model = \'x\'\r\nmodel_reasoning_effort="low"\r\n'), { model: 'x', effort: 'low' });
});

test('an account folder copy of the settings and the shared file follow each other while chats run', async t => {
  const { dir, folders, files } = await rig(t, { claude: { model: 'opus' } }), homes = path.join(dir, 'homes');
  const own = async (id, source, text, seconds) => { const home = path.join(homes, id); await fs.mkdir(home, { recursive: true }); await fs.writeFile(path.join(home, '.ade-source'), source); await fs.writeFile(path.join(home, 'settings.json'), text); const at = Date.now() / 1000 + seconds; await fs.utimes(path.join(home, 'settings.json'), at, at); return path.join(home, 'settings.json'); };
  const older = await own('a', folders.claude, '{"model":"haiku"}', -100), other = await own('b', path.join(dir, 'elsewhere'), '{"model":"x"}', 100);
  assert.equal(await alignCopies({ homes, folder: folders.claude, name: 'settings.json' }), false);
  assert.deepEqual([(await json(older)).model, (await json(other)).model], ['opus', 'x']);
  await own('a', folders.claude, '{"model":"sonnet"}', 50);
  assert.equal(await alignCopies({ homes, folder: folders.claude, name: 'settings.json' }), true);
  assert.equal((await json(files.claude)).model, 'sonnet');
  await own('a', folders.claude, '{"model":', 90);
  await alignCopies({ homes, folder: folders.claude, name: 'settings.json' });
  assert.equal((await json(files.claude)).model, 'sonnet', 'a file being written is left for the next look');
});
