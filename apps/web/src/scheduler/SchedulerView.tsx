// The scheduler mode's screen (docs/SCHEDULER.md): with no Command picked, every Command as a card to run from; with one picked, what runs of it
// now (each instance can be stopped), its schedules, and its runs with what each printed.
import { lazy, Suspense, useCallback, useContext, createContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, basename } from '../api';
import { errorText } from '../errors';
import { agentNames } from '../Editor';
import { shortModel } from '../chat-model';
import { Markdown } from '../Markdown';
import { Icon, IconButton, type IconName } from '../Icon';
import { setDrawer, useMobile } from '../mobile';
import { ButtonBoard, Placements } from './QuickRun';
import { InlineDetail, InlineEditor } from './Inline';
import { askConfirm, RunControl, schedReport, serviceOff, useNow } from './RunControl';
import { ScheduleEditor } from './ScheduleEditor';
import { Artifacts, ConfirmCards, Jobs, SessionRow, useJobs } from './RunExtras';
import { chipSource, Inbox, openReport, parseReportId, ReportList, ReportSettingsContext, ReportView, reportId, RunChip, RunSurface, useInbox, useReports, type ReportSettings } from './Inbox';
import { useFileChips, useLinkChips } from '../orchestration/chips';
import { QuickInput, type QuickItem, type QuickRequest } from '../QuickInput';
import { josa } from './josa';
import {
  KIND_ICON, KIND_LABEL, MODE_LABEL, askOf, callableCommands, flattenCommands, isUnseen, markSeen, needsLook, outcomeOf, runLabel, schedCall, schedEditable, took, TRIGGER_LABEL, useRunChanges, when,
  type Command, type Outcome, type Instance, type NodeRun, type Run, type Schedule, type SchedState, type Summary
} from './store';

const CommandEditor = lazy(() => import('./CommandEditor').then(module => ({ default: module.CommandEditor })));
const WorkflowGraph = lazy(() => import('./WorkflowEditor').then(module => ({ default: module.WorkflowGraph })));
const WorkflowEditor = lazy(() => import('./WorkflowEditor').then(module => ({ default: module.WorkflowEditor })));
const loadingEditor = <p className="sched-empty" role="status">편집기를 불러오는 중…</p>;

// A log as text: stderr (marked red by the server) is drawn red; a terminal's other escapes are dropped, not shown as codes.
// The app's settings a run's words are drawn with (the chat's text size and width, its chips), for the screens deep inside.
const SettingsContext = ReportSettingsContext;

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

const TONE: Record<string, string> = { running: 'work', done: 'done', failed: 'fail', timeout: 'fail', stopped: 'rest', skipped: 'rest', interrupted: 'rest' };
export const statusChip = (status: Run['status'], outcome?: Outcome, answered = false) => <span className="sched-status" data-tone={needsLook(status, outcome) ? answered ? 'rest' : 'warn' : TONE[status]}>{runLabel(status, outcome, answered)}</span>;
// A Command's last run as a chip, from the summary (an answered question reads as answered).
const lastChip = (last: NonNullable<Summary['last']>) => statusChip(last.status, last.outcome, last.ask !== undefined && !last.pending);
const scopeLabel = (command: Command) => command.scope.type === 'project' ? basename(command.scope.root) : '전역';

// Opening the editors from anywhere (the sidebar's + button, a card's menu): main.tsx and this screen listen.
export const newCommand = () => dispatchEvent(new CustomEvent('ade:sched-edit', { detail: null }));
export const newChild = (parentId: string) => dispatchEvent(new CustomEvent('ade:sched-edit', { detail: { parentId } }));
export const editCommand = (id: string) => dispatchEvent(new CustomEvent('ade:sched-edit', { detail: id }));

function describe(command: Command) {
  if (command.kind === 'chat') return `${agentNames[command.chat!.agent]}${command.chat!.model ? ` ${shortModel(command.chat!.model)}` : ''}, ${MODE_LABEL[command.chat!.mode]} 모드`;
  if (command.kind === 'ade') return `${command.ade!.steps.length}단계`;
  if (command.kind === 'workflow') return `노드 ${command.workflow!.nodes.length}개, 연결 ${command.workflow!.edges.length}개`;
  const spec = command.shell ?? command.service!;
  return spec.source === 'file' ? basename(spec.file ?? '') : (spec.script ?? '').split('\n')[0].slice(0, 80);
}

