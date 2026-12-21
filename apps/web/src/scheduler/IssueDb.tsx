// An issue DB (docs/SCHEDULER.md "이슈 DB", server issues.js and drafts.js): its named views (a list or a board, each with its filter, search, sort and
// group), a full-page issue detail, the drafts of an issue (saved as they are typed, the AI's originals kept), and the DB's settings.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { errorText } from '../errors';
import { ExternalLink } from '../ExternalLink';
import { EffortSignalIcon, Icon, IconButton } from '../Icon';
import { Markdown } from '../Markdown';
import { copyText, toast } from '../toast';
import { Dropdown, Modal } from '../views';
import { DbIconPicker } from './SchedulerIcon';
import { askConfirm, schedReport } from './RunControl';
import { IssuePreview } from './Artifacts';
import { Due, IssueMeta, Mark } from './IssueMeta';
import { AiWorking, Spin } from './IssueLive';
import { StatusIcon } from './StatusIcon';
import { useBoardDrag } from './useBoardDrag';
import { BlankCard, ExtraBox, HistoryList, IssueFiles, IssueTalk, NowCard, SourceChips, issueDescription } from './IssueParts';
import {
  CHANNEL_LABEL, COLORS, FIELD_LABEL, PRIORITY, priorityName, schedAsk, schedCall, schedEditable, schedRunnable, SOURCE_LABEL, STATUS_LABEL, runEdge, useCoalesced, useSchedChanges, when,
  type DbColor, type DbField, type DbStatus, type DbView, type DraftChannel, type DraftMeta, type FieldType, type Issue, type IssueBrief, type IssueChat, type IssueDb, type IssueFilter, type NodeRun, type Priority, type RunStatus, type SchedState, type SourceType, type WorkingRun
} from './store';

const loading = <p className="sched-empty" role="status">불러오는 중…</p>;
const statusOf = (db: IssueDb, id: string) => db.statuses.find(item => item.id === id);
function PriorityMark({ value }: { value: Priority }) {
  const name = `중요도 ${priorityName(value)}`;
  return <span className="issue-priority" data-priority={value} title={name} aria-label={name} role="img">
    {value === 'urgent' ? '!' : value === 'none' ? <Icon name="more" size={15} /> : <EffortSignalIcon bars={value === 'high' ? 4 : value === 'normal' ? 2 : 1} />}
    {value !== 'none' && <i className="issue-priority-text">{priorityName(value)}</i>}
  </span>;
}
function StatusMark({ status, children }: { status?: DbStatus; children?: ReactNode }) {
  return <span className="issue-status issue-indicator" data-color={status?.color} data-done={status?.done || undefined} data-mine={status?.mine || undefined} title={status?.name}>
    {status && <StatusIcon status={status} />}{children}
  </span>;
}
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
  const [total, setTotal] = useState<number>();
  const request = useRef(0);
  const load = useCallback(() => {
    if (!db || !view) return;
    const id = ++request.current;
    void api<{ issues: IssueBrief[]; total: number }>('sched/issue/find', { db: db.id, filter: view.filter, search, sort: view.sort, limit: 1000 }).then(value => {
      if (id !== request.current) return;
      setIssues(value.issues);
      setTotal(value.total);
    }, cause => { if (id === request.current) schedReport(cause); });
  }, [db, view, search]);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => { load(); }, [load]);
  const later = useCoalesced(load, 250);
  useSchedChanges(useCallback(change => { if (change.resync || change.db === db?.id || (runEdge(change) && change.run?.issue?.db === db?.id)) later(); }, [db?.id, later]));
  return { issues, total, reload: () => latest.current(), setIssues };
}
export type Group = { key: string; label: ReactNode; issues: IssueBrief[]; status?: DbStatus; priority?: Priority };
export function groupsOf(db: IssueDb, issues: IssueBrief[], by: string): Group[] {
  if (by === 'status' || !by) {
    if (!by) return [{ key: '', label: '', issues }];
    return db.statuses.map(status => ({ key: status.id, label: status.name, status, issues: issues.filter(item => item.status === status.id) }));
  }
  if (by === 'priority') return [...PRIORITY].reverse().map(item => ({ key: item.id, label: item.name, priority: item.id, issues: issues.filter(issue => issue.priority === item.id) })).filter(group => group.issues.length);
  const field = db.fields.find(item => item.id === by);
  const buckets = new Map<string, IssueBrief[]>();
  for (const issue of issues) {
    const value = issue.fields[by];
    const keys = Array.isArray(value) ? value.map(String) : [String(value ?? '')];
    for (const key of new Set(keys.length ? keys : [''])) {
      const bucket = buckets.get(key) ?? [];
      bucket.push(issue);
      buckets.set(key, bucket);
    }
  }
  return [...buckets.keys()].sort().map(key => ({ key, label: key || `${field?.name ?? by} 없음`, issues: buckets.get(key)! }));
}
type IssueActions = { db: IssueDb; onMove(id: string, status: string): void; onAdd(status: string): void };
type IssueCollection = IssueActions & { groups: Group[]; openId?: string; onOpen(id: string): void };

