// What the scheduler screen shows besides the plain log (docs/SCHEDULER.md): the answers a workflow waits for, the files a run made with a preview of each,
// the Job cards (tasks an AI run reported) with their start button, and the chat a "same chat" Command continues.
import { useCallback, useEffect, useState, type DragEvent } from 'react';
import { api } from '../api';
import { isRemote } from '../transport';
import { errorText } from '../errors';
import { ExternalLink } from '../ExternalLink';
import { Icon, type IconName } from '../Icon';
import { Markdown } from '../Markdown';
import { copyText } from '../toast';
import { askConfirm, schedReport, useNow } from './RunControl';
import { openReport, schedCall, schedConfirmable, schedJobEditable, schedJobStartable, schedSessionResettable, schedRunnable, STATUS_LABEL, useCoalesced, useRunChanges, movesLists, when, type Artifact, type Command, type Job, type JobStatus, type Preview, type Run } from './store';

// ---- a workflow waits for a person (its confirm node) ----
export function ConfirmCards({ command, runs }: { command: Command; runs: Run[] }) {
  const pending = runs.filter(run => run.status === 'running').flatMap(run => Object.entries(run.nodes ?? {}).filter(([, node]) => node.waiting).map(([nodeId, node]) => ({ run, nodeId, waiting: node.waiting! })));
  const now = useNow(pending.length > 0), [busy, setBusy] = useState('');
  if (!pending.length) return null;
  const answer = async (run: Run, nodeId: string, decision: 'approve' | 'skip') => {
    setBusy(`${run.id}${nodeId}`);
    try { await schedCall('sched/confirm', { id: command.id, runId: run.id, node: nodeId, decision }); } catch (cause) { schedReport(cause); } finally { setBusy(''); }
  };
  return <div className="sched-confirms">{pending.map(({ run, nodeId, waiting }) => {
    const label = command.workflow?.nodes.find(node => node.id === nodeId)?.label;
    return <div key={`${run.id}${nodeId}`} className="sched-result" data-tone="warn">
      <span className="sched-result-head"><Icon name="alert" size={14} /><b>{waiting.text}</b></span>
      <small className="sched-confirm-meta">{label ? `${label}, ` : ''}{when(run.startedAt)}에 시작한 실행{waiting.until ? `, ${Math.max(0, Math.ceil((waiting.until - now) / 60000))}분 안에 답이 없으면 ${waiting.onTimeout === 'fail' ? '실패' : '건너뜀'}` : ''}</small>
      {schedConfirmable && <span className="sched-result-actions">
        <button type="button" className="set-btn primary" disabled={busy === `${run.id}${nodeId}`} onClick={() => void answer(run, nodeId, 'approve')}><Icon name="check" size={12} />승인</button>
        <button type="button" className="set-btn" disabled={busy === `${run.id}${nodeId}`} onClick={() => void answer(run, nodeId, 'skip')}><Icon name="x" size={12} />건너뛰기</button>
      </span>}
    </div>;
  })}</div>;
}