function Instances({ command, instances }: { command: Command; instances: Instance[] }) {
  const now = useNow(instances.length > 0);
  if (!instances.length) return null;
  return <section className="sched-section">
    <h3>지금 실행 중 <small>{instances.length}</small></h3>
    <ul className="sched-instances">{instances.map(item => <li key={item.id}>
      <span className="sched-dot" data-tone="work" />
      <span className="sched-inst-main"><b>{when(item.startedAt)}부터{now - item.startedAt >= 1000 && `, ${took(now - item.startedAt)}째`}</b><small>{TRIGGER_LABEL[item.trigger] ?? item.trigger}{item.pid ? `, PID ${item.pid}` : ''}{item.restarts ? `, 재시작 ${item.restarts}회` : ''}</small>{item.lastLine && <code>{item.lastLine}</code>}</span>
      <button type="button" className="set-btn sched-inst-stop" aria-label="이것만 멈추기" onClick={() => void (command.kind === 'service' ? serviceOff(command, item.id) : schedCall('sched/stop', { id: command.id, runId: item.id })).catch(schedReport)}><Icon name="stop" size={12} />멈추기</button>
    </li>)}</ul>
  </section>;
}

function Schedules({ command, state, onEdit }: { command: Command; state: SchedState; onEdit(schedule: Schedule | null): void }) {
  const list = state.schedules.filter(item => item.commandId === command.id);
  return <section className="sched-section">
    {schedEditable && <div className="sched-tab-bar"><button type="button" className="set-btn" onClick={() => onEdit(null)}><Icon name="plus" size={13} />스케줄 더하기</button></div>}
    {!list.length && <p className="sched-empty">정해 둔 때에 저절로 실행하려면 스케줄을 더하세요. 지금은 버튼이나 AI 에이전트가 실행할 때만 돕니다.</p>}
    <ul className="sched-schedules">{list.map(schedule => {
      const status = state.scheduleStatus[schedule.id], title = schedule.name || status?.text || schedule.cron;
      // A service schedule says what it does, unless its name already does ("매일 밤 서버 끄기" stays as it is).
      const act = schedule.action === 'off' ? '끄기' : schedule.action === 'on' && command.kind === 'service' ? '켜기' : '';
      return <li key={schedule.id} data-off={!schedule.enabled || Boolean(status?.ended) || undefined}>
        {schedEditable && <input type="checkbox" role="switch" aria-label={`${schedule.name || schedule.cron} 켜기`} checked={schedule.enabled && !status?.ended} onChange={event => void schedCall('sched/schedule/upsert', { schedule: { ...schedule, enabled: event.target.checked } }).catch(schedReport)} />}
        <span className="sched-sched-main">
          <b>{title}{act && !title.includes(act) && ` ${act}`}</b>
          <small className="sched-cron-line"><code>{schedule.cron}</code>{status?.text && schedule.name && <span>{status.text}</span>}<span>{schedule.zone || '이 컴퓨터 시간대'}</span></small>
          <small>{status?.ended ? `끝남: ${status.ended.reason}` : status?.limited ? `${status.limited.replace(/ 제한에 닿았습니다\.$/, ' 제한에 닿음')}${status.next ? `, 다음 ${when(status.next)}` : ''}` : status?.next ? `다음 ${when(status.next)}` : schedule.enabled ? '앞으로 실행할 때가 없습니다' : '꺼짐'}{schedule.limits.total ? `, ${status?.used ?? 0}/${schedule.limits.total}회` : status?.used ? `, ${status.used}회 실행` : ''}{status?.backlog ? `, 대기 ${status.backlog}회` : ''}</small>
        </span>
        {schedEditable && <><IconButton icon="edit" label="스케줄 편집" onClick={() => onEdit(schedule)} />
          <IconButton icon="trash" label="스케줄 지우기" onClick={() => void askConfirm('스케줄 지우기', `${schedule.name || schedule.cron} 스케줄을 지울까요?`, '지우기').then(yes => yes && schedCall('sched/schedule/delete', { id: schedule.id })).catch(schedReport)} /></>}
      </li>;
    })}</ul>
  </section>;
}

// What an AI chat run reported (result.js), on top of its log, in a line: how it ended, and the way to the report, the one place a run is answered (nothing here takes an
// answer or a request). A run that asks shows its question with the report opened by one press.
function ResultCard({ command, run, onSelect }: { command: Command; run: Run; onSelect(id: string): void }) {
  const result = run.result;
  if (!result) return null;
  const outcome = outcomeOf(run), waiting = isUnseen(run);
  const tone = needsLook(run.status, outcome) ? waiting ? 'warn' : 'rest' : run.status === 'done' ? 'done' : 'fail';
  const report = <button type="button" className="sched-link" onClick={() => openReport(onSelect, command.id, run.id, command.id)}>보고서에서 {waiting ? '답하기' : '보기'}</button>;
  return <div className="sched-result" data-tone={tone}>
    <span className="sched-result-head"><Icon name={tone === 'warn' || tone === 'rest' ? 'alert' : tone === 'done' ? 'check' : 'error'} size={14} /><b>{result.title || askOf(run) || runLabel(run.status, outcome)}</b></span>
    {waiting && result.ask && <small className="sched-result-note">{result.ask}</small>}
    {run.decided && <small className="sched-result-note">{run.decided.label ? `"${run.decided.label}"을(를) 골랐습니다` : run.decided.text ? '요청을 보냈습니다' : '넘겼습니다'}</small>}
    {(waiting || run.decided || result.summary) && report}
  </div>;
}

