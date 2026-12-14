// The orchestration mode's settings (docs/ORCHESTRATOR.md, "설정"). Two places, one set of rows:
//   OrchestrationSection  the app-wide defaults, a section of the settings window (settings.orchestration; the server takes only a whole,
//                         clean value, orchestration/settings.js, so every control here writes a value that is already in range)
//   OrchConfigDialog      one orchestrator's own choices (o/<id>/config.json through `orch/config/set`): how it reaches projects, and what it
//                         overrides of the defaults. An override is a whole part (finishing, runners, compacting) or nothing; a part that
//                         follows the defaults still shows them (locked), so the user sees what holds before deciding to change it.
// The order is how often a row is wanted: what the user is told and how work is finished first, the tuning of compaction last and folded.
import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, basename, chooseFolder } from '../api';
import { can } from '../transport';
import { accountDetail, type AgentAccount, type AgentAccounts } from '../ChatStatus';
import { effortLabel } from '../chat-model';
import { agentNames, legacyAgent, type Settings } from '../Editor';
import { errorText } from '../errors';
import { Icon, IconButton } from '../Icon';
import { EffortSelect, fitEffort, ModelSelect, type AgentModels } from '../ModelSelect';
import { Advanced, Group, Row } from '../settings-rows';
import { Dropdown, Modal } from '../views';
import { KEEP_CHOICES, keepWord } from './Closed';
import { LTR } from './digest';
import { RulesGroup } from './Rules';
import type { ContextMode, FinishPolicy, OrchestrationSettings } from './settings';
import { orchCall, type GroupLimit, type OrchConfig, type Orchestrator, type SpendRules, type WindowRule } from './store';

// Grok Build replaces Cursor Agent: Cursor stays, last, as legacy (Editor.tsx legacyAgent).
const AGENTS = ['claude', 'codex', 'grok', 'cursor'] as const;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const POLICIES: { value: FinishPolicy; label: string; hint: string }[] = [
  { value: 'report', label: '보고만', hint: '고친 내용을 그대로 두고 알립니다' }, { value: 'commit', label: '커밋', hint: '커밋까지 합니다' },
  { value: 'push', label: '커밋하고 푸시', hint: '작업 브랜치에 푸시까지 합니다' }, { value: 'pr', label: 'PR까지', hint: '푸시하고 PR을 엽니다' }
];
// How the context work applies (docs/ORCHESTRATOR.md, "우편함과 맥락 스위치"). A project can say otherwise in its own panel.
export const CONTEXT_MODES: { value: ContextMode; label: string; hint: string }[] = [
  { value: 'off', label: '끔', hint: '예전 방식 그대로입니다. 일하는 러너에게 보낸 말은 바로 끼어들고, 러너는 작업의 맥락 없이 시작합니다' },
  { value: 'auto', label: '자동', hint: '일하는 러너에게는 우편함으로 전하고, 새 러너는 작업의 맥락에서 시작하며, 이어 쓸지 새로 띄울지 조언합니다' },
  { value: 'pack', label: '묶음', hint: '자동에 더해, 새로 띄우는 편이 싼 러너에게 이유 없이 이어 보내는 것을 막고 같은 폴더의 세션은 차례로 돌립니다' }
];
const WINDOW_OPTIONS = [{ value: '', label: '없음' }, { value: 'session', label: '5시간' }, { value: 'weekly', label: '주간' }];
const ACCOUNT_ID = /^[\w.:@-]{1,128}$/;
// The same bounds as the server's (orchestration/settings.js LIMITS).
const BOUNDS = { maxActive: 16, keepDays: 365, compactMinK: 50, compactMaxK: 2000, capUsd: 100_000, devFolders: 16, projects: 64 };
const folderPath = (value: string) => value.length > 1 ? value.replace(/[\\/]+$/, '') : value;
// Set while a part follows the defaults: its controls show the default and take no input (a fieldset disables the native ones, this the dropdowns).
const Inherited = createContext('');