// ---- the files a run made ----
const KIND_ICON_NAME: Record<Artifact['kind'], IconName> = { image: 'image', markdown: 'file', html: 'code', zip: 'archive', text: 'file', other: 'file', dir: 'folder' };
const size = (bytes: number) => bytes < 1024 ? `${bytes}B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`;
// A page. On the computer ADE runs on it is opened on a real server of its own (a page that draws itself with scripts shows nothing otherwise), and the server ends
// when this frame goes away (a heartbeat keeps it up meanwhile). Anywhere else, or if the server cannot start, it is drawn from the bundled document in a frame that
// runs nothing (no scripts, no network). 412px wide is a phone.
const SITE_BEAT_MS = 20_000;
function PageFrame({ html, command, run, index, entry }: { html: string; command: Command; run: Run; index: number; entry?: string }) {
  const [phone, setPhone] = useState(true), [site, setSite] = useState<string | null>(null), [failed, setFailed] = useState(isRemote);
  useEffect(() => {
    if (isRemote) return;
    let live = true, token = '', timer = 0;
    setSite(null); setFailed(false);
    api<{ token: string; url: string }>('sched/artifact/serve', { id: command.id, runId: run.id, index, ...(entry !== undefined && { entry }) }).then(value => {
      token = value.token;
      if (!live) { void api('sched/artifact/stop', { token }).catch(() => {}); return; }
      setSite(value.url);
      timer = window.setInterval(() => { void api<{ alive: boolean }>('sched/artifact/keep', { token }).then(answer => { if (live && !answer.alive) setFailed(true); }, () => {}); }, SITE_BEAT_MS);
    }, () => { if (live) setFailed(true); });
    const leave = () => { if (token) void api('sched/artifact/stop', { token }).catch(() => {}); };
    window.addEventListener('pagehide', leave);
    return () => { live = false; window.clearInterval(timer); window.removeEventListener('pagehide', leave); leave(); };
  }, [command.id, run.id, index, entry]);
  const width = { width: phone ? 412 : '100%' };
  return <div className="sched-page">
    <div className="sched-page-bar"><button type="button" className="set-btn" aria-pressed={phone} onClick={() => setPhone(true)}>폰 412px</button><button type="button" className="set-btn" aria-pressed={!phone} onClick={() => setPhone(false)}>꽉 차게</button></div>
    <div className="sched-page-stage">
      {!failed && !site ? <p className="sched-empty">화면을 여는 중…</p>
        : failed || !site ? <iframe title="미리보기" sandbox="" srcDoc={html} referrerPolicy="no-referrer" style={width} />
        : <iframe title="미리보기" src={site} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" style={width} />}
    </div>
  </div>;
}
function ArtifactPreview({ command, run, index, artifact }: { command: Command; run: Run; index: number; artifact: Artifact }) {
  const [entry, setEntry] = useState<string | undefined>(undefined), [view, setView] = useState<Preview | null>(null), [error, setError] = useState('');
  useEffect(() => { setEntry(undefined); }, [index, run.id]);
  useEffect(() => {
    if (artifact.kind === 'dir' || artifact.kind === 'other') { setView(null); return; }
    let live = true; setView(null); setError('');
    api<Preview>('sched/artifact', { id: command.id, runId: run.id, index, ...(entry !== undefined && { entry }) }).then(value => { if (live) setView(value); }, cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
  }, [command.id, run.id, index, entry, artifact.kind]);
  const zip = entry !== undefined && artifact.kind === 'zip';
  let body;
  if (error) body = <p className="setting-note orch-set-error">{error}</p>;
  else if (artifact.kind === 'dir' || artifact.kind === 'other') body = <p className="sched-empty">{artifact.kind === 'dir' ? '폴더입니다.' : '이 형식은 미리 볼 수 없습니다.'} 경로: <code>{artifact.path}</code></p>;
  else if (!view) body = <p className="sched-empty">불러오는 중…</p>;
  else if (view.type === 'image') body = <img className="sched-art-image" alt={view.name} src={`data:${view.mime};base64,${view.data}`} />;
  else if (view.type === 'markdown') body = <div className="sched-answer"><Markdown text={view.text} assistantReply /></div>;
  else if (view.type === 'text') body = <pre className="sched-output">{view.text}</pre>;
  else if (view.type === 'page') body = <PageFrame html={view.html} command={command} run={run} index={index} entry={entry} />;
  else if (view.type === 'zip') body = <div className="sched-zip">
    {view.page && <button type="button" className="set-btn primary" onClick={() => setEntry(view.page!)}><Icon name="play" size={12} />{view.page.split('/').pop()} 화면으로 보기</button>}
    <ul>{view.entries.map(item => <li key={item.name}><button type="button" onClick={() => setEntry(item.name)}><span>{item.name}</span><small>{size(item.size)}</small></button></li>)}</ul>
    {view.total > view.entries.length && <small>{view.total}개 중 {view.entries.length}개만 보입니다.</small>}
  </div>;
  else body = <p className="sched-empty">{'reason' in view && view.reason ? view.reason : '미리 볼 수 없습니다.'}</p>;
  const copyable = view && (view.type === 'markdown' || view.type === 'text') ? view.text : '';
  return <div className="sched-art-preview">
    {copyable && <button type="button" className="sched-link sched-art-copy" onClick={() => copyText(copyable)}><Icon name="copy" size={12} />내용 복사</button>}
    {zip && <div className="sched-art-crumb"><button type="button" className="set-btn" onClick={() => setEntry(undefined)}><Icon name="arrowLeft" size={12} />파일 목록</button><code>{entry}</code></div>}
    {body}
  </div>;
}
// A file in the list can be dragged out of the window as a real file (into a browser's upload box, a mail window, the Finder). Only the desktop app can do
// it (preload `startDrag`; main.js checks the path); a phone or a plain browser keeps a button that only opens the preview. A folder is not dragged.
const startDrag = () => (window as unknown as { adeDesktop?: { startDrag?(file: string): void } }).adeDesktop?.startDrag;
const canDragOut = (file: Artifact) => file.kind !== 'dir' && !isRemote && Boolean(startDrag());
function dragOut(event: DragEvent<HTMLButtonElement>, file: Artifact) {
  const drag = startDrag();
  if (!drag) return;
  event.preventDefault(); // the DOM drag would only carry text; the system's file drag starts from the app instead
  drag(file.path);
}
// `openFirst`: the first file opens even when there are more (a report shows its draft at once).
export function Artifacts({ command, run, openFirst = false }: { command: Command; run: Run; openFirst?: boolean }) {
  const list = run.artifacts ?? [], [open, setOpen] = useState(-1);
  useEffect(() => { setOpen(list.length === 1 || (openFirst && list.length) ? 0 : -1); }, [run.id, list.length, openFirst]);
  if (!list.length) return null;
  return <div className="sched-artifacts">
    <b className="sched-artifacts-title">산출물 <small>{list.length}</small></b>
    <ul>{list.map((file, index) => {
      const drag = canDragOut(file);
      return <li key={file.path}>
        <button type="button" aria-current={open === index || undefined} title={drag ? `${file.path}\n끌어서 브라우저·메일·Finder에 파일로 놓을 수 있습니다` : file.path} draggable={drag || undefined} onDragStart={drag ? event => dragOut(event, file) : undefined} onClick={() => setOpen(open === index ? -1 : index)}>
          <Icon name={KIND_ICON_NAME[file.kind]} size={13} /><span>{file.name}</span><small>{file.kind === 'dir' ? '폴더' : size(file.size)}</small>{drag && <Icon name="grip" size={11} />}
        </button>
      </li>;
    })}</ul>
    {open >= 0 && list[open] && <ArtifactPreview command={command} run={run} index={open} artifact={list[open]} />}
  </div>;
}

// ---- Job cards ----
const JOB_LABEL: Record<JobStatus, string> = { new: '신규', progress: '진행중', done: '완료', failed: '실패' };
const JOB_TONE: Record<JobStatus, string> = { new: 'warn', progress: 'work', done: 'done', failed: 'fail' };
// The Command's Job cards, read once here so the page can show a Job tab only when there are any (the tab and its list share this).
export function useJobs(command: Command) {
  const [jobs, setJobs] = useState<Job[] | null>(null), [hiddenCount, setHiddenCount] = useState(0), [showHidden, setShowHidden] = useState(false);
  const load = useCallback(() => api<{ jobs: Job[]; hiddenCount?: number }>('sched/jobs', { id: command.id, hidden: showHidden })
    .then(value => { setJobs(value.jobs); setHiddenCount(value.hiddenCount ?? 0); }, () => setJobs([])), [command.id, showHidden]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!hiddenCount) setShowHidden(false); }, [hiddenCount]);
  const later = useCoalesced(load);
  useRunChanges(useCallback((_: string, run?: Run) => { if (movesLists(run)) later(); }, [later]));
  return { jobs, hiddenCount, showHidden, setShowHidden, load, count: (jobs?.length ?? 0) + hiddenCount };
}
export function Jobs({ command, data, onSelect }: { command: Command; data: ReturnType<typeof useJobs>; onSelect(id: string): void }) {
  const { jobs, hiddenCount, showHidden, setShowHidden, load } = data, [busy, setBusy] = useState('');
  if (!jobs?.length && !hiddenCount) return null;
  const list = jobs ?? [], stale = list.filter(job => !job.current && !job.runs.some(run => run.status === 'running')).length;
  const act = async (key: string, action: string, input: Record<string, unknown>) => {
    setBusy(key);
    try { await schedCall(action, { id: command.id, ...input }); void load(); } catch (cause) { schedReport(cause); } finally { setBusy(''); }
  };
  const mark = (job: Job, value: 'done' | 'hidden' | '') => act(job.id, 'sched/job/mark', { taskId: job.id, sourceId: job.sourceId, mark: value });
  const remove = async (job: Job) => { if (await askConfirm('Job 삭제', '이 카드를 지웁니다. 다음 보고에 다시 나오면 돌아옵니다.', '삭제')) await act(job.id, 'sched/job/remove', { taskIds: [job.id], sourceId: job.sourceId }); };
  const prune = async () => { if (await askConfirm('지난 카드 정리', `최근 보고에 없는 카드 ${stale}개를 지웁니다.`, '정리')) await act('*', 'sched/job/remove', { stale: true }); };
  const start = async (job: Job) => {
    const again = job.status === 'done' || job.runs.some(run => run.commandId === job.handler?.id && run.status === 'done');
    if (again && !await askConfirm('다시 착수', `${job.id}${again ? '은 이미 착수해 끝났습니다. 한 번 더 실행할까요?' : ''}`, '실행')) return;
    setBusy(job.id);
    try { await schedCall('sched/job/start', { id: command.id, taskId: job.id, sourceId: job.sourceId, ...(again && { force: true }) }); void load(); } catch (cause) { schedReport(cause); } finally { setBusy(''); }
  };
  return <section className="sched-section">
    <div className="sched-jobs-head">
      <h3>Job <small>{list.length}</small></h3>
      {schedJobEditable && stale > 0 && <button type="button" className="sched-link" disabled={busy === '*'} onClick={() => void prune()}>지난 카드 정리 {stale}</button>}
      {hiddenCount > 0 && <button type="button" className="sched-link" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>{showHidden ? '숨긴 카드 접기' : `숨긴 카드 ${hiddenCount}`}</button>}
    </div>
    <ul className="sched-jobs">{list.slice(0, 60).map(job => <li key={`${job.sourceId}${job.id}`} className="sched-job" data-dim={!job.current || job.mark === 'hidden' || undefined}>
      <div className="sched-job-head">
        <span className="sched-status" data-tone={JOB_TONE[job.status]}>{JOB_LABEL[job.status]}</span>
        {job.mark === 'hidden' && <span className="sched-badge">숨김</span>}
        <b>{job.task.title || job.id}</b>
        {job.task.priority && <span className="sched-badge">{job.task.priority}</span>}
        {job.task.due && <small>기한 {job.task.due}</small>}
        <small className="sched-job-id">{job.id}</small>
      </div>
      {job.task.action && <p className="sched-job-action">{job.task.action}</p>}
      {job.task.sources?.length ? <p className="sched-job-sources">{job.task.sources.map((source, index) => source.url ? <ExternalLink key={index} href={source.url}>{source.label}</ExternalLink> : <span key={index}>{source.label}</span>)}</p> : null}
      {job.blocked.length > 0 && <small className="sched-job-note">먼저 끝나야 함: {job.blocked.join(', ')}</small>}
      {!job.current && <small className="sched-job-note">최근 보고에는 없습니다</small>}
      <div className="sched-job-foot">
        {schedRunnable && schedJobStartable && (job.handler
          ? <button type="button" className="set-btn" disabled={busy === job.id || job.status === 'progress'} onClick={() => void start(job)}><Icon name="play" size={12} />{job.status === 'done' ? '다시 착수' : '착수'}<small>{job.handler.name}</small></button>
          : <small className="sched-job-note">{job.task.jobType ? `"${job.task.jobType}" 이름의 Command가 없습니다` : 'jobType이 없어 착수할 수 없습니다'}</small>)}
        {job.runs.length > 0 && <small className="sched-job-runs">{job.runs.slice(-3).map(run => `${when(run.startedAt)} ${STATUS_LABEL[run.status]}${run.artifacts ? `, 산출물 ${run.artifacts}개` : ''}`).join(' / ')}</small>}
        {job.runs.length > 0 && <button type="button" className="set-btn primary sched-job-report" title="이 건의 마지막 실행을 보고서로 엽니다. 답하거나 이어서 요청하는 곳입니다" onClick={() => openReport(onSelect, job.runs.at(-1)!.commandId, job.runs.at(-1)!.runId, command.id)}><Icon name="chat" size={12} />보고서</button>}
        {job.handler && job.runs.length > 0 && <button type="button" className="sched-link" onClick={() => onSelect(job.handler!.id)}>{job.handler.name} 기록 보기</button>}
        {schedJobEditable && <span className="sched-job-tools">
          {job.mark === 'done'
            ? <button type="button" className="icon-btn" disabled={busy === job.id} aria-label="완료 표시 해제" data-tip="완료 표시 해제" onClick={() => void mark(job, '')}><Icon name="undo" size={13} /></button>
            : job.status !== 'done' && <button type="button" className="icon-btn" disabled={busy === job.id} aria-label="완료로 표시" data-tip="완료로 표시" onClick={() => void mark(job, 'done')}><Icon name="check" size={13} /></button>}
          {job.mark === 'hidden'
            ? <button type="button" className="icon-btn" disabled={busy === job.id} aria-label="다시 보이기" data-tip="다시 보이기" onClick={() => void mark(job, '')}><Icon name="eye" size={13} /></button>
            : <button type="button" className="icon-btn" disabled={busy === job.id} aria-label="숨기기" data-tip="숨기기" onClick={() => void mark(job, 'hidden')}><Icon name="block" size={13} /></button>}
          <button type="button" className="icon-btn" disabled={busy === job.id || job.runs.some(run => run.status === 'running')} aria-label="삭제" data-tip="삭제" onClick={() => void remove(job)}><Icon name="trash" size={13} /></button>
        </span>}
      </div>
    </li>)}</ul>
  </section>;
}

