import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api } from './api';
import { Icon } from './Icon';

export type GithubRepo = { fullName: string; owner: string; name: string; description: string; private: boolean; fork: boolean; archived: boolean; pushedAt: string };
type Account = { login: string; active: boolean };
type Accounts = { installed: boolean; accounts: Account[] };

const failText = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
const relative = new Intl.RelativeTimeFormat('ko', { numeric: 'auto' });
// "3일 전": the most recent push, as coarse as it needs to be to scan a list.
export function pushedAgo(iso: string, now = Date.now()) {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const seconds = Math.round((time - now) / 1000), steps: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [unit, size] of steps) if (Math.abs(seconds) >= size) return relative.format(Math.trunc(seconds / size), unit);
  return '방금 전';
}
// A query is a set of words; every word must appear in the owner/name or the description (any case).
export function filterRepos(repos: GithubRepo[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return repos;
  return repos.filter(repo => { const haystack = `${repo.fullName} ${repo.description}`.toLowerCase(); return words.every(word => haystack.includes(word)); });
}
function Marked({ value, query }: { value: string; query: string }) {
  const words = [...new Set(query.split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!words.length) return <>{value}</>;
  const pattern = new RegExp(`(${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return <>{value.split(pattern).map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part)}</>;
}

type Props = {
  account: string; picked: string; disabled: boolean;
  // The folders that are open now: a repository that is a project here is marked, and one that is open says so.
  open: ReadonlySet<string>;
  onAccount(login: string): void; onPick(repo: GithubRepo | null): void; onManual(): void; onOpenProject(root: string): void;
};
const folderName = (root: string) => root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || root;
// Choose a repository from the GitHub accounts this computer is signed in to (the GitHub CLI's), searching the way the IDEs' "Get from version control" does.
export function GithubRepoPicker({ account, picked, disabled, open, onAccount, onPick, onManual, onOpenProject }: Props) {
  const [accounts, setAccounts] = useState<Accounts | null>(null), [accountError, setAccountError] = useState('');
  const [repos, setRepos] = useState<GithubRepo[] | null>(null), [linked, setLinked] = useState<Record<string, string[]>>({}), [repoError, setRepoError] = useState(''), [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null), id = useId(), listId = `${id}-list`;
  const loadAccounts = useCallback(() => {
    setAccounts(null); setAccountError('');
    void api<Accounts>('github/accounts').then(setAccounts).catch(cause => { setAccountError(failText(cause)); setAccounts({ installed: true, accounts: [] }); });
  }, []);
  useEffect(loadAccounts, [loadAccounts]);
  // The remembered account if it is still signed in, else the active one, else the first.
  const login = useMemo(() => {
    const list = accounts?.accounts ?? [];
    return list.find(item => item.login === account)?.login ?? list.find(item => item.active)?.login ?? list[0]?.login ?? '';
  }, [accounts, account]);
  useEffect(() => { if (login && login !== account) onAccount(login); }, [login, account, onAccount]);
  const loadRepos = useCallback((force: boolean) => {
    if (!login) return () => {};
    let live = true;
    setRefreshing(true); setRepoError('');
    if (!force) setRepos(null);
    void api<{ repos: GithubRepo[]; linked?: Record<string, string[]> }>('github/repos', { account: login, force }).then(result => { if (live) { setRepos(result.repos); setLinked(result.linked ?? {}); } })
      .catch(cause => { if (live) { setRepoError(failText(cause)); setRepos(previous => force ? previous : []); } })
      .finally(() => { if (live) setRefreshing(false); });
    return () => { live = false; };
  }, [login]);
  useEffect(() => loadRepos(false), [loadRepos]);

  const shown = useMemo(() => filterRepos(repos ?? [], query), [repos, query]);
  // Typing highlights the best match, so "type, Enter" clones it; an explicit choice that is still listed wins.
  const current = shown.find(repo => repo.fullName === picked) ?? (query.trim() ? shown[0] : undefined);
  useEffect(() => { if ((current?.fullName ?? '') !== picked) onPick(current ?? null); }, [current, picked, onPick]);
  useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [current?.fullName]);
  const move = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!shown.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End')) return;
    event.preventDefault();
    const at = current ? shown.indexOf(current) : -1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? shown.length - 1 : event.key === 'ArrowDown' ? Math.min(shown.length - 1, at + 1) : Math.max(0, at - 1);
    onPick(shown[next]);
  };
  // The folders of this repository that are projects here (the server matches their git remotes, any spelling of the address).
  const projectsOf = (repo: GithubRepo) => linked[repo.fullName.toLowerCase()] ?? [];
  const optionId = (repo: GithubRepo) => `${id}-${repo.fullName.replace(/[^A-Za-z0-9_-]/g, '_')}`;

  const note = (icon: 'person' | 'block' | 'search' | 'refresh', title: string, body: ReactNode, actions?: ReactNode) =>
    <div className="gh-note"><span className="gh-note-icon"><Icon name={icon} size={20} /></span><strong>{title}</strong><p>{body}</p>{actions && <div className="gh-note-actions">{actions}</div>}</div>;

  if (!accounts) return <div className="gh-picker"><div className="gh-box tall gh-loading" role="status" aria-label="GitHub 계정 확인 중">{[0, 1, 2, 3].map(index => <div className="gh-skeleton" key={index} aria-hidden="true" />)}</div></div>;
  if (!accounts.accounts.length) return <div className="gh-picker"><div className="gh-box tall">
    {!accounts.installed ? note('block', 'GitHub CLI가 없습니다', <>저장소 목록은 GitHub CLI(<code>gh</code>)에 로그인된 계정으로 불러옵니다. <code>gh</code>를 설치하고 <code>gh auth login</code>을 실행한 뒤 다시 확인하세요.</>,
      <><button type="button" onClick={loadAccounts}><Icon name="refresh" size={14} />다시 확인</button><button type="button" onClick={onManual}>주소로 입력</button></>)
    : note('person', '로그인된 GitHub 계정이 없습니다', <>{accountError ? <>{accountError}<br /></> : null}터미널에서 <code>gh auth login</code>으로 로그인하면 이 컴퓨터의 계정에서 저장소를 골라 클론할 수 있습니다.</>,
      <><button type="button" onClick={loadAccounts}><Icon name="refresh" size={14} />다시 확인</button><button type="button" onClick={onManual}>주소로 입력</button></>)}
  </div></div>;

  const existing = current ? projectsOf(current) : [];
  const count = repos ? (query.trim() ? `${shown.length} / ${repos.length}` : String(repos.length)) : '';
  return <div className="gh-picker">
    <div className="gh-toolbar">
      <label className="gh-account"><span className="gh-avatar" aria-hidden="true">{login.slice(0, 1).toUpperCase()}</span>
        <select aria-label="GitHub 계정" value={login} disabled={disabled || accounts.accounts.length < 2} onChange={event => { setQuery(''); onPick(null); onAccount(event.target.value); }}>
          {accounts.accounts.map(item => <option key={item.login} value={item.login}>{item.login}{item.active ? ' (기본)' : ''}</option>)}
        </select>
        {accounts.accounts.length > 1 && <Icon name="chevronDown" size={14} />}</label>
      <div className="gh-search"><Icon name="search" size={15} />
        <input type="text" role="combobox" aria-label="저장소 검색" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-activedescendant={current ? optionId(current) : undefined}
          placeholder="저장소 검색" value={query} disabled={disabled} autoFocus autoComplete="off" spellCheck={false}
          onChange={event => setQuery(event.target.value)} onKeyDown={move} />
        {query && <button type="button" className="gh-clear" aria-label="검색어 지우기" onClick={() => setQuery('')}><Icon name="x" size={13} /></button>}</div>
      <button type="button" className="gh-refresh" aria-label="저장소 목록 새로고침" title="새로고침" disabled={disabled || refreshing} onClick={() => loadRepos(true)}>{refreshing ? <span className="icon-spin" aria-hidden="true" /> : <Icon name="refresh" size={15} />}</button>
    </div>
    <div className="gh-box">
      {repos === null && !repoError ? <div className="gh-loading" role="status" aria-label="저장소 목록을 불러오는 중">{[0, 1, 2, 3].map(index => <div className="gh-skeleton" key={index} aria-hidden="true" />)}</div>
      : repoError && !repos?.length ? note('block', '저장소를 불러오지 못했습니다', repoError, <><button type="button" onClick={() => loadRepos(true)}><Icon name="refresh" size={14} />다시 시도</button><button type="button" onClick={onManual}>주소로 입력</button></>)
      : !shown.length ? (query.trim() ? note('search', '검색 결과가 없습니다', <><strong className="gh-query">{query.trim()}</strong>와(과) 일치하는 저장소가 없습니다.</>, <button type="button" onClick={onManual}>주소로 입력</button>)
        : note('person', '접근할 수 있는 저장소가 없습니다', <>{login} 계정으로 볼 수 있는 저장소가 없습니다.</>, <button type="button" onClick={onManual}>주소로 입력</button>))
      : <div ref={listRef} className="gh-list" role="listbox" id={listId} aria-label={`${login}의 저장소`}>
        {shown.map(repo => { const selected = repo.fullName === current?.fullName, roots = projectsOf(repo), isOpen = roots.some(root => open.has(root)); return <div key={repo.fullName} id={optionId(repo)} role="option" aria-selected={selected} className={`gh-repo${selected ? ' selected' : ''}`}
          onMouseDown={event => event.preventDefault()} onClick={() => { if (!disabled) onPick(repo); }}>
          <span className="gh-repo-icon"><Icon name={repo.private ? 'lock' : repo.fork ? 'branch' : 'book'} size={16} /></span>
          <span className="gh-repo-main">
            <span className="gh-repo-title"><span className="gh-repo-slug"><span className="gh-repo-owner"><Marked value={`${repo.owner}/`} query={query} /></span><strong><Marked value={repo.name} query={query} /></strong></span>
              {roots.length > 0 && <span className={`gh-tag gh-added${isOpen ? ' open' : ''}`} title={`${isOpen ? '지금 열려 있는 프로젝트' : '이미 프로젝트로 추가됨'}\n${roots.join('\n')}`}>{isOpen ? '열림' : '등록됨'}</span>}
              {repo.private && <span className="gh-tag">비공개</span>}{repo.fork && <span className="gh-tag">포크</span>}{repo.archived && <span className="gh-tag">보관됨</span>}</span>
            {repo.description && <span className="gh-repo-desc"><Marked value={repo.description} query={query} /></span>}
          </span>
          <span className="gh-repo-when">{pushedAgo(repo.pushedAt)}</span>
        </div>; })}
      </div>}
    </div>
    <div className="gh-foot" aria-live="polite"><span>{repos && !(repoError && !repos.length) ? `저장소 ${count}개` : ' '}</span>
      {existing.length > 0 ? <span className="gh-foot-added" title={existing.join('\n')}><span className="gh-foot-added-text">이미 프로젝트로 추가됨: {folderName(existing[0])}{existing.length > 1 ? ` 외 ${existing.length - 1}곳` : ''}</span>
        <button type="button" disabled={disabled} onClick={() => onOpenProject(existing[0])}>열기</button></span>
        : repoError && repos?.length ? <span className="gh-foot-error" title={repoError}>일부만 불러왔습니다</span> : null}</div>
  </div>;
}
