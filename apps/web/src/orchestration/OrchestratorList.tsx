// The sidebar in the orchestration mode (docs/ORCHESTRATOR.md): the orchestrators, where the projects are in the ADE mode, and under the one in
// front its screens as the 7차 시안's left list has them (TopicNav below: the whole view, its topics, the project screen, the efficiency screen).
// It uses the project rows' own markup, so both lists look and behave alike. A row shows how many of its tasks are running and what waits on the user.
import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../Icon';
import { QuickInput, type QuickRequest } from '../QuickInput';
import { can } from '../transport';
import { menuKeys, useFitMenu } from '../use-fit-menu';
import { OrchConfigDialog } from './OrchSettings';
import { TopicMark } from './TopicParts';
import { go, useNavFacts, useScreen } from './topic-nav';
import { finishedTopics, isCleared, isTidy, type Topic } from './topics';
import { orchCall, type Orchestrator, type OrchState } from './store';
import { markEverythingRead } from './report-read';
import { createPortal } from 'react-dom';

type Props = { state: OrchState | null; selected: string; compact: boolean; onSelect(id: string): void; report(cause: unknown): void };
type MenuTarget = { x: number; y: number; id: string };
const initials = (name: string) => (name.length > 1 ? name[0] + name[name.length - 1] : name).toUpperCase();
export const newOrchestrator = () => dispatchEvent(new Event('ade:orch-new'));
// The conversation's header (OrchestrationView.tsx) opens the same settings as the row's menu.
export const openOrchConfig = (id: string) => dispatchEvent(new CustomEvent('ade:orch-config', { detail: id }));

// The orchestrator's row is its whole view (전체 보기): a click on it opens that screen, so there is no separate row for it (the user's call,
// 2026-12-11: one layer fewer). What that row carried moves onto the orchestrator's own row: how many things wait on the user (확인 필요,
// topic-nav.ts needOf: the same number everywhere) and how many pieces of work have a runner at them (진행 중, the blue of topics.css .tp-tg-g[data-st=work]).
// Before the board is read (or for an orchestrator not in front) the row keeps its own mark (`fallback`: the alert icon or the dot of new work).
function RowCounts({ orchId, fallback }: { orchId: string; fallback: React.ReactNode }) {
  const facts = useNavFacts(orchId);
  if (!facts) return <>{fallback}</>;
  const need = facts.need, working = facts.topics.reduce((sum, topic) => sum + topic.counts.work, 0);
  return <>{need > 0 && <em className="orch-nav-n" data-tier="ask" aria-label={`확인 필요 ${need}개`} title={`확인 필요 ${need}개`}>{need}</em>}{working > 0 && <em className="orch-nav-n" data-tier="work" aria-label={`진행 중 ${working}개`} title={`진행 중 ${working}개`}>{working}</em>}</>;
}
// The screen opened by picking an orchestrator (its row, its rail initial, Enter on it): its whole view, with the conversation sheet closed
// (OrchestrationView.tsx listens), so picking it again is the way back from the conversation or a topic.
const openWhole = (id: string) => { go(id, { kind: 'all' }); dispatchEvent(new CustomEvent('ade:orch-home', { detail: id })); };

// Under the orchestrator in front, its other screens, drawn as a project's tabs are under it (style.css .folder-tabs): its topics (the ones that need
// the user first, each with the dot of its state and its own count), then "프로젝트" and "효율" (with the number of warnings when the numbers meet a loss criterion).
function TopicNav({ orchId }: { orchId: string }) {
  const facts = useNavFacts(orchId), screen = useScreen(orchId);
  if (!facts) return <div className="orch-nav-list"><p className="orch-side-empty">보드를 불러오는 중이에요</p></div>;
  const { topics, effWarn, eff } = facts;
  // A topic's count is its share of 확인 필요 (topic-nav.ts needOf): decisions, results not checked yet.
  const tier = (topic: Topic) => topic.asks ? 'ask' : topic.fresh.length ? 'fresh' : undefined, count = (topic: Topic) => topic.asks + topic.fresh.length;
  // The finished topics fold under one line; the one open on the screen stays in the list so it never vanishes from under the user.
  const here = (topic: Topic) => screen.kind === 'topic' && screen.id === topic.id, live = topics.filter(topic => !isTidy(topic) || here(topic)), tidy = finishedTopics(topics).filter(topic => !here(topic));
  const row = (topic: Topic) => <button key={topic.id} type="button" className="orch-nav topic" data-tier={tier(topic)} aria-current={here(topic) || undefined} data-tip-overflow="" onClick={() => go(orchId, { kind: 'topic', id: topic.id })}>
      <TopicMark topic={topic} size="sm" /><span className="orch-nav-t">{topic.title}</span>{count(topic) > 0 && <em className="orch-nav-n" data-tier={tier(topic)} aria-label={`확인 필요 ${count(topic)}개`}>{count(topic)}</em>}</button>;
  // Two kinds of place, told apart by their shape: the topics (a named group on its own line, each a topic with its state), the orchestrator's other
  // screens under a rule. The whole view is the orchestrator's own row above them.
  return <div className="orch-nav-list" role="group" aria-label="화면">
    <div className="orch-nav-sec" role="group" aria-labelledby={`orch-nav-h-${orchId}`}>
      <p className="orch-nav-h" id={`orch-nav-h-${orchId}`}>작업{live.length + tidy.length > 0 && <small>{live.length + tidy.length}</small>}</p>
      {live.length + tidy.length ? <div className="orch-nav-items">{live.map(row)}
        {tidy.length > 0 && <details className="orch-nav-tidy"><summary><Icon name="chevronRight" size={12} />끝난 작업<small className="group-count">{tidy.length}</small></summary>{tidy.map(row)}</details>}</div>
        : <p className="orch-side-empty">아직 작업이 없어요</p>}
    </div>
    <hr className="orch-nav-sep" />
    <button type="button" className="orch-nav" aria-current={screen.kind === 'proj' || undefined} onClick={() => go(orchId, { kind: 'proj' })}><Icon name="folder" size={13} /><span className="orch-nav-t">프로젝트와 사용량</span></button>
    {eff && <button type="button" className="orch-nav" aria-current={screen.kind === 'eff' || undefined} onClick={() => go(orchId, { kind: 'eff' })}><Icon name="chart" size={13} /><span className="orch-nav-t">효율</span>{effWarn > 0 && <em className="orch-nav-n" data-tier="warn" aria-label={`효율 경고 ${effWarn}개`}>{effWarn}</em>}</button>}
  </div>;
}

