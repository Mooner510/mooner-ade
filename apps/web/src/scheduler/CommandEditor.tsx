// Making or changing a Command (docs/SCHEDULER.md): its kind first, then what that kind needs. The server checks everything again (model.js) and its
// message is shown as it is. The Bypass mode is the user's own pick, here only.
import { useEffect, useState, type ReactNode } from 'react';
import { api, basename, chooseFolder } from '../api';
import type { AgentAccounts } from '../ChatStatus';
import { agentNames } from '../Editor';
import { errorText } from '../errors';
import { efforts } from '../chat-model';
import { Icon, IconButton } from '../Icon';
import { EffortSelect, fitEffort, ModelSelect } from '../ModelSelect';
import { Advanced, Group, Row } from '../settings-rows';
import { Dropdown, Modal } from '../views';
import { useMobile } from '../mobile';
import { blankWorkflow, WorkflowEditor, WorkflowGraph } from './WorkflowEditor';
import { KIND_ICON, KIND_LABEL, callableCommands, flattenCommands, schedCall, useScheduler, type AdeStep, type Command, type Notice, type ResultRule, type SchedAgent, type SchedKind, type Script } from './store';

type Draft = Omit<Command, 'id' | 'createdBy' | 'createdAt' | 'updatedAt' | 'order'> & { id?: string };
const KINDS: SchedKind[] = ['chat', 'shell', 'workflow', 'ade', 'service'];
// The name box's example: an empty name saves as the kind's label (the row says so), so the example must not look like that value.
const NAME_EXAMPLE: Record<SchedKind, string> = { shell: '예: 디스크 정리', service: '예: 개발 서버', ade: '예: 작업 화면 열기', chat: '예: 할 일 요약', workflow: '예: 빌드 후 배포' };
const KIND_HINT: Record<SchedKind, string> = { shell: '터미널 명령이나 스크립트를 한 번 실행하고 출력을 기록합니다', service: '켜 두고 끄는 명령, 예: ssh 포트 포워딩, 개발 서버', ade: '탭 열기, 알림 같은 ADE 기능을 차례로 실행합니다', chat: '정해 둔 요청을 AI 에이전트에게 보내고 답을 받아 둡니다', workflow: 'Command 여러 개를 순서, 분기, 병렬로 엮습니다' };
const script = (): Script => ({ source: 'inline', script: '', shell: '', cwd: '', env: {}, timeoutSec: 600, terminal: false });
const notice = () => ({ confirm: false, confirmText: '', notify: false, notifyText: '' });
export function blankCommand(kind: SchedKind, root?: string): Draft {
  const base = { name: '', kind, scope: root ? { type: 'project' as const, root } : { type: 'global' as const }, description: '', notes: '', notify: { success: false, failure: true, attention: true } };
  if (kind === 'shell') return { ...base, once: { concurrent: false, cooldownSec: 0 }, shell: script() };
  if (kind === 'service') return { ...base, service: { ...script(), timeoutSec: 0, multi: false, restart: { on: false, delaySec: 5, max: 5 }, on: notice(), off: notice() } };
  if (kind === 'ade') return { ...base, once: { concurrent: false, cooldownSec: 0 }, ade: { project: '', steps: [{ server: 'ade_control', tool: 'ade_notify', args: { message: '' }, waitMs: 0, onFail: 'stop' }] } };
  if (kind === 'workflow') return { ...base, once: { concurrent: false, cooldownSec: 0 }, workflow: blankWorkflow() };
  return { ...base, once: { concurrent: false, cooldownSec: 0 }, chat: { agent: 'claude', model: '', effort: '', mode: 'auto', account: '', folder: root ? '' : '', worktree: false, prompt: '', session: 'new', noSubagents: false, waitMin: 30, timeoutMin: 30 } };
}
const KNOWN_TOOLS: Record<string, string[]> = {
  ade_control: ['ade_state', 'ade_command', 'ade_open', 'ade_open_file', 'ade_focus', 'ade_notify', 'ade_settings_get', 'ade_settings_set', 'ade_update_check'],
  agent_bus: ['list_peers', 'send_message']
};
// What the window's MCP servers offer (sched/tools): the step lists come from it, and a picked tool shows its arguments. Until it answers (or when
// no project window is open) the built-in names above stand in.
type ToolSchema = { type?: string; description?: string; properties?: Record<string, { type?: string; description?: string }>; required?: string[] };
type ToolInfo = { name: string; description: string; input: ToolSchema };
const TYPE_WORD: Record<string, string> = { string: '글자', number: '숫자', integer: '정수', boolean: '참/거짓', array: '목록', object: '객체' };
const blankOf = (type?: string) => type === 'number' || type === 'integer' ? 0 : type === 'boolean' ? false : type === 'array' ? [] : type === 'object' ? {} : '';
function useTools(root: string) {
  const [servers, setServers] = useState<{ server: string; tools: ToolInfo[] }[] | null>(null);
  useEffect(() => {
    let live = true;
    api<{ servers: { server: string; tools: ToolInfo[] }[] }>('sched/tools', { root }).then(answer => { if (live) setServers(answer.servers); }, () => { if (live) setServers(null); });
    return () => { live = false; };
  }, [root]);
  return servers;
}
// What the server saves for a Command (model.js EFFORTS); the pickers offer the Provider's own models and each model's own levels within these.
const SAVED_EFFORTS = efforts;

