import os from 'node:os';
import path from 'node:path';
import { effortOf } from './agent-settings.js';
import { EFFORTS, PERMISSION_MODES, uiPermissionMode } from './chat-claude.js';
import { samePath } from './agent-accounts.js';
import { readSettingsFile } from './settings-file.js';

// What a plain `claude` would start with: the user's settings.json, then the project's .claude/settings.json and settings.local.json (later wins).
// A new chat passes no --model/--effort/--permission-mode, so the CLI applies these itself; this read only lets the status line show the same values
// before the first init event. Nothing is stored by this app. Managed (enterprise) settings are not read, as in claude-auto-compact.js.
// `concrete(model)`: the model an alias stands for; Claude Code keeps an effort per model. `own`: the model a chat was put on itself, instead of the default:
// the effort is then the one saved for that model.
// `settingsDir`: the CLI folder ADE's Settings read and write. An account signed in in another CLI folder runs with that folder's settings.json, which Settings
// never touch: what the user set there as the default for new chats goes before what that folder says, or its chats open on the account's own default model.
// A chat in the home folder: ~/.claude/settings.json is then a "project" file to the CLI and wins over the folder in use when that is another one (CLAUDE_CONFIG_DIR).
// It is the user's file of a folder no longer in use, not a project's, so a model left there must not beat Settings: it only fills in what they leave open.
export async function readClaudeDefaults(configDir, cwd, env = process.env, concrete = model => model, own = null, settingsDir = null) {
  const found = {}, layers = [], shared = cwd ? [path.join(cwd, '.claude', 'settings.json')] : [], atHome = cwd && samePath(cwd, os.homedir());
  for (const file of [...atHome ? shared : [], path.join(configDir, 'settings.json'), ...settingsDir && !samePath(settingsDir, configDir) ? [path.join(settingsDir, 'settings.json')] : [], ...atHome ? [] : shared, ...cwd ? [path.join(cwd, '.claude', 'settings.local.json')] : []]) {
    const parsed = await readSettingsFile(file);
    if (!parsed) continue; // missing or broken file
    if (typeof parsed?.model === 'string' && parsed.model) found.model = parsed.model;
    layers.push(parsed);
    if (typeof parsed?.permissions?.defaultMode === 'string') found.permissionMode = parsed.permissions.defaultMode;
  }
  const runs = own ?? found.model;
  for (const layer of layers) found.effort = effortOf(layer, runs, concrete(runs)) ?? found.effort;
  for (const layer of layers) if (typeof layer.env?.CLAUDE_CODE_EFFORT_LEVEL === 'string') found.effort = layer.env.CLAUDE_CODE_EFFORT_LEVEL;
  if (env.CLAUDE_CODE_EFFORT_LEVEL) found.effort = env.CLAUDE_CODE_EFFORT_LEVEL;
  const mode = found.permissionMode ? uiPermissionMode(found.permissionMode) : null;
  return {
    model: found.model ?? null,
    effort: EFFORTS.includes(found.effort) ? found.effort : null,
    permissionMode: PERMISSION_MODES.includes(mode) ? mode : null,
  };
}
