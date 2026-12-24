import fs from 'node:fs/promises';
import path from 'node:path';
import { PERMISSION_MODES, uiPermissionMode } from './chat-claude.js';
import { isTrusted } from './mcp-trust.js';
import { DEFAULT_K, MAX_K, MIN_K, validMinK } from './chat-idle-compact.js';
import { CACHE_TTLS } from './agent-accounts.js';
import { SOURCE_MARK } from './claude-home.js';
import { fault, serial } from './files.js';
import { editClaudeSettings, replaceFile } from './settings-file.js';

const OLD_DEFAULT_K = 200; // what ADE's own setting held when nobody had changed it: not a choice to carry over (adopt)

// The settings ADE and the CLIs both have. There is one value of each, in the CLI's own user file (Claude Code: settings.json, Codex: config.toml): ADE's
// Settings read and write that file, a pick in a chat saves there like the CLI's own /model and /effort do, and a change made with the CLI or by hand shows
// in ADE a moment later (watch). ADE keeps no copy, so there is nothing to follow or to override.
//   agent-settings.json (this app's) only holds what makes that safe: when the permission mode last changed (a mode last picked in a project gives way to a
//   newer default), and the stricter mode ADE had before the two became one.
const FILES = { claude: 'settings.json', codex: 'config.toml' };
const LEVEL = /^[a-z]{2,12}$/, MODEL = /^[\w.\[\]/:-]{1,100}$/, MCP_NAME = /^[\w.-]{1,200}$/;
// What Claude Code can keep as a default (`max` is for one session only: the CLI saves nothing for it).
export const SAVED_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const START_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
const bare = model => typeof model === 'string' ? model.replace(/\[[^\]]*\]$/, '') : '';
const isOff = value => ['0', 'false', 'off', 'no'].includes(String(value).toLowerCase());
const isOn = value => value !== undefined && value !== null && value !== '' && !isOff(value);

// Effort is kept per model: Claude Code saves it under the model it is on (an alias such as "opus" is read too). The one top-level `effortLevel` is the
// older place, which the models from Opus/Sonnet/Haiku 5.5 and Fable 5.2 on no longer read.
// While the model behind an alias is not known (no model list yet), the newest one of that family with a saved value stands for it.
const savedFor = (map, name) => {
  if (!/^[a-z]+$/.test(name)) return name;
  const rank = key => { const [major, minor = 0] = key.slice(name.length + 8).split('-').map(Number); return major * 100 + minor; };
  return Object.keys(map).filter(key => key.startsWith(`claude-${name}-`) && /^\d+(-\d{1,2})?$/.test(key.slice(name.length + 8)) && map[key]?.effortLevel).sort((a, b) => rank(b) - rank(a))[0] ?? name;
};
export function effortOf(settings, model, concrete = model) {
  const map = settings?.modelSettings && typeof settings.modelSettings === 'object' ? settings.modelSettings : {};
  for (const key of [savedFor(map, bare(concrete)), bare(model)]) if (key && SAVED_EFFORTS.includes(map[key]?.effortLevel)) return map[key].effortLevel;
  const known = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(bare(concrete)), version = known ? Number(known[2]) + Number(known[3] ?? 0) / 10 : 0;
  if (known && version >= (known[1] === 'fable' ? 5.2 : 5.5)) return null;
  return SAVED_EFFORTS.includes(settings?.effortLevel) ? settings.effortLevel : null;
}

const trustRule = entry => `mcp__${entry.server}${entry.tool ? `__${entry.tool}` : ''}`;
function trustEntry(rule) {
  const match = /^mcp__(.+?)(?:__(.+))?$/.exec(typeof rule === 'string' ? rule : '');
  if (!match || !MCP_NAME.test(match[1]) || (match[2] && match[2] !== '*' && !MCP_NAME.test(match[2]))) return null;
  return { server: match[1], ...(match[2] && match[2] !== '*' && { tool: match[2] }) };
}