function Num({ value, onChange, label, min = 0, max, unit }: { value: number; onChange(value: number): void; label: string; min?: number; max: number; unit?: string }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  return <span className="sched-num"><input type="number" aria-label={label} min={min} max={max} value={draft} onChange={event => { setDraft(event.target.value); const n = Number(event.target.value); if (event.target.value !== '' && Number.isFinite(n) && n >= min && n <= max) onChange(Math.round(n)); }} onBlur={() => setDraft(String(value))} />{unit && <small>{unit}</small>}</span>;
}
const Switch = ({ checked, onChange, label }: { checked: boolean; onChange(value: boolean): void; label: string }) => <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={event => onChange(event.target.checked)} />;
const envText = (env: Record<string, string>) => Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n');
function envOf(text: string) {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) { const at = line.indexOf('='); if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1); }
  return out;
}
// A required field that was left empty says so right under itself (the editor scrolls to it); `data-field` is how the editor finds it.
type Missing = { field: string; message: string };
const FieldError = ({ missing, field }: { missing: Missing | null; field: string }) => missing?.field === field ? <p className="sched-field-error" role="alert"><Icon name="alert" size={13} />{missing.message}</p> : null;
function FolderField({ value, onChange, label, placeholder, field, error }: { value: string; onChange(value: string): void; label: string; placeholder: string; field?: string; error?: string }) {
  return <span className="sched-field" data-field={field}>
    <span className="sched-folder">
      <input type="text" aria-label={label} aria-invalid={error ? true : undefined} value={value} placeholder={placeholder} spellCheck={false} onChange={event => onChange(event.target.value)} />
      <IconButton icon="folderOpen" label={`${label} 고르기`} onClick={() => void chooseFolder(label, value).then(path => { if (path) onChange(path); })} />
    </span>
    {error && <p className="sched-field-error" role="alert"><Icon name="alert" size={13} />{error}</p>}
  </span>;
}

// What a script Command runs, first: the person came to type this. The rest of its settings fold under "고급 옵션" (ScriptRest).
function ScriptMain({ value, onChange, service, missing }: { value: Script; onChange(value: Script): void; service: boolean; missing: Missing | null }) {
  // Kept as typed: rebuilding the text from the parsed list on each key would drop the new line an Enter just made.
  const [args, setArgs] = useState((value.args ?? []).join('\n'));
  return value.source === 'inline' ? <>
    <Row title="스크립트" hint="필수"><span /></Row>
    <textarea className={`sched-code${missing?.field === 'script' ? ' bad' : ''}`} data-field="script" aria-label="스크립트 내용" aria-invalid={missing?.field === 'script' || undefined} rows={6} spellCheck={false} value={value.script ?? ''} placeholder={service ? 'ssh -N -L 5432:localhost:5432 my-server' : 'echo hello'} onChange={event => onChange({ ...value, script: event.target.value })} />
    <FieldError missing={missing} field="script" />
  </> : <>
    <Row title="파일 경로" hint="필수. .sh .ps1 .bat .cmd 같은 확장자로 실행할 프로그램을 고릅니다."><span className="sched-field" data-field="file"><input type="text" aria-label="스크립트 파일 경로" aria-invalid={missing?.field === 'file' || undefined} spellCheck={false} value={value.file ?? ''} placeholder="/Users/me/scripts/backup.sh" onChange={event => onChange({ ...value, file: event.target.value })} /><FieldError missing={missing} field="file" /></span></Row>
    <Row title="인자" hint="한 줄에 하나씩"><textarea className="sched-code small" aria-label="스크립트 인자" rows={2} spellCheck={false} value={args} onChange={event => { setArgs(event.target.value); onChange({ ...value, args: event.target.value.split('\n').filter(item => item !== '') }); }} /></Row>
  </>;
}
function ScriptRest({ value, onChange, service }: { value: Script; onChange(value: Script): void; service: boolean }) {
  const [env, setEnv] = useState(envText(value.env));
  return <>
    <Row title="스크립트 출처"><Dropdown label="스크립트 출처" value={value.source} options={[{ value: 'inline', label: '직접 입력' }, { value: 'file', label: '파일' }]} onChange={source => onChange({ ...value, source: source as Script['source'], ...(source === 'file' ? { file: value.file ?? '', args: value.args ?? [] } : { script: value.script ?? '' }) })} /></Row>
    <Row title="작업 폴더" hint="비우면 프로젝트 폴더, 전역이면 홈 폴더"><FolderField label="작업 폴더" value={value.cwd} placeholder="기본" onChange={cwd => onChange({ ...value, cwd })} /></Row>
    <Row title="제한 시간" hint={service ? '0이면 끌 때까지 실행합니다' : '0이면 제한하지 않습니다'}><Num label="제한 시간" value={value.timeoutSec} max={7 * 86_400} unit="초" onChange={timeoutSec => onChange({ ...value, timeoutSec })} /></Row>
    {!service && <Row title="터미널에서 실행" hint="출력 기록 대신 터미널 탭에서 실행해 직접 입력할 수 있습니다."><Switch label="터미널에서 실행" checked={value.terminal} onChange={terminal => onChange({ ...value, terminal })} /></Row>}
    <Row title="셸" hint="비우면 터미널 설정의 셸"><input type="text" aria-label="셸" spellCheck={false} value={value.shell} placeholder="기본" onChange={event => onChange({ ...value, shell: event.target.value })} /></Row>
    <Row title="환경 변수" hint="한 줄에 이름=값"><textarea className="sched-code small" aria-label="환경 변수" rows={2} spellCheck={false} value={env} onChange={event => { setEnv(event.target.value); onChange({ ...value, env: envOf(event.target.value) }); }} /></Row>
  </>;
}

