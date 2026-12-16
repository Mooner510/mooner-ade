// An issue DB (docs/SCHEDULER.md "이슈 DB", server issues.js and drafts.js): its named views (a list or a board, each with its filter, search, sort and
// group), the issue detail beside them, the drafts of an issue (saved as they are typed, the AI's originals kept), and the DB's settings.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { api } from '../api';
import { errorText } from '../errors';
import { ExternalLink } from '../ExternalLink';
import { Icon, IconButton, type IconName } from '../Icon';
import { Markdown } from '../Markdown';
import { useMobile } from '../mobile';
import { copyText, toast } from '../toast';
import { Dropdown, Modal } from '../views';
import { askConfirm, schedReport } from './RunControl';
import { BlankCard, ExtraBox, HistoryList, IssueFiles, IssueTalk, NowCard, SourceChips } from './IssueParts';
import {
  CHANNEL_LABEL, COLORS, dueText, FIELD_LABEL, PRIORITY, priorityName, schedAsk, schedCall, schedEditable, schedRunnable, SOURCE_ICON, SOURCE_LABEL, STATUS_LABEL, useCoalesced, useSchedChanges, when,
  type DbColor, type DbField, type DbStatus, type DbView, type DraftChannel, type DraftMeta, type FieldType, type Issue, type IssueBrief, type IssueChat, type IssueDb, type IssueFilter, type Priority, type RunStatus, type SchedState, type SourceType
} from './store';

const loading = <p className="sched-empty" role="status">불러오는 중…</p>;
const DETAIL_W = 560;
const statusOf = (db: IssueDb, id: string) => db.statuses.find(item => item.id === id);
const StatusChip = ({ db, id }: { db: IssueDb; id: string }) => { const status = statusOf(db, id); return <span className="issue-status" data-color={status?.color ?? 'gray'}>{status?.name ?? id}</span>; };
const PRIORITY_ICON: Partial<Record<Priority, IconName>> = { urgent: 'flame', high: 'arrowUp', low: 'arrowDown' };
const PriorityMark = ({ value }: { value: Priority }) => value === 'none' || value === 'normal' ? null : <span className="issue-priority" data-priority={value} title={priorityName(value)}><Icon name={PRIORITY_ICON[value]!} size={11} /></span>;
function Due({ due }: { due?: string }) { if (!due) return null; const text = dueText(due); return <small className="issue-due" data-late={text.late || undefined} data-today={text.today || undefined}>{text.text}</small>; }

// ---- a new DB ----
export function NewDbDialog({ onClose, onMade }: { onClose(): void; onMade(id: string): void }) {
  const [name, setName] = useState(''), [template, setTemplate] = useState<'mine' | 'blank'>('mine'), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const make = () => { setBusy(true); void schedCall<{ db: IssueDb }>('sched/db/create', { db: { name: name.trim() || (template === 'mine' ? '내 일감' : ''), template } }).then(answer => onMade(answer.db.id), cause => setError(errorText(cause))).finally(() => setBusy(false)); };
  return <Modal className="sched-confirm" labelledBy="sched-new-db" onClose={onClose}>
    <h2 id="sched-new-db">새 이슈 DB</h2>
    <label className="wf-field"><span>이름</span><input type="text" autoFocus maxLength={40} value={name} placeholder={template === 'mine' ? '내 일감' : '예: 배포 점검'} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') make(); }} /></label>
    <div className="sched-presets" role="radiogroup" aria-label="서식">
      <button type="button" role="radio" aria-checked={template === 'mine'} onClick={() => setTemplate('mine')}>내 일감 (8단계)</button>
      <button type="button" role="radio" aria-checked={template === 'blank'} onClick={() => setTemplate('blank')}>빈 DB</button>
    </div>
    <p className="setting-note">{template === 'mine' ? '아직 모름, 곧 하게 됨, 해야 하는 일, 진행 중, 확인 중, 조치 필요, 확인 필요, 완료 상태로 시작합니다.' : '할 일, 진행 중, 완료 상태로 시작합니다. 상태는 나중에 바꿀 수 있습니다.'}</p>
    {error && <p className="sched-field-error" role="alert">{error}</p>}
    <div className="sched-confirm-actions"><button type="button" onClick={onClose}>취소</button><button type="button" className="primary" disabled={busy || (template === 'blank' && !name.trim())} onClick={make}>만들기</button></div>
  </Modal>;
}