function RowMenu({ target, item, onRename, onConfig, onDelete, onClose, report }: { target: MenuTarget; item: Orchestrator; onRename(): void; onConfig(): void; onDelete(): void; onClose(): void; report(cause: unknown): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, []);
  useFitMenu(ref, target.x, target.y);
  const entry = (icon: IconName, label: string, run: () => void) => <button role="menuitem" onClick={() => { onClose(); run(); }}><Icon name={icon} size={14} /><span className="menu-label">{label}</span></button>;
  return <><button className="context-dismiss" aria-label="메뉴 닫기" onClick={onClose} onContextMenu={event => { event.preventDefault(); onClose(); }} />
    <div ref={ref} className="menu tab-menu" role="menu" aria-label="오케스트레이터 메뉴" onKeyDown={menuKeys(ref, onClose)}>
      {!item.archivedAt && entry('edit', '이름 바꾸기', onRename)}
      {!item.archivedAt && entry('settings', '설정', onConfig)}
      {!item.archivedAt && can('orch/seen') && ((item.unread?.reports ?? 0) + (item.unread?.tasks ?? 0)) > 0 && entry('check', '모두 읽음', () => markEverythingRead(item.id))}
      {entry(item.archivedAt ? 'restore' : 'archive', item.archivedAt ? '보관 해제' : '보관', () => void orchCall('orch/update', { id: item.id, archived: !item.archivedAt }).catch(report))}
      <hr />
      {entry('trash', '삭제', onDelete)}
    </div></>;
}

