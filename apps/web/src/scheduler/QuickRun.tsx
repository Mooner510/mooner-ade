// Quick run (docs/SCHEDULER.md "빠른 실행"): a workflow's button wherever the user placed it. A bar (top, status), the sidebar, the chat composer and
// a pane header get a small button; the button board (on the scheduler screen, the one place a phone shows them) and floating widgets get a tile.
// What is placed where is the server's (placements.js), so every window and device shows the same; a project's workflow shows only while that
// project is open.
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { closeAll, PopupMenu, type MenuEntry } from '../GitMenu';
import { Icon, IconButton, type IconName } from '../Icon';
import type { PaletteEntry } from '../palette';
import { toast } from '../toast';
import { useOrchOn } from '../orchestration/store';
import { RunControl, schedReport, useNow } from './RunControl';
import { statusChip } from './SchedulerView';
import {
  schedCall, schedEditable, schedHere, schedRunnable, schedSnapshot, STATUS_LABEL, useScheduler, visibleIn, when, WHERE_LABEL, workflowIcon,
  type Corner, type Placement, type SchedState, type Summary, type Where, type Workflow
} from './store';

// Shows a workflow on the scheduler screen (main.tsx switches to it).
export const showWorkflow = (id: string) => dispatchEvent(new CustomEvent('ade:sched-show', { detail: `wf:${id}` }));
const iconOf = (workflow: Workflow) => workflowIcon(workflow) as IconName;
// A placed workflow's button.
type Item = { placement: Placement; workflow: Workflow; summary?: Summary };
export function placed(state: SchedState | null, where: Where, roots: readonly string[]): Item[] {
  if (!state) return [];
  const workflows = new Map(state.workflows.map(workflow => [workflow.id, workflow]));
  return (state.placements ?? []).filter(item => item.where === where).sort((a, b) => a.order - b.order).flatMap((placement): Item[] => {
    const workflow = workflows.get(placement.ref);
    return workflow && visibleIn(workflow, roots) ? [{ placement, workflow, summary: state.summary[workflow.id] }] : [];
  });
}

// Runs a workflow the way its button does: one that runs and may not run twice stops, one cooling down says how long.
export async function quickRun(workflow: Workflow, summary?: Summary) {
  if ((summary?.running ?? 0) > 0 && !workflow.settings.concurrent) return schedCall('sched/stop', { id: workflow.id });
  return schedCall('sched/run', { id: workflow.id });
}

// The right-click menu of a placed button.
function useItemMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const close = () => setMenu(null);
  return {
    open: (item: Item, extra: MenuEntry[] = []) => (event: ReactMouseEvent) => {
      event.preventDefault(); event.stopPropagation();
      const { workflow, placement } = item;
      setMenu({ x: event.clientX, y: event.clientY, items: [
        { header: workflow.name },
        ...extra,
        { label: '스케줄러에서 열기', icon: 'clock', run: () => showWorkflow(workflow.id) },
        schedEditable && { label: `${WHERE_LABEL[placement.where]}에서 빼기`, icon: 'x', run: () => void schedCall('sched/placement/delete', { id: placement.id }).catch(schedReport) }
      ] });
    },
    menu: menu && createPortal(<PopupMenu x={menu.x} y={menu.y} label="빠른 실행 메뉴" items={closeAll(menu.items, close)} onClose={close} />, document.body)
  };
}

// One small button: the workflow's icon (its name too, unless `iconOnly`), the state on it.
function QuickButton({ item, iconOnly, onMenu }: { item: Item; iconOnly: boolean; onMenu(event: ReactMouseEvent): void }) {
  const { workflow, summary } = item, [busy, setBusy] = useState(false);
  const running = summary?.running ?? 0, now = useNow(Boolean(summary?.cooldownUntil));
  const left = summary?.cooldownUntil ? Math.max(0, Math.ceil((summary.cooldownUntil - now) / 1000)) : 0;
  const held = running > 0 && !workflow.settings.concurrent;
  const last = summary?.last && summary.last.status !== 'running' ? summary.last.status : undefined;
  const tip = held ? `${workflow.name}: 실행 중, 눌러서 멈추기` : left > 0 ? `${workflow.name}: 쿨다운 ${left}초 남음` : `${workflow.name} 실행${last ? ` (마지막: ${STATUS_LABEL[last]})` : ''}`;
  const click = () => { setBusy(true); void quickRun(workflow, summary).catch(schedReport).finally(() => setBusy(false)); };
  return <button type="button" className="quick-run" data-on={running > 0 || undefined} data-last={last === 'failed' || last === 'timeout' ? 'fail' : summary?.asking ? 'warn' : undefined}
    aria-label={tip} data-tip={tip} disabled={!schedRunnable || busy || (left > 0 && !held)} onClick={click} onContextMenu={onMenu}>
    <span className="quick-run-icon">{held ? <Icon name="stop" size={12} /> : <Icon name={iconOf(workflow)} size={13} />}{running > 0 && !held && <i className="quick-run-live" aria-hidden="true" />}</span>
    {!iconOnly && <span className="quick-run-name">{workflow.name}</span>}
    {left > 0 && !held ? <em className="quick-run-badge">{left}초</em> : running > 1 ? <em className="quick-run-badge">{running}</em> : null}
  </button>;
}