// A service's turning on or off: the question asked before (with the service's settings) or the notice after (with the other notices).
function NoticeFields({ title, part, value, onChange }: { title: '켜기' | '끄기'; part: 'confirm' | 'notify'; value: Notice; onChange(value: Notice): void }) {
  const on = title === '켜기';
  if (part === 'confirm') return <>
    <Row title={`${title} 전 확인`}><Switch label={`${title} 전 확인`} checked={value.confirm} onChange={confirm => onChange({ ...value, confirm })} /></Row>
    {value.confirm && <input type="text" className="sched-wide sched-sub" aria-label={`${title} 확인 문구`} maxLength={300} value={value.confirmText} placeholder={on ? '켤까요?' : '끌까요?'} onChange={event => onChange({ ...value, confirmText: event.target.value })} />}
  </>;
  const label = on ? '켜면 알림' : '끄면 알림';
  return <>
    <Row title={label}><Switch label={label} checked={value.notify} onChange={notify => onChange({ ...value, notify })} /></Row>
    {value.notify && <input type="text" className="sched-wide sched-sub" aria-label={`${title} 알림 문구`} maxLength={300} value={value.notifyText} placeholder={on ? '켜졌습니다.' : '꺼졌습니다.'} onChange={event => onChange({ ...value, notifyText: event.target.value })} />}
  </>;
}

