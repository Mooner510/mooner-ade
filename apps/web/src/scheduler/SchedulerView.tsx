// The scheduler screen (docs/SCHEDULER.md): home (what waits for the person), an issue DB (IssueDb.tsx), a workflow with its graph, runs and settings,
// and a run node by node. What the sidebar picked is `selected` (store.ts pageOf).
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent, type ReactNode, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { api, basename, type ChatAgent } from '../api';
import { ChatSurface } from '../ChatSurface';
import { agentNames, type Settings } from '../Editor';
import { errorText } from '../errors';
import { Icon, IconButton } from '../Icon';
import { SchedulerIcon } from './SchedulerIcon';
import { Markdown } from '../Markdown';
import { setDrawer, useMobile } from '../mobile';
import { useFileChips, useLinkChips } from '../orchestration/chips';
import { QuickInput, type QuickItem, type QuickRequest } from '../QuickInput';
import type { Hub } from '../Workspace';
import { Dropdown, Modal } from '../views';
import { Artifacts } from './Artifacts';
import { ChatReader, ReaderEnvContext, type ReaderEnv } from './ChatReader';
import { HomeFailuresSection } from './HomeFailures';
import { InboxList, useInbox } from './HomeInbox';
import { DbPage, IssueDetail, NewDbDialog } from './IssueDb';
import { usePluginPages } from '../plugin-screens';
const PluginFrame = lazy(() => import('../PluginFrame').then(module => ({ default: module.PluginFrame })));
import { ButtonBoard, Placements } from './QuickRun';
import { askConfirm, RunControl, schedReport, useNow } from './RunControl';
import { ScheduleEditor } from './ScheduleEditor';
import {
  dueText, pageOf, schedAsk, schedCall, schedEditable, schedRunnable, STATUS_LABEL, took, TRIGGER_LABEL, schedResync, useCoalesced, useSchedChanges, useSchedLive, when,
  type ChatRef, type Home, type HomeAsk, type HomeAsked, type IssueTrigger, type NodeRun, type Run, type RunStatus, type SchedState, type Schedule, type Workflow, type WfNode
} from './store';
import { blankWorkflow, nodeTitle } from './WorkflowEditor';

const WorkflowGraph = lazy(() => import('./WorkflowEditor').then(module => ({ default: module.WorkflowGraph })));
const WorkflowEditor = lazy(() => import('./WorkflowEditor').then(module => ({ default: module.WorkflowEditor })));
const loading = <p className="sched-empty" role="status">불러오는 중…</p>;

// ---- small parts other screens use ----
const TONE: Record<string, string> = { running: 'work', done: 'done', failed: 'fail', timeout: 'fail', stopped: 'rest', skipped: 'rest', interrupted: 'rest' };
export const statusChip = (status: RunStatus) => <span className="sched-status" data-tone={TONE[status]}>{STATUS_LABEL[status]}</span>;
// Opens the editor for a new workflow (the sidebar's +) or a new issue DB.
export const newWorkflow = () => dispatchEvent(new CustomEvent('ade:sched-edit', { detail: null }));
export const newDb = () => dispatchEvent(new CustomEvent('ade:sched-new-db'));
export const editWorkflow = (id: string) => dispatchEvent(new CustomEvent('ade:sched-edit', { detail: id }));

// A log as text: stderr (marked red by the server) is drawn red; a terminal's other escapes are dropped.
function LogText({ text }: { text: string }) {
  const parts: { text: string; err: boolean }[] = [];
  let err = false;
  for (const piece of text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
    const code = /^\x1b\[([0-9;?]*)([A-Za-z])$/.exec(piece);
    if (code) { if (code[2] === 'm') for (const n of (code[1] || '0').split(';')) { if (n === '31' || n === '91') err = true; else if (n === '0' || n === '39') err = false; } continue; }
    if (piece) parts.push({ text: piece, err });
  }
  return <>{parts.map((part, index) => part.err ? <span key={index} className="sched-stderr">{part.text}</span> : part.text)}</>;
}

// The app's settings a run's words are drawn with (pictures, ```ui blocks, file chips), and which chat a file chip belongs to.
type SurfaceSettings = Pick<Settings, 'interactiveUi' | 'chatFileChipLabel'>;
const sources = new Map<string, ChatRef>();
const chipSource = (target: { chatId?: string }) => (target.chatId ? sources.get(target.chatId) : undefined) ?? null;
function Surface({ chat, settings, children }: { chat?: ChatRef; settings: SurfaceSettings; children: ReactNode }) {
  if (chat) sources.set(chat.chatId, chat);
  return <ChatSurface source={chat ? { projectId: chat.projectId, chatId: chat.chatId } : null} settings={settings}>{children}</ChatSurface>;
}

// An answer to a question: one of its options, or what the person writes.
function AnswerBar({ options, input, onAnswer }: { options: { id: string; label: string }[]; input: boolean; onAnswer(answer: { option?: string; text?: string }): Promise<unknown> }) {
  const [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const send = (answer: { option?: string; text?: string }) => { setBusy(true); void onAnswer(answer).catch(schedReport).finally(() => setBusy(false)); };
  if (!schedEditable) return null;
  return <div className="sched-answer-bar">
    {options.map(option => <button key={option.id} type="button" className="set-btn" disabled={busy} onClick={() => send({ option: option.id })}>{option.label}</button>)}
    {input && <span className="sched-answer-text">
      <input type="text" aria-label="답" placeholder="직접 입력" value={text} disabled={busy} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && text.trim()) send({ text: text.trim() }); }} />
      <button type="button" className="set-btn primary" disabled={busy || !text.trim()} onClick={() => send({ text: text.trim() })}>보내기</button>
    </span>}
  </div>;
}