// The buttons placed in one bar. `iconOnly` where room is short (a pane header).
export function QuickBar({ state, where, roots, iconOnly = false, className = '' }: { state: SchedState | null; where: Where; roots: readonly string[]; iconOnly?: boolean; className?: string }) {
  const items = placed(state, where, roots), menu = useItemMenu();
  if (!items.length) return null;
  return <span className={`quick-bar quick-${where} ${className}`} role="group" aria-label="빠른 실행">
    {items.map(item => <QuickButton key={item.placement.id} item={item} iconOnly={iconOnly} onMenu={menu.open(item)} />)}
    {menu.menu}
  </span>;
}

// The project a pane belongs to (Workspace.tsx provides it): a chat composer and a pane header show that project's buttons with the global ones.
export const SchedRootContext = createContext('');
export function PaneQuickBar({ where }: { where: 'composer' | 'pane' }) {
  const root = useContext(SchedRootContext), { state } = useScheduler(false), roots = useMemo(() => [root], [root]);
  if (!root || !schedHere) return null;
  return <QuickBar state={state} where={where} roots={roots} iconOnly={where === 'pane'} />;
}

// A tile's body (the board, a widget): the name, then the last run and the control on one line (the control at the right, as on a card).
function Tile({ item, children }: { item: Item; children?: ReactNode }) {
  const { workflow, summary } = item;
  return <div className="quick-tile-body">
    <span className="quick-tile-name"><Icon name={iconOf(workflow)} size={14} /><b>{workflow.name}</b>{children}</span>
    <div className="quick-tile-foot">
      <small className="quick-tile-state">{summary?.last ? <>{statusChip(summary.last.status)} {when(summary.last.startedAt)}</> : '워크플로'}</small>
      <RunControl workflow={workflow} summary={summary} size="small" />
    </div>
  </div>;
}

// ---- the button board (the scheduler screen's top, and the phone's only place for them) ----
const SIZES: [number, number][] = [[1, 1], [2, 1], [3, 1], [4, 1], [1, 2], [2, 2], [4, 2], [2, 3], [4, 3]];
export function ButtonBoard({ state, roots, mobile }: { state: SchedState; roots: readonly string[]; mobile: boolean }) {
  const items = placed(state, 'board', roots), menu = useItemMenu();
  const move = (index: number, step: number) => {
    const ids = items.map(item => item.placement.id), [moved] = ids.splice(index, 1);
    ids.splice(index + step, 0, moved);
    void schedCall('sched/placement/reorder', { where: 'board', ids }).catch(schedReport);
  };
  const resize = (placement: Placement, w: number, h: number) => void schedCall('sched/placement/upsert', { placement: { id: placement.id, w, h } }).catch(schedReport);
  if (!items.length && !mobile) return null;
  return <section className="sched-section quick-board-wrap" aria-label="버튼 보드">
    <header className="sched-overview-head"><h2>버튼 보드</h2></header>
    {!items.length ? <p className="sched-empty">PC에서 워크플로 설정의 "버튼 위치"로 버튼 보드를 고르면 여기에 놓입니다.</p>
      : <div className="quick-board">{items.map((item, index) => {
        const w = Math.min(item.placement.w ?? 1, mobile ? 2 : 4), h = item.placement.h ?? 1;
        const extra: MenuEntry[] = schedEditable ? [
          { label: '크기', icon: 'maximize', items: SIZES.map(([sw, sh]) => ({ label: `${sw} x ${sh}`, radio: true, checked: (item.placement.w ?? 1) === sw && h === sh, run: () => resize(item.placement, sw, sh) })) },
          index > 0 && { label: '앞으로', icon: 'arrowLeft', run: () => move(index, -1) },
          index < items.length - 1 && { label: '뒤로', icon: 'arrowRight', run: () => move(index, 1) }
        ] : [];
        const open = menu.open(item, extra);
        return <article key={item.placement.id} className="quick-tile" style={{ gridColumn: `span ${w}`, gridRow: `span ${h}` } as CSSProperties} data-on={(item.summary?.running ?? 0) > 0 || undefined} onContextMenu={open}>
          <Tile item={item}><span className="spacer" /><IconButton icon="more" label="버튼 메뉴" onClick={event => open(event)} /></Tile>
        </article>;
      })}</div>}
    {menu.menu}
  </section>;
}