// A number the user can type through: what is in the box is theirs until it is a value in range, which is then taken. `unit` follows the box.
function Num({ value, min, max, step = 1, label, unit, onCommit }: { value: number; min: number; max: number; step?: number; label: string; unit?: string; onCommit(value: number): void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  const take = (text: string) => {
    setDraft(text);
    const next = Number(text);
    if (text.trim() !== '' && Number.isFinite(next) && next >= min && next <= max && (step < 1 || Number.isInteger(next)) && next !== value) onCommit(next);
  };
  const box = <input type="number" aria-label={label} min={min} max={max} step={step} value={draft} onChange={event => take(event.target.value)} onBlur={() => setDraft(String(value))} />;
  return unit ? <span className="orch-set-num">{box}<small>{unit}</small></span> : box;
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
function Pick(props: Parameters<typeof Dropdown>[0]) {
  const inherited = useContext(Inherited);
  return <Dropdown {...props} locked={inherited || undefined} />;
}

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
    <Row title="작업을 마치면" hint={`${POLICIES.find(item => item.value === value.policy)?.hint ?? ''}. 대화에서 직접 다르게 말하면 그 말을 따릅니다.`}><Pick label="작업을 마치면" value={value.policy} options={POLICIES} onChange={policy => onChange({ ...value, policy: policy as FinishPolicy })} /></Row>
    {value.policy === 'pr' && <Row title="PR 대상 브랜치" hint="비우면 저장소의 기본 브랜치로 보냅니다."><Line label="PR 대상 브랜치" value={value.prBase} maxLength={100} placeholder="기본 브랜치" clean={text => text.replace(/[^\w./-]/g, '')} onCommit={prBase => onChange({ ...value, prBase })} /></Row>}
    <Row title="마칠 때 지킬 규칙" hint="러너가 일을 마칠 때마다 함께 지킵니다."><Line label="마칠 때 지킬 규칙" value={value.note} maxLength={1000} placeholder="예: 커밋 메시지는 한국어로" onCommit={note => onChange({ ...value, note })} /></Row>
  </>;
}
function RunnerRows({ value, onChange }: { value: OrchestrationSettings['runners']; onChange(value: OrchestrationSettings['runners']): void }) {
  return <>
    <Row title="동시에 일하는 러너" hint={`한 오케스트레이터가 한 번에 맡길 수 있는 러너 수입니다. 넘치는 일은 자리가 날 때까지 기다립니다. (1~${BOUNDS.maxActive})`}><Num label="동시에 일하는 러너" unit="개" value={value.maxActive} min={1} max={BOUNDS.maxActive} onCommit={maxActive => onChange({ ...value, maxActive })} /></Row>
    <Row title="쉬는 러너 정리" hint={`이 기간 동안 다시 쓰지 않은 러너는 보드에서 내립니다. 대화는 남습니다. (1~${BOUNDS.keepDays})`}><Num label="쉬는 러너 정리" unit="일 뒤" value={value.keepDays} min={1} max={BOUNDS.keepDays} onCommit={keepDays => onChange({ ...value, keepDays })} /></Row>
  </>;
}
// The one choice about finished work: it leaves the board's sight at once; this is how long it then waits before it is removed for good.
function TaskRows({ value, onChange }: { value: OrchestrationSettings['tasks']; onChange(value: OrchestrationSettings['tasks']): void }) {
  return <Row title="끝난 작업을 지우기까지" hint="끝난 작업은 보드에서 바로 '끝난 작업'으로 접힙니다. 이 기간이 지나면 보고서와 함께 저절로 완전히 지워지고, 그 전에는 보드에서 직접 지울 수 있습니다. 남은 일이 없는 대주제도 '끝난 작업'에서 빠지며, 개요 글과 결정 기록은 남습니다."><Pick label="끝난 작업을 지우기까지" value={String(value.keepDays)} options={KEEP_CHOICES.includes(value.keepDays) ? KEEP_CHOICES.map(days => ({ value: String(days), label: keepWord(days) })) : [...KEEP_CHOICES, value.keepDays].sort((a, b) => a - b).map(days => ({ value: String(days), label: keepWord(days) }))} onChange={days => onChange({ keepDays: Number(days) })} /></Row>;
}
function CompactRows({ value, onChange }: { value: OrchestrationSettings['compact']; onChange(value: OrchestrationSettings['compact']): void }) {
  return <>
    <Row title="자동 요약" hint="러너의 대화가 아래 크기에 닿으면 앞부분을 요약해 이어 갑니다. 끄면 오케스트레이터가 작업 사이에 직접 요약합니다."><Switch label="자동 요약" checked={value.window !== 0} onChange={on => onChange({ ...value, window: on ? 388_000 : 0 })} /></Row>
    {value.window !== 0 && <Row title="요약하는 크기" hint={`모델의 컨텍스트 창이 더 작으면 그쪽을 따릅니다. (${BOUNDS.compactMinK}~${BOUNDS.compactMaxK})`}><Num label="요약하는 크기" unit="천 토큰" value={Math.round(value.window / 1000)} min={BOUNDS.compactMinK} max={BOUNDS.compactMaxK} onCommit={k => onChange({ ...value, window: k * 1000 })} /></Row>}
    <Row title="쉬는 동안 요약" hint="쉬는 러너를 프롬프트 캐시가 식기 전에 요약해 다음 일을 싸게 시작합니다."><Switch label="쉬는 동안 요약" checked={value.idle} onChange={idle => onChange({ ...value, idle })} /></Row>
  </>;
}
function useAccounts() {
  const [status, setStatus] = useState<AgentAccounts | null>(null);
  useEffect(() => { let live = true; api<AgentAccounts>('agent-accounts/status').then(next => { if (live) setStatus(next); }, () => {}); return () => { live = false; }; }, []);
  // The server lists Grok Build's logins too (agent-accounts.js KEY_AGENTS); the shared type names only the first three.
  const agents = status?.agents as Partial<Record<typeof AGENTS[number], { accounts: AgentAccount[] }>> | undefined;
  return AGENTS.flatMap(agent => (agents?.[agent]?.accounts ?? []).filter(account => ACCOUNT_ID.test(account.id)).map(account => ({ agent, account, key: `${agent}:${account.id}` })));
}
const accountHint = (agent: typeof AGENTS[number], account: AgentAccount) => [agentNames[agent], accountDetail(account)].filter(Boolean).join(', ');
// An account's name with its agent in front: three "CLI 로그인" rows say nothing until each says whose it is.
const accountTitle = (agent: typeof AGENTS[number], account: AgentAccount) => `${agentNames[agent]}: ${account.label}`;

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
    return <Row key={key} title={accountTitle(agent, account)} hint={accountDetail(account) || undefined}>
      {rule.allow && <label className="orch-set-money" title="이번 달 이 계정에서 쓸 최대 금액. 0이면 제한 없음">상한 $<Num label={`${account.label} 크레딧 상한`} value={rule.capUsd} min={0} max={BOUNDS.capUsd} step={0.01} onCommit={capUsd => put(agent, account.id, { ...rule, capUsd: Math.round(capUsd * 100) / 100 })} /></label>}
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
    <Row title={agentNames[agent]} hint={agent === legacyAgent ? '레거시입니다. 오케스트레이터는 사용자가 Cursor를 지정할 때만 씁니다.' : '이 Provider의 러너를 허용합니다.'}><Switch label={`${agentNames[agent]} 허용`} checked={providerOn(agent)} onChange={on => setProvider(agent, on)} /></Row>
    {providerOn(agent) && accounts.filter(item => item.agent === agent).map(({ account, key }) => <Row key={key} title={account.label} hint={accountDetail(account)}>
      <Switch label={`${account.label} 허용`} checked={accountOn(agent, account.id)} onChange={on => setAccount(agent, account.id, on)} /></Row>)}
  </Fragment>)}</>;
}

