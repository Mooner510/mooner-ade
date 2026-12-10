// The sidebar in the scheduler mode: every Command, what runs of it now and how its last run ended. Picking one opens it beside (SchedulerView).
// Like the project tree: the arrow keys move between the rows, and a right click (or the menu key) gives a Command's run, open and edit.
import { useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { closeAll, PopupMenu, type MenuEntry } from '../GitMenu';
import { Icon, type IconName } from '../Icon';
import { quickRun } from './QuickRun';
import { schedReport } from './RunControl';
import { editCommand } from './SchedulerView';
import { KIND_ICON, KIND_LABEL, schedEditable, schedInboxable, schedRunnable, needsLook, runLabel, unseenOf, type Command, type SchedState } from './store';

const MARK: Record<string, { icon?: IconName; tone: string }> = { failed: { icon: 'error', tone: 'fail' }, timeout: { icon: 'error', tone: 'fail' }, done: { icon: 'check', tone: 'done' }, attention: { icon: 'alert', tone: 'warn' } };

// Up and down (Home, End) move the focus along the rows.
function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.sched-list-row')], at = rows.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : -2;
  if (next === -2 || at < 0) return;
  event.preventDefault();
  rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
}

export function SchedulerList({ state, selected, compact, onSelect }: { state: SchedState | null; selected: string; compact: boolean; onSelect(id: string): void }) {
  const commands = state?.commands ?? [], waiting = unseenOf(state);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[]; from: HTMLElement } | null>(null);
  // Closing the menu gives the focus back to the row it was opened from, so the keyboard can go on.
  const closeMenu = () => { const from = menu?.from; setMenu(null); if (from?.isConnected) requestAnimationFrame(() => from.focus()); };
  const openMenu = (command: Command) => (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    const summary = state?.summary[command.id], running = summary?.running ?? 0;
    const verb = command.kind === 'service' ? running ? '끄기' : '켜기' : running && !command.once?.concurrent ? '멈추기' : '실행';
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect(), mouse = 'clientX' in event && event.clientX ? event : null;
    setMenu({ x: mouse ? mouse.clientX : box.left + 24, y: mouse ? mouse.clientY : box.bottom, from: event.currentTarget as HTMLElement, items: [
      { header: command.name },
      schedRunnable && { label: verb, icon: running && command.kind !== 'service' && !command.once?.concurrent ? 'stop' : 'play', run: () => void quickRun(command, summary).catch(schedReport) },
      { label: '열기', icon: 'arrowRight', run: () => onSelect(command.id) },
      schedEditable && { label: '편집', icon: 'edit', run: () => { onSelect(command.id); editCommand(command.id); } }
    ] });
  };
  return <ul className="sched-list" aria-label="Command" onKeyDown={moveFocus}>
    <li><button type="button" className="sched-list-row sched-list-all" aria-current={!selected || undefined} title="모든 Command" onClick={() => onSelect('')}>
      <Icon name="layers" size={14} />{!compact && <span>모든 Command</span>}{!compact && <small>{commands.length}</small>}
    </button></li>
    {schedInboxable && <li><button type="button" className="sched-list-row sched-list-inbox" aria-current={selected === 'inbox' || selected.startsWith('report:') || undefined} title={`받은 보고${waiting ? `, 결정 기다림 ${waiting}건` : ''}`} onClick={() => onSelect('inbox')}>
      <span className="sched-icon-dot"><Icon name="bell" size={14} />{waiting > 0 && <i className="sched-unseen" aria-label={`결정 기다림 ${waiting}건`} />}</span>{!compact && <span className="sched-list-name">받은 보고</span>}{!compact && waiting > 0 && <small>{waiting}</small>}
    </button></li>}
    {commands.map(command => {
      const summary = state!.summary[command.id], running = summary?.running ?? 0, last = summary?.last?.status, look = last && needsLook(last, summary?.last?.outcome) && summary?.last?.pending, mark = running ? { tone: 'work' } as { icon?: IconName; tone: string } : look ? MARK.attention : last ? MARK[last] : undefined;
      return <li key={command.id}><button type="button" className="sched-list-row" aria-current={command.id === selected || undefined} title={`${command.name}\n${KIND_LABEL[command.kind]}${summary?.unseen ? `, 결정 기다림 ${summary.unseen}건` : ''}${running ? `, 실행 중 ${running}개` : last ? `, 마지막: ${runLabel(last, summary?.last?.outcome, summary?.last?.ask !== undefined && !summary?.last?.pending)}` : ''}`}
        onClick={() => onSelect(command.id)} onContextMenu={openMenu(command)} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(command)(event); }}>
        <span className="sched-icon-dot"><Icon name={(command.icon || KIND_ICON[command.kind]) as IconName} size={14} />{(summary?.unseen ?? 0) > 0 && <i className="sched-unseen" aria-label={`확인 필요 ${summary!.unseen}개`} />}</span>
        {!compact && <span className="sched-list-name">{command.name}</span>}
        {!compact && (command.children?.length ?? 0) > 0 && <small>{command.children!.length}</small>}
        {mark && <span className="sched-list-mark" data-tone={mark.tone}>{mark.icon ? <Icon name={mark.icon} size={11} /> : <i className="sched-dot" data-tone="work" />}{running > 1 && !compact && <small>{running}</small>}</span>}
      </button></li>;
    })}
    {(state?.inline ?? []).length > 0 && <li className="sched-list-group">{!compact && <small>인라인 플러그인</small>}</li>}
    {(state?.inline ?? []).map(item => <li key={item.id}><button type="button" className="sched-list-row" aria-current={`inline:${item.id}` === selected || undefined} title={`${item.name}\n인라인 플러그인`} onClick={() => onSelect(`inline:${item.id}`)}>
      <Icon name="code" size={14} />{!compact && <span className="sched-list-name">{item.name}</span>}
    </button></li>)}
    {menu && createPortal(<PopupMenu x={menu.x} y={menu.y} label="Command 메뉴" items={closeAll(menu.items, closeMenu)} onClose={closeMenu} />, document.body)}
  </ul>;
}