// `listed`: the run as the list has it, read again on every change (a pressed action marks it), while the log is read only as the run goes on.
function RunLog({ command, listed, running, onNodes, onSelect, onBack }: { command: Command; listed: Run; running: boolean; onNodes(nodes?: Record<string, NodeRun>): void; onSelect(id: string): void; onBack(): void }) {
  const settings = useContext(SettingsContext);
  const runId = listed.id;
  const [log, setLog] = useState<{ run: Run; output: string } | null>(null), [error, setError] = useState('');
  const box = useRef<HTMLDivElement & HTMLPreElement>(null), stick = useRef(true);
  const load = useCallback(() => api<{ run: Run; output: string }>('sched/run-log', { id: command.id, runId }).then(value => { setLog(value); setError(''); }, cause => setError(errorText(cause))), [command.id, runId]);
  useEffect(() => { setLog(null); stick.current = true; void load(); }, [load]);
  // Output comes without events: a running one is read again each second, and once more when it ends.
  useEffect(() => { if (!running) { void load(); return; } const timer = setInterval(() => void load(), 1000); return () => clearInterval(timer); }, [running, load]);
  // A log follows its end; an AI chat's answer is a report, read from its top.
  useEffect(() => { const element = box.current; if (element && stick.current && log?.run.kind !== 'chat') element.scrollTop = element.scrollHeight; }, [log?.output, log?.run.kind]);
  useEffect(() => { onNodes(log?.run.nodes); }, [log?.run.nodes, onNodes]);
  useEffect(() => { if (isUnseen(listed) && !listed.seen) markSeen(command.id, listed.id); }, [command.id, listed]);
  useEffect(() => () => onNodes(undefined), [onNodes]);
  if (error) return <p className="setting-note orch-set-error">{error}</p>;
  if (!log) return <p className="sched-empty">불러오는 중…</p>;
  const run = log.run;
  // An AI chat's answer is Markdown: drawn as the chat draws it. Anything else printed what a terminal shows.
  const markdown = run.kind === 'chat' && Boolean(log.output);
  const scrolled = (event: { currentTarget: HTMLElement }) => { const element = event.currentTarget; stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24; };
  return <div className="sched-log">
    <div className="sched-log-head">
      <button type="button" className="set-btn sched-log-back" onClick={onBack}><Icon name="arrowLeft" size={13} />기록 목록</button>
      <RunChip run={{ ...run, ...listed }} />
      <span>{TRIGGER_LABEL[run.trigger] ?? run.trigger}, {when(run.startedAt)}{run.endedAt ? `, ${took(run.endedAt - run.startedAt)}` : ''}</span>
      {run.exitCode !== undefined && run.exitCode !== null && <span>종료 코드 {run.exitCode}</span>}
      {run.pid && <span>PID {run.pid}</span>}
      {run.parent && <span>{run.note ? `${run.note}에서 실행` : '워크플로에서 실행'}</span>}
      {run.from && run.note && <span>{run.note}</span>}
      {run.chat && <button type="button" className="set-btn" onClick={() => dispatchEvent(new CustomEvent('ade:sched-open-chat', { detail: { ...run.chat, agent: command.chat?.agent, cwd: command.chat?.folder || run.chat!.root } }))}><Icon name="chat" size={13} />대화 열기</button>}
    </div>
    <ResultCard command={command} run={{ ...run, ...listed }} onSelect={onSelect} />
    <Artifacts command={command} run={{ ...run, ...listed }} />
    {((run.error && run.error !== run.result?.title) || run.reason || (run.note && !run.parent && !run.from)) && <p className="sched-log-note" data-tone={run.error ? 'fail' : undefined}>{run.error || run.reason || run.note}</p>}
    {run.steps && <ol className="sched-log-steps">{run.steps.map((step, index) => <li key={index} data-tone={step.status === 'failed' ? 'fail' : 'done'}><code>{step.server}.{step.tool}</code> {step.text}</li>)}</ol>}
    {markdown ? <div ref={box} className="sched-output sched-answer" onScroll={scrolled}><RunSurface run={run} settings={settings}><Markdown text={log.output} assistantReply /></RunSurface></div>
      : <pre ref={box} className="sched-output" onScroll={scrolled}>{log.output ? <LogText text={log.output} /> : run.status === 'running' ? (run.kind === 'chat' ? 'AI 에이전트가 답을 쓰는 중…' : '출력을 기다리는 중…') : '출력이 없습니다.'}</pre>}
    {((run.exitCode !== undefined && run.exitCode !== null && run.exitCode !== 0) || run.pid) && <p className="sched-log-foot">{run.exitCode !== undefined && run.exitCode !== null && run.exitCode !== 0 && <span>종료 코드 {run.exitCode}</span>}{run.pid && <span>PID {run.pid}</span>}</p>}
  </div>;
}

