import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile, readdir, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORCHESTRATOR_DENY, ROLE_ENV, chatLaunchFiles } from '../apps/local-server/src/chat-launch-files.js';
import { FILE_PROMPT, MEDIA_PROMPT, WORKTREE_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { setAgentMcpServers } from '../apps/local-server/src/terminal-sessions.js';
import { UI_PROMPT } from '../apps/local-server/src/chat-ui-prompt.js';
import { ATTRIBUTION_OFF } from '../apps/local-server/src/agent-signature.js';
import { LEAN_SETTINGS } from '../apps/local-server/src/claude-lean.js';

async function setup(t, servers) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'ade-launch-'));
  setAgentMcpServers(servers);
  t.after(async () => { setAgentMcpServers([]); await rm(dataRoot, { recursive: true, force: true }); });
  const chatRoot = async id => { const root = join(dataRoot, 'chat', id); await mkdir(root, { recursive: true }); return root; };
  return { dataRoot, chatRoot, prepare: chatLaunchFiles(dataRoot) };
}
const bus = { name: 'ade_bus', command: 'node', args: ['bus.mjs', '--port', '1'], chatOnly: true, autoApprove: true, disabledTools: ['send_message'] };

test('chats share one prompt file and one settings file; each keeps only its own MCP file', async t => {
  const { prepare, chatRoot } = await setup(t, [bus]);
  const [a, b] = [await chatRoot('a'), await chatRoot('b')];
  const first = await prepare(a, { chatId: 'a', projectId: 'p', agent: 'claude', interactiveUi: true });
  const second = await prepare(b, { chatId: 'b', projectId: 'p', agent: 'claude', interactiveUi: true });
  assert.equal(first.promptFile, second.promptFile);
  assert.equal(first.settingsFile, second.settingsFile);
  assert.notEqual(first.mcpFile, second.mcpFile);
  assert.equal(await readFile(first.promptFile, 'utf8'), UI_PROMPT);
  assert.deepEqual(JSON.parse(await readFile(first.settingsFile, 'utf8')), { ...ATTRIBUTION_OFF, permissions: { allow: ['mcp__ade_bus'], deny: ['mcp__ade_bus__send_message'] } });
  assert.equal(JSON.parse(await readFile(first.mcpFile, 'utf8')).mcpServers.ade_bus.env.ADE_CHAT_ID, 'a');
  assert.equal(JSON.parse(await readFile(second.mcpFile, 'utf8')).mcpServers.ade_bus.env.ADE_CHAT_ID, 'b');
  assert.deepEqual((await readdir(a)).sort(), ['claude-mcp.json'], 'nothing but the MCP file is written in the chat folder');
});

test('a restart of the same chat rewrites nothing', async t => {
  const { prepare, chatRoot } = await setup(t, [bus]);
  const root = await chatRoot('a'), context = { chatId: 'a', projectId: 'p', agent: 'claude', interactiveUi: true };
  const first = await prepare(root, context);
  const past = new Date(Date.now() - 60_000);
  for (const file of [first.mcpFile, first.settingsFile, first.promptFile]) await utimes(file, past, past);
  const again = await prepare(root, context);
  assert.deepEqual(again, first);
  for (const file of [first.mcpFile, first.settingsFile, first.promptFile]) assert.equal((await stat(file)).mtimeMs, past.getTime(), `${file} untouched`);
});

test('a changed plugin setting gets a new settings file and the old one stays readable for a running child', async t => {
  const { prepare, chatRoot } = await setup(t, [bus]);
  const root = await chatRoot('a'), context = { chatId: 'a', projectId: 'p', agent: 'claude' };
  const before = await prepare(root, context);
  setAgentMcpServers([{ ...bus, disabledTools: [] }]);
  const after = await prepare(root, context);
  assert.notEqual(after.settingsFile, before.settingsFile);
  assert.deepEqual(JSON.parse(await readFile(after.settingsFile, 'utf8')), { ...ATTRIBUTION_OFF, permissions: { allow: ['mcp__ade_bus'] } });
  assert.ok(JSON.parse(await readFile(before.settingsFile, 'utf8')).permissions.deny, 'the old file is intact');
  assert.equal(after.promptFile, undefined, 'no prompt file unless the chat uses the interactive UI');
});

