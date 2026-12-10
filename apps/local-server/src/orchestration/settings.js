// The orchestration mode's settings (docs/ORCHESTRATOR.md). Two layers: the app-wide defaults in the app settings (`settings.orchestration`, locked:
// an agent cannot change what an orchestrator and its runners may do), and each orchestrator's own choices (`o/<id>/config.json`, store.js), which
// override the defaults where they say something.
import fs from 'node:fs';
import path from 'node:path';
import { DONE_POLICIES, finishPolicy } from '../orchestrator.js';
import { groupLimit } from './limits.js';

export const ORCH_AGENTS = ['claude', 'codex']; // an orchestrator runs on these; Cursor is a runner only
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODEL = /^[\w.\[\]-]{0,100}$/;
export const COMPACT_WINDOW = 388_000;
export const LIMITS = Object.freeze({ devFolders: 16, projects: 64, orchestrators: 12, maxActive: 16, keepDays: 365, taskKeepDays: 30, compactMin: 50_000, compactMax: 2_000_000, capUsd: 100_000, accounts: 32 });

export const ORCH_DEFAULTS = Object.freeze({
  // The folders an automatic orchestrator may look for projects in. `devFoldersSet`: the user confirmed the list once (the first switch to the mode offers one).
  devFolders: [], devFoldersSet: false,
  // What a runner does with finished work when the user said nothing about it: 'report' | 'commit' | 'push' | 'pr'.
  commit: { policy: 'push', prBase: '', note: '' },
  // A runner's auto compact window (a safety net; the orchestrator decides at task boundaries) and whether an idle runner is compacted before its cache goes cold.
  compact: { window: COMPACT_WINDOW, idle: true },
  runners: { maxActive: 4, keepDays: 7 },
  // How long a closed task stays on the shelf of finished work before ADE removes it for good (the user can remove it sooner). It is reusable for a follow-up only in its first day (ledger.js REUSE_MS).
  tasks: { keepDays: 3 },
  // What a new orchestrator runs on. An empty model is the CLI's own default. Splitting work and writing short tasks needs no large model: a strong one
  // only made the user wait longer for the first runner. `modelPicked`: the user chose the model in the settings (else an old saved default moves on).
  model: { agent: 'claude', model: 'sonnet', effort: 'medium' }, modelPicked: false,
  // What a runner starts on when its orchestrator names no model or effort (never the user's last pick in the ADE mode, which may be the most expensive).
  // Medium: high spent most of a runner's time thinking on ordinary work; the orchestrator raises it for a hard task. `runnerModelPicked`: as `modelPicked`.
  runnerModel: { claude: { model: 'sonnet', effort: 'medium' }, codex: { model: '', effort: 'medium' } }, runnerModelPicked: false,
  notify: { needs: true, done: true, failed: true, usage: true },
  // Extra usage beyond the plan, per account: { [provider]: { [accountId]: { allow, capUsd } } }. Nothing listed means not allowed.
  credit: {},
  // Which logins and providers an orchestrator may put its runners on: `providers` (agents) and `accounts[provider]` (account ids). An empty list means everything
  // is available; the orchestrator's AI picks among the allowed ones by what is left of their usage (limits.js usage).
  runnerAccess: { providers: [], accounts: {} },
  // The user's knowledge store: a folder and the command that searches it (knowledge.js). Runners are told to look there before design and unfamiliar work.
  knowledge: { folder: '', command: '' },
  stallMinutes: 10,
  // How the context work of docs/plan/ORCH_CONTEXT_PACK_20261208.md applies where a project does not say (notes.js prefs): 'off' is the behavior from before it
  // (a message to a working runner is folded into its turn), 'auto' holds mail for a working runner (mailbox.js), shares the topic context and advises
  // whether to continue a runner or start a new one, 'pack' also starts a new runner for new work instead of continuing an idle one.
  contextMode: 'auto'
});
export const CONTEXT_MODES = ['off', 'auto', 'pack'];

