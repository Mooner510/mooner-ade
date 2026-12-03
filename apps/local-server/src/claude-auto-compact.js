import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readSettingsFile } from './settings-file.js';

// Auto Compact: Claude summarizes the conversation as context approaches a configured window (smaller than the model max).
// Settings layers match claude-cache.js: global configDir, then cwd/.claude/*. Managed settings are not read.
export function parseTokenAmount(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value);
  const text = String(value).trim().toLowerCase();
  if (!text || text === 'off' || text === 'false' || text === '0') return null;
  if (text === 'auto') return 'auto';
  const match = /^(\d+(?:\.\d+)?)([km])?$/.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2] === 'm' ? 1_000_000 : match[2] === 'k' ? 1000 : 1;
  return Math.round(amount * unit);
}

export function modelSettingsFor(model, settings) {
  if (!model || !settings?.modelSettings || typeof settings.modelSettings !== 'object') return null;
  const map = settings.modelSettings;
  if (map[model]) return map[model];
  // The CLI matches the canonical name against the [1m] spelling too (writeAutoCompact saves under the name without it).
  const bare = model.replace(/\[[^\]]*\]$/, '');
  if (bare !== model && map[bare]) return map[bare];
  const keys = Object.keys(map).sort((a, b) => b.length - a.length);
  const hit = keys.find(key => bare === key || bare.startsWith(`${key}-`));
  return hit ? map[hit] : null;
}

// The two switches that turn the CLI's auto compact off (settings.autoCompactEnabled, or DISABLE_AUTO_COMPACT in the env / settings env).
export const autoCompactDisabled = (settings = {}, env = {}) => settings.autoCompactEnabled === false || ['1', 'true'].includes(String(env.DISABLE_AUTO_COMPACT ?? process.env.DISABLE_AUTO_COMPACT).toLowerCase());

// Returns null when auto compact is off, set to "auto", or the effective window matches the max (gauge would duplicate the full window).
// "auto" is Claude Code's own call (it tunes the window per model, account and experiment, ~90% of a 1M model), so ADE neither guesses a window
// nor hands one to the CLI: the gauge stays on the model's full window, like a session that never set a window.
// `chatWindow`: the chat's own window (a runner's, set by its orchestrator; 0 turns auto compact off for that chat). It comes before the settings,
// because ADE hands it to the CLI in the chat's --settings file, which the CLI reads last (chatCompactSettings).
export function resolveAutoCompact({ settings = {}, env = {}, model, maxWindow = 200_000, chatWindow }) {
  const get = key => env[key] ?? process.env[key];
  const max = Number.isFinite(maxWindow) && maxWindow > 0 ? maxWindow : 200_000;
  if (chatWindow !== undefined && chatWindow !== null) {
    const own = chatCompactSettings(chatWindow);
    if (autoCompactDisabled({}, env) || own.autoCompactEnabled === false || !own.autoCompactWindow || own.autoCompactWindow >= max) return null; // off, or at the model's full window: the CLI's own call
    return { window: own.autoCompactWindow, maxWindow: max, auto: false, source: 'chat' };
  }
  if (autoCompactDisabled(settings, env)) return null;
  let raw = get('CLAUDE_CODE_AUTO_COMPACT_WINDOW') ?? settings.autoCompactWindow;
  const perModel = modelSettingsFor(model, settings);
  if (perModel?.autoCompactWindow != null) raw = perModel.autoCompactWindow;
  const parsed = parseTokenAmount(raw ?? 'auto');
  if (parsed === null) return null;
  if (parsed === 'auto') return null;
  const window = Math.min(max, parsed);
  if (window >= max) return null;
  let source = 'settings';
  if (perModel?.autoCompactWindow != null) source = 'modelSettings';
  else if (get('CLAUDE_CODE_AUTO_COMPACT_WINDOW')) source = 'env';
  return { window, maxWindow: max, auto: false, source };
}