// The JSON object a step's argument text holds, or null when it is not one.
function argsOf(text: string): Record<string, unknown> | null {
  try { const args = JSON.parse(text || '{}'); return args && typeof args === 'object' && !Array.isArray(args) ? args : null; } catch { return null; }
}
// `onInvalid`: the message saving shows while a step's arguments are not a JSON object (the text on screen would otherwise be dropped for the last valid one).
function StepFields({ steps, root, onChange, onInvalid }: { steps: AdeStep[]; root: string; onChange(steps: AdeStep[]): void; onInvalid(message: string): void }) {
  const [texts, setTexts] = useState(() => steps.map(step => JSON.stringify(step.args, null, 1)));
  const servers = useTools(root);
  const serverNames = servers?.length ? servers.map(item => item.server) : Object.keys(KNOWN_TOOLS);
  const toolsOf = (server: string) => servers?.find(item => item.server === server)?.tools.map(item => item.name) ?? KNOWN_TOOLS[server] ?? [];
  const infoOf = (step: AdeStep) => servers?.find(item => item.server === step.server)?.tools.find(item => item.name === step.tool);
  const bad = texts.map(text => argsOf(text) === null), first = bad.indexOf(true);
  useEffect(() => { onInvalid(first < 0 ? '' : `${first + 1}번 단계의 인자가 JSON 객체가 아닙니다. 고친 다음 저장하세요.`); }, [first, onInvalid]);
  const put = (index: number, change: Partial<AdeStep>) => onChange(steps.map((step, at) => at === index ? { ...step, ...change } : step));
  return <div className="sched-steps">
    {steps.map((step, index) => <div key={index} className="sched-step">
      <div className="sched-step-head">
        <b>{index + 1}</b>
        <input type="text" aria-label={`${index + 1}번 단계 MCP 서버`} list="sched-servers" spellCheck={false} value={step.server} onChange={event => put(index, { server: event.target.value })} />
        <input type="text" aria-label={`${index + 1}번 단계 도구`} list={`sched-tools-${step.server}`} spellCheck={false} value={step.tool} onChange={event => put(index, { tool: event.target.value })} />
        <IconButton icon="arrowUp" label="위로" disabled={index === 0} onClick={() => { const next = [...steps]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; const t = [...texts]; [t[index - 1], t[index]] = [t[index], t[index - 1]]; setTexts(t); onChange(next); }} />
        <IconButton icon="trash" label="단계 지우기" disabled={steps.length === 1} onClick={() => { setTexts(texts.filter((_, at) => at !== index)); onChange(steps.filter((_, at) => at !== index)); }} />
      </div>
      {(() => {
        const info = infoOf(step), props = Object.entries(info?.input.properties ?? {}), required = info?.input.required ?? [];
        if (!info) return step.tool && servers?.some(item => item.server === step.server) ? <small className="sched-step-info bad">이 서버에 없는 도구입니다.</small> : null;
        const fill = () => { const args = Object.fromEntries(props.filter(([key]) => required.includes(key) || !required.length).map(([key, prop]) => [key, blankOf(prop.type)])); setTexts(texts.map((item, at) => at === index ? JSON.stringify(args, null, 1) : item)); put(index, { args }); };
        return <small className="sched-step-info">
          {info.description && <span>{info.description.split(/(?<=[.!?。])\s/)[0]}</span>}
          {props.length > 0 && <span>인자: {props.map(([key, prop], at) => <span key={key} title={prop.description}>{at ? ', ' : ''}<code>{key}</code>{required.includes(key) ? ' (필수, ' : ' ('}{TYPE_WORD[prop.type ?? ''] ?? prop.type ?? '값'})</span>)}</span>}
          {props.length > 0 && !Object.keys(step.args).length && <button type="button" className="set-btn" onClick={fill}>인자 틀 넣기</button>}
        </small>;
      })()}
      <textarea className={`sched-code small${bad[index] ? ' bad' : ''}`} aria-label={`${index + 1}번 단계 인자 (JSON)`} rows={Math.min(10, Math.max(3, (texts[index] ?? '').split('\n').length))} spellCheck={false} value={texts[index] ?? '{}'}
        onChange={event => {
          const text = event.target.value, args = argsOf(text); setTexts(texts.map((item, at) => at === index ? text : item));
          if (args) put(index, { args });
        }} />
      <div className="sched-step-foot">
        <label>뒤에 대기 <Num label={`${index + 1}번 단계 뒤 대기`} value={step.waitMs} max={3_600_000} unit="ms" onChange={waitMs => put(index, { waitMs })} /></label>
        <Dropdown label={`${index + 1}번 단계 실패 시`} value={step.onFail} options={[{ value: 'stop', label: '실패하면 멈춤' }, { value: 'continue', label: '실패해도 계속' }]} onChange={onFail => put(index, { onFail: onFail as AdeStep['onFail'] })} />
      </div>
    </div>)}
    <datalist id="sched-servers">{serverNames.map(server => <option key={server} value={server} />)}</datalist>
    {serverNames.map(server => <datalist key={server} id={`sched-tools-${server}`}>{toolsOf(server).map(tool => <option key={tool} value={tool} />)}</datalist>)}
    <button type="button" className="set-btn" disabled={steps.length >= 30} onClick={() => { setTexts([...texts, '{}']); onChange([...steps, { server: 'ade_control', tool: '', args: {}, waitMs: 0, onFail: 'stop' }]); }}><Icon name="plus" size={14} />단계 더하기</button>
  </div>;
}