test('without plugin servers the prompt and the no-signature settings are passed, and copies old versions left in the chat folder are removed', async t => {
  const { prepare, chatRoot } = await setup(t, []);
  const root = await chatRoot('a');
  await writeFile(join(root, 'ade-ui-prompt.md'), 'old'); await writeFile(join(root, 'claude-settings.json'), '{}'); await writeFile(join(root, 'events.jsonl'), 'keep\n');
  const files = await prepare(root, { chatId: 'a', projectId: 'p', agent: 'claude', interactiveUi: true });
  assert.deepEqual(Object.keys(files).sort(), ['promptFile', 'settingsFile']);
  assert.deepEqual(JSON.parse(await readFile(files.settingsFile, 'utf8')), ATTRIBUTION_OFF, 'no rules, but Claude is still told not to sign commits and PRs');
  assert.deepEqual((await readdir(root)).sort(), ['events.jsonl'], 'only generated launch files are removed');
});

test('a lean chat lists fewer skills; a chat started before keeps the settings it had', async t => {
  const { prepare, chatRoot } = await setup(t, []);
  const lean = await prepare(await chatRoot('a'), { chatId: 'a', projectId: 'p', agent: 'claude', leanContext: true });
  const old = await prepare(await chatRoot('b'), { chatId: 'b', projectId: 'p', agent: 'claude' });
  assert.deepEqual(JSON.parse(await readFile(lean.settingsFile, 'utf8')), { ...ATTRIBUTION_OFF, ...LEAN_SETTINGS });
  assert.deepEqual(JSON.parse(await readFile(old.settingsFile, 'utf8')), ATTRIBUTION_OFF);
});

test('synced off: the account\'s plugins and skills are turned off in the settings file, on top of a lean chat; on, or without a config folder, nothing is added', async t => {
  const { dataRoot, chatRoot } = await setup(t, []);
  const cfg = join(dataRoot, 'cfg');
  await mkdir(join(cfg, 'plugins', 'synced', 'acct', 'p1', '.claude-plugin'), { recursive: true });
  await writeFile(join(cfg, 'plugins', 'synced', 'acct', 'p1', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'engineering' }));
  await mkdir(join(cfg, 'skills', 'synced', 'acct'), { recursive: true });
  await writeFile(join(cfg, 'skills', 'synced', 'acct', 'manifest.json'), JSON.stringify({ skills: [{ skillId: 'docs' }, { skillId: 'android-widget-builder' }] }));
  let off = true;
  const prepare = chatLaunchFiles(dataRoot, { syncedOff: () => off });
  const read = async files => JSON.parse(await readFile(files.settingsFile, 'utf8'));
  const base = { chatId: 'a', projectId: 'p', agent: 'claude', configDir: cfg };
  const lean = await read(await prepare(await chatRoot('a'), { ...base, leanContext: true }));
  assert.deepEqual(lean.enabledPlugins, { 'engineering@synced': false });
  assert.deepEqual(lean.skillOverrides, { ...LEAN_SETTINGS.skillOverrides, docs: 'off', 'android-widget-builder': 'off' }, 'the lean list stays; a synced skill the lean list names as name-only goes off');
  const plain = await read(await prepare(await chatRoot('b'), { ...base, chatId: 'b' }));
  assert.deepEqual(plain, { ...ATTRIBUTION_OFF, enabledPlugins: { 'engineering@synced': false }, skillOverrides: { 'android-widget-builder': 'off', docs: 'off' } });
  assert.deepEqual(await read(await prepare(await chatRoot('c'), { chatId: 'c', projectId: 'p', agent: 'claude' })), ATTRIBUTION_OFF, 'no config folder known: nothing to read');
  off = false;
  assert.deepEqual(await read(await prepare(await chatRoot('d'), { ...base, chatId: 'd', leanContext: true })), { ...ATTRIBUTION_OFF, ...LEAN_SETTINGS }, 'on: as before');
});