const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
const within = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
const folder = value => typeof value === 'string' && value.length <= 1024 && !value.includes('\0') && path.isAbsolute(value) ? path.normalize(value).replace(/[\\/]+$/, '') || path.parse(value).root : null;
// An absolute folder list without repeats.
export function folderList(value, max) {
  const out = [];
  for (const item of Array.isArray(value) ? value : []) { const clean = folder(item); if (clean && !out.includes(clean) && out.length < max) out.push(clean); }
  return out;
}
const model = (value, fallback) => {
  const input = object(value) ?? {};
  return { agent: ORCH_AGENTS.includes(input.agent) ? input.agent : fallback.agent, model: typeof input.model === 'string' && MODEL.test(input.model) ? input.model : fallback.model, effort: EFFORTS.includes(input.effort) ? input.effort : fallback.effort };
};
// What new orchestrators ran on before 0.7.0-beta9. A saved copy of it that the user never picked is the old default, not a choice.
export const LEGACY_MODEL = Object.freeze({ agent: 'claude', model: 'opus', effort: 'high' });
const sameModel = (a, b) => a.agent === b.agent && a.model === b.model && a.effort === b.effort;
// What a Claude runner started on in 0.7.0-beta9, moved on like LEGACY_MODEL when the user never picked it.
export const LEGACY_RUNNER_MODEL = Object.freeze({ model: 'sonnet', effort: 'high' });
const runnerModel = (value, fallback, picked) => {
  const input = object(value) ?? {}, one = (item, base) => { const given = object(item) ?? {}; return { model: typeof given.model === 'string' && MODEL.test(given.model) ? given.model : base.model, effort: EFFORTS.includes(given.effort) ? given.effort : base.effort }; };
  const claude = one(input.claude, fallback.claude), legacy = claude.model === LEGACY_RUNNER_MODEL.model && claude.effort === LEGACY_RUNNER_MODEL.effort;
  return { claude: !picked && legacy ? { ...fallback.claude } : claude, codex: one(input.codex, fallback.codex) };
};
// A command is one line of the user's own text: no control characters, so it cannot be more than the command it shows.
// What an agent may put into the knowledge store setting (ade_settings_set `orchestration.knowledge`): an existing absolute folder, and a command with no shell
// chaining, redirection or substitution. A person can type any command in Settings; this is the narrower door for an agent. Null when it does not qualify.
export function agentKnowledge(value) {
  const input = object(value);
  if (!input || Object.keys(input).some(key => key !== 'folder' && key !== 'command')) return null;
  const clean = knowledge(input);
  if (typeof input.folder === 'string' && input.folder !== '' && !clean.folder) return null;
  if (typeof input.command === 'string' && input.command.trim() !== clean.command) return null;
  if (/[;&|<>`]|\$\(/.test(clean.command)) return null;
  if (clean.folder) { try { if (!fs.statSync(clean.folder).isDirectory()) return null; } catch { return null; } }
  return clean;
}
const knowledge = value => {
  const input = object(value) ?? {}, command = typeof input.command === 'string' ? input.command.trim() : '';
  return { folder: folder(input.folder) ?? '', command: command.length <= 300 && !/[\u0000-\u001f\u007f]/.test(command) ? command : '' };
};
const compact = (value, fallback) => {
  const input = object(value) ?? {};
  // 0 turns auto compact off for the runner (the orchestrator then compacts it itself).
  return { window: input.window === 0 ? 0 : within(input.window, LIMITS.compactMin, LIMITS.compactMax, fallback.window), idle: typeof input.idle === 'boolean' ? input.idle : fallback.idle };
};
const tasks = (value, fallback) => ({ keepDays: within(object(value)?.keepDays, 1, LIMITS.taskKeepDays, fallback.keepDays) });
const runners = (value, fallback) => {
  const input = object(value) ?? {};
  return { maxActive: within(input.maxActive, 1, LIMITS.maxActive, fallback.maxActive), keepDays: within(input.keepDays, 1, LIMITS.keepDays, fallback.keepDays) };
};
function credit(value) {
  const out = {};
  for (const [provider, accounts] of Object.entries(object(value) ?? {})) {
    if (!PROVIDERS.includes(provider) || !object(accounts)) continue;
    const kept = Object.entries(accounts).filter(([id, rule]) => /^[\w.:@-]{1,128}$/.test(id) && object(rule)).slice(0, LIMITS.accounts)
      .map(([id, rule]) => [id, { allow: rule.allow === true, capUsd: Number.isFinite(rule.capUsd) ? Math.min(LIMITS.capUsd, Math.max(0, Math.round(rule.capUsd * 100) / 100)) : 0 }]);
    if (kept.length) out[provider] = Object.fromEntries(kept);
  }
  return out;
}

const PROVIDERS = ['claude', 'codex', 'cursor', 'grok'];
function runnerAccess(value) {
  const input = object(value) ?? {}, accounts = {};
  for (const [provider, ids] of Object.entries(object(input.accounts) ?? {})) {
    if (!PROVIDERS.includes(provider) || !Array.isArray(ids)) continue;
    const kept = [...new Set(ids.filter(id => typeof id === 'string' && /^[\w.:@-]{1,128}$/.test(id)))].slice(0, LIMITS.accounts);
    if (kept.length) accounts[provider] = kept;
  }
  return { providers: PROVIDERS.filter(item => Array.isArray(input.providers) && input.providers.includes(item)), accounts };
}
/** Whether runners may run on this provider's account: an empty list allows everything. */
export function accountAllowed(settings, agent, account) {
  const rule = orchestrationSettings(settings).runnerAccess;
  if (rule.providers.length && !rule.providers.includes(agent)) return false;
  const ids = rule.accounts[agent];
  return !ids?.length || account === undefined || ids.includes(account);
}
// The settings as the server uses them: every field present, anything invalid replaced by its default.
export function orchestrationSettings(value) {
  const input = object(value) ?? {}, notify = object(input.notify) ?? {}, modelPicked = input.modelPicked === true, chosen = model(input.model, ORCH_DEFAULTS.model);
  return {
    devFolders: folderList(input.devFolders, LIMITS.devFolders), devFoldersSet: input.devFoldersSet === true,
    commit: finishPolicy(input.commit), compact: compact(input.compact, ORCH_DEFAULTS.compact), runners: runners(input.runners, ORCH_DEFAULTS.runners), tasks: tasks(input.tasks, ORCH_DEFAULTS.tasks),
    model: !modelPicked && sameModel(chosen, LEGACY_MODEL) ? { ...ORCH_DEFAULTS.model } : chosen, modelPicked,
    runnerModel: runnerModel(input.runnerModel, ORCH_DEFAULTS.runnerModel, input.runnerModelPicked === true), runnerModelPicked: input.runnerModelPicked === true,
    notify: Object.fromEntries(Object.keys(ORCH_DEFAULTS.notify).map(key => [key, typeof notify[key] === 'boolean' ? notify[key] : ORCH_DEFAULTS.notify[key]])),
    credit: credit(input.credit), runnerAccess: runnerAccess(input.runnerAccess), knowledge: knowledge(input.knowledge), stallMinutes: within(input.stallMinutes, 2, 120, ORCH_DEFAULTS.stallMinutes),
    contextMode: CONTEXT_MODES.includes(input.contextMode) ? input.contextMode : ORCH_DEFAULTS.contextMode
  };
}
// What may be saved: known keys only, each whole and exactly as cleaning leaves it (a saved setting is never silently different from what was sent).
export function validOrchestrationSettings(value) {
  if (value === undefined) return true;
  const input = object(value);
  if (!input || Object.keys(input).some(key => !Object.hasOwn(ORCH_DEFAULTS, key))) return false;
  const clean = orchestrationSettings(input);
  return Object.entries(input).every(([key, given]) => JSON.stringify(given) === JSON.stringify(clean[key]));
}

export const ACCESS = ['auto', 'manual'], ADE_CHATS = ['coordinate', 'delegate'];
// One orchestrator's own choices. `access`: 'auto' finds and registers projects itself inside the dev folders; 'manual' works only in `projects`
// and asks the user for more. `adeChats`: whether it may hand work to the ordinary chats of the ADE mode or only read and coordinate (the default).
// The optional parts override the app-wide defaults: `commit`, `model`, `runners`, `compact`. `limit`: what it and its runners may spend (limits.js).
export function orchConfig(value) {
  const input = object(value) ?? {}, limit = groupLimit(input.limit);
  return {
    access: ACCESS.includes(input.access) ? input.access : 'manual', projects: folderList(input.projects, LIMITS.projects), adeChats: ADE_CHATS.includes(input.adeChats) ? input.adeChats : 'coordinate',
    ...(object(input.commit) && { commit: finishPolicy(input.commit) }), ...(object(input.model) && { model: model(input.model, ORCH_DEFAULTS.model) }),
    ...(object(input.runners) && { runners: runners(input.runners, ORCH_DEFAULTS.runners) }), ...(object(input.compact) && { compact: compact(input.compact, ORCH_DEFAULTS.compact) }), ...(object(input.tasks) && { tasks: tasks(input.tasks, ORCH_DEFAULTS.tasks) }),
    ...(limit && { limit })
  };
}
const CONFIG_KEYS = ['access', 'projects', 'adeChats', 'commit', 'model', 'runners', 'compact', 'tasks', 'limit'];
// A change from the window: known keys only; `null` removes an override. An unknown key or a wrong value gives null (nothing is saved).
export function patchConfig(current, patch) {
  const input = object(patch);
  if (!input || Object.keys(input).some(key => !CONFIG_KEYS.includes(key))) return null;
  if (input.access !== undefined && !ACCESS.includes(input.access)) return null;
  if (input.adeChats !== undefined && !ADE_CHATS.includes(input.adeChats)) return null;
  if (input.projects !== undefined && (!Array.isArray(input.projects) || folderList(input.projects, LIMITS.projects).length !== input.projects.length)) return null;
  if (input.commit != null && (!object(input.commit) || (input.commit.policy !== undefined && !DONE_POLICIES.includes(input.commit.policy)))) return null;
  if (input.limit != null && groupLimit(input.limit) === undefined) return null;
  const merged = { ...current, ...input };
  for (const key of ['commit', 'model', 'runners', 'compact', 'tasks']) if (input[key] === null) delete merged[key]; else if (input[key] !== undefined && !object(input[key])) return null;
  return orchConfig(merged);
}
// What applies to one orchestrator: its own choice where it made one, else the app-wide default.
export function effective(settings, config) {
  const base = orchestrationSettings(settings), own = orchConfig(config);
  return { ...base, ...own, commit: own.commit ?? base.commit, model: own.model ?? base.model, runners: own.runners ?? base.runners, tasks: own.tasks ?? base.tasks, compact: own.compact ?? base.compact };
}