// A model is chosen from the Provider's own list (the chat's colors), and its Effort from the levels that model takes; nothing is typed.
type OrchAgent = 'claude' | 'codex';
function OrchModel({ agent, value, label, onChange }: { agent: OrchAgent; value: string; label: string; onChange(model: string, list: AgentModels | null): void }) {
  const inherited = useContext(Inherited);
  return <ModelSelect agent={agent} call={api} label={label} defaultLabel="기본 모델" locked={inherited || undefined} value={value} onChange={onChange} />;
}
function OrchEffort({ agent, model, value, label, onChange }: { agent: OrchAgent; model: string; value: string; label: string; onChange(effort: typeof EFFORTS[number]): void }) {
  const inherited = useContext(Inherited);
  return <EffortSelect agent={agent} call={api} label={label} only={EFFORTS} model={model} locked={inherited || undefined} value={value} onChange={effort => onChange(effort as typeof EFFORTS[number])} />;
}
const fit = (agent: OrchAgent, list: AgentModels | null, model: string, effort: typeof EFFORTS[number]) => fitEffort(agent, list, model, effort, EFFORTS) as typeof EFFORTS[number];
// Both pages are dialogs, which cover the corner errors are shown in: what fails is said in the page itself.
const Failure = ({ text }: { text: string }) => text ? <p className="setting-note orch-set-error" role="alert">{text}</p> : null;

