// The orchestration mode's settings (docs/ORCHESTRATOR.md, "설정"). Two places, one set of rows:
//   OrchestrationSection  the app-wide defaults, a section of the settings window (settings.orchestration; the server takes only a whole,
//                         clean value, orchestration/settings.js, so every control here writes a value that is already in range)
//   OrchConfigDialog      one orchestrator's own choices (o/<id>/config.json through `orch/config/set`): how it reaches projects, and what it
//                         overrides of the defaults. An override is a whole part (finishing, runners, compacting) or nothing.
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { api, basename, chooseFolder } from '../api';
import { accountDetail, type AgentAccount, type AgentAccounts } from '../ChatStatus';
import { effortLabel } from '../chat-model';
import { agentNames, type Settings } from '../Editor';
import { errorText } from '../errors';
import { Icon, IconButton } from '../Icon';
import { Group, Row } from '../settings-rows';
import { Dropdown, Modal } from '../views';
import { LTR } from './digest';
import type { FinishPolicy, OrchestrationSettings } from './settings';
import { orchCall, type GroupLimit, type OrchConfig, type Orchestrator, type SpendRules, type WindowRule } from './store';

const AGENTS = ['claude', 'codex', 'cursor'] as const;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const POLICIES: { value: FinishPolicy; label: string }[] = [{ value: 'report', label: '보고만' }, { value: 'commit', label: '커밋' }, { value: 'push', label: '커밋하고 푸시' }, { value: 'pr', label: 'PR까지' }];
const WINDOW_OPTIONS = [{ value: '', label: '없음' }, { value: 'session', label: '5시간' }, { value: 'weekly', label: '주간' }];
const ACCOUNT_ID = /^[\w.:@-]{1,128}$/;
// The same bounds as the server's (orchestration/settings.js LIMITS).
const BOUNDS = { maxActive: 16, keepDays: 365, compactMinK: 50, compactMaxK: 2000, capUsd: 100_000, devFolders: 16, projects: 64 };
const folderPath = (value: string) => value.length > 1 ? value.replace(/[\\/]+$/, '') : value;