// ---- home: what waits for the person ----
function useHome() {
  const [home, setHome] = useState<Home | null>(null);
  const load = useCallback(() => api<Home>('sched/home').then(setHome, () => setHome(home => home ?? { waiting: [], asked: [], mine: [], failures: [] })), []);
  useEffect(() => { void load(); }, [load]);
  const later = useCoalesced(load);
  useSchedChanges(useCallback(change => { if (!(change.run?.status === 'running' && !change.run.nodes)) later(); }, [later]));
  return home;
}
function HomePage({ state, projects, onSelect }: { state: SchedState; projects: string[]; onSelect(id: string): void }) {
  const home = useHome(), mobile = useMobile(), inbox = useInbox(state), [open, setOpen] = useState<{ db: string; id: string } | null>(null);
  // As on a DB page: the issue's screen takes the focus when it opens (so Esc reaches it), and the row it came from gets it back.
  const frame = useRef<HTMLDivElement>(null), opened = useRef(open?.id);
  useEffect(() => {
    if (open) frame.current?.querySelector<HTMLElement>('.issue-detail')?.focus({ preventScroll: true });
    else if (opened.current) document.querySelector<HTMLElement>(`.issue-inbox .issue-entry[data-issue-id="${CSS.escape(opened.current)}"] .issue-row`)?.focus();
    opened.current = open?.id;
  }, [open?.id]);
  if (!home) return loading;
  // An issue opens in the inbox as it does in its DB: its screen takes the place of the list, with the way back and to the next one in this list.
  const openDb = open ? inbox.dbs[open.db] : undefined;
  if (open && openDb) {
    const position = inbox.order.findIndex(item => item.id === open.id), go = (index: number) => { const next = inbox.order[index]; if (next) setOpen({ db: next.db, id: next.id }); };
    return <div ref={frame} className="issue-db" onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || !(event.target instanceof HTMLElement)) return;
      if (event.key === 'Escape' && !event.target.closest('input, textarea, select, [contenteditable], dialog, .issue-talk, [role=menu], .issue-new-draft')) { event.preventDefault(); setOpen(null); }
    }}>
      <IssueDetail key={open.id} db={openDb} issueId={open.id} state={state} onClose={() => setOpen(null)} navigation={<>
        <button type="button" className="issue-back" onClick={() => setOpen(null)} title="받은 함으로 돌아가기 (Esc)"><Icon name="arrowLeft" size={16} /><span>받은 함</span></button>
        <Icon name="chevronRight" size={13} />
        <span className="issue-nav">
          <IconButton icon="arrowUp" label="이전 이슈" disabled={position <= 0} onClick={() => go(position - 1)} />
          <IconButton icon="arrowDown" label="다음 이슈" disabled={position < 0 || position + 1 >= inbox.order.length} onClick={() => go(position + 1)} />
        </span>
      </>} />
    </div>;
  }
  const answerAsk = (item: HomeAsk) => (answer: { option?: string; text?: string }) => schedCall('sched/ask/answer', { id: item.workflowId, runId: item.runId, node: item.nodeId, ...answer });
  const answerIssue = (item: HomeAsked) => (answer: { option?: string; text?: string }) => schedCall('sched/issue/answer', { db: item.db, id: item.id, askId: item.ask.id, ...answer });
  const asks = home.waiting.length + home.asked.length, empty = !asks && !home.mine.length && !home.failures.length;
  return <div className="sched-overview sched-home">
    {empty && <div className="sched-welcome"><Icon name="check" size={28} /><h2>지금 할 일이 없습니다</h2>
      <p>답을 기다리는 질문, 내 차례인 이슈, 실패한 실행이 생기면 여기에 모입니다.</p>
      {schedEditable && <div className="sched-welcome-actions"><button type="button" className="set-btn" onClick={newDb}><Icon name="plus" size={13} />새 이슈 DB</button><button type="button" className="set-btn" onClick={newWorkflow}><Icon name="plus" size={13} />새 워크플로</button></div>}
    </div>}
    {asks > 0 && <section className="sched-section" aria-label="답 기다림">
      <header className="sched-overview-head"><h2>답 기다림</h2><em className="sched-count">{asks}</em></header>
      <ul className="sched-home-list">
        {home.waiting.map(item => <li key={`${item.runId}:${item.nodeId}`} className="sched-home-ask">
          <button type="button" className="sched-home-row" onClick={() => onSelect(`wf:${item.workflowId}:${item.runId}`)}><Icon name="graph" size={13} /><span className="sched-home-where">{item.name}</span><span className="sched-home-text">{item.text}</span><small>{when(item.at)}</small></button>
          <AnswerBar options={item.options} input={item.input} onAnswer={answerAsk(item)} />
        </li>)}
        {home.asked.map(item => <li key={`${item.db}:${item.id}`} className="sched-home-ask">
          <button type="button" className="sched-home-row" onClick={() => onSelect(`db:${item.db}:${item.id}`)}><Icon name="info" size={13} /><span className="sched-home-where">{item.dbName}</span><span className="sched-home-text"><b>{item.title}</b> {item.ask.text}</span><small>{when(item.ask.at)}</small></button>
          <AnswerBar options={item.ask.options} input={item.ask.input} onAnswer={answerIssue(item)} />
        </li>)}
      </ul>
    </section>}
    {(home.mine.length > 0 || JSON.stringify(inbox.view.filter) !== '{"mine":true}') && <InboxList inbox={inbox} onOpen={(db, id) => setOpen({ db, id })} />}
    {home.failures.length > 0 && <HomeFailuresSection failures={home.failures} state={state} onSelect={onSelect} chip={statusChip} />}
    <ButtonBoard state={state} roots={projects} mobile={mobile} />
  </div>;
}

