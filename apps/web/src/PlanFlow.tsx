import { useEffect, useMemo, useState } from 'react';
import { Collapse } from './Collapse';
import { displayModel, modelRows, permissionLabel, planSections, type CatalogModel, type Item, type PlanHandoff } from './chat-model';
import { Icon, IconButton } from './Icon';
import { Markdown } from './Markdown';
import { copyText } from './toast';
import { Dropdown, Modal } from './views';
import './plan-flow.css';

// Plan mode's two helpers (server chat-plan.js): 자동 계획 approves a plan the moment it is asked for, 계획서 전달 sends it to another model in a new chat.
// This file holds what they add to the chat: the two switches next to the mode picker, the model picker for the hand-off, and the record left in the thread.

type Agent = PlanHandoff['agent'];
const PROVIDERS: { id: Agent; label: string }[] = [{ id: 'claude', label: 'Claude' }, { id: 'codex', label: 'Codex' }, { id: 'cursor', label: 'Cursor' }];
const providerLabel = (agent: Agent) => PROVIDERS.find(item => item.id === agent)?.label ?? agent;
/** "Codex GPT-5.5": the Provider and the model, as the hand-off button and the record name the target. */
export const handoffLabel = (target: PlanHandoff) => `${providerLabel(target.agent)} ${displayModel(target.model, target.agent)}`;

/** When it happened: the time of day, with the date when it was not today. */
export function planFlowTime(at: number, now = new Date()) {
  const date = new Date(at), clock = date.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === now.toDateString() ? clock : `${date.getMonth() + 1}월 ${date.getDate()}일 ${clock}`;
}

/** The two switches shown beside the mode picker while the chat is in Plan mode (and in the options panel when the bar is narrow). */
export function PlanFlowControls({ auto, target, locked, onAuto, onTarget }: { auto: boolean; target: PlanHandoff | null | undefined; locked?: string; onAuto(): void; onTarget(): void }) {
  return <>
    <button type="button" className="chat-switch plan-auto" aria-pressed={auto} disabled={Boolean(locked)} title={locked || '계획이 끝나면 확인 없이 승인하고 자동 모드로 시작'} onClick={onAuto}>자동 계획</button>
    <button type="button" className="chat-switch plan-handoff" aria-pressed={Boolean(target)} disabled={Boolean(locked)} title={locked || (target ? `${handoffLabel(target)}로 전달` : '승인한 계획서를 다른 모델로 전달')} onClick={onTarget}>{target ? `전달: ${handoffLabel(target)}` : '계획서 전달'}</button>
  </>;
}

type ModelList = { models: Record<string, string>; catalog: CatalogModel[] };
const CLAUDE_FALLBACK = ['opus', 'sonnet', 'haiku'].map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }));
export const handoffModels = (agent: Agent, list: ModelList | null): { value: string; label: string }[] => {
  if (!list) return agent === 'claude' ? CLAUDE_FALLBACK : [];
  if (agent === 'claude') { const rows = modelRows(list.catalog, list.models).filter(row => row.main); return rows.length ? rows.map(row => ({ value: row.value, label: row.label })) : CLAUDE_FALLBACK; }
  return list.catalog.map(item => ({ value: item.id, label: item.name || item.id }));
};

/** Which model builds an approved plan: a Provider and one of its models. Saved with 저장, switched off with 전달 끄기. */
export function PlanHandoffModal({ current, source, call, onSave, onClose }: { current: PlanHandoff | null | undefined; source: Agent; call(action: string, input: Record<string, unknown>): Promise<any>; onSave(target: PlanHandoff | null): void; onClose(): void }) {
  const [agent, setAgent] = useState<Agent>(current?.agent ?? PROVIDERS.find(item => item.id !== source)?.id ?? 'claude');
  const [model, setModel] = useState(current?.agent === agent ? current.model : ''), [list, setList] = useState<ModelList | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true; setList(null); setFailed(false);
    void call('chat/models', { agent }).then(result => { if (alive) setList({ models: result?.models ?? {}, catalog: Array.isArray(result?.catalog) ? result.catalog : [] }); }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [agent]);
  const options = useMemo(() => handoffModels(agent, list), [agent, list]);
  const picked = options.some(option => option.value === model) ? model : '';
  return <Modal className="plan-handoff-modal" labelledBy="plan-handoff-title" onClose={onClose}>
    <header><h2 id="plan-handoff-title">계획서 전달</h2><IconButton icon="x" label="닫기" onClick={onClose} /></header>
    <div className="plan-handoff-body">
      <p>계획을 승인하면 이 채팅은 멈추고, 고른 모델이 새 채팅에서 계획서와 조사 요약만 받아 바로 구현해요. 파일을 처음부터 다시 읽지 않아 비용을 아낄 수 있어요.</p>
      <div className="plan-handoff-field"><span>Provider</span>
        <div className="chat-providers" role="group" aria-label="Provider">{PROVIDERS.map(item => <button type="button" key={item.id} className="chat-provider" aria-pressed={item.id === agent} onClick={() => { if (item.id !== agent) { setAgent(item.id); setModel(current?.agent === item.id ? current.model : ''); } }}><Icon name={item.id} size={14} />{item.label}</button>)}</div></div>
      <div className="plan-handoff-field"><span>모델</span>
        {failed && !options.length ? <small className="plan-handoff-note">모델 목록을 불러오지 못했어요. 이 Provider를 설치하고 로그인했는지 확인해 주세요.</small>
          : <Dropdown label="전달할 모델" className="plan-handoff-model" value={picked} placeholder={list || options.length ? '모델 선택' : '불러오는 중…'} options={options} onChange={setModel} />}</div>
    </div>
    <footer className="plan-actions">
      {current && <button type="button" className="secondary" onClick={() => onSave(null)}>전달 끄기</button>}
      <button type="button" className="secondary plan-back" onClick={onClose}>취소</button>
      <button type="button" className="primary" disabled={!picked} onClick={() => onSave({ agent, model: picked })}>저장</button>
    </footer>
  </Modal>;
}

/** The record in the thread of a plan that was decided without a card: what happened and when, and the plan itself to read whenever the user wants. */
export function PlanFlowCard({ item, enter }: { item: Extract<Item, { kind: 'plan_flow' }>; enter?: true }) {
  const [open, setOpen] = useState(false), { title } = useMemo(() => planSections(item.plan), [item.plan]);
  const handoff = item.phase === 'handoff' && item.target;
  const headline = handoff ? `계획서를 ${handoffLabel(item.target!)}로 전달했습니다` : '계획을 자동 승인했습니다';
  const detail = handoff ? '새 채팅에서 이어서 진행합니다' : item.mode ? `${permissionLabel(item.mode)} 모드로 시작했습니다` : '';
  return <div className="chat-plan-flow" data-phase={item.phase} data-enter={enter || undefined}>
    <button type="button" className="plan-flow-head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Icon name="plan" size={15} /><strong>{headline}</strong>
      {detail && <span className="plan-flow-detail">{detail}</span>}
      {item.at && <time className="plan-flow-time" dateTime={new Date(item.at).toISOString()}>{planFlowTime(item.at)}</time>}
      <span className="plan-flow-more">{open ? '계획서 접기' : '계획서 보기'}</span><Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
    </button>
    <Collapse open={open}><div className="plan-flow-body">
      <div className="plan-flow-tools">{title && <span className="plan-flow-title">{title}</span>}<IconButton icon="copy" label="계획 복사" onClick={() => copyText(item.plan)} /></div>
      <Markdown text={item.plan} />
    </div></Collapse>
  </div>;
}