function Runs({ command, commands, onNodes, onSelect }: { command: Command; commands: Command[]; onNodes(nodes?: Record<string, NodeRun>): void; onSelect(id: string): void }) {
  const [runs, setRuns] = useState<Run[] | null>(null), [open, setOpen] = useState('');
  // With the newest run open, a run that starts takes its place in the log (watching the latest is what an open newest one means).
  const newest = useRef('');
  useEffect(() => {
    const first = runs?.[0]?.id ?? '';
    if (first && newest.current && first !== newest.current && open === newest.current) setOpen(first);
    newest.current = first;
  }, [runs, open]);
  const load = useCallback(() => api<{ runs: Run[] }>('sched/runs', { id: command.id, limit: 200 }).then(value => setRuns(value.runs), schedReport), [command.id]);
  useEffect(() => { setRuns(null); setOpen(''); void load(); }, [load]);
  // Opening a Command that has runs waiting for a look opens the newest of them (opening it is what clears its mark).
  const opened = useRef(false);
  useEffect(() => { if (!runs || opened.current) return; opened.current = true; const first = runs.find(isUnseen); if (first) setOpen(first.id); }, [runs]);
  // A run this list holds is put in its place as the change brought it; a new one goes on top; anything else (an edit, no run) reads the list again.
  useRunChanges(useCallback((commandId: string, run?: Run) => {
    if (commandId && commandId !== command.id) return;
    if (!run) { void load(); return; }
    // A run the person just started with the button opens at once: what they pressed it for is its output.
    setRuns(list => {
      if (!list) return list;
      if (list.some(item => item.id === run.id)) return list.map(item => item.id === run.id ? run : item);
      if (run.trigger === 'button' && run.status === 'running') setOpen(run.id);
      return [run, ...list].slice(0, 200);
    });
  }, [command.id, load]));
  const picked = runs?.find(run => run.id === open);
  return <section className="sched-section sched-runs-wrap">
    {runs && !runs.length && <p className="sched-empty">아직 실행한 적이 없습니다. 위의 실행을 누르면 결과가 여기에 쌓입니다.</p>}
    {runs && <ConfirmCards command={command} runs={runs} />}
    <div className="sched-runs-split" data-open={Boolean(picked) || undefined}>
      <ul className="sched-runs">{(runs ?? []).map(run => <li key={run.id}><button type="button" aria-current={run.id === open || undefined} onClick={() => command.kind === 'chat' ? openReport(onSelect, command.id, run.id, command.id) : setOpen(run.id === open ? '' : run.id)}>
        <span className="sched-icon-dot"><RunChip run={run} />{isUnseen(run) && <i className="sched-unseen" aria-label="답하지 않음" />}</span>
        <span className="sched-run-when">{when(run.startedAt)}</span>
        <span className="sched-run-by">{run.action === 'off' ? '끄기' : TRIGGER_LABEL[run.trigger] ?? run.trigger}</span>
        <span className="sched-run-line">{(isUnseen(run) && askOf(run)) || run.result?.title || run.error || run.reason || (run.parent && run.note ? `${run.note}에서` : run.note) || run.lastLine || ''}</span>
        <span className="sched-run-took">{run.endedAt ? took(run.endedAt - run.startedAt) : ''}</span>
      </button></li>)}</ul>
      {picked && <RunLog key={picked.id} command={command} listed={picked} running={picked.status === 'running'} onNodes={onNodes} onSelect={onSelect} onBack={() => setOpen('')} />}
    </div>
  </section>;
}

