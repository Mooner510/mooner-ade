// The inbox's list of issues ("내 차례"): the issue DB's own parts (its rows, its filter and display bar, its issue screen) over the issues of every DB. Each DB is
// asked the same way a DB page asks (`sched/issue/find` with the view's filter, search and sort) and the answers are put together and ordered again, so a
// filter or a sort means the same here and there. The view is kept on this device; it starts as "the person's turn, urgent first".
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { groupsOf, ListView, ViewBar, type Group } from './IssueDb';
import { schedCall, schedEditable, PRIORITY, runEdge, useCoalesced, useSchedChanges, type DbStatus, type DbView, type IssueBrief, type IssueDb, type IssueFilter, type IssueSort, type SchedState } from './store';
import { schedReport } from './RunControl';

type InboxView = { filter: IssueFilter; sort: IssueSort; group: string };
const KEY = 'ade-sched-inbox';
const FRESH: InboxView = { filter: { mine: true }, sort: { field: 'priority', dir: 'desc' }, group: '' };
const load = (): InboxView => { try { return { ...FRESH, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return FRESH; } };
const save = (view: InboxView) => { try { localStorage.setItem(KEY, JSON.stringify(view)); } catch { /* private mode */ } };

// The server's ordering (issues.js sortIssues), for issues that came from several DBs: an issue without a due date stays last either way.
function sortBriefs(list: IssueBrief[], sort: IssueSort, statuses: DbStatus[]) {
  const order = new Map(statuses.map((item, index) => [item.id, index])), sign = sort.dir === 'asc' ? 1 : -1;
  const valueOf = (issue: IssueBrief): string | number => {
    switch (sort.field) {
      case 'priority': return PRIORITY.findIndex(item => item.id === issue.priority);
      case 'status': return order.get(issue.status) ?? 99;
      case 'due': return issue.due ?? (sort.dir === 'asc' ? '￿' : '');
      case 'title': return issue.title.toLowerCase();
      case 'key': return issue.key ?? '';
      case 'createdAt': case 'updatedAt': return issue[sort.field];
      default: { const have = issue.fields[sort.field]; return Array.isArray(have) ? have.join(',') : String(have ?? ''); }
    }
  };
  return [...list].sort((a, b) => { const x = valueOf(a), y = valueOf(b); return x < y ? -sign : x > y ? sign : b.updatedAt - a.updatedAt; });
}

function useDbs(ids: string[]) {
  const [dbs, setDbs] = useState<Record<string, IssueDb>>({});
  const key = ids.join(',');
  const read = useCallback(() => { void Promise.all(key ? key.split(',').map(id => api<{ db: IssueDb }>('sched/db/get', { id }).then(value => value.db, () => null)) : []).then(list => setDbs(Object.fromEntries(list.filter((db): db is IssueDb => !!db).map(db => [db.id, db])))); }, [key]);
  useEffect(() => { read(); }, [read]);
  useSchedChanges(useCallback(change => { if (change.resync || (change.db && !change.issueId)) read(); }, [read]));
  return dbs;
}

export function useInbox(state: SchedState) {
  const ids = useMemo(() => state.dbs.map(item => item.id), [state.dbs]);
  const dbs = useDbs(ids);
  const [view, setViewNow] = useState(load), [search, setSearch] = useState('');
  const setView = (next: InboxView) => { setViewNow(next); save(next); };
  const list = useMemo(() => ids.map(id => dbs[id]).filter(Boolean), [ids, dbs]);
  // One DB reads as itself; several share the statuses they have in common by id, and no custom fields (a field belongs to one DB).
  const merged = useMemo<IssueDb>(() => ({
    id: 'inbox', name: '받은 함', icon: '', description: '', workflows: [], views: [], order: 0, createdBy: 'user', createdAt: 0, updatedAt: 0,
    statuses: [...new Map(list.flatMap(db => db.statuses).map(status => [status.id, status])).values()], fields: list.length === 1 ? list[0].fields : []
  }), [list]);
  const [issues, setIssues] = useState<IssueBrief[] | null>(null), [total, setTotal] = useState<number>();
  const request = useRef(0);
  const read = useCallback(() => {
    if (!list.length) { setIssues(ids.length ? null : []); setTotal(0); return; }
    const id = ++request.current;
    void Promise.all(list.map(db => api<{ issues: IssueBrief[]; total: number }>('sched/issue/find', { db: db.id, filter: view.filter, search, sort: view.sort, limit: 1000 }))).then(answers => {
      if (id !== request.current) return;
      const all = answers.flatMap(answer => answer.issues);
      setIssues(list.length > 1 ? sortBriefs(all, view.sort, merged.statuses) : all);
      setTotal(answers.reduce((sum, answer) => sum + answer.total, 0));
    }, cause => { if (id === request.current) schedReport(cause); });
  }, [list, ids.length, view, search, merged.statuses]);
  const latest = useRef(read); latest.current = read;
  useEffect(() => { read(); }, [read]);
  const later = useCoalesced(read, 250);
  useSchedChanges(useCallback(change => { if (change.resync || change.db || runEdge(change)) later(); }, [later]));
  const dbView = useMemo<DbView>(() => ({ id: 'inbox', name: '받은 함', kind: 'list', search: '', ...view }), [view]);
  const groups = useMemo<Group[]>(() => issues ? groupsOf(merged, issues, view.group) : [], [merged, issues, view.group]);
  const move = (id: string, status: string) => {
    const issue = issues?.find(item => item.id === id);
    if (!schedEditable || !issue || issue.status === status) return;
    setIssues(now => now?.map(item => item.id === id ? { ...item, status } : item) ?? now);
    void schedCall('sched/issue/move', { db: issue.db, id, status }).then(() => latest.current(), cause => { schedReport(cause); latest.current(); });
  };
  return { dbs, merged, view: dbView, setView, search, setSearch, issues, total, groups, order: groups.flatMap(group => group.issues), move, several: list.length > 1, reload: () => latest.current() };
}
export type Inbox = ReturnType<typeof useInbox>;

export function InboxList({ inbox, openId, onOpen }: { inbox: Inbox; openId?: string; onOpen(db: string, id: string): void }) {
  const { merged, dbs, view, setView, search, setSearch, issues, total, groups, move, several } = inbox;
  return <section className="sched-section issue-inbox" aria-label="내 차례">
    <header className="sched-overview-head"><h2>내 차례</h2></header>
    <ViewBar db={merged} view={view} search={search} setSearch={setSearch} count={total} layouts={['list']} onChange={next => setView({ filter: next.filter, sort: next.sort, group: next.group })} onPick={() => {}} />
    {!issues ? <p className="sched-empty" role="status">불러오는 중…</p>
      : <ListView db={merged} groups={groups} openId={openId} onMove={move} dbFor={issue => dbs[issue.db] ?? merged} tag={several ? issue => dbs[issue.db]?.name : undefined}
        onOpen={id => { const issue = issues.find(item => item.id === id); if (issue) onOpen(issue.db, id); }} />}
  </section>;
}