export function OrchestratorList({ state, selected, compact, onSelect, report }: Props) {
  const all = state?.orchestrators ?? [], live = all.filter(item => !item.archivedAt), archived = all.filter(item => item.archivedAt);
  const current = live.find(item => item.id === selected)?.id ?? live[0]?.id ?? '';
  // The orchestrator in front is open; the user folds it with its arrow, and it opens again when it is picked.
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<MenuTarget | null>(null), [showArchived, setShowArchived] = useState(false), [configuring, setConfiguring] = useState('');
  const [quick, setQuick] = useState<{ key: number; request: QuickRequest } | null>(null);
  useEffect(() => {
    const open = (event: Event) => { const id = (event as CustomEvent<string>).detail; if (typeof id === 'string') setConfiguring(id); };
    addEventListener('ade:orch-config', open);
    return () => removeEventListener('ade:orch-config', open);
  }, []);
  const rename = (item: Orchestrator) => void new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'input', title: '이름 바꾸기', initial: item.title, resolve } }; }))
    .then(title => { if (title?.trim() && title.trim() !== item.title) return orchCall('orch/update', { id: item.id, title: title.trim() }); }).catch(report);
  // Deleting takes the conversation and the ledger with it, so it asks first, and the safe answer is the first one: Enter alone never deletes.
  const remove = (item: Orchestrator) => void new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title: `"${item.title}"의 대화와 기록을 지울까요?`, items: [{ id: 'no', label: '취소' }, { id: 'yes', label: '확인' }], resolve } }; }))
    .then(choice => { if (choice === 'yes') return orchCall('orch/delete', { id: item.id }); }).catch(report);
  const openMenu = (event: React.MouseEvent | React.KeyboardEvent, id: string) => {
    event.preventDefault(); event.stopPropagation();
    if (!can('orch/update')) return; // a device paired for viewing renames, archives and deletes nothing
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect(), mouse = 'clientX' in event && event.clientX ? event : null;
    setMenu({ x: mouse ? mouse.clientX : box.left + 24, y: mouse ? mouse.clientY : box.bottom, id });
  };
  const keys = (event: React.KeyboardEvent, item: Orchestrator) => {
    if (event.key === 'Enter' || event.key === ' ') { if (!item.archivedAt) { onSelect(item.id); openWhole(item.id); } }
    else if (event.key === 'F2' && !item.archivedAt) rename(item);
    else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { openMenu(event, item.id); return; }
    else return;
    event.preventDefault();
  };
  // What the row says first: something waits on the user, then work that finished since they looked (a dot). No count of reports or of running tasks: the board says both
  // (the 새 결과 list, the report badge on each task), and a number on the row had no place on the board to be cleared from.
  const mark = (item: Orchestrator) => item.needs > 0 || item.status === 'attention'
    ? <span className="question-alert" role="img" aria-label="확인 필요"><Icon name="alert" size={15} /></span>
    : (item.unread?.tasks ?? 0) > 0 && <i className="orch-fresh-dot" role="img" aria-label={`새로 끝난 작업 ${item.unread!.tasks}개`} />;
  const target = menu && all.find(item => item.id === menu.id), configured = live.find(item => item.id === configuring);
  return <>
    <div className="folders orch-list" role="list" aria-label="오케스트레이터">
      {live.map(item => compact
        ? <div key={item.id} role="listitem" tabIndex={0} aria-current={item.id === current} className={`rail-item ${item.id === current ? 'active' : ''}`} title={item.title} data-agent-state={item.status === 'working' ? 'working' : undefined}
          onClick={() => { onSelect(item.id); openWhole(item.id); }} onKeyDown={event => keys(event, item)} onContextMenu={event => openMenu(event, item.id)}>
          <span className="rail-initial">{initials(item.title)}</span>
          {(item.needs > 0 || item.status === 'attention') ? <span className="question-alert rail-alert" role="img" aria-label="확인 필요"><Icon name="alert" size={15} /></span>
            : (item.unread?.tasks ?? 0) > 0 && <i className="orch-fresh-dot rail-new" role="img" aria-label={`새로 끝난 작업 ${item.unread!.tasks}개`} />}
        </div>
        : <section key={item.id} role="listitem" className={`folder ${item.id === current ? 'active' : ''}`}>
          <div tabIndex={0} aria-current={item.id === current} className="folder-head" data-agent-state={item.status === 'working' ? 'working' : undefined}
            onClick={() => { setFolded(previous => { if (!previous.has(item.id)) return previous; const next = new Set(previous); next.delete(item.id); return next; }); onSelect(item.id); openWhole(item.id); }} onDoubleClick={() => rename(item)} onKeyDown={event => keys(event, item)} onContextMenu={event => openMenu(event, item.id)}>
            <button type="button" tabIndex={-1} className="folder-chevron" aria-label={item.id === current && !folded.has(item.id) ? '접기' : '펼치기'} aria-expanded={item.id === current && !folded.has(item.id)}
              onClick={event => { event.stopPropagation(); if (item.id !== current) { setFolded(previous => { const next = new Set(previous); next.delete(item.id); return next; }); onSelect(item.id); } else setFolded(previous => { const next = new Set(previous); if (!next.delete(item.id)) next.add(item.id); return next; }); }}>
              <Icon name={item.id === current && !folded.has(item.id) ? 'chevronDown' : 'chevronRight'} size={14} /></button>
            <span className="folder-icon"><Icon name={item.agent} size={15} /></span>
            <span className="folder-name" data-tip-overflow="">{item.title}</span>
            {item.status === 'working' && <i className="orch-working" aria-label="작업 중" />}
            {item.id === current ? <RowCounts orchId={item.id} fallback={mark(item)} /> : mark(item)}
            <span className="folder-actions"><button tabIndex={-1} aria-label="메뉴" title="메뉴" onClick={event => openMenu(event, item.id)}><Icon name="more" size={14} /></button></span>
          </div>
          {item.id === current && !folded.has(item.id) && <TopicNav orchId={item.id} />}
        </section>)}
      {!compact && archived.length > 0 && <section className="orch-archived">
        <button type="button" className="orch-archived-head" aria-expanded={showArchived} onClick={() => setShowArchived(value => !value)}><Icon name={showArchived ? 'chevronDown' : 'chevronRight'} size={13} />보관함<small className="group-count">{archived.length}</small></button>
        {showArchived && archived.map(item => <div key={item.id} tabIndex={0} className="folder-head orch-archived-row" onKeyDown={event => keys(event, item)} onContextMenu={event => openMenu(event, item.id)}>
          <span className="folder-icon"><Icon name="archive" size={15} /></span><span className="folder-name" data-tip-overflow="">{item.title}</span>
          <span className="folder-actions"><button tabIndex={-1} aria-label="메뉴" title="메뉴" onClick={event => openMenu(event, item.id)}><Icon name="more" size={14} /></button></span>
        </div>)}
      </section>}
    </div>
    {menu && target && <RowMenu target={menu} item={target} onRename={() => rename(target)} onConfig={() => setConfiguring(target.id)} onDelete={() => remove(target)} onClose={() => setMenu(null)} report={report} />}
    {configured && state && <OrchConfigDialog key={configured.id} orch={configured} defaults={state.settings} onClose={() => setConfiguring('')} />}
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </>;
}