export function OrchestrationSection({ settings, onChange }: { settings: Settings; onChange(settings: Settings): void }) {
  const [error, setError] = useState(''), report = (cause: unknown) => setError(errorText(cause));
  const value = settings.orchestration, set = (patch: Partial<OrchestrationSettings>) => onChange({ ...settings, orchestration: { ...value, ...patch } });
  const notify = (key: keyof OrchestrationSettings['notify'], title: string, hint: string) =>
    <Row title={title} hint={hint}><Switch label={title} checked={value.notify[key]} onChange={on => set({ notify: { ...value.notify, [key]: on } })} /></Row>;
  return <>
    <Failure text={error} />
    <p className="setting-note">오케스트레이터마다 따로 바꿀 수 있습니다. 대시보드 오른쪽 위의 톱니바퀴를 누르세요.</p>
    <Group title="알림">
      {notify('needs', '확인 필요', '러너의 질문, 승인 요청, 프로젝트 추가 요청이 생겼을 때')}
      {notify('done', '작업 완료', '작업이 끝났을 때')}
      {notify('failed', '실패와 멈춤', '러너가 실패하거나 아래 시간 동안 아무 출력이 없을 때')}
      <Row title="멈춤으로 보는 시간" hint="일하는 러너가 이 시간 동안 아무 출력이 없으면 알립니다. 실행 중인 도구가 있으면 3배까지 기다립니다. (2~120)"><Num label="멈춤으로 보는 시간" unit="분" value={value.stallMinutes} min={2} max={120} onCommit={stallMinutes => set({ stallMinutes })} /></Row>
      {notify('usage', '사용 한도', '사용 한도에 닿아 러너가 멈추거나 예약한 일을 실행하지 못했을 때')}
    </Group>
    <Group title="마무리"><FinishRows value={value.commit} onChange={commit => set({ commit })} /></Group>
    {can('orch/rules') && <RulesGroup />}
    <Group title="새 오케스트레이터의 모델">
      <p className="setting-note">이미 만든 오케스트레이터는 그 대화의 입력창 아래에서 바꿉니다.</p>
      <Row title="AI 에이전트"><Pick label="AI 에이전트" value={value.model.agent} options={(['claude', 'codex'] as const).map(agent => ({ value: agent, label: agentNames[agent] }))} onChange={agent => set({ model: { ...value.model, agent: agent as 'claude' | 'codex', model: '' }, modelPicked: true })} /></Row>
      <Row title="모델"><OrchModel agent={value.model.agent} label="모델" value={value.model.model} onChange={(model, list) => set({ model: { ...value.model, model, effort: fit(value.model.agent, list, model, value.model.effort) }, modelPicked: true })} /></Row>
      <Row title="Effort" hint="높을수록 오래 생각하고 비용이 늘어납니다."><OrchEffort agent={value.model.agent} model={value.model.model} label="Effort" value={value.model.effort} onChange={effort => set({ model: { ...value.model, effort }, modelPicked: true })} /></Row>
    </Group>
    <Group title="러너의 기본 모델">
      <p className="setting-note">오케스트레이터가 일에 맞는 모델을 따로 정하지 않을 때 씁니다.</p>
      {(['claude', 'codex'] as const).map(agent => {
        const name = `${agentNames[agent]} 모델`, mine = value.runnerModel[agent];
        return <Fragment key={agent}>
          <Row title={name}><OrchModel agent={agent} label={name} value={mine.model} onChange={(model, list) => set({ runnerModel: { ...value.runnerModel, [agent]: { ...mine, model, effort: fit(agent, list, model, mine.effort) } }, runnerModelPicked: true })} /></Row>
          <Row title={`${agentNames[agent]} Effort`}><OrchEffort agent={agent} model={mine.model} label={`${agentNames[agent]} Effort`} value={mine.effort} onChange={effort => set({ runnerModel: { ...value.runnerModel, [agent]: { ...mine, effort } }, runnerModelPicked: true })} /></Row>
        </Fragment>;
      })}
    </Group>
    <Group title="러너"><RunnerRows value={value.runners} onChange={runners => set({ runners })} /></Group>
    <Group title="끝난 작업"><TaskRows value={value.tasks} onChange={tasks => set({ tasks })} /></Group>
    <Group title="맥락 묶음">
      <p className="setting-note">러너가 작업의 맥락에서 시작하고, 서로의 끼어들기를 우편함으로 막고, 오케스트레이터가 쉬면 가벼운 새 세션으로 이어 가게 합니다. 프로젝트마다 따로 정할 수 있습니다(대시보드의 프로젝트 칸).</p>
      <Row title="맥락 묶음" hint={CONTEXT_MODES.find(item => item.value === value.contextMode)?.hint}><Pick label="맥락 묶음" value={value.contextMode} options={CONTEXT_MODES} onChange={contextMode => set({ contextMode: contextMode as ContextMode })} /></Row>
    </Group>
    <Group title="개발 폴더">
      <p className="setting-note">"다른 프로젝트도 스스로 찾기"를 켠 오케스트레이터는 이 폴더 안에서 프로젝트를 찾아 씁니다.</p>
      <FolderRows folders={value.devFolders} max={BOUNDS.devFolders} addLabel="폴더 추가" pickTitle="개발 폴더 선택" onChange={devFolders => set({ devFolders, devFoldersSet: true })} report={report} />
    </Group>
    <Group title="지식 저장소">
      <p className="setting-note">내가 모아 둔 자료 폴더와 그 안을 찾는 명령입니다. 설계, 재설계, 낯선 분야의 일은 러너가 만들기 전에 여기서 먼저 찾아봅니다. 비워 두면 쓰지 않습니다.</p>
      <Row title="폴더" hint="자료가 있는 폴더의 절대 경로"><Line label="지식 저장소 폴더" value={value.knowledge.folder} maxLength={1024} placeholder="C:/Users/me/archive" onCommit={folder => set({ knowledge: { ...value.knowledge, folder: folder.trim() } })} /></Row>
      <Row title="찾는 명령" hint="그 폴더에서 실행합니다. 과제를 넣을 자리는 따옴표로 둡니다."><Line label="지식 저장소 찾는 명령" value={value.knowledge.command} maxLength={300} placeholder={"python C:/Users/me/archive/tools/archive.py brief '<과제 한 문장>'"} onCommit={command => set({ knowledge: { ...value.knowledge, command: command.trim() } })} /></Row>
    </Group>
    <Group title="러너 로그인과 Provider">
      <p className="setting-note">오케스트레이터가 러너에 쓸 수 있는 로그인과 Provider입니다. 오케스트레이터가 남은 사용량을 보고 이 안에서 알맞게 나눠 씁니다. 모두 켜 두면 제한이 없습니다.</p>
      <RunnerAccessRows value={value.runnerAccess} onChange={runnerAccess => set({ runnerAccess })} />
    </Group>
    <Group title="추가 사용과 API 키">
      <p className="setting-note">플랜 한도를 넘는 추가 사용과 API 키(쓴 만큼 과금)는 켠 계정에서만 씁니다. 상한이 0이면 제한하지 않습니다.</p>
      <CreditRows value={value.credit} onChange={credit => set({ credit })} />
    </Group>
    <Advanced><Group title="대화 요약"><CompactRows value={value.compact} onChange={compact => set({ compact })} /></Group></Advanced>
  </>;
}