// ---- a run, node by node ----
const nodeName = (node?: WfNode) => node ? nodeTitle(node) : '';
function NodeOutput({ workflow, run, node, settings }: { workflow: Workflow; run: Run; node: WfNode; settings: SurfaceSettings }) {
  const state = run.nodes?.[node.id], [output, setOutput] = useState<string | null>(null), [reading, setReading] = useState(false);
  const running = state?.status === 'running';
  useEffect(() => {
    let live = true;
    const read = () => api<{ output: string }>('sched/run-log', { id: workflow.id, runId: run.id, node: node.id }).then(value => { if (live) setOutput(value.output); }, () => { if (live) setOutput(''); });
    void read();
    if (!running) return () => { live = false; };
    const timer = setInterval(() => void read(), 1500);
    return () => { live = false; clearInterval(timer); };
  }, [workflow.id, run.id, node.id, running]);
  const ai = node.type === 'ai' || node.type === 'session', chat = state?.chat;
  const spec = node.type === 'ai' && node.target === 'session' ? workflow.nodes.find(item => item.type === 'session' && item.tag === node.tag) : node;
  return <div className="sched-node-out">
    {state?.error && <p className="sched-log-note" data-tone="fail">{state.error}</p>}
    {state?.answer && <p className="sched-log-note">답: {state.answer.timeout ? '시간 안에 답이 없었습니다' : state.answer.label ?? state.answer.text}</p>}
    {state?.waiting && <div className="sched-result" data-tone="warn"><span className="sched-result-head"><Icon name="info" size={14} /><b>{state.waiting.text}</b></span>
      <AnswerBar options={state.waiting.options} input={state.waiting.input} onAnswer={answer => schedCall('sched/ask/answer', { id: workflow.id, runId: run.id, node: node.id, ...answer })} /></div>}
    {chat && <div className="sched-tab-bar"><button type="button" className="set-btn" aria-expanded={reading} onClick={() => setReading(open => !open)}><Icon name="chat" size={13} />{reading ? '대화 닫기' : '대화 보기'}</button><small>{agentNames[spec?.agent ?? 'claude']}</small></div>}
    {chat && reading && <ChatReader at={{ id: workflow.id, runId: run.id, node: node.id }} chat={chat} agent={(spec?.agent ?? 'claude') as ChatAgent} folder={spec?.folder} onClose={() => setReading(false)} />}
    {output === null ? loading : !output ? <p className="sched-empty">{running ? (ai ? 'AI 에이전트가 답을 쓰는 중…' : '출력을 기다리는 중…') : '출력이 없습니다.'}</p>
      : ai ? <div className="sched-output sched-answer"><Surface chat={chat} settings={settings}><Markdown text={output} assistantReply /></Surface></div>
      : <pre className="sched-output"><LogText text={output} /></pre>}
  </div>;
}
// What a step printed, in one line: a session's chat id and an issue node's JSON are not for reading.
function stepLine(node: WfNode, output?: string) {
  if (!output || node.type === 'session') return '';
  if (node.type.startsWith('issue.')) { try { const value = JSON.parse(output) as unknown; if (Array.isArray(value)) return `이슈 ${value.length}개`; const title = (value as { title?: unknown } | null)?.title; if (typeof title === 'string') return title; } catch { /* plain text */ } }
  return output.split('\n').filter(Boolean).pop() ?? '';
}
function RunDetail({ workflow, runId, onBack, settings }: { workflow: Workflow; runId: string; onBack(): void; settings: SurfaceSettings }) {
  const [run, setRun] = useState<Run | null>(null), [error, setError] = useState(''), [picked, setPicked] = useState(''), [whole, setWhole] = useState<string | null>(null);
  const load = useCallback(() => api<{ run: Run }>('sched/run-log', { id: workflow.id, runId, view: 'run' }).then(value => { setRun(value.run); setError(''); }, cause => setError(errorText(cause))), [workflow.id, runId]);
  useEffect(() => { setRun(null); setPicked(''); setWhole(null); void load(); }, [load]);
  useSchedChanges(useCallback(change => { if (change.resync) void load(); else if (change.workflowId === workflow.id && change.run?.id === runId) setRun(now => ({ ...now, ...change.run! })); }, [workflow.id, runId, load]));
  const running = run?.status === 'running', now = useNow(running);
  // A failed run is looked at once it is open: it leaves the home's 최근 실패.
  useEffect(() => { if (run && (run.status === 'failed' || run.status === 'timeout') && !run.seen && schedEditable) void schedCall('sched/run/seen', { id: workflow.id, runId: run.id }).catch(() => {}); }, [run?.status, run?.seen, workflow.id, run?.id]);
  if (error) return <p className="setting-note orch-set-error">{error}</p>;
  if (!run) return loading;
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  const steps = Object.entries(run.nodes ?? {}).filter(([id]) => byId.has(id)).sort(([, a], [, b]) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const failedAt = run.failure?.nodeId, open = picked || steps.find(([, item]) => item.waiting)?.[0] || failedAt || '';
  return <div className="sched-log sched-run-detail">
    <div className="sched-log-head">
      <button type="button" className="set-btn sched-log-back" onClick={onBack}><Icon name="arrowLeft" size={13} />기록</button>
      {statusChip(run.status)}
      <span>{TRIGGER_LABEL[run.trigger] ?? run.trigger}, {when(run.startedAt)}{run.endedAt ? `, ${took(run.endedAt - run.startedAt)}` : running ? `, ${took(now - run.startedAt)}째` : ''}</span>
      {run.issue && <button type="button" className="sched-link" onClick={() => dispatchEvent(new CustomEvent('ade:sched-show', { detail: `db:${run.issue!.db}:${run.issue!.id}` }))}><Icon name="tag" size={12} />{run.issue.title ?? '이슈'}</button>}
      <span className="spacer" />
      {running && schedRunnable && <button type="button" className="set-btn" onClick={() => void schedCall('sched/stop', { id: workflow.id, runId: run.id }).catch(schedReport)}><Icon name="stop" size={12} />멈추기</button>}
    </div>
    {run.failure && <div className="sched-result" data-tone="fail"><span className="sched-result-head"><Icon name="error" size={14} /><b>{run.failure.node}에서 오류</b></span><small className="sched-result-note">{run.failure.error}</small></div>}
    {(run.error && !run.failure) || run.reason || run.message ? <p className="sched-log-note" data-tone={run.error ? 'fail' : undefined}>{run.error || run.reason || run.message}</p> : null}
    <Artifacts workflowId={workflow.id} run={run} />
    <Suspense fallback={null}><WorkflowGraph workflow={workflow} run={run.nodes} height={200} onPick={setPicked} /></Suspense>
    <ol className="sched-steps">{steps.map(([id, item]) => {
      const node = byId.get(id)!, tone = item.waiting ? 'warn' : id === failedAt ? 'fail' : TONE[item.status ?? ''];
      return <li key={id} data-open={open === id || undefined}>
        <button type="button" className="sched-step" data-tone={tone} aria-expanded={open === id} onClick={() => setPicked(open === id ? '-' : id)}>
          <span className="sched-dot" data-tone={tone} /><b>{nodeName(node)}</b>
          <small>{item.waiting ? '답을 기다리는 중' : item.status ? STATUS_LABEL[item.status as RunStatus] ?? item.status : ''}{(item.count ?? 0) > 1 ? `, ${item.count}회` : ''}{item.endedAt && item.startedAt ? `, ${took(item.endedAt - item.startedAt)}` : ''}</small>
          <span className="sched-step-line">{item.error ?? stepLine(node, item.output)}</span>
        </button>
        {open === id && <NodeOutput workflow={workflow} run={run} node={node} settings={settings} />}
      </li>;
    })}</ol>
    <div className="sched-tab-bar"><button type="button" className="set-btn" onClick={() => whole === null ? void api<{ output: string }>('sched/run-log', { id: workflow.id, runId: run.id }).then(value => setWhole(value.output), schedReport) : setWhole(null)}><Icon name="file" size={12} />{whole === null ? '전체 출력' : '전체 출력 닫기'}</button></div>
    {whole !== null && <pre className="sched-output"><LogText text={whole || '출력이 없습니다.'} /></pre>}
  </div>;
}

// ---- a workflow's page ----
function Runs({ workflow, status, setStatus, onOpen }: { workflow: Workflow; status: string; setStatus(value: string): void; onOpen(runId: string): void }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const load = useCallback(() => api<{ runs: Run[] }>('sched/runs', { id: workflow.id, limit: 100 }).then(value => setRuns(value.runs), () => setRuns([])), [workflow.id]);
  useEffect(() => { void load(); }, [load]);
  const later = useCoalesced(load);
  useSchedChanges(useCallback(change => { if (change.resync || (change.workflowId === workflow.id && (!change.run || change.run.status !== 'running' || !runs?.some(item => item.id === change.run!.id)))) later(); }, [workflow.id, later, runs]));
  if (!runs) return loading;
  if (!runs.length) return <p className="sched-empty">아직 실행한 적이 없습니다.</p>;
  const shown = runs.filter(run => !status || run.status === status);
  return <div className="sched-history">
    <div className="issue-tool-row">
      <Dropdown label="실행 상태" value={status} options={[{ value: '', label: '모든 상태' }, ...Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }))]} onChange={setStatus} />
      <small className="issue-tool-count" role="status">최근 {runs.length}건 중 {shown.length}건</small>
    </div>
    {!shown.length && <p className="sched-empty">이 상태의 실행 기록이 없습니다.</p>}
    <ul className="sched-runs">{shown.map(run => <li key={run.id}><button type="button" onClick={() => onOpen(run.id)}>
    {statusChip(run.status)}
    <span className="sched-run-when">{when(run.startedAt)}</span>
    <span className="sched-run-by">{TRIGGER_LABEL[run.trigger] ?? run.trigger}</span>
    <span className="sched-run-line">{run.failure ? `${run.failure.node}: ${run.failure.error}` : run.issue?.title ?? run.error ?? run.reason ?? run.message ?? run.lastLine ?? ''}</span>
    <span className="sched-run-took">{run.endedAt ? took(run.endedAt - run.startedAt) : ''}</span>
  </button></li>)}</ul></div>;
}
function Num({ label, hint, value, onChange, max, unit }: { label: string; hint?: string; value: number; onChange(value: number): void; max: number; unit: string }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  return <label className="sched-setting"><span className="sched-setting-name">{label}{hint && <small>{hint}</small>}</span><span className="sched-num"><input type="number" aria-label={label} min={0} max={max} value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => { const n = Number(draft); if (Number.isFinite(n) && n >= 0 && n <= max && n !== value) onChange(Math.round(n)); else setDraft(String(value)); }} /><small>{unit}</small></span></label>;
}
function WorkflowSettings({ workflow, state }: { workflow: Workflow; state: SchedState }) {
  const [editing, setEditing] = useState<Schedule | null | false>(false), [sessions, setSessions] = useState<Record<string, unknown>>({}), [kept, setKept] = useState<Record<string, string>>({});
  useEffect(() => { void api<{ sessions: Record<string, unknown> }>('sched/sessions', { id: workflow.id }).then(value => setSessions(value.sessions), () => {}); void api<{ state: Record<string, string> }>('sched/state', { id: workflow.id }).then(value => setKept(value.state), () => {}); }, [workflow.id, workflow.updatedAt, state.summary[workflow.id]?.last?.id]);
  const patch = (set: object) => void schedCall('sched/workflow/patch', { id: workflow.id, set }).catch(schedReport);
  const schedules = state.schedules.filter(item => item.workflowId === workflow.id), dbs = state.dbs, triggers = workflow.triggers.issue;
  const putTriggers = (list: IssueTrigger[]) => patch({ triggers: { issue: list } });
  const ON: Record<IssueTrigger['on'], string> = { created: '이슈가 만들어지면', status: '상태가 바뀌면', answered: '질문에 답하면' };
  if (!schedEditable) return <p className="sched-empty">이 기기에서는 설정을 바꿀 수 없습니다.</p>;
  return <div className="sched-settings">
    <section className="sched-section"><h3>실행 규칙</h3>
      <Num label="쿨다운" value={workflow.settings.cooldownSec} max={2592000} unit="초" onChange={cooldownSec => patch({ settings: { cooldownSec } })} />
      <Num label="전체 제한 시간" value={Math.round(workflow.settings.timeoutSec / 60)} max={10080} unit="분" hint="0이면 제한 없음" onChange={minutes => patch({ settings: { timeoutSec: minutes * 60 } })} />
      <label className="sched-setting"><span>동시에 여러 번 실행</span><input type="checkbox" role="switch" checked={workflow.settings.concurrent} onChange={event => patch({ settings: { concurrent: event.target.checked } })} /></label>
      <label className="sched-setting"><span>실패하면 알림</span><input type="checkbox" role="switch" checked={workflow.settings.notifyFailure} onChange={event => patch({ settings: { notifyFailure: event.target.checked } })} /></label>
    </section>
    <section className="sched-section"><h3>스케줄</h3>
      <ul className="sched-schedules">{schedules.map(schedule => { const status = state.scheduleStatus[schedule.id]; return <li key={schedule.id}>
        <input type="checkbox" role="switch" aria-label={`${schedule.name || schedule.cron} 켜기`} checked={schedule.enabled} onChange={event => void schedCall('sched/schedule/upsert', { schedule: { ...schedule, enabled: event.target.checked } }).catch(schedReport)} />
        <span className="sched-sched-main"><b>{schedule.name || status?.text || schedule.cron}</b><small className="sched-cron-line"><code>{schedule.cron}</code>{status?.next && <span>다음 {when(status.next)}</span>}</small></span>
        <IconButton icon="edit" label="스케줄 편집" onClick={() => setEditing(schedule)} />
        <IconButton icon="trash" label="스케줄 지우기" onClick={() => void askConfirm('스케줄 지우기', `${schedule.name || schedule.cron}을 지울까요?`, '지우기').then(yes => yes && schedCall('sched/schedule/delete', { id: schedule.id })).catch(schedReport)} />
      </li>; })}</ul>
      <button type="button" className="set-btn" onClick={() => setEditing(null)}><Icon name="plus" size={13} />스케줄</button>
    </section>
    <section className="sched-section"><h3>이슈에서 시작</h3>
      {!dbs.length ? <p className="sched-empty">이슈 DB를 만들면 이슈가 생기거나 바뀔 때 이 워크플로를 시작할 수 있습니다.</p> : <>
        {triggers.map((trigger, index) => <div key={index} className="sched-trigger">
          <Dropdown label="이슈 DB" value={trigger.db} options={dbs.map(db => ({ value: db.id, label: db.name }))} onChange={db => putTriggers(triggers.map((item, at) => at === index ? { ...item, db } : item))} />
          <Dropdown label="이벤트" value={trigger.on} options={(Object.keys(ON) as IssueTrigger['on'][]).map(on => ({ value: on, label: ON[on] }))} onChange={on => putTriggers(triggers.map((item, at) => at === index ? { db: item.db, on: on as IssueTrigger['on'] } : item))} />
          {trigger.on === 'status' && <input type="text" aria-label="상태 id" placeholder="상태 id (비우면 모두)" defaultValue={trigger.status ?? ''} onBlur={event => putTriggers(triggers.map((item, at) => at === index ? { ...item, ...(event.target.value.trim() ? { status: event.target.value.trim() } : { status: undefined }) } : item))} />}
          <IconButton icon="x" label="빼기" onClick={() => putTriggers(triggers.filter((_, at) => at !== index))} />
        </div>)}
        <button type="button" className="set-btn" onClick={() => putTriggers([...triggers, { db: dbs[0].id, on: 'created' }])}><Icon name="plus" size={13} />이벤트</button>
        {triggers.length > 0 && <Num label="같은 이슈 다시 실행 간격" hint="이 시간 안에는 같은 이슈로 다시 시작하지 않습니다" value={workflow.settings.issueCooldownMin ?? 30} max={10080} unit="분" onChange={issueCooldownMin => patch({ settings: { issueCooldownMin } })} />}
        <p className="sched-empty">DB 설정에서 이 워크플로를 연결하면 이슈 상세에 실행 버튼으로도 보입니다.</p>
      </>}
    </section>
    <section className="sched-section"><h3>버튼 위치</h3><Placements target={workflow.id} project={workflow.scope.type === 'project'} state={state} /></section>
    {Object.keys(sessions).length > 0 && <section className="sched-section"><h3>이어 쓰는 AI 세션</h3>
      <ul className="sched-kept">{Object.keys(sessions).map(tag => <li key={tag}><code>{tag}</code><span className="spacer" /><button type="button" className="set-btn" onClick={() => void schedCall('sched/session/reset', { id: workflow.id, tag }).then(() => setSessions(now => { const next = { ...now }; delete next[tag]; return next; }), schedReport)}>새로 시작</button></li>)}</ul>
    </section>}
    {Object.keys(kept).length > 0 && <section className="sched-section"><h3>저장 변수</h3>
      <ul className="sched-kept">{Object.entries(kept).map(([key, value]) => <li key={key}><code>state.{key}</code><small>{String(value).slice(0, 120)}</small><span className="spacer" /><IconButton icon="x" label="지우기" onClick={() => void schedCall('sched/state/clear', { id: workflow.id, key }).then(() => setKept(now => { const next = { ...now }; delete next[key]; return next; }), schedReport)} /></li>)}</ul>
    </section>}
    <section className="sched-section"><button type="button" className="set-btn danger" onClick={() => void askConfirm('워크플로 지우기', `${workflow.name}을 지울까요? 실행 기록도 함께 지웁니다.`, '지우기').then(yes => yes && schedCall('sched/workflow/delete', { id: workflow.id }).then(() => dispatchEvent(new CustomEvent('ade:sched-show', { detail: '' })))).catch(schedReport)}><Icon name="trash" size={13} />워크플로 지우기</button></section>
    {editing !== false && <ScheduleEditor workflow={workflow} schedule={editing} localZone={state.zone} onClose={() => setEditing(false)} />}
  </div>;
}
type TabId = 'graph' | 'runs' | 'settings' | 'procs';
const TAB_LABEL: Record<TabId, string> = { graph: '그래프', runs: '기록', settings: '설정', procs: '켜 둔 프로세스' };
function WorkflowPage({ workflow, state, runId, onSelect, settings }: { workflow: Workflow; state: SchedState; runId?: string; onSelect(id: string): void; settings: SurfaceSettings }) {
  const summary = state.summary[workflow.id], procs = state.procs.filter(item => item.workflowId === workflow.id), mobile = useMobile();
  const tabs: TabId[] = ['graph', 'runs', 'settings', ...(procs.length ? ['procs' as TabId] : [])];
  const [runStatus, setRunStatus] = useState('');
  const [tab, setTab] = useState<TabId>(runId ? 'runs' : 'graph'), shown = runId ? 'runs' : tabs.includes(tab) ? tab : 'graph';
  const go = (next: TabId) => { setTab(next); if (runId) onSelect(`wf:${workflow.id}`); };
  const onTabKey = (event: KeyboardEvent) => { const at = tabs.indexOf(shown); const next = event.key === 'ArrowRight' ? tabs[(at + 1) % tabs.length] : event.key === 'ArrowLeft' ? tabs[(at - 1 + tabs.length) % tabs.length] : null; if (next) { event.preventDefault(); go(next); event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[tabs.indexOf(next)]?.focus(); } };
  return <div className="sched-detail" data-tabs="">
    <header className="sched-detail-head">
      <div className="sched-tabs" role="tablist" aria-label="워크플로 내용" onKeyDown={onTabKey}>
        {tabs.map(id => <button key={id} type="button" role="tab" aria-selected={shown === id} tabIndex={shown === id ? 0 : -1} onClick={() => go(id)}>{TAB_LABEL[id]}{id === 'procs' ? ` ${procs.length}` : ''}</button>)}
      </div>
      <RunControl workflow={workflow} summary={summary} />
      {schedEditable && !mobile && <IconButton icon="edit" label="편집" onClick={() => editWorkflow(workflow.id)} />}
    </header>
    <div className="sched-tab-panel" role="tabpanel" data-fill={shown === 'graph' || undefined}>
      {shown === 'graph' && <Suspense fallback={loading}><LastRunGraph workflow={workflow} lastId={summary?.last?.id} /></Suspense>}
      {shown === 'runs' && (runId ? <RunDetail key={runId} workflow={workflow} runId={runId} settings={settings} onBack={() => onSelect(`wf:${workflow.id}`)} /> : <Runs workflow={workflow} status={runStatus} setStatus={setRunStatus} onOpen={id => onSelect(`wf:${workflow.id}:${id}`)} />)}
      {shown === 'settings' && <WorkflowSettings workflow={workflow} state={state} />}
      {shown === 'procs' && <ul className="sched-instances">{procs.map(item => <li key={item.id}><span className="sched-dot" data-tone="work" />
        <span className="sched-inst-main"><b>{item.name || item.nodeId}, {when(item.startedAt)}부터</b><small>{item.pid ? `PID ${item.pid}` : ''}{item.cwd ? ` ${item.cwd}` : ''}</small>{item.lastLine && <code>{item.lastLine}</code>}</span>
        {schedRunnable && <button type="button" className="set-btn" onClick={() => void schedCall('sched/proc/stop', { id: workflow.id, procId: item.id }).catch(schedReport)}><Icon name="stop" size={12} />끄기</button>}
      </li>)}</ul>}
    </div>
  </div>;
}
// The graph with how the last run went on it.
function LastRunGraph({ workflow, lastId }: { workflow: Workflow; lastId?: string }) {
  const [nodes, setNodes] = useState<Record<string, NodeRun> | undefined>(undefined);
  const load = useCallback(() => { if (lastId) void api<{ run: Run }>('sched/run-log', { id: workflow.id, runId: lastId, view: 'run' }).then(value => setNodes(value.run.nodes), () => {}); }, [workflow.id, lastId]);
  useEffect(() => { if (!lastId) { setNodes(undefined); return; } load(); }, [lastId, load]);
  useSchedChanges(useCallback(change => { if (change.resync) load(); else if (change.workflowId === workflow.id && change.run?.nodes) setNodes(change.run.nodes); }, [workflow.id, load]));
  return <WorkflowGraph workflow={workflow} run={nodes} fill />;
}

