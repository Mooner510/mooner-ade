// The sidebar in the orchestration mode (docs/ORCHESTRATOR.md): the orchestrators, where the projects are in the ADE mode, and under the one in
// front its tasks (a title, how far it is, where it stands; the steps and the runners are on the screen beside it), then the projects it works in.
// It uses the project rows' own markup, so both lists look and behave alike. A row shows how many of its tasks are running and what waits on the user.
import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../Icon';
import { QuickInput, type QuickRequest } from '../QuickInput';
import { can } from '../transport';
import { menuKeys, useFitMenu } from '../use-fit-menu';
import { OrchConfigDialog } from './OrchSettings';
import { STATUS_LABEL, settled, waitMark } from './Board';
import { isNewlyFinished, missingReport, reportsOf, unreadIn, useReadMap } from './report-read';
import { orchCall, pickProject, pickTask, shownTask, useBoard, useOrchView, type Board, type OrchTask, type Orchestrator, type OrchState } from './store';
import { ProjectList } from './ProjectPanel';
import { createPortal } from 'react-dom';

type Props = { state: OrchState | null; selected: string; compact: boolean; onSelect(id: string): void; report(cause: unknown): void };
type MenuTarget = { x: number; y: number; id: string };
const initials = (name: string) => (name.length > 1 ? name[0] + name[name.length - 1] : name).toUpperCase();
export const newOrchestrator = () => dispatchEvent(new Event('ade:orch-new'));
// The conversation's header (OrchestrationView.tsx) opens the same settings as the row's menu.
export const openOrchConfig = (id: string) => dispatchEvent(new CustomEvent('ade:orch-config', { detail: id }));

const OPEN = ['active', 'waiting'];
// One mark for where a task stands: a runner of it that needs the user first, then whether one is working on it.
function taskMark(board: Board, task: OrchTask): { icon?: IconName; tone: string; label: string } {
  const runners = board.runners.filter(runner => task.runnerIds.includes(runner.id));
  if (runners.some(runner => runner.approvals || runner.asked || runner.status === 'attention')) return { icon: 'alert', tone: 'ask', label: '확인 필요' };
  // What a waiting task waits for: what only the user can do reads like a runner that needs them; a task nobody looked at is marked too.
  const wait = waitMark(task);
  if (wait) return { icon: wait.icon, tone: wait.tone, label: wait.label };
  if (task.status === 'done') return { icon: 'check', tone: 'done', label: STATUS_LABEL.done };
  if (task.status === 'failed') return { icon: 'error', tone: 'fail', label: STATUS_LABEL.failed };
  if (task.status === 'cancelled') return { icon: 'x', tone: 'rest', label: STATUS_LABEL.cancelled };
  return { tone: runners.some(runner => runner.status === 'working') ? 'work' : task.status === 'waiting' ? 'wait' : 'active', label: STATUS_LABEL[task.status] };
}
function TaskRows({ orchId, board, selected, project }: { orchId: string; board: Board; selected: string; project: string }) {
  const [showClosed, setShowClosed] = useState(false), read = useReadMap();
  const open = board.tasks.filter(task => OPEN.includes(task.status)), closed = board.tasks.filter(task => !OPEN.includes(task.status)).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  // What finished since the user last looked stays in sight while the finished ones are folded.
  const fresh = closed.filter(task => isNewlyFinished(read, board.id, task));
  const row = (task: OrchTask) => {
    const mark = taskMark(board, task), done = task.steps.filter(settled).length, heads = reportsOf(board, task), unread = unreadIn(read, board.id, heads), none = missingReport(board, task), fresh = isNewlyFinished(read, board.id, task);
    return <li key={task.id}><button type="button" className="orch-side-task" data-tone={mark.tone} data-new={fresh || undefined} aria-current={(task.id === selected && !project) || undefined} title={`${task.title}\n${mark.label}`} onClick={() => pickTask(orchId, task.id)}>
      <span className="orch-side-mark" aria-label={mark.label}>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}</span>
      <span className="orch-side-title">{task.title}</span>
      {fresh && <i className="orch-fresh-dot" role="img" aria-label="새로 끝난 작업" />}
      {task.steps.length > 0 && !task.closedAt && <small>{done}/{task.steps.length}</small>}
      {heads.length > 0 && <span className="orch-rbadge" data-unread={unread > 0 || undefined} title={unread ? `읽지 않은 보고서 ${unread}개` : `보고서 ${heads.length}개`}><Icon name="file" size={11} />{heads.length}{unread > 0 && <i aria-label={`읽지 않음 ${unread}`} />}</span>}
      {none && <span className="orch-rbadge" data-missing="" title="보고서 없음" aria-label="보고서 없음"><Icon name="file" size={11} /></span>}
    </button></li>;
  };
  return <div className="orch-side-tasks" role="group" aria-label="작업">
    {open.length > 0 && <ul>{open.map(row)}</ul>}
    {!board.tasks.length && <p className="orch-side-empty">작업이 아직 없어요</p>}
    {closed.length > 0 && <>
      <button type="button" className="orch-archived-head orch-side-closed" aria-expanded={showClosed} onClick={() => setShowClosed(value => !value)}><Icon name={showClosed ? 'chevronDown' : 'chevronRight'} size={12} />끝난 작업<small className="group-count">{closed.length}</small>{fresh.length > 0 && <span className="orch-fresh" aria-label={`새로 끝난 작업 ${fresh.length}개`}>새로 {fresh.length}</span>}</button>
      {(showClosed || fresh.length > 0) && <ul>{(showClosed ? closed : fresh).map(row)}</ul>}
    </>}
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
      {entry(item.archivedAt ? 'restore' : 'archive', item.archivedAt ? '보관 해제' : '보관', () => void orchCall('orch/update', { id: item.id, archived: !item.archivedAt }).catch(report))}
      <hr />
      {entry('trash', '삭제', onDelete)}
    </div></>;
}

