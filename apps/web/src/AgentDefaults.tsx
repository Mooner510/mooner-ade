import { useEffect, useState } from 'react';
import { api } from './api';
import { effortChoices, EffortSelect, ModelSelect, useAgentModels } from './ModelSelect';
import { concreteModel, savedEffort, startModeOptions, type ClaudeValues, type CliValues } from './agent-defaults-model';
import type { McpTrust } from './Editor';
import { Row } from './settings-rows';
import { can, isRemote } from './transport';
import { Dropdown } from './views';

// The settings the app and the CLIs both have (server: agent-settings.js). There is one value of each, in the CLI's own settings file: this page reads and
// writes it, and shows a change made with the CLI as it happens. A device whose PC does not offer them to it leaves them out.
export type AgentSettings = { claude: ClaudeValues; codex: CliValues };
export type AgentSettingsApi = { values: AgentSettings | null; set(agent: 'claude' | 'codex', values: Record<string, unknown>): void; trust(entry: McpTrust, on: boolean): void; error: string };

export const agentSettingsHere = () => !isRemote || can('agent-settings/set');
export function useAgentSettings(): AgentSettingsApi {
  const [values, setValues] = useState<AgentSettings | null>(null), [error, setError] = useState('');
  useEffect(() => {
    if (!agentSettingsHere()) return;
    let alive = true;
    const read = () => void api<AgentSettings>('agent-settings/status').then(found => { if (alive) setValues(found); }, () => {});
    read();
    window.addEventListener('ade-agent-settings-changed', read);
    return () => { alive = false; window.removeEventListener('ade-agent-settings-changed', read); };
  }, []);
  const send = (action: string, input: object) => void api<AgentSettings>(action, input).then(found => { setValues(found); setError(''); }, (cause: Error) => setError(cause.message));
  return { values, error, set: (agent, next) => send('agent-settings/set', { agent, values: next }), trust: (entry, on) => send('agent-settings/trust', { ...entry, on }) };
}

const CLAUDE_LEVELS = ['low', 'medium', 'high', 'xhigh'] as const;
export function AgentDefaults({ agent, settings }: { agent: 'claude' | 'codex'; settings: AgentSettingsApi }) {
  const { list } = useAgentModels(agent, api), values = settings.values?.[agent];
  if (!values) return null;
  const claude = agent === 'claude' ? settings.values!.claude : null, cli = agent === 'claude' ? 'Claude Code' : 'Codex';
  const concrete = concreteModel(values.model, list), mode = claude && startModeOptions(claude);
  const levels = agent === 'claude' ? CLAUDE_LEVELS : effortChoices(agent, list, concrete);
  return <>
    <h4 className="setting-group">기본값</h4>
    <p className="setting-note">새 채팅과 터미널의 {cli}가 같은 값을 씁니다. 여기서 바꾸든 {cli}에서 바꾸든 양쪽에 바로 적용됩니다.</p>
    <Row title="모델" hint="새 채팅은 이 모델로 시작합니다. 채팅에서 바꾼 모델은 그 채팅에만 적용되고 이 값은 그대로입니다.">
      <ModelSelect agent={agent} call={api} label={`${cli} 기본 모델`} defaultLabel="기본 모델" value={values.model ?? ''} onChange={model => settings.set(agent, { model: model || null })} /></Row>
    <Row title="Effort" hint={agent === 'claude' ? '높을수록 오래 생각하고 비용이 늘어납니다. 모델마다 따로 저장됩니다. ‘최대’는 채팅에서 그 채팅에만 쓸 수 있습니다.' : '높을수록 오래 생각하고 비용이 늘어납니다.'}>
      <EffortSelect agent={agent} call={api} label={`${cli} 기본 Effort`} model={concrete} only={levels} defaultLabel="모델 기본값" value={claude ? savedEffort(claude, concrete) : values.effort ?? ''}
        onChange={effort => settings.set(agent, { effort: effort || null, ...(claude && concrete && { effortModel: concrete }) })} /></Row>
    {mode && <Row title="권한 모드" hint="Bypass는 확인 없이 모든 작업을 실행하며, 터미널의 Claude Code에도 적용됩니다. 프로젝트에서 직접 고른 모드가 있으면 그 모드로 시작하고, 이 값을 바꾸면 다시 이 값으로 시작합니다.">
      <Dropdown label="Claude Code 기본 권한 모드" value={mode.value} options={mode.options} onChange={value => value !== 'mixed' && settings.set('claude', { permissionMode: value })} /></Row>}
    {settings.error && <p className="setting-note" role="alert">{settings.error}</p>}
  </>;
}