// The window the running CLI itself works with, from its answer to the `get_context_usage` control request (no model call; it works mid-turn). It is the
// only place that knows an "auto" window: Claude Code tunes it per model, account and experiment (a patch can move it, e.g. to 400k, with the settings
// file still saying "auto"). `maxTokens` is the window the compact threshold is taken from; `autocompactSource` is where it came from
// ("env", "settings", "experiment", "model-default", ...). Returns undefined for an answer that cannot be read, null when auto compact is off or the
// window is the model's whole window (the gauge would duplicate it), else the window the gauge is drawn against.
export function compactFromContextUsage(usage, maxWindow) {
  if (!usage || typeof usage !== 'object') return undefined;
  const window = Number(usage.maxTokens);
  if (!Number.isFinite(window) || window <= 0) return undefined;
  if (usage.isAutoCompactEnabled === false) return null;
  // The CLI's window cannot exceed the model's: a guess below it (an alias before the first reply) gives way.
  const max = Math.max(Number.isFinite(maxWindow) && maxWindow > 0 ? maxWindow : 0, window);
  if (window >= max) return null;
  const source = typeof usage.autocompactSource === 'string' ? usage.autocompactSource : 'cli';
  return { window: Math.round(window), maxWindow: max, auto: source !== 'env' && source !== 'settings', source };
}

export async function readClaudeSettingsLayers(configDir, cwd) {
  const settings = {}, env = {};
  for (const file of [path.join(configDir, 'settings.json'), ...cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : []]) {
    const parsed = await readSettingsFile(file);
    if (!parsed || typeof parsed !== 'object') continue; // missing or broken file
    // nosemgrep: javascript.lang.security.insecure-object-assign.insecure-object-assign -- JSON from the app's own settings file into a local plain object
    Object.assign(settings, parsed);
    // nosemgrep: javascript.lang.security.insecure-object-assign.insecure-object-assign -- JSON from the app's own settings file into a local plain object
    Object.assign(env, parsed.env);
  }
  return { settings, env };
}

export async function readAutoCompact(configDir, cwd, model, maxWindow, chatWindow) {
  const { settings, env } = await readClaudeSettingsLayers(configDir, cwd);
  return resolveAutoCompact({ settings, env, model, maxWindow, chatWindow });
}

// The CLI takes a window of 100k tokens or more.
export const CLI_MIN_WINDOW = 100_000;
// What a chat's own window puts into its --settings file (chat-launch-files.js): nothing when the chat has none, the switch that turns auto
// compact off for 0, and otherwise the window. The window is handed over whatever the model: the CLI caps one above the model's own at that window by
// itself (checked with the real CLI: 2M on a 1M model compacts as at 1M), while ADE's idea of the model's window is only a guess until the first reply
// (an alias fell back to 200k, and a runner on a 1M model started without its 388k).
export function chatCompactSettings(chatWindow) {
  if (chatWindow === undefined || chatWindow === null || !Number.isFinite(chatWindow) || chatWindow < 0) return {};
  if (chatWindow === 0) return { autoCompactEnabled: false };
  return { autoCompactEnabled: true, autoCompactWindow: Math.max(CLI_MIN_WINDOW, Math.round(chatWindow)) };
}

// What the CLI's own /autocompact saves: modelSettings[<canonical model>].autoCompactWindow in the user settings file ("auto" or 100k–1M tokens).
// With no model known yet the top-level autoCompactWindow is used. Returns the value written.
// The range is the CLI's own (100k–1M), not the model's window: the window is only a guess until the catalog or a reply arrives (it fell back to 200k and
// refused 350k on 1M models), and resolveAutoCompact already caps a larger value at the real window.
export async function writeAutoCompact(configDir, model, value) {
  const parsed = parseTokenAmount(value);
  if (parsed === null) throw new Error('auto 또는 토큰 수(예: 350k, 500000)를 입력하세요.');
  if (parsed !== 'auto' && (parsed < 100_000 || parsed > 1_000_000)) throw new Error(`창 크기는 100k ~ 1000k 토큰 사이여야 합니다. (입력값 ${Math.round(parsed / 1000)}k)`);
  const file = path.join(configDir, 'settings.json');
  let settings = {};
  try { settings = JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw new Error('settings.json을 읽지 못해 바꾸지 않았습니다. 파일이 올바른 JSON인지 확인하세요.'); }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('settings.json 형식이 올바르지 않아 바꾸지 않았습니다.');
  const key = typeof model === 'string' ? model.replace(/\[[^\]]*\]$/, '') : '';
  if (key) settings.modelSettings = { ...settings.modelSettings, [key]: { ...settings.modelSettings?.[key], autoCompactWindow: parsed } };
  else settings.autoCompactWindow = parsed;
  await fs.mkdir(configDir, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`);
  await fs.rename(temp, file);
  return parsed;
}