export function readClaudeValues(settings = {}) {
  const env = settings.env && typeof settings.env === 'object' ? settings.env : {}, mode = settings.permissions?.defaultMode;
  const ttl = isOn(env.FORCE_PROMPT_CACHING_5M) ? '5m' : ['5m', '1h'].includes(settings.promptCacheTtl) ? settings.promptCacheTtl : isOn(env.ENABLE_PROMPT_CACHING_1H) ? '1h' : 'auto';
  const tokens = Number.parseInt(env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS, 10);
  return {
    model: typeof settings.model === 'string' && settings.model ? settings.model : null,
    effort: typeof settings.effortLevel === 'string' ? settings.effortLevel : null,
    efforts: Object.fromEntries(Object.entries(settings.modelSettings && typeof settings.modelSettings === 'object' ? settings.modelSettings : {}).filter(([, value]) => SAVED_EFFORTS.includes(value?.effortLevel)).map(([key, value]) => [key, value.effortLevel])),
    permissionMode: typeof mode === 'string' && mode ? uiPermissionMode(mode) : null,
    cacheTtl: ttl,
    connectors: settings.disableClaudeAiConnectors !== true && !(env.ENABLE_CLAUDEAI_MCP_SERVERS !== undefined && isOff(env.ENABLE_CLAUDEAI_MCP_SERVERS)),
    // null: neither says anything. ADE then leaves its chats alone, as before.
    idleCompact: typeof settings.idleCompaction === 'boolean' ? settings.idleCompaction : null,
    idleCompactMinK: tokens > 0 ? Math.min(MAX_K, Math.max(MIN_K, Math.round(tokens / 1000))) : DEFAULT_K,
    trusted: (Array.isArray(settings.permissions?.allow) ? settings.permissions.allow : []).map(trustEntry).filter(Boolean)
  };
}

function setEnv(settings, name, value) {
  const env = { ...settings.env };
  if (value === undefined) delete env[name]; else env[name] = value;
  if (Object.keys(env).length) settings.env = env; else delete settings.env;
}
// `patch.effort` is saved for `patch.effortModel` (the concrete id where it is known), else for the model the file names, else at the top level.
export function writeClaudeValues(settings, patch) {
  if (patch.model !== undefined) { if (patch.model === null) delete settings.model; else settings.model = patch.model; }
  if (patch.effort !== undefined) {
    const map = { ...settings.modelSettings }, key = savedFor(map, bare(patch.effortModel) || bare(settings.model));
    // The value goes to one key: an entry under the family's alias ("opus") would answer for the model too.
    for (const name of new Set([key, /^claude-([a-z]+)-/.exec(key)?.[1]])) if (name && map[name] && typeof map[name] === 'object') { const { effortLevel, ...rest } = map[name]; if (Object.keys(rest).length) map[name] = rest; else delete map[name]; }
    if (key && patch.effort) map[key] = { ...map[key], effortLevel: patch.effort };
    if (Object.keys(map).length) settings.modelSettings = map; else delete settings.modelSettings;
    if (!key && patch.effort) settings.effortLevel = patch.effort; else if (!patch.effort) delete settings.effortLevel;
  }
  if (patch.permissionMode !== undefined) settings.permissions = { ...settings.permissions, defaultMode: patch.permissionMode };
  if (patch.cacheTtl !== undefined) {
    for (const name of ['FORCE_PROMPT_CACHING_5M', 'ENABLE_PROMPT_CACHING_1H']) setEnv(settings, name, undefined);
    // Both, as the choice always covered the whole chat: the conversation and its subagents.
    for (const name of ['promptCacheTtl', 'subagentPromptCacheTtl']) if (patch.cacheTtl === 'auto') delete settings[name]; else settings[name] = patch.cacheTtl;
  }
  if (patch.connectors !== undefined) { setEnv(settings, 'ENABLE_CLAUDEAI_MCP_SERVERS', undefined); if (patch.connectors) delete settings.disableClaudeAiConnectors; else settings.disableClaudeAiConnectors = true; }
  if (patch.idleCompact !== undefined) settings.idleCompaction = patch.idleCompact;
  if (patch.idleCompactMinK !== undefined) setEnv(settings, 'CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS', String(patch.idleCompactMinK * 1000));
}