// ---- a new workflow: where it belongs, then the editor ----
function NewWorkflow({ projects, onPick, onClose }: { projects: string[]; onPick(workflow: Workflow): void; onClose(): void }) {
  const [root, setRoot] = useState(projects[0] ?? '');
  return <Modal className="sched-confirm" labelledBy="sched-new-wf" onClose={onClose}>
    <h2 id="sched-new-wf">새 워크플로</h2>
    <div className="sched-new-scope">
      <button type="button" className="set-btn" onClick={() => onPick(blankWorkflow({ type: 'global' }))}><Icon name="globe" size={14} />어디서나 쓰기</button>
      {projects.length > 0 && <span className="sched-new-project"><Dropdown label="프로젝트" value={root} options={projects.map(item => ({ value: item, label: basename(item) }))} onChange={setRoot} /><button type="button" className="set-btn primary" onClick={() => onPick(blankWorkflow({ type: 'project', root }))}>이 프로젝트에서만</button></span>}
    </div>
  </Modal>;
}

type Props = { active: boolean; state: SchedState | null; error: string; selected: string; onSelect(id: string): void; projects: string[]; settings: Settings; hub: Hub; setSettings: Dispatch<SetStateAction<Settings>>; onOpenSettings(agent?: ChatAgent): void; onOpenFile?(folder: string, file: string, location: { line?: number; column?: number }): Promise<void>; headerTools?: ReactNode };
export function SchedulerView({ active, state, error, selected, onSelect, projects, settings, hub, setSettings, onOpenSettings, onOpenFile, headerTools }: Props) {
  // A link or a file chip in a run's words only raises an event (Markdown.tsx); this screen answers while it is in front.
  const [quick, setQuick] = useState<{ key: number; request: QuickRequest } | null>(null);
  const pick = useCallback((title: string, items: QuickItem[]) => new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title, items, resolve } }; })), []);
  const front = useRef(active); front.current = active;
  const env = useMemo<ReaderEnv>(() => ({ hub, settings, onSettingsChange: setSettings, onOpenSettings, pick }), [hub, settings, setSettings, onOpenSettings, pick]);
  useLinkChips(() => front.current, pick);
  useFileChips(() => front.current, chipSource, pick, schedReport, onOpenFile);
  const [choosing, setChoosing] = useState(false), [editing, setEditing] = useState<Workflow | null>(null), [makingDb, setMakingDb] = useState(false);
  useEffect(() => {
    const edit = (event: Event) => {
      const id = (event as CustomEvent<string | null>).detail;
      if (typeof id === 'string') { const found = state?.workflows.find(item => item.id === id); if (found) setEditing(found); }
      else setChoosing(true);
    };
    const db = () => setMakingDb(true);
    addEventListener('ade:sched-edit', edit); addEventListener('ade:sched-new-db', db);
    return () => { removeEventListener('ade:sched-edit', edit); removeEventListener('ade:sched-new-db', db); };
  }, [state?.workflows]);
  const page = useMemo(() => pageOf(selected), [selected]);
  const workflow = page.kind === 'workflow' ? state?.workflows.find(item => item.id === page.id) ?? null : null;
  const db = page.kind === 'db' ? state?.dbs.find(item => item.id === page.id) ?? null : null;
  // Plugin pages (API v6): once opened, a page stays mounted behind the others, so what a person was doing in it survives a switch.
  const pages = usePluginPages(), pluginPage = page.kind === 'plugin' ? pages.find(item => item.id === page.id) ?? null : null;
  const [openedPages, setOpenedPages] = useState<string[]>([]);
  useEffect(() => { if (pluginPage && !openedPages.includes(pluginPage.id)) setOpenedPages(list => [...list, pluginPage.id]); }, [pluginPage, openedPages]);
  const mobile = useMobile(), live = useSchedLive();
  const title = pluginPage?.name ?? workflow?.name ?? db?.name ?? '스케줄러';
  const heading = <h2 className="sched-page-title" title={title}>
    {pluginPage ? <Icon name="plugin" size={16} /> : <SchedulerIcon kind={workflow ? 'workflow' : db ? 'db' : 'home'} value={workflow?.icon ?? db?.icon} />}
    <span>{title}</span>
  </h2>;
  return <ReaderEnvContext.Provider value={env}><section className="sched-view" hidden={!active} aria-label="스케줄러" data-feedback-region="스케줄러">
    {/* On a phone the sidebar is a drawer, and the way back to ADE is in it: this bar opens it. */}
    {mobile && <header className="sched-mhead">
      <IconButton icon="panelLeft" className="bar-icon mobile-menu" label="스케줄러 목록과 모드 전환" tip="header" onClick={() => setDrawer(open => !open)} />
      {heading}
      {headerTools}
    </header>}
    {!mobile && <header className="tabbar sched-topbar" data-feedback-region="상단 바">{heading}<span className="drag-space" />{headerTools}</header>}
    {!live && state && <p className="sched-offline" role="status"><Icon name="wifi" size={13} />서버와 연결이 끊겨 화면이 최신이 아닐 수 있습니다. 다시 연결되면 저절로 맞춥니다.<button type="button" onClick={schedResync}>지금 다시 읽기</button></p>}
    {state && openedPages.length > 0 && <Suspense fallback={null}>{pages.filter(item => openedPages.includes(item.id)).map(item => <div key={item.id} className="sched-plugin-slot" hidden={pluginPage?.id !== item.id}>
      <PluginFrame screen={item} active={active && pluginPage?.id === item.id} onOpen={(kind, id) => onSelect(`${kind === 'db' ? 'db' : 'wf'}:${id}`)} />
    </div>)}</Suspense>}
    {!state ? <div className="sched-welcome">{error ? <p className="setting-note orch-set-error">{error}</p> : <p>불러오는 중…</p>}</div>
      : pluginPage ? null
      : page.kind === 'plugin' ? <div className="sched-welcome"><p>이 화면을 더한 플러그인이 꺼져 있거나 없습니다.</p></div>
      : workflow ? <WorkflowPage key={workflow.id} workflow={workflow} state={state} runId={page.kind === 'workflow' ? page.run : undefined} onSelect={onSelect} settings={settings} />
      : db ? <DbPage key={db.id} dbId={db.id} issueId={page.kind === 'db' ? page.issue : undefined} state={state} onSelect={onSelect} />
      : <HomePage state={state} projects={projects} onSelect={onSelect} />}
    {choosing && <NewWorkflow projects={projects} onClose={() => setChoosing(false)} onPick={next => { setChoosing(false); setEditing(next); }} />}
    <Suspense fallback={null}>{editing && <WorkflowEditor workflow={editing} onClose={() => setEditing(null)} onSaved={saved => { setEditing(null); onSelect(`wf:${saved.id}`); }} />}</Suspense>
    {makingDb && <NewDbDialog onClose={() => setMakingDb(false)} onMade={id => { setMakingDb(false); onSelect(`db:${id}`); }} />}
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section></ReaderEnvContext.Provider>;
}