type Chat = NonNullable<Command['chat']>;
// The request and where the AI works, then which one does it. Everything else about the chat is ChatRest.
function ChatMain({ value, onChange, global, missing }: { value: Chat; onChange(value: Chat): void; global: boolean; missing: Missing | null }) {
  return <>
    <Row title="프롬프트" hint="필수. AI 에이전트에게 보낼 요청"><span /></Row>
    <textarea className={`sched-code${missing?.field === 'prompt' ? ' bad' : ''}`} data-field="prompt" aria-label="프롬프트" aria-invalid={missing?.field === 'prompt' || undefined} rows={5} value={value.prompt} placeholder="예: 오늘 들어온 이슈를 요약해 줘" onChange={event => onChange({ ...value, prompt: event.target.value })} />
    <FieldError missing={missing} field="prompt" />
    <Row title="폴더" hint={global ? '필수. AI 에이전트가 일할 폴더' : '비우면 프로젝트 폴더'}><FolderField label="채팅 폴더" field="folder" error={missing?.field === 'folder' ? missing.message : undefined} value={value.folder} placeholder={global ? '폴더를 고르세요' : '프로젝트 폴더'} onChange={folder => onChange({ ...value, folder })} /></Row>
    <Row title="AI 에이전트"><Dropdown label="AI 에이전트" value={value.agent} options={(['claude', 'codex', 'cursor'] as SchedAgent[]).map(agent => ({ value: agent, label: agentNames[agent], icon: agent }))} onChange={agent => onChange({ ...value, agent: agent as SchedAgent, model: '', effort: agent === 'cursor' ? '' : value.effort, mode: value.mode === 'ask' && agent !== 'cursor' ? 'auto' : value.mode, account: '' })} /></Row>
    <Row title="모델"><ModelSelect agent={value.agent} call={api} defaultLabel="기본 모델" value={value.model} onChange={(model, models) => onChange({ ...value, model, effort: fitEffort(value.agent, models, model, value.effort, SAVED_EFFORTS, '') })} /></Row>
  </>;
}
function ChatRest({ value, onChange }: { value: Chat; onChange(value: Chat): void }) {
  const [accounts, setAccounts] = useState<AgentAccounts | null>(null);
  useEffect(() => { void api<AgentAccounts>('agent-accounts/status').then(setAccounts, () => setAccounts(null)); }, []);
  const list = accounts?.agents[value.agent]?.accounts ?? [];
  const modes = [{ value: 'plan', label: '계획', hint: '고치지 않고 계획만 세웁니다' }, ...(value.agent === 'cursor' ? [{ value: 'ask', label: '질문', hint: '답만 하고 아무것도 바꾸지 않습니다' }] : []), { value: 'auto', label: '자동', hint: '안전한 작업은 묻지 않고 합니다' }, { value: 'bypass', label: 'Bypass', hint: '모든 작업을 묻지 않고 합니다' }];
  return <>
    {value.agent !== 'cursor' && <Row title="Effort"><EffortSelect agent={value.agent} call={api} model={value.model} only={SAVED_EFFORTS} defaultLabel="기본" value={value.effort} onChange={effort => onChange({ ...value, effort })} /></Row>}
    <Row title="모드" hint={modes.find(item => item.value === value.mode)?.hint}><Dropdown label="모드" value={value.mode} options={modes} onChange={mode => onChange({ ...value, mode: mode as typeof value.mode })} /></Row>
    <Row title="계정"><Dropdown label="계정" value={value.account} options={[{ value: '', label: '기본 계정' }, ...list.map(account => ({ value: account.id, label: account.label || account.id }))]} onChange={account => onChange({ ...value, account })} /></Row>
    <Row title="워크트리에서 실행"><Switch label="워크트리에서 실행" checked={value.worktree} onChange={worktree => onChange({ ...value, worktree })} /></Row>
    <Row title="채팅"><Dropdown label="채팅" value={value.session} options={[{ value: 'new', label: '매번 새 채팅', hint: '끝나면 닫고 기록만 남깁니다' }, { value: 'reuse', label: '같은 채팅 이어 쓰기' }]} onChange={session => onChange({ ...value, session: session as typeof value.session })} /></Row>
    <Row title="하위 에이전트 금지" hint="하위 에이전트와 백그라운드 작업을 쓰지 말고 이 턴 안에서 끝내라고 프롬프트에 덧붙입니다."><Switch label="하위 에이전트 금지" checked={value.noSubagents === true} onChange={noSubagents => onChange({ ...value, noSubagents })} /></Row>
    <Row title="응답 대기" hint="승인이나 질문이 뜨면 알리고 이만큼 기다린 뒤 멈춥니다."><Num label="응답 대기" value={value.waitMin} min={1} max={1440} unit="분" onChange={waitMin => onChange({ ...value, waitMin })} /></Row>
    <Row title="제한 시간" hint="0이면 제한하지 않습니다"><Num label="AI 채팅 제한 시간" value={value.timeoutMin} max={1440} unit="분" onChange={timeoutMin => onChange({ ...value, timeoutMin })} /></Row>
    <p className="setting-note">AI가 만든 파일을 실행 기록에 붙이려면 프롬프트에 "만든 파일의 절대 경로를 답에 한 줄씩 ADE_ARTIFACT: 경로 로 적어 줘"라고 써 두세요.</p>
  </>;
}

// Where a stored Command sits: the top list or inside another Command. Not into itself, its own sub-commands, or past the depth limit.
const MAX_DEPTH = 8;
function PlaceField({ command, value, onChange }: { command: Command; value: string; onChange(parentId: string): void }) {
  const tree = useScheduler(false).state?.commands ?? [], flat = flattenCommands(tree);
  const own = flattenCommands([command]), inside = new Set(own.map(item => item.command.id)), height = Math.max(...own.map(item => item.depth));
  const options = [{ value: '', label: '맨 위' }, ...flat.filter(item => !inside.has(item.command.id) && item.depth + 1 + height < MAX_DEPTH).map(item => ({ value: item.command.id, label: `${'  '.repeat(item.depth)}${item.command.name}` }))];
  return <Row title="위치" hint="맨 위 목록이나 다른 Command 안. 안에 둔 하위 Command도 함께 옮깁니다."><Dropdown label="위치" value={value} options={options} onChange={onChange} /></Row>;
}

