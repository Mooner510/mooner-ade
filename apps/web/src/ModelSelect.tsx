import { useEffect, useMemo, useState } from 'react';
import type { ChatAgent } from './api';
import { baseCatalog, cursorModelGroups, displayModel, effortLabel, effortLevel, effortStyle, efforts as STANDARD_EFFORTS, isAcpAgent, modelAppearance, modelRows, modelValue, type CatalogModel, type ModelRow } from './chat-model';
import { Dropdown } from './views';

// The model and Effort pickers every settings page shares with the chat: the same list (everything the Provider's CLI reports, newest first), the same colors
// (modelAppearance for models, effortStyle for Effort), always a dropdown. A model is never typed by hand.

export type PickerAgent = ChatAgent;
export type AgentModels = { models: Record<string, string>; catalog: CatalogModel[] };
type Call = (action: string, input: Record<string, unknown>) => Promise<any>;
export type PickOption = { value: string; label: string; color?: string; icon?: string; bars?: number; hint?: string; divider?: boolean };

// What chat/models answered, kept a short while so a page with several pickers asks once per Provider.
const KEEP_MS = 30_000;
const held = new Map<PickerAgent, { at: number; promise: Promise<AgentModels>; value?: AgentModels }>();
const readList = (result: any): AgentModels => ({ models: result?.models && typeof result.models === 'object' ? result.models : {}, catalog: Array.isArray(result?.catalog) ? result.catalog : [] });
function load(agent: PickerAgent, call: Call): Promise<AgentModels> {
  const hit = held.get(agent);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.promise;
  const entry: NonNullable<ReturnType<typeof held.get>> = { at: Date.now(), promise: call('chat/models', { agent }).then(readList) };
  held.set(agent, entry);
  entry.promise.then(value => { entry.value = value; }, () => { if (held.get(agent) === entry) held.delete(agent); });
  return entry.promise;
}

// Cursor and Grok run through ACP: they own their Effort (set in the chat), so these pages offer none for them.
/** The Provider's models, asked of the local server. `list` is null until it answers; `failed` is set when it could not. */
export function useAgentModels(agent: PickerAgent, call: Call) {
  const [state, setState] = useState<{ list: AgentModels | null; failed: boolean }>(() => ({ list: held.get(agent)?.value ?? null, failed: false }));
  useEffect(() => {
    let alive = true;
    setState({ list: held.get(agent)?.value ?? null, failed: false });
    load(agent, call).then(list => { if (alive) setState({ list, failed: false }); }, () => { if (alive) setState(previous => ({ list: previous.list, failed: true })); });
    return () => { alive = false; };
  }, [agent]);
  return state;
}

const catalogOf = (agent: PickerAgent, list: AgentModels | null): CatalogModel[] => list?.catalog.length ? list.catalog : agent === 'claude' ? baseCatalog(list?.models) : [];
const appearance = (agent: PickerAgent, row: Pick<ModelRow, 'family' | 'id' | 'label'>) => modelAppearance(`${row.family} ${row.id} ${row.label}`, agent);

/** Every model the Provider lists, in the chat's colors. Cursor's list is split by Provider (First Party first), as in the chat's model window. */
export function modelChoices(agent: PickerAgent, list: AgentModels | null): PickOption[] {
  const rows = modelRows(catalogOf(agent, list), list?.models ?? {});
  if (agent !== 'cursor') return rows.map(row => ({ value: row.value, label: row.label, ...appearance(agent, row) }));
  return ['First Party', 'Third Party'].flatMap(party => cursorModelGroups(rows, party).flatMap(group => group.models.map((row, index) => ({ value: row.value, label: row.label, ...appearance(agent, row), ...(index === 0 && { divider: true }) }))))
    .map((option, index) => index === 0 ? { ...option, divider: undefined } : option);
}

/** The choices for a saved value: a value the list no longer has (or does not have yet) stays offered, so the picker never shows an empty box. `defaultLabel` adds the "no choice" row. */
export function modelSelectOptions(agent: PickerAgent, list: AgentModels | null, current: string, defaultLabel?: string): PickOption[] {
  const base = modelChoices(agent, list), normal = current ? modelValue(current, list?.models ?? {}) : '';
  const extra = current && !base.some(option => option.value === current || option.value === normal) ? [{ value: current, label: displayModel(current, agent), ...modelAppearance(current, agent) }] : [];
  return [...(defaultLabel === undefined ? [] : [{ value: '', label: defaultLabel }]), ...extra, ...base];
}