// Where the top-level statements and tables of a TOML file start: strings (also the multi-line ones) and brackets inside a value are skipped, so a line of a
// long text that looks like a key is not one. Enough to read and replace a string value without rewriting the user's file.
function tomlStatements(text) {
  const found = [];
  let table = '', at = 0;
  while (at < text.length) {
    const lead = /^[ \t\r\n]*/.exec(text.slice(at))[0].length;
    at += lead;
    if (at >= text.length) break;
    const start = at;
    let depth = 0, quote = '', equals = -1;
    for (; at < text.length; at++) {
      const char = text[at];
      if (quote) {
        if (quote[0] === '"' && char === '\\') { at++; continue; }
        if (text.startsWith(quote, at)) { at += quote.length - 1; quote = ''; }
        else if (quote.length === 1 && char === '\n') quote = '';
        continue;
      }
      if (char === '"' || char === "'") { quote = text.startsWith(char.repeat(3), at) ? char.repeat(3) : char; at += quote.length - 1; continue; }
      if (char === '#') { const end = text.indexOf('\n', at); if (equals < 0 || depth === 0) { at = end < 0 ? text.length : end; break; } at = end < 0 ? text.length : end; continue; }
      if (char === '=' && equals < 0 && text[start] !== '[') equals = at;
      else if (char === '[' || char === '{') depth++;
      else if (char === ']' || char === '}') depth--;
      else if (char === '\n' && depth <= 0) break;
    }
    const raw = text.slice(start, at);
    if (raw.startsWith('[')) { table = raw.replace(/#.*$/, '').trim().replace(/^\[+|\]+$/g, '').trim(); found.push({ table: true, name: table, start }); }
    else if (equals >= 0) found.push({ in: table, key: text.slice(start, equals).trim().replace(/^["']|["']$/g, ''), value: text.slice(equals + 1, at).trim(), start, end: at });
  }
  return found;
}
const tomlString = raw => { const text = /^("(?:[^"\\\n]|\\.)*"|'[^'\n]*')\s*(?:#.*)?$/.exec(raw ?? '')?.[1]; if (!text) return null; if (text[0] === "'") return text.slice(1, -1); try { return JSON.parse(text); } catch { return null; } };
// An older config names a profile whose values win over the top level: the value in use is read there, and saved there.
function tomlPlace(all, key) {
  const profile = tomlString(all.find(item => item.in === '' && item.key === 'profile')?.value), table = profile ? all.find(item => item.table && [`profiles.${profile}`, `profiles."${profile}"`].includes(item.name))?.name : undefined;
  return (table && all.find(item => item.in === table && item.key === key)) || all.find(item => item.in === '' && item.key === key);
}
export function readCodexValues(text = '') {
  const all = tomlStatements(text), read = key => tomlString(tomlPlace(all, key)?.value) || null;
  return { model: read('model'), effort: read('model_reasoning_effort') };
}
export function writeCodexValue(text, key, value) {
  const all = tomlStatements(text), found = tomlPlace(all, key);
  if (found) {
    if (value === null) { const line = text.indexOf('\n', found.end); return text.slice(0, found.start) + (line < 0 ? '' : text.slice(line + 1)); }
    // A comment behind the value stays.
    const comment = /^(?:"(?:[^"\\\n]|\\.)*"|'[^'\n]*')(\s*#.*)$/.exec(found.value)?.[1] ?? '';
    return `${text.slice(0, found.start)}${key} = ${JSON.stringify(value)}${comment}${text.slice(found.end)}`;
  }
  if (value === null) return text;
  // A new key goes above the first table: below one it would belong to that table.
  const first = all.find(item => item.table)?.start ?? text.length, before = text.slice(0, first);
  return `${before}${before && !before.endsWith('\n') ? '\n' : ''}${key} = ${JSON.stringify(value)}\n${text.slice(first)}`;
}

const lstat = file => fs.lstat(file).catch(() => null);
const samePath = (a, b) => process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
// Windows: a Claude account's folder holds a copy of the shared settings file (claude-home.js). It used to be brought in line at the next start of
// a chat only; the newer of the two wins, at every look, so a change in either reaches the sessions that run on the other.
export async function alignCopies({ homes, folder, name }) {
  const shared = path.join(folder, name);
  let changed = false;
  for (const id of await fs.readdir(homes).catch(() => [])) {
    const home = path.join(homes, id), mark = await fs.readFile(path.join(home, SOURCE_MARK), 'utf8').catch(() => '');
    if (!mark.trim() || !samePath(mark.trim(), folder)) continue; // it follows another folder, or none yet
    const mine = await lstat(path.join(home, name)), theirs = await fs.stat(shared).catch(() => null);
    if (!mine?.isFile() || !theirs || Math.abs(mine.mtimeMs - theirs.mtimeMs) < 2) continue; // a link, or already the same version
    const [from, to, time] = mine.mtimeMs > theirs.mtimeMs ? [path.join(home, name), shared, mine] : [shared, path.join(home, name), theirs];
    const text = await fs.readFile(from, 'utf8').catch(() => null);
    if (text === null) continue;
    if (name.endsWith('.json')) try { JSON.parse(text); } catch { continue; } // being written
    if (await fs.readFile(to, 'utf8').catch(() => null) !== text) { await replaceFile(to, text); changed ||= to === shared; }
    await fs.utimes(to, time.atime, time.mtime).catch(() => {});
  }
  return changed;
}

// `folderOf(agent)`: the folder a plain CLI uses. `homes`: where the Claude accounts' own folders are. `onChange(agent)`: a value changed, here or outside.
export function createAgentSettings({ file, folderOf, homes = null, onChange = () => {}, every = 3000 }) {
  let record = { version: 2, permission: {} }, timer = null;
  const values = { claude: readClaudeValues(), codex: readCodexValues() }, queue = serial();
  const save = () => replaceFile(file, JSON.stringify(record));
  const pathOf = (agent, folder = folderOf(agent)) => path.join(folder, FILES[agent]);
  // Only a file that reads as it should replaces what is known: one that is being saved this moment must not look like settings that were taken away.
  async function readNow(agent) {
    let text = '';
    try { text = await fs.readFile(pathOf(agent), 'utf8'); } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return null; }
    if (agent === 'codex') return readCodexValues(text);
    try { const parsed = JSON.parse(text.replace(/^\uFEFF/, '') || '{}'); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? readClaudeValues(parsed) : null; } catch { return null; }
  }
  async function look(agent) {
    if (agent === 'claude' && homes && process.platform === 'win32') await alignCopies({ homes, folder: folderOf(agent), name: FILES[agent] }).catch(() => {});
    const next = await readNow(agent);
    if (!next || JSON.stringify(next) === JSON.stringify(values[agent])) return;
    values[agent] = next;
    if (agent === 'claude' && record.permission.seen !== next.permissionMode) {
      // The first look only learns what is there; a later difference is somebody's choice, and what ADE had before gives way to it.
      if (record.permission.seen !== undefined) record.permission = { seen: next.permissionMode, at: Date.now() };
      else record.permission.seen = next.permissionMode;
      await save().catch(() => {});
    }
    onChange(agent);
  }
  const refresh = agent => queue(() => agent ? look(agent) : look('claude').then(() => look('codex')));
  const api = {
    values: agent => values[agent] ?? null,
    refresh,
    // The mode a new Claude chat starts in: the CLI file's default, Bypass too. Claude Code's `dontAsk` is not one ADE has. With nothing set ADE's
    // chats start in auto, as they always did, while a plain CLI asks.
    startMode() {
      const mode = record.permission.kept ?? values.claude.permissionMode;
      return START_MODES.includes(mode) ? mode : 'auto';
    },
    // Whether a mode the user picked in a project at `at` still stands: not when the default was changed after it.
    pickStands: (at = 0) => (Number(at) || 0) >= (record.permission.at ?? 0),
    status() {
      const { claude, codex } = values;
      return { claude: { ...claude, startMode: api.startMode(), file: pathOf('claude') }, codex: { ...codex, file: pathOf('codex') } };
    },
    // `folder`: another folder than the plain CLI's, for a chat of a project whose .envrc names its own.
    set: (agent, patch, folder = folderOf(agent)) => queue(async () => {
      if (!FILES[agent] || !patch || typeof patch !== 'object') throw fault('INVALID_INPUT', '설정을 확인하세요.');
      const bad = () => { throw fault('INVALID_INPUT', '설정 값을 확인하세요.'); };
      if (patch.model !== undefined && patch.model !== null && !(typeof patch.model === 'string' && MODEL.test(patch.model))) bad();
      if (patch.effort !== undefined && patch.effort !== null && !(agent === 'claude' ? SAVED_EFFORTS.includes(patch.effort) : typeof patch.effort === 'string' && LEVEL.test(patch.effort))) bad();
      if (agent === 'codex') {
        const target = pathOf(agent, folder);
        let text = '';
        try { text = await fs.readFile(target, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        let next = text;
        if (patch.model !== undefined) next = writeCodexValue(next, 'model', patch.model);
        if (patch.effort !== undefined) next = writeCodexValue(next, 'model_reasoning_effort', patch.effort);
        if (next !== text) await replaceFile(target, next);
      } else {
        if (patch.effortModel !== undefined && patch.effortModel !== null && !(typeof patch.effortModel === 'string' && MODEL.test(patch.effortModel))) bad();
        if (patch.permissionMode !== undefined && !START_MODES.includes(patch.permissionMode)) bad();
        if (patch.cacheTtl !== undefined && !CACHE_TTLS.includes(patch.cacheTtl)) bad();
        for (const name of ['connectors', 'idleCompact']) if (patch[name] !== undefined && typeof patch[name] !== 'boolean') bad();
        if (patch.idleCompactMinK !== undefined && !validMinK(patch.idleCompactMinK)) bad();
        await editClaudeSettings(folder, settings => writeClaudeValues(settings, patch)).catch(error => { throw fault('INVALID_INPUT', error.message); });
        // The same mode picked again is a choice too: it ends what was kept, and the modes last picked in projects.
        if (patch.permissionMode !== undefined) { record.permission = { seen: patch.permissionMode, at: Date.now() }; await save(); }
      }
      await look(agent);
      return api.status();
    }),
    // "이 MCP 신뢰" / "이 도구 신뢰": the CLI's own allow rule, so the CLI does not even ask.
    trust: (entry, on) => queue(async () => {
      if (!entry || !MCP_NAME.test(entry.server ?? '') || entry.server.includes('__') || (entry.tool !== undefined && !MCP_NAME.test(entry.tool))) throw fault('INVALID_INPUT', '잘못된 MCP 이름입니다.');
      const wanted = { server: entry.server, ...(entry.tool !== undefined && { tool: entry.tool }) }, same = item => item && item.server === wanted.server && item.tool === wanted.tool;
      await editClaudeSettings(folderOf('claude'), settings => {
        const allow = Array.isArray(settings.permissions?.allow) ? settings.permissions.allow : [], has = allow.map(trustEntry);
        if (on ? isTrusted(has.filter(Boolean), wanted) : !has.some(same)) return;
        settings.permissions = { ...settings.permissions, allow: on ? [...allow, trustRule(wanted)] : allow.filter((_, index) => !same(has[index])) };
      }).catch(error => { throw fault('INVALID_INPUT', error.message); });
      await look('claude');
      return api.status();
    }),
    // Once, at the first start after ADE's own copies of these settings went away. What the user had set in ADE and the CLI has no word on is written to the
    // CLI's file; where both had one, the CLI's stands. A permission mode is never written: what differs stays in force for ADE's chats until either side is changed.
    // `old`: the app settings as saved.
    async adopt(old = {}, { cacheTtl = 'auto' } = {}) {
      await refresh();
      if (record.moved) return;
      // First, and on its own: whatever becomes of the rest, no chat may start in a looser mode than the one ADE had.
      if (!record.modeMoved) await queue(async () => {
        const mode = START_MODES.includes(old.chatDefaultPermission) ? old.chatDefaultPermission : old.chatDefaultPermission === 'cli' ? null : 'auto';
        record = { ...record, modeMoved: true, permission: { ...record.permission, seen: values.claude.permissionMode, ...(mode && mode !== api.startMode() && { kept: mode }) } };
        await save();
      });
      const { claude, codex } = values, patch = {}, level = SAVED_EFFORTS.includes(old.chatDefaultEffort) ? old.chatDefaultEffort : old.chatDefaultEffort === 'max' ? 'xhigh' : null;
      if (cacheTtl !== 'auto' && claude.cacheTtl === 'auto') patch.cacheTtl = cacheTtl;
      if (old.claudeAiConnectors === false && claude.connectors) patch.connectors = false;
      if (old.idleCompact === true && claude.idleCompact === null) { patch.idleCompact = true; if (validMinK(old.idleCompactMinK) && old.idleCompactMinK !== OLD_DEFAULT_K) patch.idleCompactMinK = old.idleCompactMinK; }
      if (Object.keys(patch).length) await api.set('claude', patch);
      if (level && !codex.effort) await api.set('codex', { effort: level });
      await queue(async () => { record = { ...record, moved: true, ...(level && !claude.effort && !Object.keys(claude.efforts).length && { effort: level }) }; await save(); });
    },
    // The rest of the move: Claude's effort belongs to a model, and which one a plain CLI starts with is only known from the CLI (`concrete()`: it takes a while).
    async adoptEffort(concrete) {
      const { effort } = record;
      if (!effort) return;
      const model = await concrete().catch(() => null);
      if (!model) return; // asked again at the next start
      if (!Object.keys(values.claude.efforts).length) await api.set('claude', { effort, effortModel: model });
      await queue(async () => { record = { ...record }; delete record.effort; await save(); });
    },
    async load() {
      const saved = await fs.readFile(file, 'utf8').then(JSON.parse, () => null);
      if (saved && typeof saved === 'object') record = { version: 2, ...(saved.moved === true && { moved: true }), ...(saved.modeMoved === true && { modeMoved: true }), ...(SAVED_EFFORTS.includes(saved.effort) && { effort: saved.effort }), permission: { ...(saved.permission?.seen !== undefined && { seen: saved.permission.seen }), ...(Number.isFinite(saved.permission?.at) && { at: saved.permission.at }), ...(PERMISSION_MODES.includes(saved.permission?.kept) && { kept: saved.permission.kept }) } };
      await refresh();
    },
    watch() { timer ??= setInterval(() => { void refresh().catch(() => {}); }, every); timer.unref?.(); },
    close() { clearInterval(timer); timer = null; return queue(() => {}); }
  };
  return api;
}