// The graph is edited in its own full-window editor; the form shows it small, with how big it is.
function WorkflowFields({ draft, parentId, onChange }: { draft: Draft; parentId?: string; onChange(workflow: NonNullable<Command['workflow']>): void }) {
  const [open, setOpen] = useState(false), mobile = useMobile(), tree = useScheduler(false).state?.commands ?? [];
  const commands = flattenCommands(tree).map(item => item.command);
  const callable = new Set(callableCommands(tree, { id: draft.id, parentId }).map(item => item.id));
  const flow = draft.workflow!, steps = flow.nodes.filter(node => node.type === 'command').length;
  return <>
    <Row title="그래프" hint={`노드 ${flow.nodes.length}개, 단계 ${steps}개, 연결 ${flow.edges.length}개`}>{mobile ? <small className="sched-empty">그래프는 PC에서 고칩니다.</small> : <button type="button" className="set-btn" onClick={() => setOpen(true)}><Icon name="edit" size={13} />그래프 편집</button>}</Row>
    <WorkflowGraph workflow={flow} commands={commands} height={220} />
    {open && <WorkflowEditor workflow={flow} commands={commands} callable={callable} self={draft.id} name={draft.name || '새 워크플로'} onClose={() => setOpen(false)} onDone={workflow => { onChange(workflow); setOpen(false); }} />}
  </>;
}