// ---- floating widgets: over the ADE and orchestration screens (the scheduler screen has the board), dragged by their head, resized from the corner,
// folded to the head. Each keeps to the window corner it was left nearest and snaps to an edge it is dropped close to; all of them hide at once. ----
type Box = { x: number; y: number; w: number; h: number };
const HEAD = 30, SNAP = 24, EDGE = 8;
const clampBox = (box: Box, shown: number): Box => {
  const w = Math.min(box.w, innerWidth - 8), h = Math.min(box.h, innerHeight - 8);
  return { w, h, x: Math.max(0, Math.min(box.x, innerWidth - w)), y: Math.max(0, Math.min(box.y, innerHeight - Math.min(shown, h))) };
};
// The box on screen: the offsets count from the saved corner's two edges (`shown`: the height drawn, the head only when folded).
const boxOf = (placement: Placement, shown: (h: number) => number): Box => {
  const w = placement.w ?? 220, h = placement.h ?? 104, corner = placement.corner ?? 'tl', x = placement.x ?? 16, y = placement.y ?? 40;
  return clampBox({ w, h, x: corner[1] === 'r' ? innerWidth - x - w : x, y: corner[0] === 'b' ? innerHeight - y - shown(h) : y }, shown(h));
};
// Where a box was let go, as the nearest corner and the offsets from it; one dropped within SNAP of an edge sits EDGE from it.
const anchorOf = (box: Box, shown: number) => {
  const right = box.x + box.w / 2 > innerWidth / 2, bottom = box.y + shown / 2 > innerHeight / 2;
  const snap = (value: number) => value < SNAP ? EDGE : Math.round(value);
  return { corner: `${bottom ? 'b' : 't'}${right ? 'r' : 'l'}` as Corner, x: snap(right ? innerWidth - box.x - box.w : box.x), y: snap(bottom ? innerHeight - box.y - shown : box.y) };
};

// Hiding widgets without taking them off (this device's choice, kept in the browser): a widget's X hides that one, the status bar's switch and the
// palette hide every widget, or bring back all that are hidden. Taking one off for good is its menu's "떠 있는 위젯에서 빼기" or the workflow's settings.
type Hidden = { all: boolean; ids: string[] };
const HIDE_KEY = 'ade.sched.widgetsHidden';
let hidden: Hidden = (() => { try { const value = JSON.parse(localStorage.getItem(HIDE_KEY) ?? 'null'); return value && typeof value.all === 'boolean' && Array.isArray(value.ids) ? value : { all: false, ids: [] }; } catch { return { all: false, ids: [] }; } })();
const hideWatchers = new Set<() => void>();
const setHidden = (next: Hidden) => {
  hidden = next;
  try { localStorage.setItem(HIDE_KEY, JSON.stringify(next)); } catch { /* private mode: for this window only */ }
  hideWatchers.forEach(watch => watch());
};
const anyHidden = () => hidden.all || hidden.ids.length > 0;
export const hideWidget = (id: string) => setHidden({ ...hidden, ids: [...new Set([...hidden.ids, id])] });
// Brings every hidden one back when any is hidden, hides them all otherwise.
export const toggleWidgets = () => setHidden(anyHidden() ? { all: false, ids: [] } : { all: true, ids: [] });
export const useWidgetsHidden = () => useSyncExternalStore(watch => { hideWatchers.add(watch); return () => hideWatchers.delete(watch); }, () => hidden);
export const widgetsAreHidden = () => anyHidden();
// The status bar's switch, while any widget is placed for the open projects.
export function WidgetToggle({ state, roots }: { state: SchedState | null; roots: readonly string[] }) {
  const now = useWidgetsHidden(), items = placed(state, 'widget', roots);
  if (!items.length) return null;
  const out = now.all ? items.length : items.filter(item => now.ids.includes(item.placement.id)).length;
  return <IconButton icon="eye" label={out ? `위젯 보이기 (${out}개 숨김)` : '위젯 숨기기'} className="quick-widget-toggle" data-off={out > 0 || undefined} aria-pressed={out === 0} onClick={toggleWidgets} />;
}