test('a chat with its own auto compact window carries it in its settings file', async t => {
  const { prepare, chatRoot } = await setup(t, []);
  const own = await prepare(await chatRoot('a'), { chatId: 'a', projectId: 'p', agent: 'claude', compactSettings: { autoCompactEnabled: true, autoCompactWindow: 388000 } });
  const off = await prepare(await chatRoot('b'), { chatId: 'b', projectId: 'p', agent: 'claude', compactSettings: { autoCompactEnabled: false } });
  const plain = await prepare(await chatRoot('c'), { chatId: 'c', projectId: 'p', agent: 'claude', compactSettings: {} });
  assert.deepEqual(JSON.parse(await readFile(own.settingsFile, 'utf8')), { ...ATTRIBUTION_OFF, autoCompactEnabled: true, autoCompactWindow: 388000 });
  assert.deepEqual(JSON.parse(await readFile(off.settingsFile, 'utf8')), { ...ATTRIBUTION_OFF, autoCompactEnabled: false });
  assert.deepEqual(JSON.parse(await readFile(plain.settingsFile, 'utf8')), ATTRIBUTION_OFF, 'a chat without one says nothing about it');
  assert.equal(new Set([own.settingsFile, off.settingsFile, plain.settingsFile]).size, 3);
});

test('a chat of the orchestration mode starts every shell command in its own folder, and reads only the prompt blocks it uses', async t => {
  const { prepare, chatRoot } = await setup(t, []);
  const common = { projectId: 'p', agent: 'claude', interactiveUi: true, fileLinks: true, mediaBlocks: true, colorChips: true, worktreeGuide: true };
  const runner = await prepare(await chatRoot('r'), { ...common, chatId: 'r', role: 'runner' });
  const orchestrator = await prepare(await chatRoot('o'), { ...common, chatId: 'o', role: 'orchestrator' });
  const plain = await prepare(await chatRoot('c'), { ...common, chatId: 'c' });
  assert.deepEqual(JSON.parse(await readFile(runner.settingsFile, 'utf8')).env, ROLE_ENV);
  assert.deepEqual(JSON.parse(await readFile(orchestrator.settingsFile, 'utf8')).env, ROLE_ENV);
  assert.equal(JSON.parse(await readFile(plain.settingsFile, 'utf8')).env, undefined, 'an ordinary chat keeps the CLI\'s own behaviour');
  assert.equal(ROLE_ENV.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR, '1');
  assert.equal(JSON.parse(await readFile(orchestrator.settingsFile, 'utf8')).autoMemoryEnabled, false, 'the CLI\'s memory folder needs file tools an orchestrator does not have');
  assert.equal(JSON.parse(await readFile(runner.settingsFile, 'utf8')).autoMemoryEnabled, undefined);
  // The orchestrator hands the work out: no shell, no file writes, no subagents or web, and only ADE's MCP servers. A runner keeps all of them.
  const denied = JSON.parse(await readFile(orchestrator.settingsFile, 'utf8')).permissions?.deny ?? [];
  for (const tool of ['Bash', 'Edit', 'Write', 'Agent', 'Task', 'WebFetch', 'WebSearch', 'Glob', 'Grep', 'Workflow', 'ScheduleWakeup', 'RemoteTrigger', 'PublishPlugin', 'EnterPlanMode', 'ExitPlanMode', 'PushNotification', 'SendToProject', 'SendToProjectContext', 'McpTaskCheck']) assert.ok(denied.includes(tool), tool);
  assert.ok(!denied.includes('Read') && !ORCHESTRATOR_DENY.includes('ToolSearch'), 'attachments are still read, and its deferred tools still found');
  assert.equal(JSON.parse(await readFile(runner.settingsFile, 'utf8')).permissions?.deny?.includes('Bash') ?? false, false);
  assert.deepEqual([orchestrator.strictMcp, runner.strictMcp, plain.strictMcp], [true, undefined, undefined]);
  const text = async file => readFile(file, 'utf8');
  const brief = await text(runner.promptFile);
  assert.ok(brief.startsWith(`${MEDIA_PROMPT}\n\n# You are a runner`), 'a runner\'s answers go to its orchestrator: no chips, forms, swatches or worktree advice');
  for (const block of [FILE_PROMPT, UI_PROMPT, WORKTREE_PROMPT, '# Color chips']) assert.ok(!brief.includes(block));
  const own = await text(orchestrator.promptFile);
  // The orchestrator asks with ask_user cards and works in a folder of its own: no forms, no file links either.
  for (const block of [FILE_PROMPT, UI_PROMPT, WORKTREE_PROMPT, '# Color chips']) assert.ok(!own.includes(block));
  const all = await text(plain.promptFile);
  assert.ok(all.includes(WORKTREE_PROMPT) && all.includes('# Color chips'), 'an ordinary chat is unchanged');
});