function IssueRow({ db, issue, open, onOpen, onMove, board, tag }: Omit<IssueActions, 'onAdd'> & { issue: IssueBrief; open: boolean; onOpen(): void; board?: boolean; tag?: string }) {
  const status = statusOf(db, issue.status), record = db.kind === 'collection';
  return <div className="issue-entry" data-priority={issue.priority} data-current={open || undefined} data-issue-id={issue.id} data-status={issue.status} data-drag={board && schedEditable && !record || undefined}>
    {!record && <PriorityMark value={issue.priority} />}
    <span className="issue-key" title={issue.key}>{issue.key}</span>
    {tag && <small className="issue-db-tag" title={`${tag} 이슈 DB`}>{tag}</small>}
    {!record && <StatusMark status={status}>
      {schedEditable ? <select aria-label={`${issue.title} 상태`} value={issue.status} onChange={event => onMove(issue.id, event.target.value)}>
        {db.statuses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select> : <span aria-label={status?.name} role="img" />}
    </StatusMark>}
    <button type="button" className="issue-row" aria-current={open || undefined} onClick={onOpen}>
      <span className="issue-row-main">
        <b className={issue.title ? undefined : 'issue-untitled'}>{issue.title || '제목 없음'}</b>
        {(issue.next || issue.ask) && <small title={issue.ask?.text ?? issue.next}>{issue.ask ? <><Icon name="info" size={12} />{issue.ask.text}</> : issue.next}</small>}
      </span>
      <IssueMeta issue={issue} done={status?.done} />
    </button>
  </div>;
}
// `dbFor`/`tag`: the home's list holds the issues of several DBs, each row reads its own DB (its statuses) and says which one it is. `onAdd` is left out where no DB is meant.
export function ListView({ db, groups, openId, onOpen, onMove, onAdd, dbFor, tag }: Omit<IssueCollection, 'onAdd'> & { onAdd?(status: string): void; dbFor?(issue: IssueBrief): IssueDb; tag?(issue: IssueBrief): string | undefined }) {
  // Done and "아직 모름" start folded; a click on a head flips that group from its start state (`flipped`).
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const visible = groups.filter(group => group.issues.length);
  if (!visible.length) return <p className="sched-empty">이 보기에 맞는 이슈가 없습니다.</p>;
  return <div className="issue-list">{visible.map(group => {
    const closed = group.label !== '' && Boolean(group.status && (group.status.done || group.key === 'unknown')) !== flipped.has(group.key);
    return <section key={group.key} className="issue-group" data-mine={group.status?.mine || undefined}>
      {group.label !== '' && <header className="issue-group-bar"><button type="button" className="issue-group-head" aria-expanded={!closed} onClick={() => setFlipped(now => { const next = new Set(now); if (next.has(group.key)) next.delete(group.key); else next.add(group.key); return next; })}>
        <Icon name={closed ? 'chevronRight' : 'chevronDown'} size={12} />{group.status && <StatusMark status={group.status} />}<b>{group.label}</b><small>{group.issues.length}</small>
      </button>{schedEditable && group.status && onAdd && <IconButton icon="plus" label={`${group.status.name}에 이슈 추가`} onClick={() => onAdd(group.key)} />}</header>}
      {!closed && group.issues.map(issue => <IssueRow onMove={onMove} key={issue.id} db={dbFor?.(issue) ?? db} issue={issue} open={issue.id === openId} onOpen={() => onOpen(issue.id)} tag={tag?.(issue)} />)}
    </section>;
  })}</div>;
}
function BoardView({ db, groups, openId, onOpen, onMove, onAdd }: IssueCollection) {
  const { drag, bind } = useBoardDrag(onMove, schedEditable);
  if (!groups.length) return <p className="sched-empty">이 보기에 맞는 이슈가 없습니다.</p>;
  return <div className="issue-board" {...bind}>{groups.map(group => <section key={group.key} className="issue-col" data-status={group.status?.id} data-over={(drag?.over && drag.over === group.status?.id) || undefined} data-mine={group.status?.mine || undefined}>
    <header className="issue-col-head">{group.status && <StatusMark status={group.status} />}{group.priority && <PriorityMark value={group.priority} />}<b>{group.label}</b><small>{group.issues.length}</small>{schedEditable && group.status && <IconButton icon="plus" label={`${group.status.name}에 이슈 추가`} onClick={() => onAdd(group.key)} />}</header>
    <div className="issue-col-body">{drag?.over && drag.over === group.status?.id && <div className="issue-slot" style={{ height: drag.height }} aria-hidden="true" />}{!group.issues.length && !(drag?.over && drag.over === group.status?.id) && <small className="issue-col-empty">이슈 없음</small>}{group.issues.map(issue => <IssueRow board={Boolean(group.status)} onMove={onMove} key={issue.id} db={db} issue={issue} open={issue.id === openId} onOpen={() => onOpen(issue.id)} />)}</div>
  </section>)}</div>;
}
const SORT_FIELDS = [{ value: 'updatedAt', label: '고친 때' }, { value: 'createdAt', label: '만든 때' }, { value: 'due', label: '기한' }, { value: 'priority', label: '중요도' }, { value: 'title', label: '제목' }, { value: 'status', label: '상태' }, { value: 'key', label: '바깥 키' }];
export function ViewBar({ db, view, search, setSearch, count, onChange, onPick, layouts }: { db: IssueDb; view: DbView; search: string; setSearch(value: string): void; count?: number; onChange(view: DbView): void; onPick(id: string): void; layouts?: ('list' | 'board')[] }) {
  const set = (change: Partial<DbView>) => onChange({ ...view, ...change }), filter = view.filter;
  const setFilter = (change: Partial<IssueFilter>) => set({ filter: Object.fromEntries(Object.entries({ ...filter, ...change }).filter(([, value]) => value !== undefined && !(Array.isArray(value) && !value.length))) as IssueFilter });
  const groups = [{ value: '', label: '묶지 않음' }, { value: 'status', label: '상태' }, { value: 'priority', label: '중요도' }, ...db.fields.filter(item => item.type === 'select' || item.type === 'multi').map(item => ({ value: item.id, label: item.name }))];
  const [panel, setPanel] = useState<'filter' | 'display' | null>(null);
  const labels = {
    status: filter.status?.map(id => statusOf(db, id)?.name ?? id).join(', '),
    priority: filter.priority?.map(priorityName).join(', '),
    source: filter.source?.map(id => SOURCE_LABEL[id as SourceType] ?? id).join(', '),
    due: filter.due && ({ overdue: '기한 지남', today: '오늘', week: '이번 주', none: '기한 없음' })[filter.due],
    mine: '내 차례', open: '미완료', failed: '실행 실패', asked: '답 기다림', moved: '직접 이동',
    fields: Object.entries(filter.fields ?? {}).map(([id, value]) => `${db.fields.find(field => field.id === id)?.name ?? id} · ${value}`).join(', ')
  };
  const active = Object.keys(filter) as (keyof IssueFilter)[];
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panel) return;
    const close = (event: Event) => { if (!bar.current?.contains(event.target as Node)) setPanel(null); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('focusin', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('focusin', close); };
  }, [panel]);
  return <div ref={bar} className="issue-toolbar" onKeyDown={event => {
    if (panel && event.key === 'Escape' && !event.defaultPrevented) {
      event.stopPropagation();
      bar.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]')?.focus();
      setPanel(null);
    }
  }}>
    <div className="issue-tool-row">
      <button type="button" className="sched-tool" aria-expanded={panel === 'filter'} onClick={() => setPanel(panel === 'filter' ? null : 'filter')}>
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M1 4h14M4 8h8m-6 4h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>필터
      </button>
      {active.length > 0 && <div className="issue-filter-strip" role="group" aria-label="적용된 필터">
        {active.map(key => <button key={key} type="button" className="sched-tool issue-filter" onClick={() => setFilter({ [key]: undefined })}>
          {labels[key]}{filter[key] === false && ' 제외'}<Icon name="x" size={12} />
        </button>)}
        <button type="button" className="sched-home-reset" onClick={() => set({ filter: {} })}>필터 해제</button>
      </div>}
      {count !== undefined && <small className="issue-tool-count" role="status">{count > 1000 ? `1,000 / ${count.toLocaleString()}` : count}개</small>}
      <span className="issue-search"><Icon name="search" size={15} /><input type="search" aria-label="이슈 찾기" placeholder="이슈 검색" value={search} onFocus={() => setPanel(null)} onChange={event => setSearch(event.target.value)} /></span>
      <button type="button" className="sched-tool" aria-expanded={panel === 'display'} onClick={() => setPanel(panel === 'display' ? null : 'display')}><Icon name="tune" size={15} />표시</button>
    </div>
    {panel === 'display' && <div className="issue-tool-group issue-options issue-display" role="group" aria-label="표시 옵션">
        {(!layouts || layouts.length > 1) && <div className="issue-layout" role="group" aria-label="보기 방식">
          {(['list', 'board'] as const).map(kind => <button key={kind} type="button" className="sched-tool" aria-pressed={view.kind === kind}
            onClick={() => {
              setPanel(null);
              if (kind === view.kind) return;
              const other = db.views.find(item => item.kind === kind);
              if (other) onPick(other.id);
              else set({ kind, ...(kind === 'board' && !view.group && { group: 'status' }) });
            }}>
            <Icon name={kind === 'list' ? 'menu' : 'splitH'} size={15} />{kind === 'list' ? '목록' : '보드'}
          </button>)}
        </div>}
        <span className="issue-tool-cap">정렬</span>
        <Dropdown label="정렬" value={view.sort.field} options={SORT_FIELDS} onChange={field => set({ sort: { ...view.sort, field } })} />
        <IconButton icon={view.sort.dir === 'asc' ? 'arrowUp' : 'arrowDown'} label={view.sort.dir === 'asc' ? '오름차순' : '내림차순'} onClick={() => set({ sort: { ...view.sort, dir: view.sort.dir === 'asc' ? 'desc' : 'asc' } })} />
        <span className="issue-tool-cap">묶기</span><Dropdown label="묶기" value={view.kind === 'board' ? view.group || 'status' : view.group} options={view.kind === 'board' ? groups.slice(1) : groups} onChange={group => set({ group })} />
    </div>}
    {panel === 'filter' && <div className="issue-tool-group issue-options" role="group" aria-label="거르기">
      <Dropdown label="상태" value={filter.mine ? 'mine' : filter.open ? 'open' : filter.status?.length === 1 ? filter.status[0] : ''} options={[{ value: '', label: '모든 상태' }, { value: 'mine', label: '내 차례' }, { value: 'open', label: '끝나지 않은 것' }, ...db.statuses.map(item => ({ value: item.id, label: item.name }))]} onChange={value => setFilter({ mine: value === 'mine' || undefined, open: value === 'open' || undefined, status: value && value !== 'mine' && value !== 'open' ? [value] : undefined })} />
      <Dropdown label="기한" value={filter.due ?? ''} options={[{ value: '', label: '모든 기한' }, { value: 'overdue', label: '지남' }, { value: 'today', label: '오늘' }, { value: 'week', label: '이번 주' }, { value: 'none', label: '기한 없음' }]} onChange={due => setFilter({ due: (due || undefined) as IssueFilter['due'] })} />
      <Dropdown label="중요도" value={filter.priority?.[0] ?? ''} options={[{ value: '', label: '모든 중요도' }, ...PRIORITY.filter(item => item.id !== 'none').map(item => ({ value: item.id, label: item.name }))]} onChange={value => setFilter({ priority: value ? [value] : undefined })} />
      <Dropdown label="출처" value={filter.source?.[0] ?? ''} options={[{ value: '', label: '모든 출처' }, ...(Object.keys(SOURCE_LABEL) as SourceType[]).map(type => ({ value: type, label: SOURCE_LABEL[type] }))]} onChange={value => setFilter({ source: value ? [value] : undefined })} />
      {(['asked', 'failed', 'moved'] as const).map(key => <button key={key} type="button" className="sched-tool" aria-pressed={filter[key] === true} onClick={() => setFilter({ [key]: filter[key] ? undefined : true })}>{labels[key]}</button>)}
    </div>}
  </div>;
}
function CreateIssue({ db, initial, onClose, onMade }: { db: IssueDb; initial: string; onClose(): void; onMade(id: string): void }) {
  const [title, setTitle] = useState(''), [status, setStatus] = useState(statusOf(db, initial)?.id ?? db.statuses[0].id);
  const [priority, setPriority] = useState('none'), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const save = () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    void schedCall<{ issue: IssueBrief }>('sched/issue/save', { db: db.id, issue: { title: title.trim(), status, priority } })
      .then(answer => onMade(answer.issue.id), cause => { setBusy(false); setError(errorText(cause)); });
  };
  return <Modal className="sched-confirm" labelledBy="create-issue" onClose={() => { if (!busy) onClose(); }}>
    <h2 id="create-issue">{db.name} · 새 이슈</h2>
    <label className="wf-field"><span>제목</span><input autoFocus type="text" placeholder="무엇을 해야 하나요?" maxLength={500} value={title} onChange={event => setTitle(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) save(); }} /></label>
    <div className="issue-tool-group">
      <Dropdown label="상태" value={status} options={db.statuses.map(item => ({ value: item.id, label: item.name }))} onChange={setStatus} />
      <Dropdown label="중요도" value={priority} options={PRIORITY.map(item => ({ value: item.id, label: item.name }))} onChange={setPriority} />
    </div>
    {error && <p className="sched-field-error" role="alert">{error}</p>}
    <div className="sched-confirm-actions"><button type="button" disabled={busy} onClick={onClose}>취소</button><button type="button" className="primary" disabled={busy || !title.trim()} onClick={save}>만들기</button></div>
  </Modal>;
}