// ---- one orchestrator ----
const WINDOW_DEFAULT = { usage: 90, share: 20 };
function RuleRows({ value, windows, onChange }: { value: SpendRules; windows: boolean; onChange(value: SpendRules): void }) {
  const windowRow = (key: 'usage' | 'share', title: string, hint: string) => {
    const rule = value[key];
    return <Row title={title} hint={hint}>
      {rule && <label className="orch-set-money"><Num label={`${title} 퍼센트`} value={rule.percent} min={1} max={100} onCommit={percent => onChange({ ...value, [key]: { ...rule, percent } })} />%</label>}
      <Pick label={title} value={rule?.window ?? ''} options={WINDOW_OPTIONS} onChange={window => { const { [key]: _, ...rest } = value; onChange(window ? { ...rest, [key]: { window: window as WindowRule['window'], percent: rule?.percent ?? WINDOW_DEFAULT[key] } } : rest); }} />
    </Row>;
  };
  return <>
    <Row title="비용 상한" hint="이 금액을 쓰면 멈춥니다. 0이면 두지 않습니다."><label className="orch-set-money">$<Num label="비용 상한" value={value.cost ?? 0} min={0} max={1_000_000} step={0.01} onCommit={cost => { const { cost: _, ...rest } = value; onChange(cost > 0 ? { ...rest, cost: Math.round(cost * 100) / 100 } : rest); }} /></label></Row>
    {windows && windowRow('usage', '플랜 사용률 한도', '고른 플랜 창(5시간, 주간)의 사용률이 이 값에 닿으면 멈춥니다.')}
    {windows && windowRow('share', '이 일에 쓸 몫', '한도를 정한 때부터 늘어난 사용률이 이 값에 닿으면 멈춥니다. 다른 일에 쓸 몫을 남겨 둘 때 씁니다.')}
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
      <header><strong>{accountTitle(agent, account)}</strong><small>{accountDetail(account)}</small>
        <IconButton icon="trash" label="계정 한도 지우기" onClick={() => { setOpen(previous => previous.filter(item => item !== key)); const { [key]: _, ...others } = per; send({ ...limit, accounts: others }); }} /></header>
      <RuleRows value={per[key] ?? {}} windows={account.kind !== 'key'} onChange={rules => send({ ...limit, accounts: { ...per, [key]: rules } })} />
    </div>)}
    {rest.length > 0 && <Row title="계정 하나에만 한도 두기"><Pick label="계정 하나에만 한도 두기" value="" placeholder="계정 선택" options={rest.map(({ agent, account, key }) => ({ value: key, label: accountTitle(agent, account), hint: accountHint(agent, account) }))} onChange={key => setOpen(previous => [...previous, key])} /></Row>}
  </>;
}

