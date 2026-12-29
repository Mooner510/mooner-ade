import fs from 'node:fs/promises';
import path from 'node:path';
import { ATTRIBUTION_OFF } from './agent-signature.js';
import { ARTIFACT_DENY } from './artifact-account.js';
import { LEAN_SETTINGS, syncedOffSettings } from './claude-lean.js';
import { claudeMemorySettings } from './claude-memory.js';
import { chatPrompt } from './chat-prompt.js';
import { sideGuardSettings } from './side-guard.js';
import { guardSettings } from './orchestration/write-guard.js';
import { writeIfChanged, writeShared } from './file-util.js';
import { chatMcpServers, deniedMcpTools, mcpHttpHeaders, mcpHttpServer } from './terminal-sessions.js';

// The same plugin MCP servers the terminals give `claude`, passed as a --mcp-config file next to the chat's transcript (a server that answers over HTTP
// on this PC is given as a URL, so the chat starts no process for it; the others as a stdio command), and
// the plugin tools the user turned off as deny rules in a --settings file.
// A built-in plugin's server (the agent bus) also gets the chat it serves (ADE_CHAT_*) and its tools are allowed without a prompt.
// Every (re)start of a chat's child calls this, so nothing is written that is already there: the prompt and the settings live once, content-named, in a
// folder shared by all chats (a chat on the agent bus has its own prompt, it carries the chat's secret bus tag); only the MCP file (it carries the chat's ADE_CHAT_* ids) stays per chat, and is
// rewritten only when its content changed (the agent bus port/token change with each app start).
// Claude ends a tool call that has been silent for 5 minutes on an HTTP server (30 minutes on a stdio one), and a built-in tool can wait that long for a person
// (the feedback dialog waits up to 15 minutes). The per-server `timeout` raises both the silence limit and the call's own, to what stdio always had.
export const HTTP_TOOL_TIMEOUT_MS = 30 * 60_000;