export function DbPage({ dbId, issueId, state, onSelect }: { dbId: string; issueId?: string; state: SchedState; onSelect(id: string): void }) {
  const { db, error, reload } = useDb(dbId);
  // Keep the collection mounted so its filters, collapsed groups and scroll offsets survive the visit.
  const box = useRef<HTMLDivElement>(null);
  const previousId = useRef(issueId);
  useEffect(() => {
    if (issueId) box.current?.querySelector<HTMLElement>('.issue-detail')?.focus({ preventScroll: true });
    else if (previousId.current) {
      const row = box.current?.querySelector<HTMLButtonElement>(`.issue-entry[data-issue-id="${CSS.escape(previousId.current)}"] .issue-row`);
      (row ?? box.current?.querySelector<HTMLElement>('.issue-views [aria-selected=true]'))?.focus();
    }
    previousId.current = issueId;
  }, [issueId, Boolean(db)]);
  const [viewId, setViewId] = useState(() => { try { return localStorage.getItem(`ade-sched-view:${dbId}`) ?? ''; } catch { return ''; } });
  const [search, setSearch] = useState(''), [settingsOpen, setSettingsOpen] = useState(false), [draftView, setDraftView] = useState<DbView | null>(null), [renaming, setRenaming] = useState('');
  useSchedChanges(useCallback(change => { if (change.resync || (change.db === dbId && !change.issueId)) void reload(); }, [dbId, reload]));
  const saved = db?.views.find(item => item.id === viewId) ?? db?.views[0] ?? null, view = draftView?.id === saved?.id ? draftView : saved;
  const { issues, total, reload: reloadIssues, setIssues } = useIssues(db, view, search);
  const pickView = (id: string) => { setViewId(id); setDraftView(null); try { localStorage.setItem(`ade-sched-view:${dbId}`, id); } catch { /* private mode */ } };
  // A change of the view is shown at once and kept in the DB a moment later (every device sees the same views).
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const changeView = (next: DbView) => { setDraftView(next); clearTimeout(timer.current); if (schedEditable) timer.current = setTimeout(() => void schedAsk('sched/db/view/upsert', { db: dbId, view: next }).then(() => reload(), schedReport), 600); };
  const open = (id: string) => onSelect(`db:${dbId}:${id}`);
  const move = (id: string, status: string) => {
    if (!schedEditable || !issues?.some(item => item.id === id && item.status !== status)) return;
    setIssues(now => now?.map(item => item.id === id ? { ...item, status } : item) ?? now);
    void schedCall('sched/issue/move', { db: dbId, id, status }).then(reloadIssues, cause => { schedReport(cause); reloadIssues(); });
  };
  const addView = () => void schedCall<{ view: DbView }>('sched/db/view/upsert', { db: dbId, view: { name: `보기 ${(db?.views.length ?? 0) + 1}`, kind: 'list', group: 'status' } }).then(answer => { pickView(answer.view.id); void reload(); }, schedReport);
  const [creating, setCreating] = useState<string | null>(null);
  const groups = useMemo(() => db && issues ? groupsOf(db, issues, view?.kind === 'board' ? view.group || 'status' : view?.group ?? '') : [], [db, issues, view?.kind, view?.group]);
  // Multi-select fields can put one issue in several groups. Visit it once.
  const order = useMemo(() => [...new Set(groups.flatMap(group => group.issues.map(item => item.id)))], [groups]);
  if (error) return <p className="setting-note orch-set-error">{error}</p>;
  if (!db || !view) return loading;
  const Collection = view.kind === 'board' ? BoardView : ListView;
  const position = issueId ? order.indexOf(issueId) : -1;
  const close = () => onSelect(`db:${dbId}`);
  return <div ref={box} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || !(event.target instanceof HTMLElement)) return;
    if (issueId && event.key === 'Escape' && !event.target.closest('input, textarea, select, [contenteditable], dialog, .issue-talk, [role=menu], .issue-new-draft')) {
      event.preventDefault();
      close();
      return;
    }
    if (!event.target.matches('.issue-row, .issue-search input')) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.issue-row')];
    const index = rows.findIndex(row => row === event.target);
    event.preventDefault();
    rows[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
  }} className="issue-db">
    <div className="issue-main" data-kind={view.kind} hidden={Boolean(issueId)}>
      <header className="sched-detail-head issue-db-head">
        <div className="sched-tabs issue-views" role="tablist" aria-label="보기" onKeyDown={event => {
          if (!(event.target instanceof HTMLButtonElement) || event.target.role !== 'tab') return;
          const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')];
          const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          event.preventDefault();
          const next = tabs[(tabs.indexOf(event.target) + step + tabs.length) % tabs.length];
          next.focus();
          next.click();
        }}>
          {db.views.map(item => renaming === item.id
            ? <input key={item.id} type="text" className="issue-view-name" aria-label="보기 이름" autoFocus maxLength={30} defaultValue={item.name} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') setRenaming(''); }}
              onBlur={event => { const name = event.target.value.trim(); setRenaming(''); if (name && name !== item.name) void schedCall('sched/db/view/upsert', { db: dbId, view: { ...item, name } }).then(reload, schedReport); }} />
            : <button key={item.id} type="button" role="tab" tabIndex={item.id === view.id ? 0 : -1} aria-selected={item.id === view.id} title={schedEditable ? '두 번 눌러 이름 바꾸기' : undefined} onClick={() => pickView(item.id)} onDoubleClick={() => schedEditable && setRenaming(item.id)}><Icon name={(view.id === item.id ? view : item).kind === 'list' ? 'menu' : 'splitH'} size={14} />{item.name}</button>)}
          {schedEditable && <IconButton icon="plus" label="보기 더하기" onClick={addView} />}
          {schedEditable && db.views.length > 1 && <IconButton icon="x" label="이 보기 지우기" onClick={() => void askConfirm('보기 지우기', `"${view.name}" 보기를 지울까요? 이슈는 그대로 둡니다.`, '지우기').then(async yes => { if (yes) await schedCall('sched/db/view/delete', { db: dbId, id: view.id }).then(() => { pickView(''); void reload(); }); }).catch(schedReport)} />}
        </div>
        {schedEditable && db.kind !== 'collection' && <button type="button" className="set-btn" onClick={() => setCreating(view.filter.status?.[0] ?? db.statuses[0].id)}><Icon name="plus" size={13} />새 이슈</button>}
        {schedEditable && <IconButton icon="settings" label="DB 설정" onClick={() => setSettingsOpen(true)} />}
      </header>
      <ViewBar db={db} view={view} search={search} setSearch={setSearch} count={total ?? issues?.length} onChange={changeView} onPick={pickView} />
      {!issues ? loading : <Collection key={view.id} db={db} groups={groups} openId={issueId} onOpen={open} onMove={move} onAdd={setCreating} />}
    </div>
    {issueId && <IssueDetail key={issueId} db={db} issueId={issueId} state={state} onClose={close} navigation={<>
      <button type="button" className="issue-back" onClick={close} aria-label={`${view.name} 보기로 돌아가기`} title="돌아가기 (Esc)"><Icon name="arrowLeft" size={16} /><span>{view.name}</span></button>
      <Icon name="chevronRight" size={13} />
      <span className="issue-nav">
        <IconButton icon="arrowUp" label="이전 이슈" disabled={position <= 0} onClick={() => open(order[position - 1])} />
        <IconButton icon="arrowDown" label="다음 이슈" disabled={position < 0 || position + 1 >= order.length} onClick={() => open(order[position + 1])} />
      </span>
    </>} />}
    {creating !== null && <CreateIssue db={db} initial={creating} onClose={() => setCreating(null)} onMade={id => { setCreating(null); reloadIssues(); open(id); }} />}
    {settingsOpen && <DbSettings db={db} state={state} onClose={() => setSettingsOpen(false)} onSaved={() => { void reload(); }} onDeleted={() => onSelect('')} />}
  </div>;
}

