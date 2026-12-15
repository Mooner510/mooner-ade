// The sidebar in the scheduler mode: home (what waits for the person), the issue DBs, the workflows. Picking one opens it beside (SchedulerView).
// Like the project tree: the arrow keys move between the rows, and a right click (or the menu key) gives a workflow's run, open and edit.
import { useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { closeAll, PopupMenu, type MenuEntry } from '../GitMenu';
import { Icon, IconButton, type IconName } from '../Icon';
import { quickRun } from './QuickRun';
import { schedReport } from './RunControl';
import { editWorkflow, newDb, newWorkflow } from './SchedulerView';
import { needsOf, pageOf, schedEditable, schedRunnable, STATUS_LABEL, workflowIcon, type SchedState, type Workflow } from './store';

const MARK: Record<string, { icon?: IconName; tone: string }> = { failed: { icon: 'error', tone: 'fail' }, timeout: { icon: 'error', tone: 'fail' }, done: { icon: 'check', tone: 'done' }, asking: { icon: 'info', tone: 'warn' } };

// Up and down (Home, End) move the focus along the rows.
function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.sched-list-row')], at = rows.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : -2;
  if (next === -2 || at < 0) return;
  event.preventDefault();
  rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
}

export function SchedulerList({ state, selected, compact, onSelect }: { state: SchedState | null; selected: string; compact: boolean; onSelect(id: string): void }) {
  const workflows = state?.workflows ?? [], dbs = state?.dbs ?? [], waiting = needsOf(state), page = pageOf(selected);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[]; from: HTMLElement } | null>(null);
  // Closing the menu gives the focus back to the row it was opened from, so the keyboard can go on.
  const closeMenu = () => { const from = menu?.from; setMenu(null); if (from?.isConnected) requestAnimationFrame(() => from.focus()); };
  const openMenu = (workflow: Workflow) => (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    const summary = state?.summary[workflow.id], running = summary?.running ?? 0;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect(), mouse = 'clientX' in event && event.clientX ? event : null;
    setMenu({ x: mouse ? mouse.clientX : box.left + 24, y: mouse ? mouse.clientY : box.bottom, from: event.currentTarget as HTMLElement, items: [
      { header: workflow.name },
      schedRunnable && { label: running && !workflow.settings.concurrent ? '멈추기' : '실행', icon: running && !workflow.settings.concurrent ? 'stop' : 'play', run: () => void quickRun(workflow, summary).catch(schedReport) },
      { label: '열기', icon: 'arrowRight', run: () => onSelect(`wf:${workflow.id}`) },
      schedEditable && { label: '편집', icon: 'edit', run: () => { onSelect(`wf:${workflow.id}`); editWorkflow(workflow.id); } }
    ] });
  };
  const head = (label: string, onAdd: () => void, addLabel: string) => <li className="sched-list-group">{!compact && <small>{label}</small>}{!compact && schedEditable && <IconButton icon="plus" label={addLabel} onClick={onAdd} />}</li>;
  return <ul className="sched-list" aria-label="스케줄러" onKeyDown={moveFocus}>
    <li><button type="button" className="sched-list-row sched-list-all" aria-current={page.kind === 'home' || undefined} title={`홈${waiting ? `, 할 일 ${waiting}개` : ''}`} onClick={() => onSelect('')}>
      <span className="sched-icon-dot"><Icon name="layers" size={14} />{compact && waiting > 0 && <i className="sched-unseen" aria-label={`할 일 ${waiting}개`} />}</span>{!compact && <span className="sched-list-name">홈</span>}{!compact && waiting > 0 && <small>{waiting}</small>}
    </button></li>
    {head('이슈 DB', newDb, '새 이슈 DB')}
    {dbs.map(db => <li key={db.id}><button type="button" className="sched-list-row" aria-current={(page.kind === 'db' && page.id === db.id) || undefined} title={`${db.name}\n이슈 ${db.count}개${db.mine ? `, 내 차례 ${db.mine}개` : ''}`} onClick={() => onSelect(`db:${db.id}`)}>
      <span className="sched-icon-dot">{db.icon ? <span className="sched-db-emoji" aria-hidden="true">{db.icon}</span> : <Icon name="tag" size={14} />}{db.failed > 0 && <i className="sched-unseen" aria-label={`실행 실패 ${db.failed}개`} />}</span>
      {!compact && <span className="sched-list-name">{db.name}</span>}
      {!compact && (db.mine > 0 ? <small className="sched-list-mine">{db.mine}</small> : <small>{db.count}</small>)}
    </button></li>)}
    {head('워크플로', newWorkflow, '새 워크플로')}
    {workflows.map(workflow => {
      const summary = state!.summary[workflow.id], running = summary?.running ?? 0, last = summary?.last?.status;
      const mark = summary?.asking ? MARK.asking : running ? { tone: 'work' } as { icon?: IconName; tone: string } : last ? MARK[last] : undefined;
      return <li key={workflow.id}><button type="button" className="sched-list-row" aria-current={(page.kind === 'workflow' && page.id === workflow.id) || undefined}
        title={`${workflow.name}${summary?.asking ? `, 답 기다림 ${summary.asking}개` : ''}${running ? `, 실행 중 ${running}개` : last ? `, 마지막: ${STATUS_LABEL[last]}` : ''}`}
        onClick={() => onSelect(`wf:${workflow.id}`)} onContextMenu={openMenu(workflow)} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(workflow)(event); }}>
        <Icon name={workflowIcon(workflow) as IconName} size={14} />
        {!compact && <span className="sched-list-name">{workflow.name}</span>}
        {mark && <span className="sched-list-mark" data-tone={mark.tone}>{mark.icon ? <Icon name={mark.icon} size={11} /> : <i className="sched-dot" data-tone="work" />}{running > 1 && !compact && <small>{running}</small>}</span>}
      </button></li>;
    })}
    {menu && createPortal(<PopupMenu x={menu.x} y={menu.y} label="워크플로 메뉴" items={closeAll(menu.items, closeMenu)} onClose={closeMenu} />, document.body)}
  </ul>;
}