// ---- the DB: views, list, board ----
function useDb(dbId: string) {
  const [db, setDb] = useState<IssueDb | null>(null), [error, setError] = useState('');
  const load = useCallback(() => api<{ db: IssueDb }>('sched/db/get', { id: dbId }).then(value => { setDb(value.db); setError(''); }, cause => setError(errorText(cause))), [dbId]);
  useEffect(() => { void load(); }, [load]);
  return { db, error, reload: load };
}
function useIssues(db: IssueDb | null, view: DbView | null, search: string) {
  const [issues, setIssues] = useState<IssueBrief[] | null>(null);
  const load = useCallback(() => { if (!db || !view) return; void api<{ issues: IssueBrief[] }>('sched/issue/find', { db: db.id, filter: view.filter, search, sort: view.sort, limit: 1000 }).then(value => setIssues(value.issues), schedReport); }, [db, view, search]);
  useEffect(() => { load(); }, [load]);
  const later = useCoalesced(load, 250);
  useSchedChanges(useCallback(change => { if (change.db === db?.id) later(); }, [db?.id, later]));
  return { issues, reload: load, setIssues };
}
type Group = { key: string; label: ReactNode; color?: DbColor; issues: IssueBrief[]; status?: DbStatus };
function groupsOf(db: IssueDb, issues: IssueBrief[], by: string): Group[] {
  if (by === 'status' || !by) {
    if (!by) return [{ key: '', label: '', issues }];
    return db.statuses.map(status => ({ key: status.id, label: status.name, color: status.color, status, issues: issues.filter(item => item.status === status.id) }));
  }
  if (by === 'priority') return [...PRIORITY].reverse().map(item => ({ key: item.id, label: item.name, issues: issues.filter(issue => issue.priority === item.id) })).filter(group => group.issues.length);
  const field = db.fields.find(item => item.id === by);
  const keys = [...new Set(issues.flatMap(issue => { const value = issue.fields[by]; return Array.isArray(value) ? value.map(String) : [value === undefined || value === '' ? '' : String(value)]; }))].sort();
  return keys.map(key => ({ key, label: key || `${field?.name ?? by} 없음`, issues: issues.filter(issue => { const value = issue.fields[by]; return Array.isArray(value) ? value.map(String).includes(key) : String(value ?? '') === key; }) }));
}
function IssueRow({ db, issue, open, onOpen }: { db: IssueDb; issue: IssueBrief; open: boolean; onOpen(): void }) {
  return <button type="button" className="issue-row" aria-current={open || undefined} draggable={schedEditable || undefined} onDragStart={event => { event.dataTransfer.setData('text/x-issue', issue.id); event.dataTransfer.effectAllowed = 'move'; }} onClick={onOpen}>
    <PriorityMark value={issue.priority} />
    <span className="issue-row-main"><b>{issue.key && !issue.title.includes(issue.key) && <code>{issue.key}</code>}<span>{issue.title}</span></b>{(issue.next || issue.ask) && <small>{issue.ask ? <><Icon name="info" size={11} />{issue.ask.text}</> : issue.next}</small>}</span>
    <span className="issue-row-side">
      {issue.failed && <span className="issue-failed" title={issue.failed.error}><Icon name="error" size={11} />실행 실패</span>}
      {issue.moved && <span className="issue-moved" title="직접 옮겼습니다. AI가 다음에 확인합니다."><Icon name="person" size={11} /></span>}
      {issue.drafts > 0 && <span className="issue-drafts" title={`초안 ${issue.drafts}개`}><Icon name="edit" size={11} />{issue.drafts}</span>}
      {issue.sources.slice(0, 2).map((source, index) => <Icon key={index} name={SOURCE_ICON[source.type]} size={11} />)}
      <Due due={issue.due} />
    </span>
  </button>;
}
function ListView({ db, groups, openId, onOpen }: { db: IssueDb; groups: Group[]; openId?: string; onOpen(id: string): void }) {
  const [folded, setFolded] = useState<Set<string>>(() => new Set(db.statuses.filter(item => item.done || item.id === 'unknown').map(item => item.id)));
  const visible = groups.filter(group => group.issues.length);
  if (!visible.some(group => group.issues.length)) return <p className="sched-empty">이 보기에 맞는 이슈가 없습니다.</p>;
  return <div className="issue-list">{visible.map(group => {
    const closed = folded.has(group.key) && group.key !== '';
    return <section key={group.key} className="issue-group" data-mine={group.status?.mine || undefined}>
      {group.key !== '' && <button type="button" className="issue-group-head" aria-expanded={!closed} onClick={() => setFolded(now => { const next = new Set(now); if (closed) next.delete(group.key); else next.add(group.key); return next; })}>
        <Icon name={closed ? 'chevronRight' : 'chevronDown'} size={12} />{group.color ? <span className="issue-status" data-color={group.color}>{group.label}</span> : <b>{group.label}</b>}<small>{group.issues.length}</small>
      </button>}
      {!closed && group.issues.map(issue => <IssueRow key={issue.id} db={db} issue={issue} open={issue.id === openId} onOpen={() => onOpen(issue.id)} />)}
    </section>;
  })}</div>;
}
function BoardView({ db, groups, openId, onOpen, onMove }: { db: IssueDb; groups: Group[]; openId?: string; onOpen(id: string): void; onMove(issueId: string, status: string): void }) {
  const [over, setOver] = useState('');
  const drop = (status?: DbStatus) => (event: DragEvent) => { event.preventDefault(); setOver(''); const id = event.dataTransfer.getData('text/x-issue'); if (id && status) onMove(id, status.id); };
  return <div className="issue-board">{groups.map(group => <section key={group.key} className="issue-col" data-over={over === group.key || undefined} data-mine={group.status?.mine || undefined}
    onDragOver={group.status && schedEditable ? event => { event.preventDefault(); setOver(group.key); } : undefined} onDragLeave={() => setOver(now => now === group.key ? '' : now)} onDrop={drop(group.status)}>
    <header className="issue-col-head">{group.color ? <span className="issue-status" data-color={group.color}>{group.label}</span> : <b>{group.label}</b>}<small>{group.issues.length}</small></header>
    <div className="issue-col-body">{group.issues.map(issue => <IssueRow key={issue.id} db={db} issue={issue} open={issue.id === openId} onOpen={() => onOpen(issue.id)} />)}</div>
  </section>)}</div>;
}
const SORT_FIELDS = [{ value: 'updatedAt', label: '고친 때' }, { value: 'createdAt', label: '만든 때' }, { value: 'due', label: '기한' }, { value: 'priority', label: '중요도' }, { value: 'title', label: '제목' }, { value: 'status', label: '상태' }, { value: 'key', label: '바깥 키' }];
function ViewBar({ db, view, search, setSearch, onChange, onPick }: { db: IssueDb; view: DbView; search: string; setSearch(value: string): void; onChange(view: DbView): void; onPick(id: string): void }) {
  const set = (change: Partial<DbView>) => onChange({ ...view, ...change }), filter = view.filter;
  const setFilter = (change: Partial<IssueFilter>) => set({ filter: Object.fromEntries(Object.entries({ ...filter, ...change }).filter(([, value]) => value !== undefined && !(Array.isArray(value) && !value.length))) as IssueFilter });
  const groups = [{ value: '', label: '묶지 않음' }, { value: 'status', label: '상태' }, { value: 'priority', label: '중요도' }, ...db.fields.filter(item => item.type === 'select' || item.type === 'multi').map(item => ({ value: item.id, label: item.name }))];
  return <div className="issue-toolbar">
    <span className="issue-search"><Icon name="search" size={13} /><input type="search" aria-label="이슈 찾기" placeholder="찾기" value={search} onChange={event => setSearch(event.target.value)} /></span>
    <div className="sched-presets" role="group" aria-label="보기 방식">{(['list', 'board'] as const).map(kind => <button key={kind} type="button" aria-pressed={view.kind === kind} onClick={() => { if (view.kind === kind) return; const other = db.views.find(item => item.kind === kind); if (other) onPick(other.id); else set({ kind, ...(kind === 'board' && !view.group && { group: 'status' }) }); }}>{kind === 'list' ? '목록' : '보드'}</button>)}</div>
    <Dropdown label="상태" value={filter.mine ? 'mine' : filter.open ? 'open' : filter.status?.length === 1 ? filter.status[0] : ''} options={[{ value: '', label: '모든 상태' }, { value: 'mine', label: '내 차례' }, { value: 'open', label: '끝나지 않은 것' }, ...db.statuses.map(item => ({ value: item.id, label: item.name }))]} onChange={value => setFilter({ mine: value === 'mine' || undefined, open: value === 'open' || undefined, status: value && value !== 'mine' && value !== 'open' ? [value] : undefined })} />
    <Dropdown label="기한" value={filter.due ?? ''} options={[{ value: '', label: '모든 기한' }, { value: 'overdue', label: '지남' }, { value: 'today', label: '오늘' }, { value: 'week', label: '이번 주' }, { value: 'none', label: '기한 없음' }]} onChange={due => setFilter({ due: (due || undefined) as IssueFilter['due'] })} />
    <Dropdown label="중요도" value={filter.priority?.[0] ?? ''} options={[{ value: '', label: '모든 중요도' }, ...PRIORITY.filter(item => item.id !== 'none').map(item => ({ value: item.id, label: item.name }))]} onChange={value => setFilter({ priority: value ? [value] : undefined })} />
    <Dropdown label="출처" value={filter.source?.[0] ?? ''} options={[{ value: '', label: '모든 출처' }, ...(Object.keys(SOURCE_LABEL) as SourceType[]).map(type => ({ value: type, label: SOURCE_LABEL[type] }))]} onChange={value => setFilter({ source: value ? [value] : undefined })} />
    <Dropdown label="정렬" value={view.sort.field} options={SORT_FIELDS} onChange={field => set({ sort: { ...view.sort, field } })} />
    <IconButton icon={view.sort.dir === 'asc' ? 'arrowUp' : 'arrowDown'} label={view.sort.dir === 'asc' ? '오름차순' : '내림차순'} onClick={() => set({ sort: { ...view.sort, dir: view.sort.dir === 'asc' ? 'desc' : 'asc' } })} />
    {view.kind === 'list' && <Dropdown label="묶기" value={view.group} options={groups} onChange={group => set({ group })} />}
  </div>;
}
export function DbPage({ dbId, issueId, state, onSelect }: { dbId: string; issueId?: string; state: SchedState; onSelect(id: string): void }) {
  const { db, error, reload } = useDb(dbId), mobile = useMobile();
  // The detail's width (dragged on the line between, kept) and the wide view (the list hidden, the issue across the whole screen).
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidthNow] = useState(() => { const saved = Number(localStorage.getItem('ade-issue-detail-w')); return saved >= 360 ? saved : DETAIL_W; });
  const [wide, setWideNow] = useState(() => localStorage.getItem('ade-issue-wide') === '1');
  const setWidth = (value: number) => { setWidthNow(value); try { localStorage.setItem('ade-issue-detail-w', String(Math.round(value))); } catch { /* private mode */ } };
  const setWide = (value: boolean) => { setWideNow(value); try { localStorage.setItem('ade-issue-wide', value ? '1' : '0'); } catch { /* private mode */ } };
  const startResize = (event: ReactPointerEvent) => {
    const total = box.current?.getBoundingClientRect(); if (!total) return;
    event.preventDefault();
    const move = (moved: PointerEvent) => setWidthNow(Math.min(Math.max(360, total.right - moved.clientX), Math.max(360, total.width - 280)));
    const up = (ended: PointerEvent) => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); setWidth(Math.min(Math.max(360, total.right - ended.clientX), Math.max(360, total.width - 280))); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
  const [viewId, setViewId] = useState(() => { try { return localStorage.getItem(`ade-sched-view:${dbId}`) ?? ''; } catch { return ''; } });
  const [search, setSearch] = useState(''), [settingsOpen, setSettingsOpen] = useState(false), [draftView, setDraftView] = useState<DbView | null>(null), [renaming, setRenaming] = useState('');
  useSchedChanges(useCallback(change => { if (change.db === dbId && !change.issueId) void reload(); }, [dbId, reload]));
  const saved = db?.views.find(item => item.id === viewId) ?? db?.views[0] ?? null, view = draftView?.id === saved?.id ? draftView : saved;
  const { issues, reload: reloadIssues, setIssues } = useIssues(db, view, search);
  const pickView = (id: string) => { setViewId(id); setDraftView(null); try { localStorage.setItem(`ade-sched-view:${dbId}`, id); } catch { /* private mode */ } };
  // A change of the view is shown at once and kept in the DB a moment later (every device sees the same views).
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const changeView = (next: DbView) => { setDraftView(next); clearTimeout(timer.current); if (schedEditable) timer.current = setTimeout(() => void schedAsk('sched/db/view/upsert', { db: dbId, view: next }).then(() => reload(), schedReport), 600); };
  const open = (id: string) => onSelect(`db:${dbId}:${id}`);
  const move = (id: string, status: string) => {
    setIssues(now => now?.map(item => item.id === id ? { ...item, status } : item) ?? now);
    void schedCall('sched/issue/move', { db: dbId, id, status }).then(reloadIssues, cause => { schedReport(cause); reloadIssues(); });
  };
  const addView = () => void schedCall<{ view: DbView }>('sched/db/view/upsert', { db: dbId, view: { name: `보기 ${(db?.views.length ?? 0) + 1}`, kind: 'list', group: 'status' } }).then(answer => { pickView(answer.view.id); void reload(); }, schedReport);
  const newIssue = () => void schedCall<{ issue: IssueBrief }>('sched/issue/save', { db: dbId, issue: { title: '새 이슈' } }).then(answer => { reloadIssues(); open(answer.issue.id); }, schedReport);
  const groups = useMemo(() => db && issues ? groupsOf(db, issues, view?.kind === 'board' ? view.group || 'status' : view?.group ?? '') : [], [db, issues, view?.kind, view?.group]);
  if (error) return <p className="setting-note orch-set-error">{error}</p>;
  if (!db || !view) return loading;
  const detail = issueId ? <IssueDetail key={issueId} db={db} issueId={issueId} state={state} wide={wide} onWide={() => setWide(!wide)} onClose={() => onSelect(`db:${dbId}`)} /> : null;
  return <div ref={box} className="issue-db" data-detail={Boolean(detail) || undefined} data-wide={(detail && wide) || undefined} style={{ '--issue-detail-w': `${width}px` } as CSSProperties}>
    {!(mobile && detail) && <div className="issue-main" data-kind={view.kind}>
      <header className="sched-detail-head issue-db-head">
        <span className="sched-detail-icon">{db.icon ? <span aria-hidden="true">{db.icon}</span> : <Icon name="tag" size={18} />}</span>
        <span className="sched-detail-title"><h2>{db.name}</h2>{db.description && <span className="sched-detail-desc">{db.description}</span>}</span>
        <span className="spacer" />
        {schedEditable && <button type="button" className="set-btn" onClick={newIssue}><Icon name="plus" size={13} />이슈</button>}
        {schedEditable && <IconButton icon="settings" label="DB 설정" onClick={() => setSettingsOpen(true)} />}
      </header>
      <div className="sched-tabs issue-views" role="tablist" aria-label="보기">
        {db.views.map(item => renaming === item.id
          ? <input key={item.id} type="text" className="issue-view-name" aria-label="보기 이름" autoFocus maxLength={30} defaultValue={item.name} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') setRenaming(''); }}
            onBlur={event => { const name = event.target.value.trim(); setRenaming(''); if (name && name !== item.name) void schedCall('sched/db/view/upsert', { db: dbId, view: { ...item, name } }).then(reload, schedReport); }} />
          : <button key={item.id} type="button" role="tab" aria-selected={item.id === view.id} title={schedEditable ? '두 번 눌러 이름 바꾸기' : undefined} onClick={() => pickView(item.id)} onDoubleClick={() => schedEditable && setRenaming(item.id)}>{item.name}</button>)}
        {schedEditable && <IconButton icon="plus" label="보기 더하기" onClick={addView} />}
        {schedEditable && db.views.length > 1 && <IconButton icon="x" label="이 보기 지우기" onClick={() => void askConfirm('보기 지우기', `"${view.name}" 보기를 지울까요? 이슈는 그대로 둡니다.`, '지우기').then(async yes => { if (yes) await schedCall('sched/db/view/delete', { db: dbId, id: view.id }).then(() => { pickView(''); void reload(); }); }).catch(schedReport)} />}
      </div>
      <ViewBar db={db} view={view} search={search} setSearch={setSearch} onChange={changeView} onPick={pickView} />
      {!issues ? loading : view.kind === 'board' ? <BoardView db={db} groups={groups} openId={issueId} onOpen={open} onMove={move} /> : <ListView db={db} groups={groups} openId={issueId} onOpen={open} />}
    </div>}
    {detail && !mobile && !wide && <div className="issue-split" role="separator" aria-orientation="vertical" aria-label="목록과 이슈 사이 폭" title="끌어서 폭 바꾸기" onPointerDown={startResize} onDoubleClick={() => setWidth(DETAIL_W)} />}
    {detail}
    {settingsOpen && <DbSettings db={db} state={state} onClose={() => setSettingsOpen(false)} onSaved={() => { void reload(); }} onDeleted={() => onSelect('')} />}
  </div>;
}

