// The orchestration mode's app-wide settings as the window holds them (docs/ORCHESTRATOR.md). The server checks the same shape
// (local-server/src/orchestration/settings.js) and saves only a whole, clean value, so the defaults here are its defaults (tests/orchestration-store.test.mjs).
import defaults from './defaults.json';

export type FinishPolicy = 'report' | 'commit' | 'push' | 'pr';
export type OrchAgent = 'claude' | 'codex';
export type ContextMode = 'off' | 'auto' | 'pack';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type OrchestrationSettings = {
  devFolders: string[]; devFoldersSet: boolean;
  commit: { policy: FinishPolicy; prBase: string; note: string };
  compact: { window: number; idle: boolean };
  runners: { maxActive: number; keepDays: number };
  // Finished work: days it waits in "끝난 작업" before it is removed for good (1~30).
  tasks: { keepDays: number };
  model: { agent: OrchAgent; model: string; effort: Effort };
  modelPicked: boolean;
  runnerModel: Record<OrchAgent, { model: string; effort: Effort }>;
  runnerModelPicked: boolean;
  notify: { needs: boolean; done: boolean; failed: boolean; usage: boolean };
  credit: Record<string, Record<string, { allow: boolean; capUsd: number }>>;
  runnerAccess: { providers: string[]; accounts: Record<string, string[]> };
  knowledge: { folder: string; command: string };
  stallMinutes: number;
  // How the context work applies where a project does not say (local-server/src/orchestration/settings.js contextMode): off is the behavior from before it.
  contextMode: ContextMode;
};
export const defaultOrchestration = defaults as OrchestrationSettings;

const object = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const modelOf = (input: Record<string, any>, base: OrchestrationSettings) => {
  const model = { ...base.model, ...object(input.model) }, picked = input.modelPicked === true;
  const legacy = model.agent === 'claude' && model.model === 'opus' && model.effort === 'high';
  return { model: !picked && legacy ? { ...base.model } : model, modelPicked: picked };
};
// The same for a Claude runner's old saved default (sonnet, high), as the server does (settings.js LEGACY_RUNNER_MODEL).
const runnerModelOf = (input: Record<string, any>, base: OrchestrationSettings) => {
  const saved = object(input.runnerModel), picked = input.runnerModelPicked === true, claude = { ...base.runnerModel.claude, ...object(saved.claude) };
  const legacy = claude.model === 'sonnet' && claude.effort === 'high';
  return { runnerModel: { claude: !picked && legacy ? { ...base.runnerModel.claude } : claude, codex: { ...base.runnerModel.codex, ...object(saved.codex) } }, runnerModelPicked: picked };
};
// A saved value from any version: each part is laid over its default, so a part added later is never missing.
// `legacy`: the settings of the per-project orchestrator this mode replaced; what it was told about finishing work carries over once.
export function migrateOrchestration(saved: unknown, legacy?: unknown): OrchestrationSettings {
  const input = object(saved), old = object(legacy), base = defaultOrchestration;
  const carried = saved === undefined && legacy !== undefined;
  return {
    devFolders: Array.isArray(input.devFolders) ? input.devFolders.filter((item: unknown): item is string => typeof item === 'string') : [],
    devFoldersSet: input.devFoldersSet === true,
    commit: { ...base.commit, ...(carried && { ...(['report', 'commit', 'push', 'pr'].includes(old.done) && { policy: old.done }), ...(typeof old.prBase === 'string' && { prBase: old.prBase }), ...(typeof old.note === 'string' && { note: old.note }) }), ...object(input.commit) },
    compact: { ...base.compact, ...object(input.compact) },
    runners: { ...base.runners, ...object(input.runners) },
    tasks: { ...base.tasks, ...object(input.tasks) },
    // An old saved default (opus, high) that the user never picked moves on to the new default, as the server does (settings.js LEGACY_MODEL).
    ...modelOf(input, base),
    ...runnerModelOf(input, base),
    notify: { ...base.notify, ...object(input.notify) },
    credit: object(input.credit),
    runnerAccess: { providers: Array.isArray(object(input.runnerAccess).providers) ? object(input.runnerAccess).providers.filter((item: unknown): item is string => typeof item === 'string') : [], accounts: object(object(input.runnerAccess).accounts) as Record<string, string[]> },
    knowledge: { folder: typeof object(input.knowledge).folder === 'string' ? object(input.knowledge).folder : '', command: typeof object(input.knowledge).command === 'string' ? object(input.knowledge).command : '' },
    stallMinutes: Number.isInteger(input.stallMinutes) ? input.stallMinutes : carried && Number.isInteger(old.stallMinutes) ? old.stallMinutes : base.stallMinutes,
    contextMode: input.contextMode === 'off' || input.contextMode === 'auto' || input.contextMode === 'pack' ? input.contextMode : base.contextMode
  };
}