// A number the user can type through: what is in the box is theirs until it is a value in range, which is then taken.
function Num({ value, min, max, step = 1, label, onCommit }: { value: number; min: number; max: number; step?: number; label: string; onCommit(value: number): void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  const take = (text: string) => {
    setDraft(text);
    const next = Number(text);
    if (text.trim() !== '' && Number.isFinite(next) && next >= min && next <= max && (step < 1 || Number.isInteger(next)) && next !== value) onCommit(next);
  };
  return <input type="number" aria-label={label} min={min} max={max} step={step} value={draft} onChange={event => take(event.target.value)} onBlur={() => setDraft(String(value))} />;
}
// A line of text that is saved when the user leaves it (every keystroke would be a write to the server for the per-orchestrator page).
function Line({ value, label, placeholder, maxLength, clean, onCommit }: { value: string; label: string; placeholder?: string; maxLength: number; clean?(text: string): string; onCommit(value: string): void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  return <input type="text" aria-label={label} placeholder={placeholder} maxLength={maxLength} value={draft} onChange={event => setDraft(clean ? clean(event.target.value) : event.target.value)}
    onBlur={() => { if (draft !== value) onCommit(draft); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}
const Switch = ({ label, checked, onChange }: { label: string; checked: boolean; onChange(on: boolean): void }) =>
  <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={event => onChange(event.target.checked)} />;

function FolderRows({ folders, max, addLabel, pickTitle, onChange, report }: { folders: string[]; max: number; addLabel: string; pickTitle: string; onChange(folders: string[]): void; report(cause: unknown): void }) {
  const add = async () => {
    try { const picked = await chooseFolder(pickTitle, ''), folder = picked && folderPath(picked); if (folder && !folders.includes(folder)) onChange([...folders, folder]); }
    catch (cause) { report(cause); }
  };
  return <>
    {folders.map(folder => <Row key={folder} title={basename(folder.replace(/\\/g, '/'))} hint={LTR + folder}><IconButton icon="trash" label="목록에서 빼기" onClick={() => onChange(folders.filter(item => item !== folder))} /></Row>)}
    <div className="setting-row orch-set-add"><button type="button" className="set-btn" disabled={folders.length >= max} onClick={() => void add()}><Icon name="folderPlus" size={14} />{addLabel}</button></div>
  </>;
}
function FinishRows({ value, onChange }: { value: OrchestrationSettings['commit']; onChange(value: OrchestrationSettings['commit']): void }) {
  return <>
    <Row title="작업을 마치면" hint="사용자가 직접 말한 지시가 항상 우선합니다."><Dropdown label="작업을 마치면" value={value.policy} options={POLICIES} onChange={policy => onChange({ ...value, policy: policy as FinishPolicy })} /></Row>
    {value.policy === 'pr' && <Row title="PR 대상 브랜치" hint="비우면 저장소의 기본 브랜치로 보냅니다."><Line label="PR 대상 브랜치" value={value.prBase} maxLength={100} placeholder="기본 브랜치" clean={text => text.replace(/[^\w./-]/g, '')} onCommit={prBase => onChange({ ...value, prBase })} /></Row>}
    <Row title="추가 지시" hint="러너가 일을 마칠 때 함께 지킬 규칙입니다."><Line label="추가 지시" value={value.note} maxLength={1000} placeholder="예: 커밋 메시지는 한국어로" onCommit={note => onChange({ ...value, note })} /></Row>
  </>;
}
function RunnerRows({ value, onChange }: { value: OrchestrationSettings['runners']; onChange(value: OrchestrationSettings['runners']): void }) {
  return <>
    <Row title="동시에 여는 러너" hint={`한 오케스트레이터가 동시에 열어 두는 러너 수입니다. (1–${BOUNDS.maxActive})`}><Num label="동시에 여는 러너" value={value.maxActive} min={1} max={BOUNDS.maxActive} onCommit={maxActive => onChange({ ...value, maxActive })} /></Row>
    <Row title="쉬는 러너 보관" hint={`이 기간 동안 다시 쓰지 않은 러너는 보드에서 내립니다. 대화는 남습니다. 일 단위 (1–${BOUNDS.keepDays})`}><Num label="쉬는 러너 보관" value={value.keepDays} min={1} max={BOUNDS.keepDays} onCommit={keepDays => onChange({ ...value, keepDays })} /></Row>
  </>;
}
function CompactRows({ value, onChange }: { value: OrchestrationSettings['compact']; onChange(value: OrchestrationSettings['compact']): void }) {
  return <>
    <Row title="자동 압축" hint="러너의 컨텍스트가 창에 닿으면 요약합니다. 끄면 오케스트레이터가 작업 사이에 직접 압축합니다."><Switch label="자동 압축" checked={value.window !== 0} onChange={on => onChange({ ...value, window: on ? 388_000 : 0 })} /></Row>
    {value.window !== 0 && <Row title="자동 압축 창" hint={`모델의 창이 더 작으면 모델의 창을 따릅니다. 천 토큰 단위 (${BOUNDS.compactMinK}–${BOUNDS.compactMaxK})`}><Num label="자동 압축 창" value={Math.round(value.window / 1000)} min={BOUNDS.compactMinK} max={BOUNDS.compactMaxK} onCommit={k => onChange({ ...value, window: k * 1000 })} /></Row>}
    <Row title="유휴 압축" hint="쉬는 러너를 캐시가 식기 전에 압축합니다."><Switch label="유휴 압축" checked={value.idle} onChange={idle => onChange({ ...value, idle })} /></Row>
  </>;
}
function useAccounts() {
  const [status, setStatus] = useState<AgentAccounts | null>(null);
  useEffect(() => { let live = true; api<AgentAccounts>('agent-accounts/status').then(next => { if (live) setStatus(next); }, () => {}); return () => { live = false; }; }, []);
  return AGENTS.flatMap(agent => (status?.agents[agent]?.accounts ?? []).filter(account => ACCOUNT_ID.test(account.id)).map(account => ({ agent, account, key: `${agent}:${account.id}` })));
}
const accountHint = (agent: typeof AGENTS[number], account: AgentAccount) => [agentNames[agent], accountDetail(account)].filter(Boolean).join(', ');

// Extra usage beyond a plan, and an API key: spent only on the accounts switched on here. An account with nothing to say is not written at all.
function CreditRows({ value, onChange }: { value: OrchestrationSettings['credit']; onChange(value: OrchestrationSettings['credit']): void }) {
  const accounts = useAccounts();
  const put = (agent: string, id: string, rule: { allow: boolean; capUsd: number }) => {
    const mine = { ...value[agent] }, all = { ...value };
    if (rule.allow || rule.capUsd) mine[id] = { allow: rule.allow, capUsd: rule.capUsd }; else delete mine[id];
    if (Object.keys(mine).length) all[agent] = mine; else delete all[agent];
    onChange(all);
  };
  if (!accounts.length) return <p className="setting-note">등록된 계정이 없습니다.</p>;
  return <>{accounts.map(({ agent, account, key }) => {
    const rule = value[agent]?.[account.id] ?? { allow: false, capUsd: 0 };
    return <Row key={key} title={account.label} hint={accountHint(agent, account)}>
      {rule.allow && <label className="orch-set-money">$<Num label={`${account.label} 크레딧 상한`} value={rule.capUsd} min={0} max={BOUNDS.capUsd} step={0.01} onCommit={capUsd => put(agent, account.id, { ...rule, capUsd: Math.round(capUsd * 100) / 100 })} /></label>}
      <Switch label={`${account.label} 크레딧 허용`} checked={rule.allow} onChange={allow => put(agent, account.id, { allow, capUsd: allow ? rule.capUsd : 0 })} />
    </Row>;
  })}</>;
}

// Which providers and logins runners may use. Nothing listed means all of them; the AI picks among the allowed ones by what is left of their usage.
// A switch is on while its item is allowed; the last allowed one stays on, and a list that names everything is saved as empty.
function RunnerAccessRows({ value, onChange }: { value: OrchestrationSettings['runnerAccess']; onChange(value: OrchestrationSettings['runnerAccess']): void }) {
  const accounts = useAccounts(), providers = AGENTS.filter(agent => accounts.some(item => item.agent === agent));
  if (!accounts.length) return <p className="setting-note">등록된 계정이 없습니다.</p>;
  const providerOn = (agent: typeof AGENTS[number]) => !value.providers.length || value.providers.includes(agent);
  const accountOn = (agent: typeof AGENTS[number], id: string) => !value.accounts[agent]?.length || value.accounts[agent].includes(id);
  const setProvider = (agent: typeof AGENTS[number], on: boolean) => {
    const current = providers.filter(providerOn), next = on ? [...current, agent] : current.filter(item => item !== agent);
    if (!next.length) return;
    onChange({ ...value, providers: next.length === providers.length ? [] : AGENTS.filter(item => next.includes(item)) });
  };
  const setAccount = (agent: typeof AGENTS[number], id: string, on: boolean) => {
    const mine = accounts.filter(item => item.agent === agent).map(item => item.account.id), current = mine.filter(item => accountOn(agent, item)), next = on ? [...current, id] : current.filter(item => item !== id);
    if (!next.length) return;
    const { [agent]: _, ...others } = value.accounts;
    onChange({ ...value, accounts: next.length === mine.length ? others : { ...others, [agent]: mine.filter(item => next.includes(item)) } });
  };
  return <>{providers.map(agent => <Fragment key={agent}>
    <Row title={agentNames[agent]} hint="이 Provider의 러너를 허용합니다."><Switch label={`${agentNames[agent]} 허용`} checked={providerOn(agent)} onChange={on => setProvider(agent, on)} /></Row>
    {providerOn(agent) && accounts.filter(item => item.agent === agent).map(({ account, key }) => <Row key={key} title={account.label} hint={accountDetail(account)}>
      <Switch label={`${account.label} 허용`} checked={accountOn(agent, account.id)} onChange={on => setAccount(agent, account.id, on)} /></Row>)}
  </Fragment>)}</>;
}

const cleanModel = (text: string) => text.replace(/[^\w.[\]-]/g, '');
// Both pages are dialogs, which cover the corner errors are shown in: what fails is said in the page itself.
const Failure = ({ text }: { text: string }) => text ? <p className="setting-note orch-set-error" role="alert">{text}</p> : null;

export function OrchestrationSection({ settings, onChange }: { settings: Settings; onChange(settings: Settings): void }) {
  const [error, setError] = useState(''), report = (cause: unknown) => setError(errorText(cause));
  const value = settings.orchestration, set = (patch: Partial<OrchestrationSettings>) => onChange({ ...settings, orchestration: { ...value, ...patch } });
  const notify = (key: keyof OrchestrationSettings['notify'], title: string, hint: string) =>
    <Row title={title} hint={hint}><Switch label={title} checked={value.notify[key]} onChange={on => set({ notify: { ...value.notify, [key]: on } })} /></Row>;
  return <>
    <Failure text={error} />
    <Group title="개발 폴더">
      <p className="setting-note">프로젝트 접근이 자동인 오케스트레이터는 이 폴더 안에서만 프로젝트를 찾습니다.</p>
      <FolderRows folders={value.devFolders} max={BOUNDS.devFolders} addLabel="폴더 추가" pickTitle="개발 폴더 선택" onChange={devFolders => set({ devFolders, devFoldersSet: true })} report={report} />
    </Group>
    <Group title="러너">
      <RunnerRows value={value.runners} onChange={runners => set({ runners })} />
      <Row title="응답 없음 알림" hint="작업 중인 러너가 이 시간 동안 아무 출력이 없으면 알립니다. 분 단위 (2–120)"><Num label="응답 없음 알림" value={value.stallMinutes} min={2} max={120} onCommit={stallMinutes => set({ stallMinutes })} /></Row>
    </Group>
    <Group title="마무리"><FinishRows value={value.commit} onChange={commit => set({ commit })} /></Group>
    <Group title="압축"><CompactRows value={value.compact} onChange={compact => set({ compact })} /></Group>
    <Group title="새 오케스트레이터">
      <Row title="AI 에이전트"><Dropdown label="AI 에이전트" value={value.model.agent} options={(['claude', 'codex'] as const).map(agent => ({ value: agent, label: agentNames[agent] }))} onChange={agent => set({ model: { ...value.model, agent: agent as 'claude' | 'codex', model: '' }, modelPicked: true })} /></Row>
      <Row title="모델" hint="비우면 AI 에이전트의 기본 모델로 시작합니다."><Line label="모델" value={value.model.model} maxLength={100} placeholder="기본 모델" clean={cleanModel} onCommit={model => set({ model: { ...value.model, model }, modelPicked: true })} /></Row>
      <Row title="Effort"><Dropdown label="Effort" value={value.model.effort} options={EFFORTS.map(effort => ({ value: effort, label: effortLabel(effort) }))} onChange={effort => set({ model: { ...value.model, effort: effort as typeof EFFORTS[number] }, modelPicked: true })} /></Row>
    </Group>
    <Group title="러너 기본 모델">
      <p className="setting-note">오케스트레이터가 모델을 정하지 않을 때 씁니다.</p>
      {(['claude', 'codex'] as const).map(agent => <Fragment key={agent}>
        <Row title={`${agentNames[agent]} 모델`} hint={agent === 'codex' ? '비우면 기본 모델로 시작합니다.' : undefined}><Line label={`${agentNames[agent]} 모델`} value={value.runnerModel[agent].model} maxLength={100} placeholder="기본 모델" clean={cleanModel} onCommit={model => set({ runnerModel: { ...value.runnerModel, [agent]: { ...value.runnerModel[agent], model } }, runnerModelPicked: true })} /></Row>
        <Row title={`${agentNames[agent]} Effort`}><Dropdown label={`${agentNames[agent]} Effort`} value={value.runnerModel[agent].effort} options={EFFORTS.map(effort => ({ value: effort, label: effortLabel(effort) }))} onChange={effort => set({ runnerModel: { ...value.runnerModel, [agent]: { ...value.runnerModel[agent], effort: effort as typeof EFFORTS[number] } }, runnerModelPicked: true })} /></Row>
      </Fragment>)}
    </Group>
    <Group title="알림">
      {notify('needs', '확인 필요', '질문, 승인 요청, 프로젝트 추가 요청이 생겼을 때')}
      {notify('done', '작업 완료', '작업이 닫혔을 때')}
      {notify('failed', '실패와 멈춤', '러너가 실패하거나 응답이 없을 때')}
      {notify('usage', '사용 제한', '사용 제한에 걸려 러너가 멈추거나 예약이 실패했을 때')}
    </Group>
    <Group title="러너 로그인과 Provider">
      <p className="setting-note">오케스트레이터가 러너에 쓸 수 있는 로그인과 Provider입니다. 오케스트레이터가 남은 사용량을 보고 이 안에서 알맞게 나눠 씁니다. 모두 켜 두면 제한이 없습니다.</p>
      <RunnerAccessRows value={value.runnerAccess} onChange={runnerAccess => set({ runnerAccess })} />
    </Group>
    <Group title="크레딧">
      <p className="setting-note">플랜 한도를 넘는 추가 사용과 API 키 계정은 허용한 계정에서만 씁니다. 상한은 달러이고 0이면 두지 않습니다.</p>
      <CreditRows value={value.credit} onChange={credit => set({ credit })} />
    </Group>
  </>;
}

// ---- one orchestrator ----
const WINDOW_DEFAULT = { usage: 90, share: 20 };
function RuleRows({ value, windows, onChange }: { value: SpendRules; windows: boolean; onChange(value: SpendRules): void }) {
  const windowRow = (key: 'usage' | 'share', title: string, hint: string) => {
    const rule = value[key];
    return <Row title={title} hint={hint}>
      {rule && <label className="orch-set-money"><Num label={`${title} 퍼센트`} value={rule.percent} min={1} max={100} onCommit={percent => onChange({ ...value, [key]: { ...rule, percent } })} />%</label>}
      <Dropdown label={title} value={rule?.window ?? ''} options={WINDOW_OPTIONS} onChange={window => { const { [key]: _, ...rest } = value; onChange(window ? { ...rest, [key]: { window: window as WindowRule['window'], percent: rule?.percent ?? WINDOW_DEFAULT[key] } } : rest); }} />
    </Row>;
  };
  return <>
    <Row title="비용 상한" hint="달러. 0이면 두지 않습니다."><label className="orch-set-money">$<Num label="비용 상한" value={value.cost ?? 0} min={0} max={1_000_000} step={0.01} onCommit={cost => { const { cost: _, ...rest } = value; onChange(cost > 0 ? { ...rest, cost: Math.round(cost * 100) / 100 } : rest); }} /></label></Row>
    {windows && windowRow('usage', '사용량 한도', '플랜 창의 사용률이 이 값에 닿으면 멈춥니다.')}
    {windows && windowRow('share', '사용량 할당', '제한을 건 뒤로 늘어난 사용률이 이 값에 닿으면 멈춥니다.')}
  </>;
}
const hasRules = (rules: SpendRules | undefined) => Boolean(rules && (rules.cost || rules.usage || rules.share));

function LimitRows({ value, onChange }: { value: GroupLimit | undefined; onChange(value: GroupLimit | null): void }) {
  const accounts = useAccounts(), limit = value ?? {}, per = limit.accounts ?? {};
  // An account the user opened to give it a rule: it is saved once it has one.
  const [open, setOpen] = useState<string[]>([]);
  const send = (next: GroupLimit) => {
    const kept = Object.fromEntries(Object.entries(next.accounts ?? {}).filter(([, rules]) => hasRules(rules))), { accounts: _, ...own } = next;
    const clean: GroupLimit = { ...own, ...(Object.keys(kept).length && { accounts: kept }) };
    onChange(hasRules(clean) || clean.accounts ? clean : null);
  };
  const listed = accounts.filter(item => hasRules(per[item.key]) || open.includes(item.key)), rest = accounts.filter(item => !listed.includes(item));
  return <>
    <RuleRows value={limit} windows onChange={own => send({ ...own, ...(limit.accounts && { accounts: limit.accounts }) })} />
    {listed.map(({ agent, account, key }) => <div key={key} className="orch-set-account">
      <header><strong>{account.label}</strong><small>{accountHint(agent, account)}</small>
        <IconButton icon="trash" label="계정 제한 지우기" onClick={() => { setOpen(previous => previous.filter(item => item !== key)); const { [key]: _, ...others } = per; send({ ...limit, accounts: others }); }} /></header>
      <RuleRows value={per[key] ?? {}} windows={account.kind !== 'key'} onChange={rules => send({ ...limit, accounts: { ...per, [key]: rules } })} />
    </div>)}
    {rest.length > 0 && <Row title="계정별 제한"><Dropdown label="계정별 제한" value="" placeholder="계정 선택" options={rest.map(({ agent, account, key }) => ({ value: key, label: account.label, hint: accountHint(agent, account) }))} onChange={key => setOpen(previous => [...previous, key])} /></Row>}
  </>;
}

type Part = 'commit' | 'runners' | 'compact';
export function OrchConfigDialog({ orch, defaults, onClose }: { orch: Orchestrator; defaults: OrchestrationSettings; onClose(): void }) {
  const [config, setConfig] = useState<OrchConfig>(orch.config), [error, setError] = useState(''), report = (cause: unknown) => setError(errorText(cause));
  // Shown at once, then replaced by what the server kept; a refused change puts the saved value back.
  const save = (patch: { [K in keyof OrchConfig]?: OrchConfig[K] | null }) => {
    setConfig(previous => { const next = { ...previous } as Record<string, unknown>; for (const [key, value] of Object.entries(patch)) if (value === null) delete next[key]; else next[key] = value; return next as OrchConfig; });
    void orchCall<{ config: OrchConfig }>('orch/config/set', { id: orch.id, config: patch }).then(answer => { setConfig(answer.config); setError(''); }, cause => { setConfig(orch.config); report(cause); });
  };
  const own = (part: Part, title: string, rows: ReactNode) => <Group title={title}>
    <Row title="기본값 사용" hint="끄면 이 오케스트레이터만 따로 정합니다."><Switch label={`${title} 기본값 사용`} checked={config[part] === undefined} onChange={on => save({ [part]: on ? null : defaults[part] })} /></Row>
    {config[part] !== undefined && rows}
  </Group>;
  return <Modal className="orch-modal orch-config" labelledBy="orch-config-title" onClose={onClose}>
    <IconButton icon="x" label="닫기" className="orch-modal-close" onClick={onClose} />
    <h2 id="orch-config-title">{orch.title}</h2>
    <div className="orch-config-scroll">
      <Failure text={error} />
      <Group title="프로젝트">
        <Row title="프로젝트 접근" hint={config.access === 'auto' ? '개발 폴더 안에서 프로젝트를 직접 찾아 씁니다.' : '아래 프로젝트 안에서만 일하고, 더 필요하면 요청합니다.'}>
          <span className="orch-seg" role="radiogroup" aria-label="프로젝트 접근">{(['auto', 'manual'] as const).map(access => <button key={access} type="button" role="radio" aria-checked={config.access === access} onClick={() => { if (config.access !== access) save({ access }); }}>{access === 'auto' ? '자동' : '수동'}</button>)}</span>
        </Row>
        <FolderRows folders={config.projects} max={BOUNDS.projects} addLabel="프로젝트 추가" pickTitle="프로젝트 폴더 선택" onChange={projects => save({ projects })} report={report} />
        <Row title="ADE 모드의 채팅" hint="ADE 모드에 열린 다른 채팅에게 일을 맡길 수 있는지 정합니다.">
          <Dropdown label="ADE 모드의 채팅" value={config.adeChats} options={[{ value: 'coordinate', label: '읽기와 조율만' }, { value: 'delegate', label: '일도 맡김' }]} onChange={adeChats => save({ adeChats: adeChats as OrchConfig['adeChats'] })} /></Row>
      </Group>
      {own('commit', '마무리', config.commit && <FinishRows value={config.commit} onChange={commit => save({ commit })} />)}
      {own('runners', '러너', config.runners && <RunnerRows value={config.runners} onChange={runners => save({ runners })} />)}
      {own('compact', '압축', config.compact && <CompactRows value={config.compact} onChange={compact => save({ compact })} />)}
      <Group title="사용 제한">
        <p className="setting-note">이 오케스트레이터와 그 러너 전체에 겁니다. 닿으면 러너가 멈추고 알려 줍니다.</p>
        <LimitRows value={config.limit} onChange={limit => save({ limit })} />
      </Group>
    </div>
  </Modal>;
}