// The rules an AI agent set (MCP), in a line each: what they look for and what they make of it.
const OUTCOME_WORD = { done: '완료', failed: '실패', attention: '확인 필요' } as const;
function ruleText(rule: ResultRule) {
  const when = [rule.match && `출력에 "${rule.match}"`, rule.exit?.length && `종료 코드 ${rule.exit.join(', ')}`].filter(Boolean).join(', ');
  return `${when} → ${OUTCOME_WORD[rule.outcome]}${rule.ask ? `: ${rule.ask}` : rule.title ? `: ${rule.title}` : ''}`;
}
function jobRulesText(rules: NonNullable<Command['jobs']>, commands: Command[]) {
  const name = (id: string) => commands.find(item => item.id === id)?.name ?? '(없는 Command)';
  return [rules.done.length && `완료로 볼 말: ${rules.done.join(', ')}`, rules.doing.length && `진행으로 볼 말: ${rules.doing.join(', ')}`,
    ...Object.entries(rules.handlers ?? {}).map(([type, id]) => `${type === '*' ? '나머지 할 일' : type} → ${name(id)}`)].filter((line): line is string => Boolean(line));
}
// What a Command cannot be saved without, found on the form itself so the message can stand under the field. The server checks everything again (model.js).
function missingOf(draft: Draft): Missing | null {
  const script = draft.shell ?? draft.service;
  if (script) return script.source === 'file' ? (script.file ?? '').trim() ? null : { field: 'file', message: '스크립트 파일 경로를 입력하세요.' } : (script.script ?? '').trim() ? null : { field: 'script', message: '스크립트를 입력하세요.' };
  if (draft.chat) {
    if (!draft.chat.prompt.trim()) return { field: 'prompt', message: '프롬프트를 입력하세요.' };
    if (draft.scope.type === 'global' && !draft.chat.folder.trim()) return { field: 'folder', message: '전역 Command는 폴더를 골라야 합니다.' };
  }
  return null;
}
type Props = { command: Command | null; kind?: SchedKind; projects: string[]; defaultRoot?: string; parentId?: string; onClose(): void; onSaved?(command: Command): void };
export function CommandEditor({ command, kind, projects, defaultRoot, parentId, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState<Draft | null>(() => command ? structuredClone(command) : kind ? blankCommand(kind, defaultRoot) : null);
  const [error, setError] = useState(''), [saving, setSaving] = useState(false), [invalid, setInvalid] = useState(''), [missing, setMissing] = useState<Missing | null>(null);
  const tree = useScheduler(false).state?.commands ?? [], currentParent = command ? flattenCommands(tree).find(item => item.command.id === command.id)?.parent?.id ?? '' : '';
  const [place, setPlace] = useState<string | null>(null), parentNow = place ?? currentParent;
  const set = (change: Partial<Draft>) => { setMissing(null); setDraft(previous => previous && { ...previous, ...change }); };
  const title = command ? `${command.name} 편집` : '새 Command';
  let body: ReactNode;
  if (!draft) body = <div className="sched-kinds">{KINDS.map(item => <button key={item} type="button" className="sched-kind" onClick={() => setDraft(blankCommand(item, defaultRoot))}><Icon name={KIND_ICON[item]} size={18} /><b>{KIND_LABEL[item]}</b><small>{KIND_HINT[item]}</small></button>)}</div>;
  else {
    const scopeValue = draft.scope.type === 'project' ? draft.scope.root : '';
    const scopeRoots = [...new Set([...projects, ...(scopeValue ? [scopeValue] : [])])];
    body = <>
      {/* What the person must give: the name and what it runs. Everything else is under 고급 옵션. */}
      <Group>
        <Row title="이름" hint={`비우면 "${KIND_LABEL[draft.kind]}"`}><input type="text" aria-label="이름" maxLength={60} value={draft.name} autoFocus={!command} placeholder={NAME_EXAMPLE[draft.kind]} onChange={event => set({ name: event.target.value })} /></Row>
        {draft.shell && <ScriptMain value={draft.shell} service={false} missing={missing} onChange={shell => set({ shell })} />}
        {draft.service && <ScriptMain value={draft.service} service missing={missing} onChange={script => set({ service: { ...draft.service!, ...script } })} />}
        {draft.ade && <StepFields steps={draft.ade.steps} root={draft.scope.type === 'project' ? draft.scope.root : draft.ade.project} onChange={steps => set({ ade: { ...draft.ade!, steps } })} onInvalid={setInvalid} />}
        {draft.chat && <ChatMain value={draft.chat} global={draft.scope.type === 'global'} missing={missing} onChange={chat => set({ chat })} />}
        {draft.workflow && <WorkflowFields draft={draft} parentId={parentId} onChange={workflow => set({ workflow })} />}
        {draft.result?.rules.length ? <Row title="결과 판정 규칙" hint="AI 에이전트가 정한 규칙입니다. 위에서부터 처음 맞는 규칙이 결과를 정합니다. 바꾸려면 AI에게 말하세요.">
          <ul className="sched-readonly">{draft.result.rules.map(rule => <li key={rule.id}>{ruleText(rule)}</li>)}</ul></Row> : null}
      </Group>
      <Advanced>
        <Group title="기본">
          <Row title="범위" hint="프로젝트 Command는 그 프로젝트가 열려 있을 때 버튼이 보입니다."><Dropdown label="범위" value={scopeValue} options={[{ value: '', label: '전역' }, ...scopeRoots.map(root => ({ value: root, label: basename(root), hint: root }))]} onChange={root => set({ scope: root ? { type: 'project', root } : { type: 'global' } })} /></Row>
          {command && <PlaceField command={command} value={parentNow} onChange={setPlace} />}
          <Row title="설명"><input type="text" className="sched-wide" aria-label="설명" maxLength={300} value={draft.description} onChange={event => set({ description: event.target.value })} /></Row>
          <Row title="AI 참고 사항" hint="나중에 이 Command를 고치는 AI 에이전트가 읽습니다. 만든 이유, 바꾸면 안 되는 것"><span /></Row>
          <textarea className="sched-code sched-notes" aria-label="AI 참고 사항" rows={3} maxLength={4000} value={draft.notes ?? ''} placeholder="예: 2026-12-07 인수인계 건을 놓치지 않으려고 만듦. 읽기 전용 조회만 할 것." onChange={event => set({ notes: event.target.value })} />
        </Group>
        {(draft.shell || draft.service || draft.chat || draft.ade) && <Group title={KIND_LABEL[draft.kind]}>
          {draft.shell && <ScriptRest value={draft.shell} service={false} onChange={shell => set({ shell })} />}
          {draft.service && <>
            <ScriptRest value={draft.service} service onChange={script => set({ service: { ...draft.service!, ...script } })} />
            <Row title="중복 실행" hint="켜진 동안 하나 더 켤 수 있습니다."><Switch label="중복 실행" checked={draft.service.multi} onChange={multi => set({ service: { ...draft.service!, multi } })} /></Row>
            <Row title="저절로 끝나면 다시 시작"><Switch label="자동 재시작" checked={draft.service.restart.on} onChange={on => set({ service: { ...draft.service!, restart: { ...draft.service!.restart, on } } })} /></Row>
            {draft.service.restart.on && <div className="sched-sub sched-inline">
              <label>간격 <Num label="재시작 간격" value={draft.service.restart.delaySec} min={1} max={3600} unit="초" onChange={delaySec => set({ service: { ...draft.service!, restart: { ...draft.service!.restart, delaySec } } })} /></label>
              <label>최대 <Num label="재시작 횟수" value={draft.service.restart.max} min={1} max={1000} unit="회" onChange={max => set({ service: { ...draft.service!, restart: { ...draft.service!.restart, max } } })} /></label>
            </div>}
            <NoticeFields title="켜기" part="confirm" value={draft.service.on} onChange={on => set({ service: { ...draft.service!, on } })} />
            <NoticeFields title="끄기" part="confirm" value={draft.service.off} onChange={off => set({ service: { ...draft.service!, off } })} />
          </>}
          {draft.ade && draft.scope.type === 'global' && <Row title="대상 프로젝트" hint="비우면 창에서 보고 있는 프로젝트"><Dropdown label="대상 프로젝트" value={draft.ade.project} options={[{ value: '', label: '보고 있는 프로젝트' }, ...[...new Set([...projects, ...(draft.ade.project ? [draft.ade.project] : [])])].map(root => ({ value: root, label: basename(root), hint: root }))]} onChange={project => set({ ade: { ...draft.ade!, project } })} /></Row>}
          {draft.chat && <ChatRest value={draft.chat} onChange={chat => set({ chat })} />}
        </Group>}
        {draft.once && <Group title="실행 규칙">
          <Row title="연속 실행" hint="이전 실행이 끝나기 전에 또 실행할 수 있습니다."><Switch label="연속 실행" checked={draft.once.concurrent} onChange={concurrent => set({ once: { ...draft.once!, concurrent } })} /></Row>
          <Row title="쿨다운" hint="실행을 시작한 때부터 이 시간 동안 다시 실행하지 않습니다."><Num label="쿨다운" value={draft.once.cooldownSec} max={30 * 86_400} unit="초" onChange={cooldownSec => set({ once: { ...draft.once!, cooldownSec } })} /></Row>
          <Row title="보고된 할 일 바로 처리" hint="이 Command 이름과 같은 종류로 새 할 일이 보고되면 바로 실행합니다. 켠 뒤에 새로 보고된 일만, 한 번에 둘까지. 밖으로 보내는 일은 보고서에서 고른 뒤에만 하게 하세요."><Switch label="보고된 할 일 바로 처리" checked={draft.job?.auto === true} onChange={auto => set({ job: auto ? { auto: true, autoSince: draft.job?.autoSince ?? 0 } : undefined })} /></Row>
          {draft.jobs && <Row title="Job 규칙" hint="AI 에이전트가 정한 규칙입니다. 바꾸려면 AI에게 말하세요."><ul className="sched-readonly">{jobRulesText(draft.jobs, flattenCommands(tree).map(item => item.command)).map(line => <li key={line}>{line}</li>)}</ul></Row>}
        </Group>}
        {/* A service has no success: it is turned on, turned off, or goes down by itself. */}
        <Group title="알림">
          {draft.service ? <>
            <NoticeFields title="켜기" part="notify" value={draft.service.on} onChange={on => set({ service: { ...draft.service!, on } })} />
            <NoticeFields title="끄기" part="notify" value={draft.service.off} onChange={off => set({ service: { ...draft.service!, off } })} />
            <Row title="저절로 꺼지면 알림" hint="끄지 않았는데 멈췄을 때"><Switch label="저절로 꺼지면 알림" checked={draft.notify.failure} onChange={failure => set({ notify: { ...draft.notify, failure } })} /></Row>
          </> : <>
            <Row title="성공하면 알림"><Switch label="성공하면 알림" checked={draft.notify.success} onChange={success => set({ notify: { ...draft.notify, success } })} /></Row>
            <Row title="실패하면 알림"><Switch label="실패하면 알림" checked={draft.notify.failure} onChange={failure => set({ notify: { ...draft.notify, failure } })} /></Row>
            {draft.chat && <Row title="확인 필요하면 알림" hint="AI가 확인할 것이 있다고 보고했을 때"><Switch label="확인 필요하면 알림" checked={draft.notify.attention !== false} onChange={attention => set({ notify: { ...draft.notify, attention } })} /></Row>}
          </>}
        </Group>
      </Advanced>
    </>;
  }
  const save = async () => {
    if (!draft) return;
    if (invalid && draft.ade) { setError(invalid); return; }
    const lacking = missingOf(draft);
    if (lacking) {
      setError(''); setMissing(lacking);
      requestAnimationFrame(() => { const field = document.querySelector<HTMLElement>(`.sched-editor [data-field="${lacking.field}"]`); field?.scrollIntoView({ block: 'center', behavior: 'smooth' }); (field?.matches('input, textarea') ? field : field?.querySelector<HTMLElement>('input, textarea'))?.focus({ preventScroll: true }); });
      return;
    }
    setSaving(true); setError('');
    try {
      // Sub-commands are saved on their own. Sending this form's copy would replace them with whatever was loaded when the editor opened.
      const { children, ...body } = draft;
      void children;
      const { command: saved } = await schedCall<{ command: Command }>('sched/command/upsert', { command: { ...body, name: body.name.trim() || KIND_LABEL[body.kind], ...(!command && parentId ? { parentId } : {}), ...(command && place !== null && place !== currentParent ? { parentId: place } : {}) } });
      onSaved?.(saved); onClose();
    }
    catch (cause) { setError(errorText(cause)); }
    finally { setSaving(false); }
  };
  return <Modal className="orch-modal orch-config sched-editor" labelledBy="sched-editor-title" onClose={onClose}>
    <header className="orch-config-head"><h2 id="sched-editor-title">{title}</h2>{draft && <small>{KIND_LABEL[draft.kind]}</small>}<IconButton icon="x" label="닫기" onClick={onClose} /></header>
    <div className="orch-config-scroll">{body}</div>
    {draft && <footer className="sched-editor-foot">
      {error && <p className="setting-note orch-set-error" role="alert">{error}</p>}
      {!command && <button type="button" onClick={() => setDraft(null)}>종류 다시 고르기</button>}
      <span className="spacer" />
      <button type="button" onClick={onClose}>취소</button>
      <button type="button" className="primary" disabled={saving} onClick={() => void save()}>저장</button>
    </footer>}
  </Modal>;
}
