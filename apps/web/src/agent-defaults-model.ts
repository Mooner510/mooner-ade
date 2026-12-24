import { permissionLabel } from './chat-model.ts';
import type { McpTrust } from './Editor';

// What the server reads from the CLIs' own settings (agent-settings.js), as the settings page shows it.
export type CliValues = { model: string | null; effort: string | null };
export type ClaudeValues = CliValues & { efforts: Record<string, string>; permissionMode: string | null; startMode: string; connectors: boolean; idleCompact: boolean | null; idleCompactMinK: number; trusted: McpTrust[] };

const bare = (model: string | null | undefined) => (model ?? '').replace(/\[[^\]]*\]$/, '');
/** The model id behind a saved model: an alias ("opus") goes by what the CLI resolves it to, or the newest of its family in the list. '' while no model is saved and the CLI's default is not known. */
export function concreteModel(model: string | null, list: { models: Record<string, string>; catalog: { id: string; family: string; main: boolean }[] } | null): string {
  const name = bare(model) || '';
  return bare(list?.models[name]) || (name && list?.catalog.find(item => item.main && item.family === name)?.id) || name;
}
const versionOf = (key: string) => { const found = /-(\d+)(?:-(\d{1,2}))?$/.exec(key); return found ? Number(found[1]) * 100 + Number(found[2] ?? 0) : 0; };
/** The effort Claude Code starts `model` with: it is saved per model. The one level for all models is read by the models before Opus/Sonnet/Haiku 5.5 and Fable 5.2 only. */
export function savedEffort(values: ClaudeValues, concrete: string): string {
  const name = bare(concrete), newest = /^[a-z]+$/.test(name) ? Object.keys(values.efforts).filter(key => key.startsWith(`claude-${name}-`) && versionOf(key)).sort((a, b) => versionOf(b) - versionOf(a))[0] : undefined;
  const own = values.efforts[newest ?? name] ?? values.efforts[bare(values.model)];
  if (own) return own;
  const known = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(bare(concrete)), version = known ? Number(known[2]) + Number(known[3] ?? 0) / 10 : 0;
  return known && version < (known[1] === 'fable' ? 5.2 : 5.5) ? values.effort ?? '' : '';
}
/** The modes a new chat can start in, with one more for a chat and a terminal that start differently (nothing chosen yet, or a mode ADE has not): choosing any makes them the same. */
export function startModeOptions(values: Pick<ClaudeValues, 'permissionMode' | 'startMode'>) {
  const modes = [{ value: 'default', label: '기본 (매번 확인)' }, { value: 'acceptEdits', label: '편집 자동 승인' }, { value: 'plan', label: '계획 모드' }, { value: 'auto', label: '자동' }, { value: 'bypassPermissions', label: 'Bypass' }];
  if (values.permissionMode === values.startMode) return { value: values.startMode, options: modes };
  const terminal = values.permissionMode === null ? '기본' : permissionLabel(values.permissionMode, 'claude');
  return { value: 'mixed', options: [{ value: 'mixed', label: `${permissionLabel(values.startMode, 'claude')} (터미널은 ${terminal})` }, ...modes] };
}