// A Command's page is tabs under a fixed head, so nothing needs the page itself to scroll: the open tab fills the height left and scrolls (or lays out) on its own.
type TabId = 'graph' | 'runs' | 'schedule' | 'children' | 'jobs' | 'buttons';
const TAB_LABEL: Record<TabId, string> = { graph: '그래프', runs: '기록', schedule: '스케줄', children: '하위 Command', jobs: 'Job', buttons: '버튼 위치' };
// Commands stored inside this one: the same cards as the overview, and only this Command keeps them.
function Children({ command, state, onSelect }: { command: Command; state: SchedState; onSelect(id: string): void }) {
  const kids = command.children ?? [];
  return <section className="sched-section">
    {schedEditable && <div className="sched-tab-bar"><button type="button" className="set-btn" onClick={() => newChild(command.id)}><Icon name="plus" size={13} />하위 Command 더하기</button></div>}
    {!kids.length && <p className="sched-empty">이 Command 안에서만 쓰는 Command를 두는 곳입니다. 워크플로가 불러 쓸 Command를 묶어 둘 때 씁니다.</p>}
    {kids.length > 0 && <div className="sched-cards">{kids.map(child => {
      const summary = state.summary[child.id];
      return <article key={child.id} className="sched-card" data-on={(summary?.running ?? 0) > 0 || undefined}>
        <button type="button" className="sched-card-open" onClick={() => onSelect(child.id)}>
          <span className="sched-card-icon sched-icon-dot"><Icon name={(child.icon || KIND_ICON[child.kind]) as IconName} size={16} />{(summary?.unseen ?? 0) > 0 && <i className="sched-unseen" aria-label={`확인 필요 ${summary!.unseen}개`} />}</span>
          <span className="sched-card-text"><b>{child.name}</b><small>{KIND_LABEL[child.kind]}{(child.children?.length ?? 0) > 0 ? `, 하위 ${child.children!.length}개` : ''}</small></span>
        </button>
        <div className="sched-card-foot">
          <small>{summary?.last ? <>{lastChip(summary.last)} {when(summary.last.startedAt)}</> : '실행 기록 없음'}</small>
          <RunControl command={child} summary={summary} size="small" />
        </div>
      </article>;
    })}</div>}
  </section>;
}
function Detail({ command, ancestors, state, projects, onSelect }: { command: Command; ancestors: Command[]; state: SchedState; projects: string[]; onSelect(id: string): void }) {
  const summary = state.summary[command.id], [instances, setInstances] = useState<Instance[]>([]);
  const [editing, setEditing] = useState(false), [scheduling, setScheduling] = useState<Schedule | null | undefined>(undefined), [graphOpen, setGraphOpen] = useState(false);
  const [runNodes, setRunNodes] = useState<Record<string, NodeRun> | undefined>(undefined);
  const workflow = command.workflow, jobs = useJobs(command), mobile = useMobile();
  // A workflow opens on its graph, any other Command on what it ran; a run waiting for a look always opens the runs.
  const [tab, setTab] = useState<TabId>(workflow && !(summary?.unseen ?? 0) ? 'graph' : 'runs');
  // The run list marks an open run as seen. It stays unmounted until 기록 is opened, so looking at the graph does not clear that mark.
  const [runsOn, setRunsOn] = useState(tab === 'runs');
  const loadInstances = useCallback(() => api<{ instances: Instance[] }>('sched/instances', { id: command.id }).then(value => setInstances(value.instances), () => setInstances([])), [command.id]);
  useEffect(() => { void loadInstances(); }, [loadInstances, summary?.running]);
  useEffect(() => { if (!summary?.running) return; const timer = setInterval(() => void loadInstances(), 2000); return () => clearInterval(timer); }, [summary?.running, loadInstances]);
  const remove = async () => {
    const nested = (command.children?.length ?? 0) > 0 ? ' 안에 둔 하위 Command도 함께 지웁니다.' : '';
    if (!await askConfirm('Command 지우기', `${command.name}${josa(command.name, '을/를')} 지울까요? 실행 중인 것은 멈추고, 스케줄과 기록도 함께 지웁니다.${nested}`, '지우기')) return;
    await schedCall('sched/command/delete', { id: command.id }); onSelect(ancestors.at(-1)?.id ?? '');
  };
  const known = flattenCommands(state.commands).map(item => item.command);
  const kids = command.children?.length ?? 0, schedules = state.schedules.filter(item => item.commandId === command.id);
  const counts: Partial<Record<TabId, number>> = { schedule: schedules.length, children: kids, jobs: jobs.count, runs: summary?.unseen ?? 0 };
  const ids: TabId[] = [...(workflow ? ['graph' as const] : []), 'runs', 'schedule', ...(kids > 0 || schedEditable ? ['children' as const] : []), ...(jobs.count > 0 ? ['jobs' as const] : []), ...(schedEditable ? ['buttons' as const] : [])];
  const shown: TabId = ids.includes(tab) ? tab : ids[0];
  const pickTab = (id: TabId) => { setTab(id); if (id === 'runs') setRunsOn(true); };
  const onTabKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    pickTab(ids[(ids.indexOf(shown) + (event.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length]);
  };
  // The graph is edited right where it is drawn; saving keeps everything else of the Command as it is.
  const saveGraph = async (next: NonNullable<Command['workflow']>) => {
    const { children, ...body } = command; void children;
    await schedCall('sched/command/upsert', { command: { ...body, workflow: next } });
    setGraphOpen(false);
  };
  const panel = (id: TabId, body: ReactNode, fill = false) => <div className="sched-tab-panel" role="tabpanel" aria-label={TAB_LABEL[id]} hidden={shown !== id} data-fill={fill || undefined}>{body}</div>;
  return <div className="sched-detail" data-tabs="">
    {ancestors.length > 0 && <nav className="sched-crumb" aria-label="상위 Command">
      <button type="button" onClick={() => onSelect('')}>모든 Command</button>
      {ancestors.map(item => <span key={item.id}><span aria-hidden="true">/</span><button type="button" onClick={() => onSelect(item.id)}>{item.name}</button></span>)}
    </nav>}
    <header className="sched-detail-head">
      <IconButton icon="arrowLeft" label={ancestors.at(-1)?.name ?? '모든 Command'} onClick={() => onSelect(ancestors.at(-1)?.id ?? '')} />
      <span className="sched-detail-icon"><Icon name={(command.icon || KIND_ICON[command.kind]) as IconName} size={18} /></span>
      <span className="sched-detail-title"><h2>{command.name}</h2><small>{KIND_LABEL[command.kind]}, {scopeLabel(command)}{command.createdBy === 'agent' ? ', AI 에이전트가 만듦' : ''}</small>
        {(command.description || describe(command)) && <span className="sched-detail-desc">{command.description || <code>{describe(command)}</code>}</span>}</span>
      <RunControl command={command} summary={summary} />
      {schedEditable && <><IconButton icon="edit" label="편집" onClick={() => setEditing(true)} /><IconButton icon="trash" label="지우기" onClick={() => void remove().catch(schedReport)} /></>}
    </header>
    {/* What is running now stays above the tabs, whichever is open; it takes at most a third of the height and scrolls inside past that. */}
    <div className="sched-live">{command.kind === 'service' && <Instances command={command} instances={instances} />}<SessionRow command={command} running={(summary?.running ?? 0) > 0} /></div>
    <div className="sched-tabs" role="tablist" aria-label="Command 내용" onKeyDown={onTabKey}>
      {ids.map(id => <button key={id} type="button" role="tab" aria-selected={shown === id} tabIndex={shown === id ? 0 : -1} onClick={() => pickTab(id)}>{TAB_LABEL[id]}{(counts[id] ?? 0) > 0 && <small data-warn={id === 'runs' || undefined}>{counts[id]}</small>}</button>)}
    </div>
    {workflow && panel('graph', <>
      {((schedEditable && !mobile) || runNodes) && <div className="sched-tab-bar">{schedEditable && !mobile && <button type="button" className="set-btn" onClick={() => setGraphOpen(true)}><Icon name="edit" size={13} />그래프 편집</button>}{runNodes && <span className="sched-tab-note">열린 기록의 상태를 표시합니다.</span>}</div>}
      <Suspense fallback={loadingEditor}><WorkflowGraph workflow={workflow} run={runNodes} commands={known} fill /></Suspense>
    </>, true)}
    {panel('runs', runsOn && <Runs command={command} commands={known} onNodes={setRunNodes} onSelect={onSelect} />, true)}
    {panel('schedule', <Schedules command={command} state={state} onEdit={setScheduling} />)}
    {panel('children', <Children command={command} state={state} onSelect={onSelect} />)}
    {panel('jobs', <Jobs command={command} data={jobs} onSelect={onSelect} />)}
    {schedEditable && panel('buttons', <Placements target={command.id} project={command.scope.type === 'project'} state={state} />)}
    {editing && <Suspense fallback={loadingEditor}><CommandEditor command={command} projects={projects} onClose={() => setEditing(false)} /></Suspense>}
    {graphOpen && workflow && <Suspense fallback={loadingEditor}><WorkflowEditor workflow={workflow} commands={known} callable={new Set(callableCommands(state.commands, { id: command.id, parentId: ancestors.at(-1)?.id }).map(item => item.id))} self={command.id} name={command.name} onClose={() => setGraphOpen(false)} onDone={next => void saveGraph(next).catch(schedReport)} /></Suspense>}
    {scheduling !== undefined && <ScheduleEditor command={command} schedule={scheduling} localZone={state.zone} onClose={() => setScheduling(undefined)} />}
  </div>;
}

// Every Command as a card: run it from here, open it for the rest.
function Overview({ state, onSelect, projects, onNewInline }: { state: SchedState; onSelect(id: string): void; projects: string[]; onNewInline(): void }) {
  const mobile = useMobile(), inbox = useInbox();
  if (!state.commands.length) return <div className="sched-welcome">
    <Icon name="clock" size={28} />
    <h2>스케줄러</h2>
    <p>자주 쓰는 스크립트, 켜 두는 명령, ADE 기능 묶음, AI 채팅 프롬프트를 Command로 저장해 버튼 하나로 실행하거나 정해 둔 때에 스스로 실행되게 합니다.</p>
    {schedEditable && <button type="button" className="primary" onClick={newCommand}><Icon name="plus" size={14} />새 Command</button>}
  </div>;
  return <div className="sched-overview">
    {inbox && <Inbox items={inbox} onOpen={onSelect} />}
    <ButtonBoard state={state} roots={projects} mobile={mobile} />
    <header className="sched-overview-head"><h2>Command</h2><span className="spacer" />{schedEditable && <button type="button" className="set-btn" onClick={newCommand}><Icon name="plus" size={14} />새 Command</button>}</header>
    <div className="sched-cards">{state.commands.map(command => {
      const summary = state.summary[command.id], schedules = state.schedules.filter(item => item.commandId === command.id && item.enabled);
      const next = schedules.map(item => state.scheduleStatus[item.id]?.next).filter((at): at is number => typeof at === 'number').sort((a, b) => a - b)[0];
      return <article key={command.id} className="sched-card" data-on={(summary?.running ?? 0) > 0 || undefined}>
        <button type="button" className="sched-card-open" onClick={() => onSelect(command.id)}>
          <span className="sched-card-icon sched-icon-dot"><Icon name={(command.icon || KIND_ICON[command.kind]) as IconName} size={16} />{(summary?.unseen ?? 0) > 0 && <i className="sched-unseen" aria-label={`확인 필요 ${summary!.unseen}개`} />}</span>
          <span className="sched-card-text"><b>{command.name}</b><small>{KIND_LABEL[command.kind]}, {scopeLabel(command)}</small></span>
        </button>
        <div className="sched-card-foot">
          <small>{summary?.last ? <>{lastChip(summary.last)} {summary.last.pending && summary.last.ask ? <span className="sched-card-ask">{summary.last.ask}</span> : when(summary.last.startedAt)}</> : '실행 기록 없음'}{next && !summary?.last?.pending ? `, 다음 ${when(next)}` : ''}</small>
          <RunControl command={command} summary={summary} size="small" />
        </div>
      </article>;
    })}</div>
    {(state.inline?.length > 0 || (schedEditable && !mobile)) && <>
      <header className="sched-overview-head"><h2>인라인 플러그인</h2><span className="spacer" />{schedEditable && !mobile && <button type="button" className="set-btn" onClick={onNewInline}><Icon name="plus" size={14} />새 인라인 플러그인</button>}</header>
      {!state.inline?.length ? <p className="sched-empty">직접 쓴 HTML과 JS로 Command를 실행하는 작은 화면을 만들어 바, 보드, 위젯에 놓습니다.</p>
        : <div className="sched-cards">{state.inline.map(item => <article key={item.id} className="sched-card">
          <button type="button" className="sched-card-open" onClick={() => onSelect(`inline:${item.id}`)}>
            <span className="sched-card-icon"><Icon name="code" size={16} /></span>
            <span className="sched-card-text"><b>{item.name}</b><small>인라인 플러그인, {when(item.updatedAt)} 수정</small></span>
          </button>
        </article>)}</div>}
    </>}
  </div>;
}

// The sidebar's 받은 보고: what waits for an answer first, then every report (answered ones too), newest conversation first.
function InboxPage({ onSelect }: { onSelect(id: string): void }) {
  const items = useInbox(), reports = useReports();
  // Back from a report goes to this page.
  const open = (id: string) => { const report = parseReportId(id); if (report) openReport(onSelect, report.commandId, report.runId, 'inbox'); else onSelect(id); };
  return <div className="sched-overview">
    {items === null || reports === null ? <p className="sched-empty">불러오는 중…</p> : <>
      {items.length > 0 && <Inbox items={items} onOpen={open} />}
      <ReportList items={reports} onOpen={open} />
      {!items.length && !reports.length && <div className="sched-welcome"><Icon name="check" size={28} /><h2>보고서가 없습니다</h2><p>AI 실행이 끝나면 보고서가 여기에 모입니다. 물을 것이 있으면 맨 위에 따로 보입니다.</p></div>}
    </>}
  </div>;
}

type Props = { active: boolean; state: SchedState | null; error: string; selected: string; onSelect(id: string): void; projects: string[]; settings: ReportSettings; onOpenFile?(folder: string, file: string, location: { line?: number; column?: number }): Promise<void> };
export function SchedulerView({ active, state, error, selected, onSelect, projects, settings, onOpenFile }: Props) {
  // A link, a colour chip or a file chip in a run's words only raises an event (Markdown.tsx); this screen answers while it is in front, as a
  // project's workspace and the orchestration screen do for theirs. Without it a click did nothing here.
  const [quick, setQuick] = useState<{ key: number; request: QuickRequest } | null>(null);
  const pick = useCallback((title: string, items: QuickItem[]) => new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title, items, resolve } }; })), []);
  const front = useRef(active); front.current = active;
  useLinkChips(() => front.current, pick);
  useFileChips(() => front.current, chipSource, pick, schedReport, onOpenFile);
  const [creating, setCreating] = useState<{ parentId?: string } | null>(null), [editing, setEditing] = useState(''), [newInline, setNewInline] = useState(false);
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<string | { parentId?: string } | null>).detail;
      if (typeof detail === 'string') setEditing(detail);
      else setCreating(detail ?? {});
    };
    addEventListener('ade:sched-edit', open);
    return () => removeEventListener('ade:sched-edit', open);
  }, []);
  const flat = flattenCommands(state?.commands ?? []);
  const placed = selected ? flat.find(item => item.command.id === selected) ?? null : null;
  const command = placed?.command ?? null;
  const ancestors = (() => { const chain: Command[] = []; for (let parent = placed?.parent ?? null; parent; parent = flat.find(item => item.command.id === parent!.id)?.parent ?? null) chain.unshift(parent); return chain; })();
  const editingCommand = editing ? flat.find(item => item.command.id === editing)?.command ?? null : null;
  const creatingParent = creating?.parentId ? flat.find(item => item.command.id === creating.parentId)?.command ?? null : null;
  const inline = selected.startsWith('inline:') ? state?.inline?.find(item => item.id === selected.slice(7)) ?? null : null;
  const report = parseReportId(selected);
  const mobile = useMobile();
  return <SettingsContext.Provider value={settings}><section className="sched-view" hidden={!active} aria-label="스케줄러" data-feedback-region="스케줄러">
    {/* On a phone the sidebar is a drawer, and the way back to ADE (and to the other screens) is in it: this bar is what opens it. */}
    {mobile && <header className="sched-mhead">
      <IconButton icon="panelLeft" className="bar-icon mobile-menu" label="Command 목록과 모드 전환" tip="header" onClick={() => setDrawer(open => !open)} />
      <strong className="sched-mhead-title">{command?.name ?? (report && flat.find(item => item.command.id === report.commandId)?.command.name) ?? '스케줄러'}</strong>
    </header>}
    {!state ? <div className="sched-welcome">{error ? <p className="setting-note orch-set-error">{error}</p> : <p>불러오는 중…</p>}</div>
      : report ? <ReportView key={selected} state={state} commandId={report.commandId} runId={report.runId} onSelect={onSelect} settings={settings} />
      : selected === 'inbox' ? <InboxPage onSelect={onSelect} />
      : command ? <Detail key={command.id} command={command} ancestors={ancestors} state={state} projects={projects} onSelect={onSelect} />
      : inline ? <InlineDetail key={inline.id} plugin={inline} state={state} projects={projects} onClose={() => onSelect('')} placements={<Placements kind="inline" target={inline.id} state={state} />} />
      : <Overview state={state} onSelect={onSelect} projects={projects} onNewInline={() => setNewInline(true)} />}
    {newInline && <InlineEditor plugin={null} onClose={() => setNewInline(false)} onSaved={id => onSelect(`inline:${id}`)} />}
    <Suspense fallback={loadingEditor}>
      {creating && <CommandEditor command={null} projects={projects} parentId={creating.parentId} defaultRoot={creatingParent?.scope.type === 'project' ? creatingParent.scope.root : undefined} onClose={() => setCreating(null)} onSaved={saved => onSelect(saved.id)} />}
      {editingCommand && <CommandEditor command={editingCommand} projects={projects} onClose={() => setEditing('')} />}
    </Suspense>
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section></SettingsContext.Provider>;
}