export function OrchestratorList({ state, selected, compact, onSelect, report }: Props) {
  const all = state?.orchestrators ?? [], live = all.filter(item => !item.archivedAt), archived = all.filter(item => item.archivedAt);
  const current = live.find(item => item.id === selected)?.id ?? live[0]?.id ?? '';
  const board = useBoard(current || undefined, state, true), view = useOrchView();
  const task = shownTask(board, view.picked[current]), project = view.place[current] ?? '';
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
    if (event.key === 'Enter' || event.key === ' ') { if (!item.archivedAt) onSelect(item.id); }
    else if (event.key === 'F2' && !item.archivedAt) rename(item);
    else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { openMenu(event, item.id); return; }
    else return;
    event.preventDefault();
  };
  // What the row says first: something waits on the user, then reports not read (a count, like a chat app), then work that finished since they looked.
  const mark = (item: Orchestrator) => item.needs > 0 || item.status === 'attention'
    ? <span className="question-alert" role="img" aria-label="확인 필요"><Icon name="alert" size={15} /></span>
    : <>{(item.unread?.reports ?? 0) > 0 && <em className="orch-unread-count" aria-label={`읽지 않은 보고서 ${item.unread!.reports}개`}>{item.unread!.reports}</em>}
      {!item.unread?.reports && (item.unread?.tasks ?? 0) > 0 && <i className="orch-fresh-dot" role="img" aria-label={`새로 끝난 작업 ${item.unread!.tasks}개`} />}
      {item.active > 0 && <em aria-label={`진행 중 ${item.active}개`}>{item.active}</em>}</>;
  const target = menu && all.find(item => item.id === menu.id), configured = live.find(item => item.id === configuring);
  return <>
    <div className="folders orch-list" role="list" aria-label="오케스트레이터">
      {live.map(item => compact
        ? <div key={item.id} role="listitem" tabIndex={0} aria-current={item.id === current} className={`rail-item ${item.id === current ? 'active' : ''}`} title={item.title} data-agent-state={item.status === 'working' ? 'working' : undefined}
          onClick={() => onSelect(item.id)} onKeyDown={event => keys(event, item)} onContextMenu={event => openMenu(event, item.id)}>
          <span className="rail-initial">{initials(item.title)}</span>
          {(item.needs > 0 || item.status === 'attention') ? <span className="question-alert rail-alert" role="img" aria-label="확인 필요"><Icon name="alert" size={15} /></span>
            : (item.unread?.reports ?? 0) > 0 ? <em className="orch-unread-count rail-count" aria-label={`읽지 않은 보고서 ${item.unread!.reports}개`}>{item.unread!.reports}</em>
            : (item.unread?.tasks ?? 0) > 0 && <i className="orch-fresh-dot rail-new" role="img" aria-label={`새로 끝난 작업 ${item.unread!.tasks}개`} />}
        </div>
        : <section key={item.id} role="listitem" className={`folder ${item.id === current ? 'active' : ''}`}>
          <div tabIndex={0} aria-current={item.id === current} className="folder-head" data-agent-state={item.status === 'working' ? 'working' : undefined}
            onClick={() => { setFolded(previous => { if (!previous.has(item.id)) return previous; const next = new Set(previous); next.delete(item.id); return next; }); onSelect(item.id); }} onDoubleClick={() => rename(item)} onKeyDown={event => keys(event, item)} onContextMenu={event => openMenu(event, item.id)}>
            <button type="button" tabIndex={-1} className="folder-chevron" aria-label={folded.has(item.id) ? '작업 펼치기' : '작업 접기'} aria-expanded={item.id === current && !folded.has(item.id)}
              onClick={event => { event.stopPropagation(); if (item.id !== current) { setFolded(previous => { const next = new Set(previous); next.delete(item.id); return next; }); onSelect(item.id); } else setFolded(previous => { const next = new Set(previous); if (!next.delete(item.id)) next.add(item.id); return next; }); }}>
              <Icon name={item.id === current && !folded.has(item.id) ? 'chevronDown' : 'chevronRight'} size={14} /></button>
            <span className="folder-icon"><Icon name={item.agent} size={15} /></span>
            <span className="folder-name" data-tip-overflow="">{item.title}</span>
            {item.status === 'working' && <i className="orch-working" aria-label="작업 중" />}
            {mark(item)}
            <span className="folder-actions"><button tabIndex={-1} aria-label="메뉴" title="메뉴" onClick={event => openMenu(event, item.id)}><Icon name="more" size={14} /></button></span>
          </div>
          {item.id === current && !folded.has(item.id) && board && <TaskRows orchId={item.id} board={board} selected={task?.id ?? ''} project={project} />}
        </section>)}
      {!compact && board && board.projects.length > 0 && <ProjectList board={board} selected={project} onSelect={root => pickProject(current, root)} />}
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