// docs/ORCHESTRATOR.md "역할": what an orchestrator never used is not loaded into it, and everyone else gets what they got.
test('an orchestrator gets only what it hands work out with; a runner and an ordinary chat keep every server and tool', async t => {
  const server = (name, extra = {}) => ({ name, command: 'node', args: [`${name}.mjs`], autoApprove: true, ...extra });
  const { prepare, chatRoot } = await setup(t, [server('orchestrator'), server('agent_bus'), server('ade_control', { disabledTools: ['ade_notify'] }), server('ade_feedback'), server('scheduler'), server('mooner_server'), server('plugin_maker'), server('map_factory')]);
  const start = async (id, role) => {
    const files = await prepare(await chatRoot(id), { chatId: id, projectId: 'p', agent: 'claude', mediaBlocks: true, busTag: 'tag', role });
    return { servers: Object.keys(JSON.parse(await readFile(files.mcpFile, 'utf8')).mcpServers), deny: JSON.parse(await readFile(files.settingsFile, 'utf8')).permissions?.deny ?? [], prompt: await readFile(files.promptFile, 'utf8') };
  };
  const orchestrator = await start('o', 'orchestrator'), runner = await start('r', 'runner'), plain = await start('c');
  assert.deepEqual(orchestrator.servers, ['orchestrator', 'agent_bus', 'ade_control', 'ade_feedback']);
  for (const tool of ['Artifact', 'ArtifactComments', 'ArtifactData', 'AskUserQuestion', 'ReportFindings', 'Skill', 'mcp__agent_bus__merge_my_worktree', 'mcp__agent_bus__integrate_worktrees', 'mcp__agent_bus__merge_check', 'mcp__agent_bus__worktree_diff', 'mcp__agent_bus__worktree_status', 'mcp__ade_control__ade_restart', 'mcp__ade_control__ade_notify']) assert.ok(orchestrator.deny.includes(tool), tool);
  assert.ok(!orchestrator.deny.includes('mcp__agent_bus__send_message') && !orchestrator.deny.includes('mcp__agent_bus__list_peers'), 'it still talks to other orchestrators');
  assert.ok(!orchestrator.prompt.includes(MEDIA_PROMPT));
  for (const other of [runner, plain]) {
    assert.equal(other.servers.length, 8);
    assert.deepEqual(other.deny, ['mcp__ade_control__ade_notify'], 'only what the user turned off');
    assert.ok(other.prompt.startsWith(MEDIA_PROMPT));
  }
});

test('a chat with the scheduler tools gets no scheduler prompt lines and no Bash hook: a runner keeps only its write guard', async t => {
  const scheduler = { name: 'scheduler', command: 'node', args: ['mcp.mjs', '--port', '1'], autoApprove: true };
  const { dataRoot, chatRoot } = await setup(t, [scheduler]);
  const prepare = chatLaunchFiles(dataRoot);
  const files = await prepare(await chatRoot('a'), { chatId: 'a', projectId: 'p', agent: 'claude', cwd: '/p', interactiveUi: true });
  assert.equal(await readFile(files.promptFile, 'utf8'), UI_PROMPT);
  const matchers = async (context, id) => {
    const made = await prepare(await chatRoot(id), { chatId: id, projectId: 'p', agent: 'claude', cwd: '/p', interactiveUi: true, ...context });
    return (JSON.parse(await readFile(made.settingsFile, 'utf8')).hooks?.PreToolUse ?? []).map(entry => entry.matcher);
  };
  assert.deepEqual(await matchers({}, 'b'), []);
  assert.deepEqual(await matchers({ role: 'runner', guardRoots: ['/p'] }, 'c'), ['Edit|Write|MultiEdit|NotebookEdit']);
});
