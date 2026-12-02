// The sidebar in the orchestration mode (docs/ORCHESTRATOR.md): the orchestrators, where the projects are in the ADE mode. It uses the project rows'
// own markup, so both lists look and behave alike. A row shows how many of its tasks are running and what waits on the user.
import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../Icon';
import { QuickInput, type QuickRequest } from '../QuickInput';
import { menuKeys, useFitMenu } from '../use-fit-menu';
import { OrchConfigDialog } from './OrchSettings';
import { orchCall, type Orchestrator, type OrchState } from './store';
import { createPortal } from 'react-dom';

type Props = { state: OrchState | null; selected: string; compact: boolean; onSelect(id: string): void; report(cause: unknown): void };
type MenuTarget = { x: number; y: number; id: string };
const initials = (name: string) => (name.length > 1 ? name[0] + name[name.length - 1] : name).toUpperCase();
export const newOrchestrator = () => dispatchEvent(new Event('ade:orch-new'));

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
  const [menu, setMenu] = useState<MenuTarget | null>(null), [showArchived, setShowArchived] = useState(false), [configuring, setConfiguring] = useState('');
  const [quick, setQuick] = useState<{ key: number; request: QuickRequest } | null>(null);
  const rename = (item: Orchestrator) => void new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'input', title: '이름 바꾸기', initial: item.title, resolve } }; }))
    .then(title => { if (title?.trim() && title.trim() !== item.title) return orchCall('orch/update', { id: item.id, title: title.trim() }); }).catch(report);
  // Deleting takes the conversation and the ledger with it, so it asks first.
  const remove = (item: Orchestrator) => void new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title: `"${item.title}"의 대화와 기록을 지울까요?`, items: [{ id: 'yes', label: '확인' }, { id: 'no', label: '취소' }], resolve } }; }))
    .then(choice => { if (choice === 'yes') return orchCall('orch/delete', { id: item.id }); }).catch(report);
  const openMenu = (event: React.MouseEvent | React.KeyboardEvent, id: string) => {
    event.preventDefault(); event.stopPropagation();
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
  const mark = (item: Orchestrator) => item.needs > 0 || item.status === 'attention'
    ? <span className="question-alert" role="img" aria-label="확인 필요"><Icon name="alert" size={15} /></span>
    : item.active > 0 ? <em aria-label={`진행 중 ${item.active}개`}>{item.active}</em> : null;
  const target = menu && all.find(item => item.id === menu.id), configured = live.find(item => item.id === configuring);
  return <>
    <div className="folders orch-list" role="list" aria-label="오케스트레이터">
      {live.map(item => compact
        ? <div key={item.id} role="listitem" tabIndex={0} aria-current={item.id === current} className={`rail-item ${item.id === current ? 'active' : ''}`} title={item.title} data-agent-state={item.status === 'working' ? 'working' : undefined}
          onClick={() => onSelect(item.id)} onKeyDown={event => keys(event, item)} onContextMenu={event => openMenu(event, item.id)}>
          <span className="rail-initial">{initials(item.title)}</span>
          {(item.needs > 0 || item.status === 'attention') && <span className="question-alert rail-alert" role="img" aria-label="확인 필요"><Icon name="alert" size={15} /></span>}
        </div>
        : <section key={item.id} role="listitem" className={`folder ${item.id === current ? 'active' : ''}`}>
          <div tabIndex={0} aria-current={item.id === current} className="folder-head" data-agent-state={item.status === 'working' ? 'working' : undefined}
            onClick={() => onSelect(item.id)} onDoubleClick={() => rename(item)} onKeyDown={event => keys(event, item)} onContextMenu={event => openMenu(event, item.id)}>
            <span className="folder-icon"><Icon name={item.agent} size={15} /></span>
            <span className="folder-name" data-tip-overflow="">{item.title}</span>
            {item.status === 'working' && <i className="orch-working" aria-label="작업 중" />}
            {mark(item)}
            <span className="folder-actions"><button tabIndex={-1} aria-label="메뉴" title="메뉴" onClick={event => openMenu(event, item.id)}><Icon name="more" size={14} /></button></span>
          </div>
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