// ---- the chat a "same chat" Command continues ----
export function SessionRow({ command, running }: { command: Command; running: boolean }) {
  const [kept, setKept] = useState<{ projectId: string; chatId: string; root: string } | null | undefined>(undefined);
  const load = useCallback(() => api<{ chat: { projectId: string; chatId: string; root: string } | null }>('sched/session', { id: command.id }).then(value => setKept(value.chat), () => setKept(null)), [command.id]);
  useEffect(() => { void load(); }, [load]);
  useRunChanges(useCallback((id: string) => { if (!id || id === command.id) void load(); }, [command.id, load]));
  if (command.kind !== 'chat' || command.chat?.session !== 'reuse' || kept === undefined) return null;
  return <section className="sched-section">
    <h3>이어 쓰는 채팅</h3>
    {kept ? <div className="sched-session">
      <small>다음 실행도 이 대화를 이어 갑니다.</small>
      <button type="button" className="set-btn" onClick={() => dispatchEvent(new CustomEvent('ade:sched-open-chat', { detail: { ...kept, agent: command.chat!.agent, cwd: command.chat!.folder || kept.root } }))}><Icon name="chat" size={13} />대화 열기</button>
      {schedSessionResettable && <button type="button" className="set-btn" disabled={running} title={running ? '실행 중에는 초기화할 수 없습니다' : undefined}
        onClick={() => void askConfirm('세션 초기화', '다음 실행부터 새 채팅으로 시작합니다. 지금 대화는 그 프로젝트의 기록에 남습니다.', '초기화').then(async yes => { if (yes) { await schedCall('sched/session/reset', { id: command.id }); await load(); } }).catch(schedReport)}><Icon name="sync" size={13} />세션 초기화</button>}
    </div> : <small className="sched-empty">아직 이어 갈 대화가 없습니다. 다음 실행이 새 채팅을 엽니다.</small>}
  </section>;
}