type Part = 'commit' | 'runners' | 'compact' | 'tasks';
export function OrchConfigDialog({ orch, defaults, onClose }: { orch: Orchestrator; defaults: OrchestrationSettings; onClose(): void }) {
  const [config, setConfig] = useState<OrchConfig>(orch.config), [error, setError] = useState(''), report = (cause: unknown) => setError(errorText(cause));
  // Shown at once, then replaced by what the server kept; a refused change puts the saved value back.
  const save = (patch: { [K in keyof OrchConfig]?: OrchConfig[K] | null }) => {
    setConfig(previous => { const next = { ...previous } as Record<string, unknown>; for (const [key, value] of Object.entries(patch)) if (value === null) delete next[key]; else next[key] = value; return next as OrchConfig; });
    void orchCall<{ config: OrchConfig }>('orch/config/set', { id: orch.id, config: patch }).then(answer => { setConfig(answer.config); setError(''); }, cause => { setConfig(orch.config); report(cause); });
  };
  // A part that follows the defaults shows them, locked; switching "따로 정하기" on starts from them.
  const own = (part: Part, title: string, rows: (value: NonNullable<OrchConfig[Part]>) => ReactNode) => {
    const mine = config[part] !== undefined;
    return <Group title={title}>
      <Row title="이 오케스트레이터만 따로 정하기" hint={mine ? '끄면 설정 › 오케스트레이션의 기본값으로 돌아갑니다.' : '지금은 아래의 기본값(설정 › 오케스트레이션)을 따릅니다.'}><Switch label={`${title}: 따로 정하기`} checked={mine} onChange={on => save({ [part]: on ? defaults[part] : null })} /></Row>
      <Inherited.Provider value={mine ? '' : '기본값을 따르는 중'}><fieldset className="orch-set-part" disabled={!mine}>{rows((config[part] ?? defaults[part]) as NonNullable<OrchConfig[Part]>)}</fieldset></Inherited.Provider>
    </Group>;
  };
  return <Modal className="orch-modal orch-config" labelledBy="orch-config-title" onClose={onClose}>
    <header className="orch-config-head"><h2 id="orch-config-title">{orch.title}</h2><small>이 오케스트레이터 설정</small><IconButton icon="x" label="닫기" onClick={onClose} /></header>
    <div className="orch-config-scroll">
      <Failure text={error} />
      <Group title="이름">
        <Row title="이름" hint="비우면 그대로 두고, 오케스트레이터가 대화에 맞게 스스로 바꾸기도 합니다."><Line label="이름" value={orch.title} maxLength={80} onCommit={name => { if (name.trim()) void orchCall('orch/update', { id: orch.id, title: name.trim() }).catch(report); }} /></Row>
      </Group>
      <Group title="프로젝트">
        <FolderRows folders={config.projects} max={BOUNDS.projects} addLabel="프로젝트 추가" pickTitle="프로젝트 폴더 선택" onChange={projects => save({ projects })} report={report} />
        <Row title="다른 프로젝트도 스스로 찾기" hint={config.access === 'auto' ? '개발 폴더(설정 › 오케스트레이션) 안에서 필요한 프로젝트를 찾아 묻지 않고 씁니다.' : '위 프로젝트에서만 일하고, 더 필요하면 확인 필요로 먼저 묻습니다.'}>
          <Switch label="다른 프로젝트도 스스로 찾기" checked={config.access === 'auto'} onChange={on => save({ access: on ? 'auto' : 'manual' })} /></Row>
        <Row title="ADE 모드의 채팅에도 일 맡기기" hint={config.adeChats === 'delegate' ? 'ADE 모드에 열린 다른 채팅에게도 일을 시킬 수 있습니다.' : '끄면 ADE 모드의 채팅에게는 진행을 묻고 순서만 조율합니다.'}>
          <Switch label="ADE 모드의 채팅에도 일 맡기기" checked={config.adeChats === 'delegate'} onChange={on => save({ adeChats: on ? 'delegate' : 'coordinate' })} /></Row>
      </Group>
      {own('commit', '마무리', value => <FinishRows value={value as OrchestrationSettings['commit']} onChange={commit => save({ commit })} />)}
      {own('runners', '러너', value => <RunnerRows value={value as OrchestrationSettings['runners']} onChange={runners => save({ runners })} />)}
      {own('tasks', '끝난 작업', value => <TaskRows value={value as OrchestrationSettings['tasks']} onChange={tasks => save({ tasks })} />)}
      <Group title="사용 한도">
        <p className="setting-note">이 오케스트레이터와 러너 전체에 겁니다. 닿으면 러너가 멈추고 알려 줍니다.</p>
        <LimitRows value={config.limit} onChange={limit => save({ limit })} />
      </Group>
      <Advanced>{own('compact', '대화 요약', value => <CompactRows value={value as OrchestrationSettings['compact']} onChange={compact => save({ compact })} />)}</Advanced>
    </div>
  </Modal>;
}