function Widget({ item, onMenu }: {item: Item; onMenu: (extra?: MenuEntry[]) => (event: ReactMouseEvent) => void }) {
  const { placement } = item, [live, setLive] = useState<Box | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => { const fit = () => redraw(value => value + 1); addEventListener('resize', fit); return () => removeEventListener('resize', fit); }, []);
  const folded = placement.folded === true, shown = (h: number) => folded ? HEAD : h;
  const saved = boxOf(placement, shown);
  const box = live ? clampBox(live, shown(live.h)) : saved;
  const save = (change: Partial<Placement>) => void schedCall('sched/placement/upsert', { placement: { id: placement.id, ...change } }).catch(schedReport);
  // Pointer capture on the grabbed part: the move ends where the pointer is let go, and only then is the spot saved.
  const track = (mode: 'move' | 'size') => (event: ReactPointerEvent) => {
    if (event.button !== 0 || !schedEditable || (event.target as Element).closest('button:not(.quick-widget-grip)')) return;
    event.preventDefault();
    const target = event.currentTarget as HTMLElement, start = { px: event.clientX, py: event.clientY, ...box };
    target.setPointerCapture(event.pointerId);
    document.documentElement.classList.add('quick-dragging');
    let last: Box = box;
    const move = (pointer: PointerEvent) => {
      const dx = pointer.clientX - start.px, dy = pointer.clientY - start.py;
      const next = mode === 'move' ? { ...start, x: start.x + dx, y: start.y + dy } : { ...start, w: Math.max(140, start.w + dx), h: Math.max(44, start.h + dy) };
      last = clampBox(next, shown(next.h));
      setLive(last);
    };
    let ended = false;
    const end = () => {
      if (ended) return; ended = true;
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', end); target.removeEventListener('pointercancel', end); target.removeEventListener('lostpointercapture', end);
      document.documentElement.classList.remove('quick-dragging');
      // Both a move and a resize save the corner again: a widget grown past the middle belongs to the other side now.
      if (last.x !== saved.x || last.y !== saved.y || last.w !== saved.w || last.h !== saved.h) save({ ...anchorOf(last, shown(last.h)), w: Math.round(last.w), h: Math.round(last.h) });
      setTimeout(() => setLive(null), 300); // the saved spot arrives with the next list; until then the dragged one stays
    };
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', end); target.addEventListener('pointercancel', end); target.addEventListener('lostpointercapture', end);
  };
  return <div className="quick-widget" data-folded={folded || undefined} data-on={(item.summary?.running ?? 0) > 0 || undefined} role="group" aria-label={`${item.workflow.name} 위젯`}
    style={{ left: box.x, top: box.y, width: box.w, height: folded ? undefined : box.h }} onContextMenu={onMenu()}>
    <div className="quick-widget-head" onPointerDown={track('move')}>
      <Icon name="grip" size={12} />
      {folded ? <QuickButton item={item} iconOnly={false} onMenu={onMenu()} /> : <span className="quick-widget-title">{item.workflow.name}</span>}
      <span className="spacer" />
      {schedEditable && <IconButton icon={folded ? 'chevronDown' : 'minimize'} label={folded ? '펼치기' : '접기'} onClick={() => save({ folded: !folded })} />}
      <IconButton icon="x" label="위젯 숨기기" onClick={() => hideWidget(placement.id)} />
    </div>
    {!folded && <Tile item={item} />}
    {!folded && schedEditable && <span className="quick-widget-size" aria-hidden="true" onPointerDown={track('size')} />}
  </div>;
}
export function WidgetLayer({ state, roots }: { state: SchedState | null; roots: readonly string[] }) {
  const now = useWidgetsHidden(), menu = useItemMenu();
  const items = now.all ? [] : placed(state, 'widget', roots).filter(item => !now.ids.includes(item.placement.id));
  if (!items.length) return null;
  return <div className="quick-widgets">
    {items.map(item => <Widget key={item.placement.id} item={item} onMenu={(extra = []) => menu.open(item, extra)} />)}
    {menu.menu}
  </div>;
}