// ---- an issue ----
type IssueData = { issue: Issue; runs: { workflowId: string; runId: string; name: string }[]; workflows: { id: string; label: string; name: string }[]; chat: IssueChat | null; candidates: { path: string; name: string; kind: string }[] };
// What to say to the AI of the issue: put in its composer (send: false) or sent at once. The chat pane listens once it is open (ChatPane ade:ui-prefill).
function sayToChat(chatId: string, text: string, send: boolean) {
  let tries = 0;
  const attempt = () => {
    // The pane may be there before its chat is ready (just opened): it then refuses at once (sent false), and the words go again a moment later.
    // A refusal that took a while is the person cancelling the send confirmation: that is left alone.
    const retry = () => { if (++tries < 40) setTimeout(attempt, 250); }, at = Date.now();
    const detail: { chatId: string; text: string; replace: boolean; claimed?: boolean; sent?(ok: boolean): void } = { chatId, text, replace: true, sent: ok => { if (!ok && Date.now() - at < 200) retry(); } };
    dispatchEvent(new CustomEvent(send ? 'ade:ui-send' : 'ade:ui-prefill', { detail }));
    if (!detail.claimed) retry();
  };
  attempt();
}
function IssueDetail({ db, issueId, state, wide, onWide, onClose }: { db: IssueDb; issueId: string; state: SchedState; wide: boolean; onWide(): void; onClose(): void }) {
  const [data, setData] = useState<IssueData | null>(null), [error, setError] = useState('');
  const load = useCallback(() => api<IssueData>('sched/issue/get', { db: db.id, id: issueId }).then(value => { setData(value); setError(''); }, cause => setError(errorText(cause))), [db.id, issueId]);
  useEffect(() => { void load(); }, [load]);
  const later = useCoalesced(load, 250);
  // A run that starts or ends comes with its issue but not with `db` (executor.js changed): the running mark follows it too.
  useSchedChanges(useCallback(change => { if ((change.db === db.id && (!change.issueId || change.issueId === issueId)) || (change.run?.issue?.db === db.id && change.run.issue.id === issueId)) later(); }, [db.id, issueId, later]));
  const [tab, setTab] = useState(''), [answer, setAnswer] = useState(''), [talking, setTalking] = useState(false), [tell, setTell] = useState(''), [retryNote, setRetryNote] = useState('');
  const drafts = useRef<HTMLElement>(null);
  // What the person pressed and the server has not answered yet (a workflow to start, the AI switch, an answer): its button waits, so it goes once.
  const [pending, setPending] = useState<string[]>([]);
  const once = (key: string, work: () => Promise<unknown>) => {
    if (pending.includes(key)) return;
    setPending(now => [...now, key]);
    void work().then(load, schedReport).finally(() => setPending(now => now.filter(item => item !== key)));
  };
  if (error) return <aside className="issue-detail"><header className="issue-detail-head"><IconButton icon="x" label="닫기" onClick={onClose} /></header><p className="setting-note orch-set-error">{error}</p></aside>;
  if (!data) return <aside className="issue-detail">{loading}</aside>;
  const { issue, chat } = data, editable = schedEditable;
  const save = (set: Partial<Issue>) => void schedCall('sched/issue/save', { db: db.id, issue: { id: issue.id, ...set } }).then(load, schedReport);
  const draftList = issue.drafts, draftTab = draftList.find(item => item.id === tab) ?? draftList.find(item => !item.sent) ?? draftList[0];
  const busyWorkflows = [...data.runs.map(run => run.workflowId), ...pending.filter(key => key.startsWith('run:')).map(key => key.slice(4))];
  const running = busyWorkflows.length > 0;
  // What a button or a blank asks of the AI: its conversation when there is one, else an instruction for the next run.
  const ask = (text: string, send: boolean) => {
    if (chat) { setTalking(true); sayToChat(chat.chat.chatId, text, send); return; }
    setTell(text);
  };
  const runWorkflow = (workflowId: string, label: string, note: string) => once(`run:${workflowId}`, () => schedCall('sched/run', { id: workflowId, issue: { db: db.id, id: issue.id }, ...(note && { note }) }).then(() => toast('play_arrow', `${label}을 시작했습니다`)));
  const showDraft = (id: string) => { setTab(id); drafts.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const open = draftList.filter(item => !item.sent), waits = open.reduce((sum, item) => sum + (item.blanks?.length ?? 0) + (item.checks ?? 0), 0);
  return <aside className="issue-detail" aria-label="이슈" data-wide={wide || undefined}>
    <header className="issue-detail-head">
      {issue.key && <code>{issue.key}</code>}
      <StatusChip db={db} id={issue.status} />
      {running && <span className="sched-status" data-tone="work">{data.runs.map(item => item.name).join(', ')} 실행 중</span>}
      <span className="spacer" />
      <IconButton icon={wide ? 'minimize' : 'maximize'} label={wide ? '목록과 함께 보기' : '넓게 보기'} onClick={onWide} />
      {editable && <IconButton icon="trash" label="이슈 지우기" onClick={() => void askConfirm('이슈 지우기', `"${issue.title}"을 지울까요? 초안도 함께 지웁니다.`, '지우기').then(async yes => { if (yes) await schedCall('sched/issue/remove', { db: db.id, id: issue.id }).then(onClose); }).catch(schedReport)} />}
      <IconButton icon="x" label="닫기" onClick={onClose} />
    </header>
    <div className="issue-detail-body">
      <EditableTitle value={issue.title} editable={editable} onSave={title => save({ title })} />
      <div className="issue-props">
        <Dropdown label="상태" value={issue.status} locked={editable ? undefined : '읽기 전용'} options={db.statuses.map(item => ({ value: item.id, label: item.name }))} onChange={status => void schedCall('sched/issue/move', { db: db.id, id: issue.id, status }).then(load, schedReport)} />
        <Dropdown label="중요도" value={issue.priority} locked={editable ? undefined : '읽기 전용'} options={PRIORITY.map(item => ({ value: item.id, label: `중요도 ${item.name}` }))} onChange={priority => save({ priority: priority as Priority })} />
        <label className="issue-due-pick"><input type="date" aria-label="기한" disabled={!editable} value={(issue.due ?? '').slice(0, 10)} onChange={event => save({ due: event.target.value })} /></label>
      </div>
      {issue.failed && <div className="sched-result" data-tone="fail"><span className="sched-result-head"><Icon name="error" size={14} /><b>{issue.failed.name ?? '워크플로'} 실행 실패</b></span>{issue.failed.error && <small className="sched-result-note">{issue.failed.error}</small>}
        <div className="sched-answer-bar">
          <button type="button" className="sched-link" onClick={() => dispatchEvent(new CustomEvent('ade:sched-show', { detail: `wf:${issue.failed!.workflowId}:${issue.failed!.runId}` }))}>실행 보기</button>
          {schedRunnable && <button type="button" className="set-btn" disabled={busyWorkflows.includes(issue.failed.workflowId)} onClick={() => { runWorkflow(issue.failed!.workflowId, issue.failed!.name ?? '워크플로', retryNote.trim()); setRetryNote(''); }}><Icon name="refresh" size={12} />다시 실행</button>}
          {editable && <button type="button" className="set-btn" disabled={pending.includes('clear-failed')} onClick={() => once('clear-failed', () => schedCall('sched/issue/clear-failed', { db: db.id, id: issue.id }))}>지우기</button>}
        </div>
        {schedRunnable && <ExtraBox value={retryNote} onChange={setRetryNote} />}</div>}
      {issue.ask && <div className="sched-result issue-ask" data-tone="warn"><span className="sched-result-head"><Icon name="info" size={14} /><b>{issue.ask.text}</b></span>
        {editable && <div className="sched-answer-bar">
          {issue.ask.options.map(option => <button key={option.id} type="button" className="set-btn" disabled={pending.includes('answer')} onClick={() => once('answer', () => schedCall('sched/issue/answer', { db: db.id, id: issue.id, option: option.id }))}>{option.label}</button>)}
          {issue.ask.input && <span className="sched-answer-text"><input type="text" aria-label="답" placeholder="직접 입력" value={answer} onChange={event => setAnswer(event.target.value)} /><button type="button" className="set-btn primary" disabled={!answer.trim() || pending.includes('answer')} onClick={() => once('answer', () => schedCall('sched/issue/answer', { db: db.id, id: issue.id, text: answer.trim() }).then(() => setAnswer('')))}>보내기</button></span>}
        </div>}</div>}
      <NowCard db={db} issue={issue} chat={chat} workflows={data.workflows} busyWorkflows={busyWorkflows} onAsk={ask} onDraft={showDraft} onRun={runWorkflow} onChanged={load} />
      {!issue.result && !issue.ask && !issue.next && <Guide db={db} issue={issue} hasDraft={open.length > 0} />}
      <BlankCard db={db} issue={issue} onAsk={ask} onChanged={load} />
      <section ref={drafts} className="issue-drafts-box" aria-label="보낼 것">
        <header className="issue-section-head"><Icon name="send" size={13} /><b>보낼 것</b>{open.length > 0 && <small>{open.length}개</small>}{waits > 0 && <small className="issue-wait-count">채울 곳 {waits}</small>}
          {!draftList.length && editable && <><span className="spacer" /><NewDraftButton db={db} issue={issue} onMade={id => { setTab(id); void load(); }} /></>}</header>
        {draftList.length > 0 && <div className="sched-tabs" role="tablist" aria-label="초안">
          {draftList.map(draft => { const left = (draft.blanks?.length ?? 0) + (draft.checks ?? 0); return <button key={draft.id} type="button" role="tab" aria-selected={draft.id === draftTab?.id} onClick={() => setTab(draft.id)}>{draft.sent ? <Icon name="check" size={11} /> : null}{draft.title || CHANNEL_LABEL[draft.channel]}{!draft.sent && left > 0 && <span className="issue-tab-wait" title={`채울 곳 ${left}개`}>{left}</span>}</button>; })}
          {editable && <NewDraftButton db={db} issue={issue} onMade={id => { setTab(id); void load(); }} />}
        </div>}
        {draftTab ? <DraftEditor key={draftTab.id} db={db} issue={issue} draft={draftTab} onChanged={load} /> : <p className="sched-empty">아직 보낼 초안이 없습니다.</p>}
      </section>
      {editable && issue.drafts.some(item => item.channel.startsWith('jira')) && <label className="sched-setting issue-allow"><span>AI가 Jira에 직접 등록하고 댓글 달기<small>{issue.allowAi ? '켜져 있어요. AI가 초안을 확인 없이 Jira에 바로 올립니다.' : '꺼져 있어요. AI는 초안만 쓰고, 올리는 것은 위 초안의 버튼으로 직접 합니다.'}</small></span><input type="checkbox" role="switch" checked={issue.allowAi === true} disabled={pending.includes('allow-ai')} onChange={event => { const allow = event.target.checked; once('allow-ai', () => schedCall('sched/issue/allow-ai', { db: db.id, id: issue.id, allow })); }} /></label>}
      <IssueFiles db={db} issue={issue} candidates={data.candidates ?? []} onChanged={load} />
      <details className="issue-more" open={!issue.result && !issue.history.some(item => item.kind === 'note' && item.by !== 'user') ? true : undefined}>
        <summary><Icon name="chevronRight" size={13} />조사 내용과 출처</summary>
        <SourceChips sources={issue.sources} />
        <IssueBody value={issue.body} editable={editable} onSave={body => save({ body })} />
        {db.fields.length > 0 && <div className="issue-fields">{db.fields.map(field => <FieldValue key={field.id} field={field} value={issue.fields[field.id]} editable={editable} onSave={value => save({ fields: { ...issue.fields, [field.id]: value } })} />)}</div>}
      </details>
      <HistoryList db={db} issue={issue} />
      {editable && <NoteBox onNote={text => schedCall('sched/issue/note', { db: db.id, id: issue.id, text }).then(load)} />}
    </div>
    {chat ? <IssueTalk key={chat.at.runId} chat={chat} open={talking} onOpen={() => setTalking(true)} onClose={() => setTalking(false)} />
      : editable && <TellAi db={db} issue={issue} workflows={data.workflows} running={running} text={tell} setText={setTell} onTold={load} />}
  </aside>;
}
function EditableTitle({ value, editable, onSave }: { value: string; editable: boolean; onSave(value: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  return <textarea className="issue-title" aria-label="제목" rows={1} readOnly={!editable} value={text} onChange={event => setText(event.target.value)} onBlur={() => { if (text.trim() && text !== value) onSave(text.trim()); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); (event.target as HTMLTextAreaElement).blur(); } }} />;
}
function IssueBody({ value, editable, onSave }: { value: string; editable: boolean; onSave(value: string): void }) {
  const [editing, setEditing] = useState(false), [text, setText] = useState(value);
  useEffect(() => { if (!editing) setText(value); }, [value, editing]);
  if (editing) return <textarea className="issue-body-edit" aria-label="본문" rows={8} autoFocus value={text} onChange={event => setText(event.target.value)} onBlur={() => { setEditing(false); if (text !== value) onSave(text); }} />;
  return <div className="issue-body" onDoubleClick={() => editable && setEditing(true)}>{value ? <Markdown text={value} assistantReply /> : editable ? <button type="button" className="sched-link" onClick={() => setEditing(true)}>본문 쓰기</button> : null}
    {value && editable && <IconButton icon="edit" label="본문 고치기" className="issue-body-edit-btn" onClick={() => setEditing(true)} />}</div>;
}
function FieldValue({ field, value, editable, onSave }: { field: DbField; value: unknown; editable: boolean; onSave(value: unknown): void }) {
  const text = Array.isArray(value) ? value.join(', ') : value === undefined || value === null ? '' : String(value);
  const [draft, setDraft] = useState(text);
  useEffect(() => { setDraft(text); }, [text]);
  const input = field.type === 'select' ? <Dropdown label={field.name} value={text} locked={editable ? undefined : '읽기 전용'} options={[{ value: '', label: '없음' }, ...(field.options ?? []).map(option => ({ value: option, label: option }))]} onChange={onSave} />
    : field.type === 'multi' ? <input type="text" aria-label={field.name} readOnly={!editable} value={draft} placeholder={(field.options ?? []).join(', ')} onChange={event => setDraft(event.target.value)} onBlur={() => { if (draft !== text) onSave(draft.split(',').map(item => item.trim()).filter(Boolean)); }} />
    : <input type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : field.type === 'link' ? 'url' : 'text'} aria-label={field.name} readOnly={!editable} value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => { if (draft !== text) onSave(field.type === 'number' && draft !== '' ? Number(draft) : draft); }} />;
  return <label className="issue-field"><span>{field.name}</span>{input}{field.type === 'link' && text && <ExternalLink href={text}><Icon name="externalLink" size={11} /></ExternalLink>}</label>;
}
// What this issue wants from the person now, in words: who's turn it is and what to do about it.
function Guide({ db, issue, hasDraft }: { db: IssueDb; issue: Issue; hasDraft: boolean }) {
  const mine = statusOf(db, issue.status)?.mine === true, done = statusOf(db, issue.status)?.done === true;
  if (done) return issue.next ? <p className="issue-guide" data-turn="none"><Icon name="check" size={13} /><span>{issue.next}</span></p> : null;
  const todo = issue.next || (mine ? (hasDraft ? '아래 초안을 읽고 고친 다음 보내세요.' : '내용을 확인하고, 필요한 일을 아래 입력창으로 AI에게 맡기세요.') : '지금은 AI가 처리할 차례예요. 바꾸고 싶은 것이 있으면 아래에 지시하세요.');
  return <p className="issue-guide" data-turn={mine ? 'me' : 'ai'}><b>{mine ? '내 차례' : 'AI 차례'}</b><span>{todo}</span></p>;
}
// The place to talk to the AI about this issue: what is written here is read by the next run about the issue (server: sched/issue/tell, promptExtra).
function TellAi({ db, issue, workflows, running, text, setText, onTold }: { db: IssueDb; issue: Issue; workflows: { id: string; label: string; name: string }[]; running: boolean; text: string; setText(value: string): void; onTold(): void }) {
  const [busy, setBusy] = useState(false), [pick, setPick] = useState(workflows[0]?.id ?? '');
  useEffect(() => { if (!workflows.some(item => item.id === pick)) setPick(workflows[0]?.id ?? ''); }, [workflows, pick]);
  const waiting = issue.tells?.length ?? 0, chosen = workflows.find(item => item.id === pick);
  const send = (start: boolean) => {
    const body = text.trim(); if (!body || busy) return;
    setBusy(true);
    void schedCall('sched/issue/tell', { db: db.id, id: issue.id, text: body })
      .then(() => { setText(''); onTold(); return start && chosen ? schedCall('sched/run', { id: chosen.id, issue: { db: db.id, id: issue.id } }).then(() => toast('play_arrow', `${chosen.label || chosen.name}을 시작했습니다`)) : undefined; })
      .catch(schedReport).finally(() => setBusy(false));
  };
  return <form className="issue-tell" onSubmit={event => { event.preventDefault(); send(Boolean(chosen) && !running); }}>
    {waiting > 0 && <small className="issue-tell-wait">AI가 다음 실행에서 읽을 지시 {waiting}개가 기다리고 있어요.</small>}
    <textarea aria-label="AI에게 지시" rows={2} value={text} placeholder={chosen ? '이 이슈에서 AI가 할 일을 적어 주세요. 예: 12/22 가능 여부를 다시 조사해서 초안을 고쳐줘' : '이 이슈에서 AI가 할 일을 적어 주세요. 다음에 이 이슈를 처리할 때 AI가 읽어요.'} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send(Boolean(chosen) && !running); } }} />
    <div className="issue-tell-bar">
      {workflows.length > 1 && <Dropdown label="실행할 워크플로" value={pick} options={workflows.map(item => ({ value: item.id, label: item.label || item.name }))} onChange={setPick} />}
      <span className="spacer" />
      <button type="button" className="set-btn" disabled={!text.trim() || busy} onClick={() => send(false)}>지시만 남기기</button>
      {chosen && <button type="submit" className="set-btn primary" disabled={!text.trim() || busy || running}><Icon name="play" size={12} />{running ? '실행 중' : '지시하고 실행'}</button>}
    </div>
  </form>;
}
// A line of the person's own for the record (the AI does not act on it).
function NoteBox({ onNote }: { onNote(text: string): Promise<unknown> }) {
  const [text, setText] = useState(''), [busy, setBusy] = useState(false);
  return <div className="issue-note"><input type="text" aria-label="내 메모 남기기" placeholder="내 메모 남기기 (AI에게 보내지 않아요)" value={text} readOnly={busy} onChange={event => setText(event.target.value)}
    onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && text.trim() && !busy) { setBusy(true); void onNote(text.trim()).then(() => setText(''), schedReport).finally(() => setBusy(false)); } }} /></div>;
}