const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const rank = (level: string) => { const at = ORDER.indexOf(effortLevel(level)); return at < 0 ? ORDER.length : at; };
/** The Effort levels a model takes: its own list when the Provider reports one, else the Claude set (Codex before its list arrives: the same). Cursor has none. `only` narrows to what the caller can save. */
export function effortChoices(agent: PickerAgent, list: AgentModels | null, model: string, only?: readonly string[]): string[] {
  if (isAcpAgent(agent)) return [];
  const catalog = catalogOf(agent, list), aliases = list?.models ?? {}, value = model ? modelValue(model, aliases) : '';
  const row = model ? modelRows(catalog, aliases).find(item => item.value === value || item.id === model) : undefined;
  const own = (row ? catalog.find(item => item.id === row.id)?.efforts : undefined) ?? [];
  const levels = own.length ? own : model ? [] : [...new Set(catalog.flatMap(item => item.efforts ?? []))];
  const found = (levels.length ? [...levels].sort((a, b) => rank(a) - rank(b)) : [...STANDARD_EFFORTS]).filter(level => !only || only.includes(level));
  return found.length ? found : [...(only ?? STANDARD_EFFORTS)];
}
/** Keep an Effort when the (new) model takes it, else the fallback (or the model's first level; '' stands for "no choice"). */
export function fitEffort(agent: PickerAgent, list: AgentModels | null, model: string, effort: string, only?: readonly string[], fallback = 'medium'): string {
  const levels = effortChoices(agent, list, model, only);
  return !effort || levels.includes(effort) ? effort : fallback === '' || !levels.length ? '' : levels.includes(fallback) ? fallback : levels[0];
}

type ModelProps = { agent: PickerAgent; value: string; onChange(model: string, list: AgentModels | null): void; call: Call; label?: string; className?: string; defaultLabel?: string; locked?: string };
export function ModelSelect({ agent, value, onChange, call, label = '모델', className = '', defaultLabel, locked }: ModelProps) {
  const { list, failed } = useAgentModels(agent, call);
  const options = useMemo(() => modelSelectOptions(agent, list, value, defaultLabel), [agent, list, value, defaultLabel]);
  const normal = value ? modelValue(value, list?.models ?? {}) : '', shown = options.some(option => option.value === value) ? value : options.some(option => option.value === normal) ? normal : value;
  return <Dropdown label={label} className={`chat-model ${className}`.trim()} locked={locked} value={shown} options={options}
    placeholder={failed && !list ? '모델 목록을 불러오지 못했어요' : list ? '모델 선택' : '불러오는 중…'} onChange={model => onChange(model, list)} />;
}

type EffortProps = { agent: PickerAgent; model: string; value: string; onChange(effort: string): void; call: Call; label?: string; className?: string; only?: readonly string[]; defaultLabel?: string; locked?: string };
/** Nothing for a Provider with no Effort of its own (Cursor, Grok). */
export function EffortSelect({ agent, model, value, onChange, call, label = 'Effort', className = '', only, defaultLabel, locked }: EffortProps) {
  const { list } = useAgentModels(agent, call);
  const options = useMemo<PickOption[]>(() => {
    const made = effortChoices(agent, list, model, only).map(level => ({ value: level, label: effortLabel(level), ...effortStyle[effortLevel(level)] }));
    const extra = value && !made.some(option => option.value === value) ? [{ value, label: effortLabel(value), ...effortStyle[effortLevel(value)] }] : [];
    return [...(defaultLabel === undefined ? [] : [{ value: '', label: defaultLabel }]), ...extra, ...made];
  }, [agent, list, model, only, value, defaultLabel]);
  if (isAcpAgent(agent)) return null;
  return <Dropdown label={label} className={`chat-effort effort-${effortLevel(value) || 'medium'} ${className}`.trim()} locked={locked} value={value} options={options} placeholder="Effort" onChange={onChange} />;
}
