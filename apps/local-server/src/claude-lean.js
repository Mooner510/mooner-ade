import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// What ADE leaves out of a Claude chat's starting context: parts Claude Code adds to every session that an ADE chat cannot use or rarely needs.
// Measured with `claude -p` usage on Windows (2026-12-01): about 4k tokens for the skill list below and 3.7k for the PowerShell tool, in every chat.
// A chat gets this from its first start on (`leanContext` in its meta) and keeps it, so an older chat's prompt cache is not broken by an update.

// Skills listed with their full description in every session. Those whose tools never exist in an ADE chat (the desktop app's browser pane and
// computer use) are hidden; the others keep only their name: the model can still call them by name and the user can still type /name.
export const LEAN_SKILLS = Object.freeze({
  'built-in-browser': 'off', 'computer-use': 'off',
  'chrome-browser': 'name-only', 'claude-api': 'name-only', dataviz: 'name-only', 'deep-research': 'name-only', docs: 'name-only', docx: 'name-only',
  'google-workspace': 'name-only', 'import-memory': 'name-only', morning: 'name-only', pdf: 'name-only', pptx: 'name-only', 'setup-writing-style': 'name-only', xlsx: 'name-only'
});
export const LEAN_SETTINGS = Object.freeze({ skillOverrides: LEAN_SKILLS });

const readJson = async file => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; } };

// The services linked to the user's claude.ai account (Figma, Google Docs, ...) load into every Claude session: a connection each, and their tool names in the context. The setting
// "claude.ai 커넥터" (`claudeAiConnectors`) turns them off for ADE's Claude chats; `claude mcp list` on 2.1.341 drops all nine of them with this variable. On adds nothing,
// so a value the user set in their own environment still counts. Not part of `leanContext`: that is kept per chat from its first start, this one is the user's choice and
// is read at every start (a running chat takes it at its next start, which changes its tool list once).
export const claudeAiConnectorsEnv = (agent, on) => agent === 'claude' && on === false ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } : {};

// Windows: Claude Code offers both a Bash (Git Bash) and a PowerShell tool. With Git Bash installed the Bash tool does the same work, so the PowerShell
// tool is turned off. Left alone when the user chose for themselves (the variable in the environment or in their settings' env), when Claude Code would
// have no Bash to fall back on, or when their sandbox backend runs PowerShell only (Claude Code refuses to start then).
export async function leanClaudeEnv({ platform = process.platform, env = process.env, shells = [], configDir, cwd, read = readJson } = {}) {
  if (platform !== 'win32' || env.CLAUDE_CODE_USE_POWERSHELL_TOOL !== undefined) return {};
  if (!env.CLAUDE_CODE_GIT_BASH_PATH && !shells.some(shell => shell.id === 'gitbash')) return {};
  const dir = configDir || env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const files = [path.join(dir, 'settings.json'), ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : [])];
  for (const settings of await Promise.all(files.map(read))) {
    if (settings?.env?.CLAUDE_CODE_USE_POWERSHELL_TOOL !== undefined) return {};
    const backend = settings?.sandbox?.windows?.backend;
    if (backend !== undefined && backend !== 'sandboxuser') return {};
  }
  return { CLAUDE_CODE_USE_POWERSHELL_TOOL: '0' };
}

// What the user's claude.ai account hands every Claude Code session on its own (the user installed nothing on this PC): the plugins and skills it keeps synced in
// `<config>/plugins/synced/<account>/<id>/` and `<config>/skills/synced/<account>/<skill>/` (`claude plugin list`: "Synced from claude.ai"; claude.ai/customize/plugins/yours
// and /customize/skills). A plugin brings its skills and its own MCP servers (`plugin:engineering:slack`, ...): none of that is a "claude.ai connector", so
// ENABLE_CLAUDEAI_MCP_SERVERS does not touch it. The setting "계정 동기 플러그인·스킬" (`claudeSyncedPlugins`) turns it off for ADE's Claude chats:
// the plugins as `enabledPlugins["<name>@synced"] = false` and the skills as `skillOverrides["<skill>"] = "off"`, in the chat's --settings file. The CLI has no wildcard
// for either (`*@synced` was tried, 2.1.346), so the names are read from what the account synced; an account's first start, before its sync has landed, still loads them.
// A skill name hides a skill of the same name of the user's own too: that is the price of the one switch.
const dirs = async dir => (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => entry.name);

export async function syncedOffSettings(configDir, { read = readJson } = {}) {
  if (!configDir) return {};
  const plugins = new Set(), skills = new Set();
  const pluginRoot = path.join(configDir, 'plugins', 'synced'), skillRoot = path.join(configDir, 'skills', 'synced');
  for (const account of await dirs(pluginRoot)) {
    for (const plugin of await dirs(path.join(pluginRoot, account))) {
      const name = (await read(path.join(pluginRoot, account, plugin, '.claude-plugin', 'plugin.json')))?.name;
      if (typeof name === 'string' && /^[\w.-]+$/.test(name)) plugins.add(name);
    }
  }
  for (const account of await dirs(skillRoot)) {
    for (const skill of (await read(path.join(skillRoot, account, 'manifest.json')))?.skills ?? []) {
      const name = skill?.skillId || skill?.name;
      if (typeof name === 'string' && /^[\w.:-]+$/.test(name)) skills.add(name);
    }
  }
  return {
    ...(plugins.size && { enabledPlugins: Object.fromEntries([...plugins].sort().map(name => [`${name}@synced`, false])) }),
    ...(skills.size && { skillOverrides: Object.fromEntries([...skills].sort().map(name => [name, 'off'])) })
  };
}