// A chat of the orchestration mode starts every shell command in its own folder. Without it a runner that once cd'd somewhere no longer trusts where
// its shell is and puts `cd "<its whole worktree path>"` in front of every command after that (measured: 56 of 67 commands in one runner).
export const ROLE_ENV = Object.freeze({ CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1' });
// An orchestrator has no file tools, but the CLI's own memory tells the model to write notes into a memory folder with them: those notes could never be
// written and are per orchestrator anyway. What an orchestrator keeps goes to its ledger and the user's standing rules (orchestration/rules.js).
export const roleSettings = role => role === 'runner' ? { env: { ...ROLE_ENV } } : role === 'orchestrator' ? { env: { ...ROLE_ENV }, autoMemoryEnabled: false } : {};
// An orchestrator gives the work to runners and answers from what its tools say (docs/ORCHESTRATOR.md "역할"). Asked in words only, it still ran
// shells, read mail and wrote code itself; these tools are taken from it. Read goes too (about 1.0k tokens of the 31.9k it starts with): the images the user attaches reach it as image blocks of the message itself, and a file is for a runner to read. It also loads only
// ADE's MCP servers (`--strict-mcp-config`): the user's own servers (mail, wiki, trackers) are for the runners.
export const ORCHESTRATOR_DENY = Object.freeze(['Bash', 'PowerShell', 'BashOutput', 'KillShell', 'Monitor', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch',
  // Work it would start itself instead of a runner: subagents and workflows, worktrees, and its own timers (the queue, queue_add, is the orchestrator's).
  'Agent', 'Task', 'Workflow', 'SendMessage', 'ListAgents', 'TaskStop', 'TaskOutput', 'EnterWorktree', 'ExitWorktree', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'DesignSync',
  // Outward actions a real run still showed it (CLI 2.1.335): cloud agents, publishing a plugin or a guide.
  'RemoteTrigger', 'PublishPlugin', 'ShareOnboardingGuide',
  // Weight it never used (measured 2026-12-16: about 22k of the 62k tokens a session started with): the Artifact tools, the CLI's own question card (it asks
  // with ask_user), code review findings, and skills (with no shell or files there is nothing to run them with; denying the tool takes their list too).
  'Artifact', 'ArtifactComments', 'ArtifactData', 'AskUserQuestion', 'ReportFindings', 'Skill',
  // Names it never called (954 turns, 2026-12) that still sat in its list of tools to search for, a line each: plan mode (its permission modes exclude it), a push to
  // the user's phone, SendToProject (work for another project is a runner's), a background MCP task check.
  'EnterPlanMode', 'ExitPlanMode', 'PushNotification', 'SendToProject', 'SendToProjectContext', 'McpTaskCheck']);

// `syncedOff()`: whether the setting "계정 동기 플러그인·스킬" is off, read at every start (claude-lean.js syncedOffSettings).
// `preload(context)`: { <server name>: [tool names] } this chat uses on every turn (a scheduler run's AI session: its issue tools), loaded with the
// session instead of searched for first. Only a server reached over HTTP can be told (the X-Ade-Preload header).
// `artifacts`: the server a chat makes its artifacts with when they are all kept on another account than the one it runs on (artifact-account.js), or null.
// `roles(context)`: the server it hands work to other accounts with (account-roles.js), or null.
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
export function chatLaunchFiles(dataRoot, { syncedOff = () => false, preload = () => null, artifacts = null, roles = () => null } = {}) {
  const shared = path.join(dataRoot, 'launch');
  return async function prepare(root, context) {
    const wanted = preload(context) ?? {}, pages = artifacts?.server(context) ?? null;
    const servers = [...chatMcpServers(context), pages, roles(context)].filter(Boolean).map(server => {
      const names = Array.isArray(wanted[server.name]) ? wanted[server.name].filter(name => typeof name === 'string' && TOOL_NAME.test(name)) : [];
      return names.length ? { ...server, preload: names } : server;
    });
    // Copies older versions left in the chat's own folder are no longer read.
    await Promise.all(['ade-ui-prompt.md', 'claude-settings.json'].map(name => fs.rm(path.join(root, name), { force: true }).catch(() => {})));
    // The chat instructions travel as a file so the argv stays short and a resumed session gets the same text.
    const prompt = chatPrompt(context.interactiveUi, context.fileLinks, context.agent, context.mediaBlocks, context.colorChips, context.worktreeGuide, servers.some(server => server.name === 'agent_bus') ? context.busTag : undefined, context.role, context.adopted === true, { inMessage: context.tagIn === 'message', pack: context.packPrompt });
    const promptFile = prompt ? await writeShared(shared, 'ade-ui-prompt', '.md', prompt) : undefined;
    // `context.guardRoots`: a runner's write guard (orchestration/write-guard.js), a hook that makes a file tool ask before it writes outside these folders.
    // `context.compactSettings`: the chat's own auto compact window (a runner's, claude-auto-compact.js chatCompactSettings); the CLI reads this file after the user's settings.
    // The settings file always exists: it also tells Claude not to sign the user's commits and PRs (see agent-signature.js), and a lean chat lists fewer skills (claude-lean.js).
    const denied = deniedMcpTools(servers), allowed = servers.filter(server => server.autoApprove).map(server => `mcp__${server.name}`);
    // Kept on one account: the CLI's own Artifact tools would publish on the account this chat runs on, also when the user's environment turns them on.
    const deny = [...denied, ...(context.role === 'orchestrator' ? ORCHESTRATOR_DENY : artifacts?.away(context.account) ? ARTIFACT_DENY : [])];
    const permissions = { ...(allowed.length && { allow: allowed }), ...(deny.length && { deny }) };
    // A runner has the write guard's hook, a side chat the one that lets it only read (side-guard.js).
    const hooks = (context.side ? sideGuardSettings() : guardSettings(context.guardRoots)).hooks?.PreToolUse ?? [];
    const synced = syncedOff() ? await syncedOffSettings(context.configDir).catch(() => ({})) : {};
    const lean = context.leanContext ? LEAN_SETTINGS : {};
    const memory = await claudeMemorySettings({ home: context.accountHome, configDir: context.configDir, cwd: context.cwd }).catch(() => ({}));
    const skillOverrides = { ...lean.skillOverrides, ...synced.skillOverrides };
    const settingsFile = await writeShared(shared, 'claude-settings', '.json', JSON.stringify({ ...ATTRIBUTION_OFF, ...lean, ...memory, ...(Object.keys(skillOverrides).length && { skillOverrides }), ...(synced.enabledPlugins && { enabledPlugins: synced.enabledPlugins }), ...(Object.keys(permissions).length && { permissions }), ...context.compactSettings, ...(hooks.length && { hooks: { PreToolUse: hooks } }), ...roleSettings(context.role) }));
    const strict = context.role === 'orchestrator' ? { strictMcp: true } : {};
    if (!servers.length) return { settingsFile, promptFile, ...strict };
    const mcpFile = path.join(root, 'claude-mcp.json');
    await writeIfChanged(mcpFile, JSON.stringify({ mcpServers: Object.fromEntries(servers.map(server => [server.name, mcpHttpServer(server) ? { type: 'http', url: server.http.url, headers: mcpHttpHeaders(server), timeout: HTTP_TOOL_TIMEOUT_MS } : { type: 'stdio', command: server.command, args: server.args, ...(server.env && { env: server.env }) }])) }));
    return { mcpFile, settingsFile, promptFile, ...strict };
  };
}