// ---- where a workflow's button is placed, on its page ----
const PLACES: Where[] = ['top', 'status', 'sidebar', 'composer', 'pane', 'board', 'widget'];
// Where each place is, said once a button sits there: the chips alone do not show it, since the button appears on other screens.
const PLACE_HINT: Record<Where, string> = {
  top: 'ADE 화면 맨 위 줄', status: 'ADE 화면 맨 아래 상태 줄', sidebar: '왼쪽 사이드바 아래', composer: 'AI 채팅 입력창 옆', pane: '탭 안 pane의 머리 줄',
  board: '스케줄러 첫 화면의 버튼 보드(폰은 이 보드로 실행)', widget: 'ADE와 오케스트레이션 화면 위에 떠 있는 작은 창'
};
// `project`: the workflow belongs to a project and shows only there.
export function Placements({ target, project, state }: { target: string; project?: boolean; state: SchedState }) {
  // With the PC's Orchestrator V1 off there is no orchestration screen to name (docs/ORCHESTRATOR.md "V1 동결").
  const orchOn = useOrchOn();
  if (!schedEditable) return null;
  const mine = (state.placements ?? []).filter(item => item.ref === target);
  const toggle = (where: Where) => {
    const here = mine.filter(item => item.where === where);
    // A widget opens at the top right under the bars, below the ones already there (and the widgets show again if they were hidden);
    // the others go last in their place.
    if (where === 'widget' && anyHidden()) setHidden({ all: false, ids: [] });
    const below = Math.max(96, ...(state.placements ?? []).filter(item => item.where === 'widget' && item.corner === 'tr' && (item.x ?? 0) < 120).map(item => (item.y ?? 0) + (item.folded ? HEAD : item.h ?? 104) + 8));
    const spot = below + 104 < innerHeight - 40 ? { x: 16, y: below } : { x: 16 + mine.length * 24, y: 96 + mine.length * 24 };
    const work = here.length && where !== 'widget' ? Promise.all(here.map(item => schedCall('sched/placement/delete', { id: item.id })))
      : schedCall('sched/placement/upsert', { placement: { ref: target, where, ...(where === 'widget' && { corner: 'tr', ...spot }) } });
    void work.then(() => toast(here.length && where !== 'widget' ? 'remove' : 'check', `${WHERE_LABEL[where]}${here.length && where !== 'widget' ? '에서 뺐습니다' : '에 놓았습니다'}`), schedReport);
  };
  const widgets = mine.filter(item => item.where === 'widget').length;
  return <section className="sched-section">
    <p className="sched-empty">고른 자리에 이 워크플로의 실행 버튼이 놓입니다. 다시 누르면 뺍니다.</p>
    <div className="sched-presets quick-places" role="group" aria-label="버튼 위치">{PLACES.map(where => {
      const on = mine.some(item => item.where === where);
      return <button key={where} type="button" aria-pressed={on} title={where === 'widget' ? '누를 때마다 위젯을 하나 더 띄웁니다' : undefined} onClick={() => toggle(where)}>
        {on && <Icon name="check" size={12} />}{WHERE_LABEL[where]}{where === 'widget' && widgets > 1 ? ` ${widgets}` : ''}
      </button>;
    })}</div>
    {PLACES.filter(where => mine.some(item => item.where === where)).map(where => <p key={where} className="sched-empty sched-place-note"><Icon name="check" size={12} />{WHERE_LABEL[where]}: {where === 'widget' && !orchOn ? 'ADE 화면 위에 떠 있는 작은 창' : PLACE_HINT[where]}</p>)}
    {widgets > 0 && <p className="sched-empty">위젯의 X는 숨기기만 하고, 상태 바의 눈 버튼으로 다시 띄웁니다.</p>}
    {project && <p className="sched-empty">이 프로젝트가 열려 있을 때만 보입니다.</p>}
  </section>;
}

// ---- the command palette: every workflow that may show here ----
export function schedPaletteEntries(roots: readonly string[]): PaletteEntry[] {
  const state = schedSnapshot();
  if (!state) return [];
  const widgets: PaletteEntry[] = placed(state, 'widget', roots).length ? [{ id: 'sched:widgets', kind: 'command', label: anyHidden() ? '떠 있는 위젯 보이기' : '떠 있는 위젯 숨기기', icon: 'eye', search: '위젯 widget', run: toggleWidgets }] : [];
  if (!schedRunnable) return widgets;
  return [...widgets, ...state.workflows.filter(workflow => visibleIn(workflow, roots)).map((workflow): PaletteEntry => {
    const summary = state.summary[workflow.id], running = summary?.running ?? 0;
    const verb = running && !workflow.settings.concurrent ? '멈추기' : '실행';
    return { id: `sched:${workflow.id}`, kind: 'command', label: `워크플로 ${verb}: ${workflow.name}`, icon: iconOf(workflow), detail: '워크플로', search: workflow.name, run: () => quickRun(workflow, summary) };
  })];
}