// ---- drafts ----
const EXEC_LABEL: Partial<Record<DraftChannel, string>> = { teams: '보내기', 'jira-comment': '댓글 달기', 'jira-issue': 'Jira에 등록' };
// The same press while it is out, and once it went or did not.
const EXEC_DOING: Partial<Record<DraftChannel, string>> = { teams: '보내는 중', 'jira-comment': '댓글 다는 중', 'jira-issue': '등록하는 중' };
const EXEC_DONE: Partial<Record<DraftChannel, string>> = { teams: '보냈습니다', 'jira-comment': '댓글을 달았습니다', 'jira-issue': '등록했습니다' };
const EXEC_FAILED: Partial<Record<DraftChannel, string>> = { teams: '보내지 못했습니다', 'jira-comment': '댓글을 달지 못했습니다', 'jira-issue': '등록하지 못했습니다' };
// A send another window started counts as out until the server's own limit for it (15 minutes) has passed; an older mark is a server that stopped.
const SENDING_MS = 16 * 60_000;
function NewDraftButton({ db, issue, onMade }: { db: IssueDb; issue: Issue; onMade(id: string): void }) {
  const [open, setOpen] = useState(false);
  const make = (channel: DraftChannel) => { setOpen(false); void schedCall<{ draft: DraftMeta }>('sched/draft/save', { db: db.id, issue: issue.id, channel, title: CHANNEL_LABEL[channel], body: '' }).then(answer => onMade(answer.draft.id), schedReport); };
  return <span className="issue-new-draft"><IconButton icon="plus" label="초안 더하기" onClick={() => setOpen(now => !now)} />
    {open && <span className="issue-new-draft-menu" role="menu">{(Object.keys(CHANNEL_LABEL) as DraftChannel[]).map(channel => <button key={channel} type="button" role="menuitem" onClick={() => make(channel)}>{CHANNEL_LABEL[channel]}</button>)}</span>}
  </span>;
}
// `[[파일 링크: 이름]]` in a mail draft: where the person puts a file's link before sending.
const FILE_SLOT = /\[\[파일 링크:\s*([^\]]+)\]\]/g;
function DraftEditor({ db, issue, draft, onChanged }: { db: IssueDb; issue: Issue; draft: DraftMeta; onChanged(): void }) {
  const [body, setBody] = useState<string | null>(null), [original, setOriginal] = useState(''), [saved, setSaved] = useState<'saved' | 'saving' | 'error'>('saved');
  const ref = { db: db.id, issue: issue.id, id: draft.id };
  const load = useCallback(() => api<{ body: string; original?: string }>('sched/draft/get', ref).then(value => { setBody(value.body); setOriginal(value.original ?? ''); }, schedReport), [draft.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load, draft.aiNewer, draft.versions.length, draft.filledAt]);
  // Saved 0.4 s after the typing stops, and when the editor goes away (another tab, another issue, the window closing).
  const pending = useRef<string | null>(null), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const text = pending.current; if (text === null) return;
    pending.current = null; setSaved('saving');
    void schedAsk('sched/draft/edit', { ...ref, body: text }).then(() => setSaved(now => pending.current === null ? 'saved' : now), cause => { setSaved('error'); schedReport(cause); });
  }, [draft.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { addEventListener('pagehide', flush); return () => { removeEventListener('pagehide', flush); flush(); }; }, [flush]);
  const type = (text: string) => { setBody(text); pending.current = text; setSaved('saving'); clearTimeout(timer.current); timer.current = setTimeout(flush, 400); };
  // One action of the draft at a time: its buttons wait (and say so) until the server answered, so a second press cannot send or change it twice.
  const [busy, setBusy] = useState(''), [execError, setExecError] = useState('');
  const run = (work: () => Promise<unknown>, what = 'work') => {
    if (busy) return;
    setBusy(what);
    void work().then(() => { onChanged(); void load(); }, schedReport).finally(() => setBusy(''));
  };
  if (body === null) return loading;
  const mail = draft.channel === 'mail', executable = Boolean(EXEC_LABEL[draft.channel]) && Boolean(draft.target?.tool), changed = original !== '' && body !== original;
  const slots = mail ? [...body.matchAll(FILE_SLOT)].map(match => match[1].trim()) : [];
  // A mail draft's target is { replyTo | messageId } with no args, so every read of args is optional.
  const targetArgs = draft.target?.args ?? {};
  const where = draft.channel === 'teams' ? 'Teams 채팅' : draft.channel === 'jira-comment' ? String(targetArgs.issue_key ?? 'Jira') : `${String(targetArgs.project_key ?? '')} 새 이슈`;
  const sending = busy === 'exec' || (!draft.sent && Boolean(draft.sending) && Date.now() - draft.sending! < SENDING_MS);
  const locked = Boolean(busy) || sending, failure = !draft.sent && !sending ? execError || draft.failed?.error || '' : '';
  const exec = async () => {
    if (locked) return;
    flush();
    const left = (draft.blanks?.length ?? 0) + (draft.checks ?? 0);
    if (!await askConfirm(`${EXEC_LABEL[draft.channel]}`, `${left ? `아직 채우지 않은 곳이 ${left}개 있습니다.\n\n` : ''}${draft.channel === 'jira-comment' ? `${where} 댓글` : where}\n\n${body.slice(0, 1200)}${body.length > 1200 ? '…' : ''}`, EXEC_LABEL[draft.channel])) return;
    setBusy('exec'); setExecError('');
    // The answer is on the draft (sent, or why not) as well as here: the failure stays in the draft, not only in the window's error list.
    void schedCall('sched/draft/exec', { ...ref, confirm: true })
      .then(() => toast('check', `${where}에 ${EXEC_DONE[draft.channel]}`), cause => setExecError(errorText(cause)))
      .finally(() => { setBusy(''); onChanged(); void load(); });
  };
  const conflict = draft.outlook?.conflict;
  return <div className="issue-draft">
    <div className="issue-draft-meta">
      {mail && (draft.to || draft.subject) && <span className="issue-draft-to">{draft.to && <><b>받는 사람</b> {draft.to} </>}{draft.subject && <><b>제목</b> {draft.subject}</>}</span>}
      {draft.channel === 'jira-comment' && Boolean(targetArgs.issue_key) && <span className="issue-draft-to"><b>Jira</b> {String(targetArgs.issue_key)}</span>}
      <span className="spacer" />
      <small className="issue-draft-saved" data-state={saved}>{saved === 'saving' ? '저장 중' : saved === 'error' ? '저장 못 함' : draft.editedAt ? `${when(draft.editedAt)} 저장됨` : ''}</small>
    </div>
    {draft.aiNewer && <div className="sched-result" data-tone="warn"><span className="sched-result-head"><Icon name="sparkles" size={13} /><b>AI가 새 초안을 썼습니다</b></span><small className="sched-result-note">고친 글은 그대로 두었습니다.</small>
      <div className="sched-answer-bar"><button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/revert', { ...ref, version: draft.aiNewer }))}>AI 새 초안으로 바꾸기</button></div></div>}
    {conflict && <div className="sched-result" data-tone="warn"><span className="sched-result-head"><Icon name="alert" size={13} /><b>Outlook에서 따로 고쳤습니다</b></span>
      <div className="sched-answer-bar"><button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/outlook', { ...ref, use: 'ade' }))}>ADE 글로 덮어쓰기</button><button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/outlook', { ...ref, use: 'outlook' }))}>Outlook 글 가져오기</button></div></div>}
    {sending && <p className="issue-draft-sending" role="status"><span className="icon-spin" aria-hidden="true" />{where}에 {EXEC_DOING[draft.channel]}입니다. 끝날 때까지 이 초안은 고칠 수 없습니다.</p>}
    {failure && <div className="sched-result" data-tone="fail" role="alert"><span className="sched-result-head"><Icon name="error" size={13} /><b>{EXEC_FAILED[draft.channel] ?? '실행하지 못했습니다'}</b></span><small className="sched-result-note">{failure}</small>
      {executable && schedEditable && <div className="sched-answer-bar"><button type="button" className="set-btn" onClick={() => void exec()}><Icon name="refresh" size={12} />다시 시도</button></div>}</div>}
    {draft.sent && <p className="issue-draft-sent"><Icon name="check" size={12} />{when(draft.sent.at)}에 {draft.sent.how === 'exec' ? EXEC_DONE[draft.channel] ?? '실행했습니다' : '보냈다고 표시했습니다'}{draft.sent.link && <> <ExternalLink href={draft.sent.link}>결과 보기</ExternalLink></>}</p>}
    <textarea className="issue-draft-text" aria-label="초안" rows={Math.min(24, Math.max(4, body.split('\n').length + 1))} readOnly={!schedEditable || Boolean(draft.sent) || sending} value={body} onChange={event => type(event.target.value)} onBlur={flush} />
    {!draft.sent && ((draft.blanks?.length ?? 0) > 0 || (draft.checks ?? 0) > 0) && <p className="issue-slots"><Icon name="info" size={12} />채울 곳: {(draft.blanks ?? []).map(id => <span key={id} className="issue-slot">{issue.result?.blanks.find(item => item.id === id)?.question ?? id}</span>)}{(draft.checks ?? 0) > 0 && <span className="issue-slot">[확인 필요] {draft.checks}곳</span>}</p>}
    {slots.length > 0 && <p className="issue-slots"><Icon name="link" size={12} />보내기 전에 파일 링크를 넣을 자리: {slots.map(slot => <span key={slot} className="issue-slot">{slot}</span>)}</p>}
    <div className="issue-draft-actions">
      {draft.versions.length > 1 && schedEditable && <Dropdown label="이전 판" locked={locked ? '처리 중' : undefined} value="" options={[{ value: '', label: '이전 판' }, ...[...draft.versions].reverse().map(item => ({ value: String(item.n), label: `${item.n}판, ${when(item.at)}` }))]} onChange={value => { if (value) run(() => schedCall('sched/draft/revert', { ...ref, version: Number(value) })); }} />}
      {changed && schedEditable && <button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/revert', { ...ref }))}><Icon name="undo" size={12} />원본으로</button>}
      <span className="spacer" />
      {schedEditable && !draft.sent && <IconButton icon="trash" label="초안 지우기" disabled={locked} onClick={() => void askConfirm('초안 지우기', '이 초안을 지울까요?', '지우기').then(async yes => { if (yes) run(() => schedCall('sched/draft/remove', ref)); }).catch(schedReport)} />}
      {mail && draft.outlook?.webLink && <ExternalLink href={draft.outlook.webLink} className="set-btn primary"><Icon name="externalLink" size={12} />Outlook에서 열어 보내기</ExternalLink>}
      {mail && !draft.outlook?.messageId && schedEditable && <button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/outlook', ref))}>임시 보관함에 넣기</button>}
      {!executable && <button type="button" className="set-btn" onClick={() => copyText(body)}><Icon name="copy" size={12} />복사</button>}
      {draft.channel === 'teams' && executable && <button type="button" className="set-btn" onClick={() => copyText(body)}><Icon name="copy" size={12} />복사</button>}
      {!draft.sent && !executable && !mail && schedEditable && <button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/sent', ref))}><Icon name="check" size={12} />보냈음</button>}
      {mail && !draft.sent && schedEditable && <button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/sent', ref))}><Icon name="check" size={12} />보냈음</button>}
      {executable && !draft.sent && schedEditable && <button type="button" className="set-btn primary" disabled={locked} aria-busy={sending || undefined} onClick={() => void exec()}>{sending ? <span className="icon-spin" aria-hidden="true" /> : <Icon name="send" size={12} />}{sending ? EXEC_DOING[draft.channel] : EXEC_LABEL[draft.channel]}</button>}
    </div>
    {mail && draft.outlook?.error && <p className="sched-field-error">{draft.outlook.messageId ? '임시 보관함에 반영하지 못했습니다' : '임시 보관함에 넣지 못했습니다'}: {draft.outlook.error}</p>}
  </div>;
}

// ---- the DB's settings ----
function DbSettings({ db, state, onClose, onSaved, onDeleted }: { db: IssueDb; state: SchedState; onClose(): void; onSaved(): void; onDeleted(): void }) {
  const [draft, setDraft] = useState(() => structuredClone(db)), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const set = (change: Partial<IssueDb>) => setDraft(now => ({ ...now, ...change }));
  const putStatus = (index: number, change: Partial<DbStatus>) => set({ statuses: draft.statuses.map((item, at) => at === index ? { ...item, ...change } : item) });
  const putField = (index: number, change: Partial<DbField>) => set({ fields: draft.fields.map((item, at) => at === index ? { ...item, ...change } : item) });
  const used = new Set(db.statuses.map(item => item.id));
  const save = () => {
    const gone = db.statuses.filter(item => !draft.statuses.some(entry => entry.id === item.id));
    setBusy(true); setError('');
    void schedCall('sched/db/update', { id: db.id, set: { name: draft.name, icon: draft.icon, description: draft.description, statuses: draft.statuses, fields: draft.fields, workflows: draft.workflows, folders: draft.folders ?? [], askStatus: draft.askStatus ?? '', sentStatus: draft.sentStatus ?? '' }, ...(gone.length && { moveTo: draft.statuses[0]?.id }) })
      .then(() => { onSaved(); onClose(); }, cause => setError(errorText(cause))).finally(() => setBusy(false));
  };
  const slug = (name: string, taken: string[]) => { let base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 's'; let id = base, n = 2; while (taken.includes(id)) id = `${base}${n++}`; return id.slice(0, 40); };
  return <Modal className="sched-db-settings" labelledBy="sched-db-settings" onClose={onClose}>
    <header className="orch-config-head"><h2 id="sched-db-settings">DB 설정</h2><IconButton icon="x" label="닫기" onClick={onClose} /></header>
    <div className="sched-db-settings-body">
      <div className="wf-pair"><label className="wf-field"><span>이름</span><input type="text" maxLength={40} value={draft.name} onChange={event => set({ name: event.target.value })} /></label><label className="wf-field wf-short"><span>아이콘</span><input type="text" maxLength={8} value={draft.icon} placeholder="이모지" onChange={event => set({ icon: event.target.value })} /></label></div>
      <label className="wf-field"><span>설명 (AI가 이 DB를 쓸 때 읽습니다)</span><textarea rows={2} value={draft.description} onChange={event => set({ description: event.target.value })} /></label>
      <h3>상태</h3>
      <ul className="sched-db-statuses">{draft.statuses.map((status, index) => <li key={index}>
        <input type="text" aria-label="상태 이름" maxLength={30} value={status.name} onChange={event => putStatus(index, { name: event.target.value, ...(!used.has(status.id) && { id: slug(event.target.value, draft.statuses.filter((_, at) => at !== index).map(item => item.id)) }) })} />
        <Dropdown label="색" value={status.color} options={COLORS.map(color => ({ value: color, label: color, color: `var(--issue-${color})` }))} onChange={color => putStatus(index, { color: color as DbColor })} />
        <label className="wf-check" title="홈의 내 차례에 모읍니다"><input type="checkbox" checked={status.mine === true} onChange={event => putStatus(index, { mine: event.target.checked || undefined })} />내 차례</label>
        <label className="wf-check" title="끝난 일로 봅니다"><input type="checkbox" checked={status.done === true} onChange={event => putStatus(index, { done: event.target.checked || undefined })} />완료</label>
        <IconButton icon="arrowUp" label="위로" disabled={!index} onClick={() => { const list = [...draft.statuses]; [list[index - 1], list[index]] = [list[index], list[index - 1]]; set({ statuses: list }); }} />
        {draft.statuses.length > 1 && <IconButton icon="x" label="빼기" onClick={() => set({ statuses: draft.statuses.filter((_, at) => at !== index) })} />}
      </li>)}</ul>
      <button type="button" className="set-btn" onClick={() => set({ statuses: [...draft.statuses, { id: slug(`s${draft.statuses.length + 1}`, draft.statuses.map(item => item.id)), name: '새 상태', color: 'gray' }] })}><Icon name="plus" size={13} />상태</button>
      <div className="wf-pair">
        <label className="wf-field"><span>질문이 달리면</span><Dropdown label="질문 상태" value={draft.askStatus ?? ''} options={[{ value: '', label: '상태 그대로' }, ...draft.statuses.map(item => ({ value: item.id, label: item.name }))]} onChange={askStatus => set({ askStatus: askStatus || undefined })} /></label>
        <label className="wf-field"><span>초안을 보내면</span><Dropdown label="보낸 뒤 상태" value={draft.sentStatus ?? ''} options={[{ value: '', label: '상태 그대로' }, ...draft.statuses.map(item => ({ value: item.id, label: item.name }))]} onChange={sentStatus => set({ sentStatus: sentStatus || undefined })} /></label>
      </div>
      <h3>필드</h3>
      <ul className="sched-db-statuses">{draft.fields.map((field, index) => <li key={index}>
        <input type="text" aria-label="필드 이름" maxLength={40} value={field.name} onChange={event => putField(index, { name: event.target.value })} />
        <Dropdown label="종류" value={field.type} options={(Object.keys(FIELD_LABEL) as FieldType[]).map(type => ({ value: type, label: FIELD_LABEL[type] }))} onChange={type => putField(index, { type: type as FieldType, ...((type === 'select' || type === 'multi') && !field.options?.length && { options: ['값 1'] }) })} />
        {(field.type === 'select' || field.type === 'multi') && <input type="text" aria-label="고를 값" placeholder="쉼표로 나눔" defaultValue={(field.options ?? []).join(', ')} onBlur={event => putField(index, { options: event.target.value.split(',').map(item => item.trim()).filter(Boolean) })} />}
        <IconButton icon="x" label="빼기" onClick={() => set({ fields: draft.fields.filter((_, at) => at !== index) })} />
      </li>)}</ul>
      <button type="button" className="set-btn" onClick={() => set({ fields: [...draft.fields, { id: slug(`f${draft.fields.length + 1}`, draft.fields.map(item => item.id)), name: '새 필드', type: 'text' }] })}><Icon name="plus" size={13} />필드</button>
      <h3>이슈에서 쓸 워크플로</h3>
      <p className="setting-note">고른 워크플로가 이슈 상세에 버튼으로 보이고, 누르면 그 이슈를 입력으로 실행합니다.</p>
      <ul className="sched-db-statuses">{draft.workflows.map((item, index) => <li key={index}>
        <Dropdown label="워크플로" value={item.id} options={state.workflows.map(workflow => ({ value: workflow.id, label: workflow.name }))} onChange={id => set({ workflows: draft.workflows.map((entry, at) => at === index ? { ...entry, id } : entry) })} />
        <input type="text" aria-label="버튼 이름" maxLength={30} placeholder="버튼 이름" value={item.label} onChange={event => set({ workflows: draft.workflows.map((entry, at) => at === index ? { ...entry, label: event.target.value } : entry) })} />
        <IconButton icon="x" label="빼기" onClick={() => set({ workflows: draft.workflows.filter((_, at) => at !== index) })} />
      </li>)}</ul>
      {state.workflows.length > 0 && <button type="button" className="set-btn" disabled={draft.workflows.length >= 10} onClick={() => set({ workflows: [...draft.workflows, { id: state.workflows[0].id, label: '' }] })}><Icon name="plus" size={13} />워크플로</button>}
      <h3>작업 폴더</h3>
      <p className="setting-note">이슈마다 만든 폴더를 찾아 이슈의 파일로 이어 줍니다. 한 줄에 하나씩, 마지막 부분에 *와 {'${key}'}(이슈 키)를 쓸 수 있습니다.</p>
      <textarea className="sched-db-folders" aria-label="작업 폴더 규칙" rows={2} placeholder={'~/Documents/작업/*-${key}'} value={(draft.folders ?? []).join('\n')} onChange={event => set({ folders: event.target.value.split('\n') })} onBlur={() => set({ folders: (draft.folders ?? []).map(item => item.trim()).filter(Boolean).slice(0, 5) })} />
      {error && <p className="sched-field-error" role="alert">{error}</p>}
    </div>
    <div className="sched-confirm-actions">
      <button type="button" className="set-btn danger" onClick={() => void askConfirm('이슈 DB 지우기', `${db.name}을 지울까요? 이슈와 초안은 휴지통 폴더로 옮겨 둡니다.`, '지우기').then(async yes => { if (yes) await schedCall('sched/db/delete', { id: db.id }).then(() => { onClose(); onDeleted(); }); }).catch(cause => setError(errorText(cause)))}>DB 지우기</button>
      <span className="spacer" /><button type="button" onClick={onClose}>취소</button><button type="button" className="primary" disabled={busy || !draft.name.trim()} onClick={save}>저장</button>
    </div>
  </Modal>;
}