// ---- an issue ----
type IssueData = { issue: Issue; runs: WorkingRun[]; workflows: { id: string; label: string; name: string }[]; chat: IssueChat | null; candidates: { path: string; name: string; kind: string }[] };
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
export function IssueDetail({ db, issueId, state, navigation, onClose }: { db: IssueDb; issueId: string; state: SchedState; navigation: ReactNode; onClose(): void }) {
  const [data, setData] = useState<IssueData | null>(null), [error, setError] = useState('');
  const load = useCallback(() => api<IssueData>('sched/issue/get', { db: db.id, id: issueId }).then(value => { setData(value); setError(''); }, cause => setError(errorText(cause))), [db.id, issueId]);
  useEffect(() => { void load(); }, [load]);
  const later = useCoalesced(load, 250);
  // A run that starts or ends comes with its issue but not with `db` (executor.js changed): the running mark follows it too.
  useSchedChanges(useCallback(change => { if (change.resync || (change.db === db.id && (!change.issueId || change.issueId === issueId)) || (change.run?.issue?.db === db.id && change.run.issue.id === issueId)) later(); }, [db.id, issueId, later]));
  const [tab, setTab] = useState(''), [answer, setAnswer] = useState(''), [talking, setTalking] = useState(false), [tell, setTell] = useState(''), [retryNote, setRetryNote] = useState('');
  const drafts = useRef<HTMLElement>(null);
  const [path, select] = useState('');
  const preview = { path, select };
  // What the person pressed and the server has not answered yet (a workflow to start, the AI switch, an answer): its button waits, so it goes once.
  const [pending, setPending] = useState<string[]>([]), [busy, setBusy] = useState(0), [liveNodes, setLiveNodes] = useState<Record<string, Record<string, NodeRun>>>({});
  // Every plain save (status, priority, due, a note) shows "저장 중" until the server answers.
  const track = <T,>(work: Promise<T>) => { setBusy(now => now + 1); return work.finally(() => setBusy(now => now - 1)); };
  useSchedChanges(useCallback(change => { const run = change.run; if (run?.nodes && run.issue?.db === db.id && run.issue.id === issueId) setLiveNodes(now => ({ ...now, [run.id]: run.nodes! })); }, [db.id, issueId]));
  const once = (key: string, work: () => Promise<unknown>) => {
    if (pending.includes(key)) return;
    setPending(now => [...now, key]);
    void work().then(load, schedReport).finally(() => setPending(now => now.filter(item => item !== key)));
  };
  if (error || !data) return <section className="issue-detail" tabIndex={-1} aria-label="이슈">
    <header className="issue-detail-head">{navigation}<span>이슈</span></header>
    {error ? <p className="setting-note orch-set-error" role="alert">{error} <button type="button" className="sched-link" onClick={load}>다시 시도</button></p> : loading}
  </section>;
  const { issue, chat } = data, editable = schedEditable;
  const shownNow = (set: Partial<Issue>) => setData(now => now && { ...now, issue: { ...now.issue, ...set } });
  const save = (set: Partial<Issue>) => { shownNow(set); void track(schedCall('sched/issue/save', { db: db.id, issue: { id: issue.id, ...set } })).then(load, cause => { schedReport(cause); void load(); }); };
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
  const status = statusOf(db, issue.status), done = db.statuses.find(item => item.done);
  // A record of a collection has only a title, its fields, a body and a history: the parts of an issue's work are left out.
  const record = db.kind === 'collection';
  const confirmation = issue.userConfirmations?.find(item => item.protected && item.status === issue.status);
  const changeStatus = (to: string) => once('move', async () => {
    if (db.statuses.find(item => item.id === to)?.done && (open.length || issue.ask || running)) {
      if (!await askConfirm('이슈를 완료할까요?', [open.length && '미처리 초안 ' + open.length + '개', issue.ask && '답변 대기 중', running && '워크플로 실행 중'].filter(Boolean).join(' · ') + '\n초안은 전송하지 않고 이슈 상태만 변경합니다.', '완료 처리')) return;
    }
    await schedCall('sched/issue/move', { db: db.id, id: issue.id, status: to, manualOnly: true });
  });
  const checkTask = (index: number) => {
    const result = issue.result;
    if (!result || !editable) return;
    const checked = new Set(result.checked);
    if (checked.has(index)) checked.delete(index); else checked.add(index);
    shownNow({ result: { ...result, checked: [...checked] } });
    void track(schedCall('sched/issue/check', { db: db.id, id: issue.id, at: result.at, index, checked: checked.has(index) }))
      .catch(cause => { schedReport(cause); void load(); });
  };
  const inspecting = issue.artifacts?.some(file => file.path === path);
  return <section className="issue-detail" tabIndex={-1} aria-label="이슈" onKeyDown={event => {
    if (inspecting && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && !(event.target as HTMLElement).closest('textarea, input, select, .issue-talk')) {
      event.preventDefault(); select('');
    }
  }}>
    <header className="issue-detail-head">
      {navigation}
      {issue.key ? <button type="button" className="issue-copy-key" title="이슈 키 복사" onClick={() => copyText(issue.key!)}>{issue.key}</button> : <span>이슈</span>}
      {running && <span className="sched-status" data-tone="work"><Spin />{data.runs.length ? `${data.runs.map(item => item.name).join(', ')} 실행 중` : '시작하는 중'}</span>}
      {busy > 0 && <span className="sched-status" data-tone="work"><Spin />저장 중</span>}
      <span className="spacer" />
      {editable && <IconButton icon="trash" label="이슈 지우기" onClick={() => void askConfirm('이슈 지우기', `"${issue.title}"을 지울까요? 초안도 함께 지웁니다.`, '지우기').then(async yes => { if (yes) await schedCall('sched/issue/remove', { db: db.id, id: issue.id }).then(onClose); }).catch(schedReport)} />}
    </header>
    <div className="issue-workspace">
      <div className="issue-document">
        <div className="issue-detail-body">
          <EditableTitle value={issue.title} editable={editable} onSave={title => save({ title })} />
          {!record && <div className="issue-props">
            <span className="issue-prop">
              <StatusMark status={status} /><span>{status?.name ?? issue.status}</span>
              {editable && <select aria-label="상태" value={issue.status} onChange={event => {
                const status = event.target.value;
                shownNow({ status });
                void track(schedCall('sched/issue/move', { db: db.id, id: issue.id, status })).then(load, cause => { schedReport(cause); void load(); });
              }}>{db.statuses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
            </span>
            {confirmation && <span className="issue-prop" title={confirmation.reason}><Icon name="shield" size={14} /><span>{confirmation.source === 'user-confirmed-in-chat' ? '사용자 대화 확인' : '카드에서 사용자 승인'}</span></span>}
            <span className="issue-prop">
              <PriorityMark value={issue.priority} />{issue.priority === 'none' ? '중요도 없음' : priorityName(issue.priority)}
              {editable && <select aria-label="중요도" value={issue.priority} onChange={event => save({ priority: event.target.value as Priority })}>
                {PRIORITY.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>}
            </span>
            <span className="issue-prop issue-due-pick">
              {issue.due ? <Due due={issue.due} done={Boolean(status?.done)} detail /> : <><Icon name="calendar" size={15} />마감일 없음</>}
              {editable && <input type="date" aria-label="마감일" value={(issue.due ?? '').slice(0, 10)} onChange={event => save({ due: event.target.value })} />}
            </span>
          </div>}
          {db.fields.length > 0 && <div className="issue-fields">{db.fields.map(field => <FieldValue key={field.id} field={field} value={issue.fields[field.id]} editable={editable} onSave={value => save({ fields: { ...issue.fields, [field.id]: value } })} />)}</div>}
          <section className="issue-request">
            <header className="issue-section-head"><Icon name="file" size={15} /><b>{record ? '본문' : '요청한 일'}</b></header>
            <IssueBody value={issue.body} fallback={issue.title} editable={editable} onSave={body => save({ body })} />
          </section>
          {!record && <SourceChips db={db} issue={issue} onSave={sources => save({ sources })} />}
          {!record && <section className="issue-next">
            <header className="issue-section-head"><Icon name="arrowRight" size={15} /><b>추천 다음 동작</b>{issue.result && <small>AI · {when(issue.result.at)}</small>}</header>
            {issue.failed && <div className="sched-result" data-tone="fail"><span className="sched-result-head"><Icon name="error" size={14} /><b>{issue.failed.name ?? '워크플로'} 실행 실패</b></span>{issue.failed.error && <small className="sched-result-note">{issue.failed.error}</small>}
              <div className="sched-answer-bar">
                <button type="button" className="sched-link" onClick={() => dispatchEvent(new CustomEvent('ade:sched-show', { detail: `wf:${issue.failed!.workflowId}:${issue.failed!.runId}` }))}>실행 보기</button>
                {schedRunnable && <button type="button" className="set-btn" disabled={busyWorkflows.includes(issue.failed.workflowId)} onClick={() => { runWorkflow(issue.failed!.workflowId, issue.failed!.name ?? '워크플로', retryNote.trim()); setRetryNote(''); }}><Icon name="refresh" size={12} />다시 실행</button>}
                {editable && <button type="button" className="set-btn" disabled={pending.includes('clear-failed')} onClick={() => once('clear-failed', () => schedCall('sched/issue/clear-failed', { db: db.id, id: issue.id }))}>지우기</button>}
              </div>
              {schedRunnable && <ExtraBox value={retryNote} onChange={setRetryNote} />}</div>}
            {issue.ask && <div className="sched-result issue-ask" data-tone="warn"><span className="sched-result-head"><Icon name="info" size={14} /><b>{issue.ask.text}</b></span>
              {editable && <div className="sched-answer-bar">
                {issue.ask.options.map(option => <button key={option.id} type="button" className="set-btn" disabled={pending.includes('answer')} onClick={() => once('answer', () => schedCall('sched/issue/answer', { db: db.id, id: issue.id, askId: issue.ask!.id, option: option.id }))}>{option.label}</button>)}
                {issue.ask.input && <span className="sched-answer-text"><input type="text" aria-label="답" placeholder="직접 입력" value={answer} onChange={event => setAnswer(event.target.value)} /><button type="button" className="set-btn primary" disabled={!answer.trim() || pending.includes('answer')} onClick={() => once('answer', () => schedCall('sched/issue/answer', { db: db.id, id: issue.id, askId: issue.ask!.id, text: answer.trim() }).then(() => setAnswer('')))}>보내기</button></span>}
              </div>}</div>}
            {running && <AiWorking runs={data.runs} starting={pending.filter(key => key.startsWith('run:')).map(key => key.slice(4)).filter(id => !data.runs.some(run => run.workflowId === id)).map(id => state.workflows.find(item => item.id === id)?.name ?? '워크플로')} state={state} nodes={liveNodes} onChanged={load} />}
            <NowCard checked={issue.result?.checked ?? []} onCheck={checkTask} db={db} issue={issue} chat={chat} workflows={data.workflows} busyWorkflows={busyWorkflows} onAsk={ask} onDraft={showDraft} onRun={runWorkflow} onChanged={load} />
            <BlankCard db={db} issue={issue} onAsk={ask} onChanged={load} />
            {editable && <NewDraftButton db={db} issue={issue} onMade={id => { setTab(id); void load().then(() => requestAnimationFrame(() => showDraft(id))); }} />}
          </section>}
          <IssueFiles db={db} issue={issue} candidates={data.candidates ?? []} preview={preview} onChanged={load} />
          {draftTab && <section ref={drafts} className="issue-drafts-box" aria-label="초안 검토">
            <header className="issue-section-head"><Mark name={draftTab.channel.startsWith('jira') ? 'jira' : draftTab.channel === 'mail' ? 'mail' : draftTab.channel === 'teams' ? 'teams' : 'draft'} /><b>{CHANNEL_LABEL[draftTab.channel]} 초안</b>
              {draftList.length === 1 && draftTab.title !== CHANNEL_LABEL[draftTab.channel] && <small>{draftTab.title}</small>}
              {waits > 0 && <small className="issue-wait-count">채울 곳 {waits}</small>}
            </header>
            {draftList.length > 1 && <div className="sched-tabs" role="tablist" aria-label="초안">
              {draftList.map(draft => { const left = (draft.blanks?.length ?? 0) + (draft.checks ?? 0); return <button key={draft.id} type="button" role="tab" aria-selected={draft.id === draftTab?.id} onClick={() => setTab(draft.id)}>{draft.sent ? <Icon name="check" size={11} /> : null}{draft.title || CHANNEL_LABEL[draft.channel]}{!draft.sent && left > 0 && <span className="issue-tab-wait" title={`채울 곳 ${left}개`}>{left}</span>}</button>; })}
            </div>}
            <DraftEditor key={draftTab.id} db={db} issue={issue} draft={draftTab} onChanged={load} />
          </section>}
          {editable && issue.drafts.some(item => item.channel.startsWith('jira')) && <details className="issue-optional"><summary>Jira 자동 등록 권한 · {issue.allowAi ? '허용됨' : '직접 확인'}</summary><label className="sched-setting issue-allow"><span>AI가 Jira에 직접 등록하고 댓글 달기<small>{issue.allowAi ? '켜져 있어요. AI가 초안을 확인 없이 Jira에 바로 올립니다.' : '꺼져 있어요. AI는 초안만 쓰고, 올리는 것은 위 초안의 버튼으로 직접 합니다.'}</small></span><input type="checkbox" role="switch" checked={issue.allowAi === true} disabled={pending.includes('allow-ai')} onChange={event => { const allow = event.target.checked; once('allow-ai', () => schedCall('sched/issue/allow-ai', { db: db.id, id: issue.id, allow })); }} /></label></details>}
          <HistoryList db={db} issue={issue} />
          {editable && <NoteBox onNote={text => track(schedCall('sched/issue/note', { db: db.id, id: issue.id, text })).then(load)} />}
          {editable && !record && <footer className="issue-decision">
            <span>{status?.done ? '완료한 이슈' : open.length ? '미처리 초안 ' + open.length + '개 · ' : ''}{!status?.done && '워크플로 없이 상태만 변경'}</span>
            <select value={issue.status} aria-label="처리 상태 변경" disabled={pending.includes('move')} onChange={e => changeStatus(e.target.value)}>
              {db.statuses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            {done && !status?.done && <button type="button" className="set-btn primary" disabled={pending.includes('move')} onClick={() => changeStatus(done.id)}><Mark name="done" />{done.name} 처리</button>}
            {status?.done && <button type="button" className="set-btn" onClick={onClose}>목록으로</button>}
          </footer>}
        </div>
        {chat ? <IssueTalk key={chat.at.runId} chat={chat} open={talking} onOpen={say => { setTalking(true); if (say) sayToChat(chat.chat.chatId, say.text, say.send); }} onClose={() => setTalking(false)} />
          : editable && !record && <TellAi db={db} issue={issue} workflows={data.workflows} running={running} text={tell} setText={setTell} onTold={load} />}
      </div>
      <IssuePreview source={{ db: db.id, issue: issue.id }} files={issue.artifacts ?? []} preview={preview} />
    </div>
  </section>;
}
function EditableTitle({ value, editable, onSave }: { value: string; editable: boolean; onSave(value: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  return <textarea className="issue-title" aria-label="제목" rows={1} readOnly={!editable} value={text} onChange={event => setText(event.target.value)} onBlur={() => { if (text.trim() && text.trim() !== value) onSave(text.trim()); else setText(value); }} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur(); } }} />;
}
function IssueBody({ value, fallback, editable, onSave }: { fallback: string; value: string; editable: boolean; onSave(value: string): void }) {
  const [editing, setEditing] = useState(false), [text, setText] = useState(value);
  useEffect(() => { if (!editing) setText(value); }, [value, editing]);
  if (editing) return <textarea className="issue-body-edit" aria-label="본문" rows={8} autoFocus value={text} onChange={event => setText(event.target.value)} onBlur={() => { setEditing(false); if (text !== value) onSave(text); }} />;
  return <div className="issue-body" onDoubleClick={() => editable && setEditing(true)}>{value ? <Markdown text={issueDescription(value).request || fallback} assistantReply /> : editable ? <button type="button" className="sched-link" onClick={() => setEditing(true)}>본문 쓰기</button> : null}
    {value && editable && <IconButton icon="edit" label="본문 고치기" className="issue-body-edit-btn" onClick={() => setEditing(true)} />}</div>;
}
function FieldValue({ field, value, editable, onSave }: { field: DbField; value: unknown; editable: boolean; onSave(value: unknown): void }) {
  const text = field.type === 'json' ? value === undefined || value === null ? '' : JSON.stringify(value) : Array.isArray(value) ? value.join(', ') : value === undefined || value === null ? '' : String(value);
  const [draft, setDraft] = useState(text);
  useEffect(() => { setDraft(text); }, [text]);
  const input = field.type === 'bool' ? <input type="checkbox" aria-label={field.name} disabled={!editable} checked={value === true} onChange={event => onSave(event.target.checked)} />
    : field.type === 'select' ? <Dropdown label={field.name} value={text} locked={editable ? undefined : '읽기 전용'} options={[{ value: '', label: '없음' }, ...(field.options ?? []).map(option => ({ value: option, label: option }))]} onChange={onSave} />
    : field.type === 'multi' ? <input type="text" aria-label={field.name} readOnly={!editable} value={draft} placeholder={(field.options ?? []).join(', ')} onChange={event => setDraft(event.target.value)} onBlur={() => { if (draft !== text) onSave(draft.split(',').map(item => item.trim()).filter(Boolean)); }} />
    : <input type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : field.type === 'link' ? 'url' : 'text'} aria-label={field.name} readOnly={!editable} value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => { if (draft !== text) onSave(field.type === 'number' && draft !== '' ? Number(draft) : draft); }} />;
  return <label className="issue-field"><span>{field.name}</span>{input}{field.type === 'link' && text && <ExternalLink href={text}><Icon name="externalLink" size={11} /></ExternalLink>}</label>;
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
  // The same composer as ADE's chat (the chat-composer classes): the words go to the AI of this issue, with the run buttons under them.
  return <form className="issue-tell-dock" data-linked={Boolean(chosen) || undefined} style={{ '--agent': 'var(--accent)' } as React.CSSProperties} onSubmit={event => { event.preventDefault(); send(Boolean(chosen) && !running); }}>
    {waiting > 0 && <small className="issue-tell-wait">AI가 다음 실행에서 읽을 지시 {waiting}개가 기다리고 있어요.</small>}
    <div className="chat-composer"><div className="chat-input-row"><div className="chat-input-field">
      <textarea aria-label="AI에게 지시" rows={1} value={text} placeholder={chosen ? '이 이슈에서 AI가 할 일을 입력하세요…' : '다음 실행 때 AI에게 전달할 지시…'} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send(Boolean(chosen) && !running); } }} />
      </div></div>
      <div className="issue-tell-bar">
        {workflows.length > 1 && <Dropdown label="실행할 워크플로" value={pick} options={workflows.map(item => ({ value: item.id, label: item.label || item.name }))} onChange={setPick} />}
        <span className="spacer" />
        <button type="button" className="set-btn" disabled={!text.trim() || busy} onClick={() => send(false)}>지시만 남기기</button>
        {chosen && <button type="submit" className="set-btn primary" disabled={!text.trim() || busy || running}><Icon name="play" size={12} />{running ? '실행 중' : '지시하고 실행'}</button>}
      </div>
    </div>
  </form>;
}
// A line of the person's own for the record (the AI does not act on it).
function NoteBox({ onNote }: { onNote(text: string): Promise<unknown> }) {
  const [text, setText] = useState(''), [busy, setBusy] = useState(false);
  return <div className="issue-note"><input type="text" aria-label="내 메모 남기기" placeholder="메모 남기기…" title="Enter로 저장합니다. AI에게 보내지 않습니다." value={text} readOnly={busy} onChange={event => setText(event.target.value)}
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
  const [open, setOpen] = useState(false), [saving, setSaving] = useState(false);
  const jira = issue.sources.find(source => source.type === 'jira');
  const mail = issue.sources.filter(source => source.type === 'mail');
  const ticket = [jira?.ref, jira?.url, jira?.label, jira ? issue.key : undefined].map(text => text?.match(/\b[A-Z][A-Z0-9_]+-\d+\b/)?.[0]).find(Boolean);
  const channels = (Object.keys(CHANNEL_LABEL) as DraftChannel[]);
  const suggested = channels.filter(channel => (channel.startsWith('jira') ? jira || ticket : issue.sources.some(source => source.type === channel)) && !issue.drafts.some(d => d.channel === channel && !d.sent));
  const make = (channel: DraftChannel) => {
    if (saving) return;
    setOpen(false); setSaving(true);
    const title = issue.title;
    const ref = mail.length === 1 ? mail[0].ref : undefined;
    const values = channel === 'mail' ? { subject: title, target: ref && !/\s|:/.test(ref) ? { replyTo: ref } : {}, body: '안녕하세요.\n\n' + title + ' 관련하여 회신드립니다.\n\n[확인 필요: 회신 내용]\n\n감사합니다.' }
      : channel === 'jira-issue' ? { target: { args: { project_key: ticket?.split('-')[0] ?? '', issue_type: 'Task', summary: title } }, body: issueDescription(issue.body).request || title }
      : channel === 'jira-comment' ? { target: { args: { issue_key: ticket ?? '' } }, body: title + '\n\n[확인 필요: 처리 내용]' }
      : { body: '' };
    void schedCall<{ draft: DraftMeta }>('sched/draft/save', { db: db.id, issue: issue.id, channel, title: CHANNEL_LABEL[channel], ...values })
      .then(answer => onMade(answer.draft.id), schedReport).finally(() => setSaving(false));
  };
  return <div className="issue-compose-actions">
    {suggested.map(channel => <button type="button" key={channel} className="sched-tool" disabled={saving} onClick={() => make(channel)}>
      <Mark name={channel.startsWith('jira') ? 'jira' : channel === 'teams' ? 'teams' : 'mail'} />{channel === 'jira-issue' ? 'Jira 티켓 작성' : CHANNEL_LABEL[channel] + ' 작성'}</button>)}
    <span className="issue-new-draft" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); event.currentTarget.querySelector('button')?.focus(); } }}>
      <button type="button" className="issue-add-draft" disabled={saving} aria-label="초안 추가" title="초안 추가" aria-expanded={open} onClick={() => setOpen(now => !now)}><Icon name="plus" size={14} /><span>초안 추가</span></button>
      {open && <span className="issue-new-draft-menu" role="menu">{channels.map(channel => <button key={channel} type="button" role="menuitem" onClick={() => make(channel)}>{CHANNEL_LABEL[channel]}</button>)}</span>}
    </span>
  </div>;
}
// `[[파일 링크: 이름]]` in a mail draft: where the person puts a file's link before sending.
const FILE_SLOT = /\[\[파일 링크:\s*([^\]]+)\]\]/g;
function DraftEditor({ db, issue, draft, onChanged }: { db: IssueDb; issue: Issue; draft: DraftMeta; onChanged(): void }) {
  const [body, setBody] = useState<string | null>(null), [original, setOriginal] = useState(''), [saved, setSaved] = useState<'saved' | 'saving' | 'error'>('saved');
  const ref = { db: db.id, issue: issue.id, id: draft.id };
  const [fields, setFields] = useState<Record<string, string>>({});
  const [target, setTarget] = useState(draft.target);
  const pending = useRef<{ body: string; fields: Record<string, string> } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queue = useRef(Promise.resolve()), revision = useRef(0);
  const load = useCallback(() => {
    const at = revision.current;
    return api<{ body: string; draft: DraftMeta; original?: string }>('sched/draft/get', ref).then(value => {
      if (revision.current !== at || pending.current) return;
      const meta = value.draft ?? draft;
      setBody(value.body); setOriginal(value.original ?? ''); setTarget(meta.target);
      setFields({ to: meta.to ?? '', subject: meta.subject ?? '', summary: meta.subject || meta.title,
        ...Object.fromEntries(Object.entries(meta.target?.args ?? {}).filter(([, value]) => typeof value === 'string')) });
    }, schedReport);
  }, [draft.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load, draft.aiNewer, draft.versions.at(-1)?.n, draft.filledAt]);
  // Serialize edits so a slow save cannot replace the version the person approved.
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const edit = pending.current;
    if (!edit) return;
    pending.current = null;
    const at = revision.current;
    queue.current = queue.current.then(async () => {
      try {
        const result = await schedAsk('sched/draft/edit', { ...ref, ...edit });
        if (revision.current === at) { setTarget(result.target ?? draft.target); setSaved('saved'); onChanged(); }
      } catch (cause) {
        if (revision.current === at) { pending.current = edit; setSaved('error'); }
        schedReport(cause);
      }
    });
  }, [draft.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { addEventListener('pagehide', flush); return () => { removeEventListener('pagehide', flush); flush(); }; }, [flush]);
  const type = (text: string, next = fields) => {
    revision.current++; setBody(text); setFields(next); pending.current = { body: text, fields: next };
    setSaved('saving'); clearTimeout(timer.current); timer.current = setTimeout(flush, 400);
  };
  // One action of the draft at a time: its buttons wait (and say so) until the server answered, so a second press cannot send or change it twice.
  const [busy, setBusy] = useState(''), [execError, setExecError] = useState('');
  const run = (work: () => Promise<unknown>, what = 'work') => {
    if (busy) return;
    setBusy(what);
    void work().then(() => { if (what !== 'remove') void load(); }, schedReport).finally(() => { onChanged(); setBusy(''); });
  };
  if (body === null) return loading;
  const mail = draft.channel === 'mail', executable = Boolean(EXEC_LABEL[draft.channel]) && Boolean(target?.tool), changed = original !== '' && body !== original;
  const slots = mail ? [...body.matchAll(FILE_SLOT)].map(match => match[1].trim()) : [];
  const linked = Boolean(target?.replyTo || target?.messageId || draft.outlook?.messageId);
  const inputs: [string, string][] = mail ? [['to', '받는 사람'], ['subject', '메일 제목']]
    : draft.channel === 'jira-comment' ? [['issue_key', '티켓 키']]
    : draft.channel === 'jira-issue' ? [['project_key', '프로젝트 키'], ['issue_type', '유형'], ['summary', '티켓 제목']]
    : draft.channel === 'teams' ? [['chat_id', 'Teams 채팅 ID']] : [];
  const where = inputs.map(([key]) => fields[key]?.trim()).filter(Boolean).join(' · ');
  const incomplete = !body.trim() || inputs.some(([key]) => !fields[key]?.trim()) || /\{\{빈칸:|\[확인 필요/.test(body);
  const sending = busy === 'exec' || (!draft.sent && Boolean(draft.sending) && Date.now() - draft.sending! < SENDING_MS);
  const locked = Boolean(busy) || sending || saved !== 'saved', failure = !draft.sent && !sending ? execError || draft.failed?.error || '' : '';
  const exec = async () => {
    if (locked || incomplete) return;
    const destination = inputs.map(([key, label]) => label + ' · ' + fields[key]).join('\n');
    const extra = Object.entries(target?.args ?? {}).filter(([key]) => !inputs.some(([field]) => field === key) && key !== target?.bodyArg);
    const detail = extra.length ? '\n' + JSON.stringify(Object.fromEntries(extra), null, 2) : '';
    if (!await askConfirm(EXEC_LABEL[draft.channel]!, destination + detail + '\n' + target?.server + ' / ' + target?.tool + '\n\n' + body, EXEC_LABEL[draft.channel])) return;
    setBusy('exec'); setExecError('');
    // The answer is on the draft (sent, or why not) as well as here: the failure stays in the draft, not only in the window's error list.
    void schedCall('sched/draft/exec', { ...ref, confirm: true, reviewed: { body, target } })
      .then(() => toast('check', `${where}에 ${EXEC_DONE[draft.channel]}`), cause => setExecError(errorText(cause)))
      .finally(() => { setBusy(''); onChanged(); void load(); });
  };
  const conflict = draft.outlook?.conflict;
  return <div className="issue-draft">
    <div className="issue-draft-meta">
      <div className="issue-destinations">
        {inputs.map(([key, label]) => <label key={key}><span>{label}</span>
          <input type="text" value={fields[key] ?? ''} aria-label={label} maxLength={key === 'to' ? 1000 : 500}
            placeholder={mail && linked ? (key === 'to' ? 'Outlook에서 수신자 확인' : '원본 메일 제목') : label + ' 입력'}
            readOnly={!schedEditable || Boolean(draft.sent) || Boolean(busy) || sending || (mail && linked)}
            onChange={event => type(body, { ...fields, [key]: event.target.value })} onBlur={flush} /></label>)}
      </div>
      {saved === 'error' && <button type="button" className="sched-link" onClick={flush}>저장 재시도</button>}
      <span className="spacer" />
      <small className="issue-draft-saved" data-state={saved}>{saved === 'saving' ? '저장 중' : saved === 'error' ? '저장 못 함' : draft.editedAt ? '저장됨' : ''}</small>
    </div>
    {draft.aiNewer && <div className="sched-result" data-tone="warn"><span className="sched-result-head"><Icon name="sparkles" size={13} /><b>AI가 새 초안을 썼습니다</b></span><small className="sched-result-note">고친 글은 그대로 두었습니다.</small>
      <div className="sched-answer-bar"><button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/revert', { ...ref, version: draft.aiNewer }))}>AI 새 초안으로 바꾸기</button></div></div>}
    {conflict && <div className="sched-result" data-tone="warn"><span className="sched-result-head"><Icon name="alert" size={13} /><b>Outlook에서 따로 고쳤습니다</b></span>
      <div className="sched-answer-bar"><button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/outlook', { ...ref, use: 'ade' }))}>ADE 글로 덮어쓰기</button><button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/outlook', { ...ref, use: 'outlook' }))}>Outlook 글 가져오기</button></div></div>}
    {sending && <p className="issue-draft-sending" role="status"><span className="icon-spin" aria-hidden="true" />{where}에 {EXEC_DOING[draft.channel]}입니다. 끝날 때까지 이 초안은 고칠 수 없습니다.</p>}
    {failure && <div className="sched-result" data-tone="fail" role="alert"><span className="sched-result-head"><Icon name="error" size={13} /><b>{EXEC_FAILED[draft.channel] ?? '실행하지 못했습니다'}</b></span><small className="sched-result-note">{failure}</small>
      {executable && schedEditable && <div className="sched-answer-bar"><button type="button" className="set-btn" onClick={() => void exec()}><Icon name="refresh" size={12} />다시 시도</button></div>}</div>}
    {draft.sent && <p className="issue-draft-sent"><Icon name="check" size={12} />{when(draft.sent.at)}에 {draft.sent.how === 'exec' ? EXEC_DONE[draft.channel] ?? '실행했습니다' : '보냈다고 표시했습니다'}{draft.sent.link && <> <ExternalLink href={draft.sent.link}>결과 보기</ExternalLink></>}</p>}
    <textarea className="issue-draft-text" aria-label="초안" rows={Math.min(24, Math.max(4, body.split('\n').length + 1))} readOnly={!schedEditable || Boolean(draft.sent) || sending || Boolean(busy)} value={body} onChange={event => type(event.target.value)} onBlur={flush} />
    {!draft.sent && ((draft.blanks?.length ?? 0) > 0 || (draft.checks ?? 0) > 0) && <p className="issue-slots"><Icon name="info" size={12} />채울 곳: {(draft.blanks ?? []).map(id => <span key={id} className="issue-slot">{issue.result?.blanks.find(item => item.id === id)?.question ?? id}</span>)}{(draft.checks ?? 0) > 0 && <span className="issue-slot">[확인 필요] {draft.checks}곳</span>}</p>}
    {slots.length > 0 && <p className="issue-slots"><Icon name="link" size={12} />보내기 전에 파일 링크를 넣을 자리: {slots.map(slot => <span key={slot} className="issue-slot">{slot}</span>)}</p>}
    <div className="issue-draft-actions">
      {draft.versions.length > 1 && schedEditable && !draft.sent && <Dropdown label="이전 판" locked={locked ? '처리 중' : undefined} value="" options={[{ value: '', label: '이전 판' }, ...[...draft.versions].reverse().map(item => ({ value: String(item.n), label: `${item.n}판, ${when(item.at)}` }))]} onChange={value => { if (value) run(() => schedCall('sched/draft/revert', { ...ref, version: Number(value) })); }} />}
      {changed && schedEditable && !draft.sent && <button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/revert', { ...ref }))}><Icon name="undo" size={12} />원본으로</button>}
      <span className="spacer" />
      {schedEditable && !draft.sent && <IconButton icon="trash" label="초안 지우기" disabled={locked} onClick={() => void askConfirm('초안 지우기', '이 초안을 지울까요?', '지우기').then(async yes => { if (yes) run(() => schedCall('sched/draft/remove', ref), 'remove'); }).catch(schedReport)} />}
      <button type="button" className="set-btn" onClick={() => copyText(body)}><Icon name="copy" size={12} />복사</button>
      {!draft.sent && !executable && schedEditable && <button type="button" className="set-btn" disabled={locked} onClick={() => run(() => schedCall('sched/draft/sent', ref))}><Icon name="check" size={12} />보냈음 표시</button>}
      {mail && !draft.sent && (!draft.outlook?.webLink || draft.outlook.error) && schedEditable && <button type="button" className="set-btn primary" disabled={locked || !body.trim() || Boolean(conflict)} onClick={() => run(() => schedCall('sched/draft/outlook', ref), 'outlook')}>{busy === 'outlook' ? <Spin /> : <Mark name="mail" />}{draft.outlook?.error ? 'Outlook 저장 재시도' : 'Outlook 초안 저장'}</button>}
      {mail && draft.outlook?.webLink && <ExternalLink href={draft.outlook.webLink} className="set-btn primary"><Icon name="externalLink" size={12} />Outlook에서 열기</ExternalLink>}
      {executable && !draft.sent && schedEditable && <button type="button" className="set-btn primary" disabled={locked || incomplete} aria-busy={sending || undefined} onClick={() => void exec()}>{sending ? <span className="icon-spin" aria-hidden="true" /> : <Icon name="send" size={12} />}{sending ? EXEC_DOING[draft.channel] : EXEC_LABEL[draft.channel]}</button>}
    </div>
    {mail && !draft.sent && <small className="issue-draft-guide">발송과 파일 첨부는 Outlook에서 직접 진행합니다.</small>}
    {!draft.sent && executable && incomplete && <small className="issue-draft-guide">대상과 본문을 채우고 확인 표시를 지우면 등록할 수 있습니다.</small>}
    {mail && !draft.sent && draft.outlook?.error && <p role="alert" className="issue-sync-error"><Icon name="alert" size={14} />{draft.outlook.error}</p>}
    {draft.sent?.result && <small className="issue-draft-guide">{draft.sent.result}</small>}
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
      <div className="wf-pair"><label className="wf-field"><span>이름</span><input type="text" maxLength={40} value={draft.name} onChange={event => set({ name: event.target.value })} /></label><DbIconPicker value={draft.icon} onChange={icon => set({ icon })} /></div>
      <label className="wf-field"><span>설명 (AI가 이 DB를 쓸 때 읽습니다)</span><textarea rows={2} value={draft.description} onChange={event => set({ description: event.target.value })} /></label>
      {db.kind !== 'collection' && <><h3>상태</h3>
      <ul className="sched-db-statuses">{draft.statuses.map((status, index) => <li key={index}>
        <input type="text" aria-label="상태 이름" maxLength={30} value={status.name} onChange={event => putStatus(index, { name: event.target.value, ...(!used.has(status.id) && { id: slug(event.target.value, draft.statuses.filter((_, at) => at !== index).map(item => item.id)) }) })} />
        <Dropdown label="색" value={status.color} options={COLORS.map(color => ({ value: color, label: color, color: `var(--issue-${color})` }))} onChange={color => putStatus(index, { color: color as DbColor })} />
        <label className="wf-check" title="받은 함의 내 차례에 모읍니다"><input type="checkbox" checked={status.mine === true} onChange={event => putStatus(index, { mine: event.target.checked || undefined })} />내 차례</label>
        <label className="wf-check" title="끝난 일로 봅니다"><input type="checkbox" checked={status.done === true} onChange={event => putStatus(index, { done: event.target.checked || undefined })} />완료</label>
        <IconButton icon="arrowUp" label="위로" disabled={!index} onClick={() => { const list = [...draft.statuses]; [list[index - 1], list[index]] = [list[index], list[index - 1]]; set({ statuses: list }); }} />
        {draft.statuses.length > 1 && <IconButton icon="x" label="빼기" onClick={() => set({ statuses: draft.statuses.filter((_, at) => at !== index) })} />}
      </li>)}</ul>
      <button type="button" className="set-btn" onClick={() => set({ statuses: [...draft.statuses, { id: slug(`s${draft.statuses.length + 1}`, draft.statuses.map(item => item.id)), name: '새 상태', color: 'gray' }] })}><Icon name="plus" size={13} />상태</button>
      <div className="wf-pair">
        <label className="wf-field"><span>질문이 달리면</span><Dropdown label="질문 상태" value={draft.askStatus ?? ''} options={[{ value: '', label: '상태 그대로' }, ...draft.statuses.map(item => ({ value: item.id, label: item.name }))]} onChange={askStatus => set({ askStatus: askStatus || undefined })} /></label>
        <label className="wf-field"><span>초안을 보내면</span><Dropdown label="보낸 뒤 상태" value={draft.sentStatus ?? ''} options={[{ value: '', label: '상태 그대로' }, ...draft.statuses.map(item => ({ value: item.id, label: item.name }))]} onChange={sentStatus => set({ sentStatus: sentStatus || undefined })} /></label>
      </div></>}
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
      {db.kind !== 'collection' && <><h3>작업 폴더</h3>
      <p className="setting-note">이슈마다 만든 폴더를 찾아 이슈의 파일로 이어 줍니다. 한 줄에 하나씩, 마지막 부분에 *와 {'${key}'}(이슈 키)를 쓸 수 있습니다.</p>
      <textarea className="sched-db-folders" aria-label="작업 폴더 규칙" rows={2} placeholder={'~/Documents/작업/*-${key}'} value={(draft.folders ?? []).join('\n')} onChange={event => set({ folders: event.target.value.split('\n') })} onBlur={() => set({ folders: (draft.folders ?? []).map(item => item.trim()).filter(Boolean).slice(0, 5) })} /></>}
      {error && <p className="sched-field-error" role="alert">{error}</p>}
    </div>
    <div className="sched-confirm-actions">
      <button type="button" className="set-btn danger" onClick={() => void askConfirm('이슈 DB 지우기', `${db.name}을 지울까요? 이슈와 초안은 휴지통 폴더로 옮겨 둡니다.`, '지우기').then(async yes => { if (yes) await schedCall('sched/db/delete', { id: db.id }).then(() => { onClose(); onDeleted(); }); }).catch(cause => setError(errorText(cause)))}>DB 지우기</button>
      <span className="spacer" /><button type="button" onClick={onClose}>취소</button><button type="button" className="primary" disabled={busy || !draft.name.trim()} onClick={save}>저장</button>
    </div>
  </Modal>;
}
