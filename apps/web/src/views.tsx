import { useEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from 'react';
import { Icon, SettingGlyph } from './Icon';
import { call, can, isRemote } from './transport';

// The app's version in the middle of the sidebar footer. The desktop app knows it itself; a remote device asks the PC it is connected to (the version
// that PC runs, `app/version`, open to view-only devices too). A plain browser shows nothing.
export function AppVersion() {
  const [info, setInfo] = useState({ version: '', dev: false });
  useEffect(() => {
    const desktop = (window as unknown as { adeDesktop?: { appInfo?(): Promise<{ version: string; dev?: boolean }> } }).adeDesktop;
    if (desktop?.appInfo) void desktop.appInfo().then(next => setInfo({ version: next.version, dev: next.dev === true }), () => {});
    else if (isRemote && can('app/version')) void call<{ running?: unknown }>('app/version').then(next => typeof next?.running === 'string' && setInfo({ version: next.running, dev: false }), () => {});
  }, []);
  const { version, dev } = info, beta = version.includes('-'); // 0.4.1-beta1 is a prerelease: shown in sky blue so it is never mistaken for a stable build
  // `pnpm dev` runs the working tree, not an installed release, so it says so: "v0.4.1 (dev)".
  return version ? <span className={`app-version${beta ? ' beta' : ''}`}>v{version}{dev && ' (dev)'}</span> : null;
}

export type Ask = { input(title: string, initial?: string): Promise<string | null>; confirm(message: string): Promise<boolean> };
export type GitChange = { path: string; status: string; original?: string; added?: number; deleted?: number };
export type GitState = { branch: string; changes: GitChange[]; additions: number; deletions: number };

// `region` names the dialog for the feedback element capture (data-feedback-region).
export function Modal({ children, onClose, onKeyDown, className = '', labelledBy, region = '대화상자', animateExit = true }: { children: ReactNode; onClose(): void; onKeyDown?: KeyboardEventHandler<HTMLDialogElement>; className?: string; labelledBy: string; region?: string; animateExit?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!; element.showModal();
    return () => {
      // The parent drops the dialog at once (`{open && <Modal>}`), so there is nothing left to animate: a detached copy takes its place in the top layer and plays the exit.
      if (animateExit && !element.isConnected && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const copy = element.cloneNode(true) as HTMLDialogElement;
        copy.removeAttribute('open'); copy.removeAttribute('id'); copy.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
        copy.classList.add('closing'); document.body.append(copy); copy.showModal(); copy.inert = true;
        setTimeout(() => copy.remove(), 160);
      }
      element.close();
    };
  }, [animateExit]);
  // A click on the ::backdrop is targeted at the <dialog> itself. Padding counts as inside, so compare against the box, and require the press to start outside too (a text drag that ends on the backdrop must not close).
  const pressedOutside = useRef(false);
  const outside = (event: { target: EventTarget; currentTarget: HTMLDialogElement; clientX: number; clientY: number }) => {
    if (event.target !== event.currentTarget) return false;
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  };
  return <dialog ref={dialog} className={className} aria-labelledby={labelledBy} data-feedback-region={region} onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); onClose(); }}
    onMouseDown={event => { pressedOutside.current = outside(event); }}
    onClick={event => { if (pressedOutside.current && outside(event)) onClose(); pressedOutside.current = false; }}>{children}</dialog>;
}
// A model name whose "(1M)" tail (a 1M-token window) is shown small and gray, next to the name in the model colour.
export const ModelLabel = ({ text }: { text: string }) => { const match = /^(.*?)( \(1M\))$/.exec(text); return match ? <>{match[1]}<span className="model-1m">{match[2]}</span></> : <>{text}</>; };
// 16, not 15: an odd box in a 20px label lands on a half pixel, and the glyph then paints a whole pixel off the button's centre.
const DdIcon = ({ icon, bars }: { icon?: string; bars?: number }) => <SettingGlyph icon={icon} bars={bars} size={16} />;
export function Dropdown({ value, options, onChange, label, className = '', placeholder, placeholderIcon, locked, labelOnlyTip, onOpen }: { value: string; options: { value: string; label: string; color?: string; icon?: string; bars?: number; hint?: string; tag?: string; divider?: boolean }[]; onChange(value: string): void; label: string; className?: string; placeholder?: string; placeholderIcon?: string; locked?: string; labelOnlyTip?: boolean; onOpen?(): void }) {
  const root = useRef<HTMLDetailsElement>(null), opened = useRef(onOpen); opened.current = onOpen;
  const list = useRef<HTMLDivElement>(null);
  const close = () => { root.current!.open = false; root.current!.querySelector('summary')!.focus(); };
  // The list is a manual popover (top layer): position: fixed alone is re-anchored to any ancestor with transform/translate/scale
  // (the draggable, pop-in-animated settings dialog), which pushed the list off-screen and added scrollbars.
  const place = () => {
    const anchor = root.current!.querySelector('summary')!.getBoundingClientRect(), menu = list.current!, gap = 5, margin = 8;
    menu.style.left = `${anchor.left}px`;
    menu.style.setProperty('--anchor-width', `${anchor.width}px`);
    menu.style.maxHeight = '';
    const below = innerHeight - anchor.bottom - gap - margin, above = anchor.top - gap - margin;
    const up = menu.offsetHeight > below && above > below;
    menu.dataset.placement = up ? 'above' : 'below';
    menu.style.maxHeight = `${Math.min(340, up ? above : below)}px`;
    menu.style.top = up ? `${anchor.top - gap - menu.offsetHeight}px` : `${anchor.bottom + gap}px`;
    const overflow = menu.getBoundingClientRect().right - (innerWidth - margin);
    if (overflow > 0) menu.style.left = `${Math.max(margin, anchor.left - overflow)}px`;
  };
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) root.current!.open = false; };
    const scroll = (event: Event) => { if (root.current?.open && !list.current?.contains(event.target as Node)) root.current.open = false; };
    const resize = () => { if (root.current?.open) root.current.open = false; };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', scroll, true);
    addEventListener('resize', resize);
    // toggle events are async and coalesced on rapid clicks, so watch the open attribute directly.
    const observer = new MutationObserver(() => {
      const menu = list.current!, open = root.current!.open;
      if (open && !menu.matches(':popover-open')) menu.showPopover();
      if (!open && menu.matches(':popover-open')) menu.hidePopover();
      // The first measure can be 0 (the popover's box is not ready, or a display:contents ancestor has not generated it yet). A 0-tall list was placed in the few pixels under the button and looked missing.
      if (open) { place(); requestAnimationFrame(() => { if (root.current?.open) place(); }); opened.current?.(); }
    });
    observer.observe(root.current!, { attributes: true, attributeFilter: ['open'] });
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('scroll', scroll, true); removeEventListener('resize', resize); observer.disconnect(); };
  }, []);
  const selected = options.find(option => option.value === value);
  const selectedTip = selected && (selected.icon || selected.bars !== undefined) ? `${label}\n${selected.label}` : undefined;
  const summaryTip = locked || (labelOnlyTip ? label : selectedTip);
  return <details className={`dropdown ${className}`} ref={root} data-locked={locked ? '' : undefined}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) event.currentTarget.open = false; }}
    onKeyDown={event => {
      if (event.key === 'Escape' && root.current!.open) { event.preventDefault(); event.stopPropagation(); close(); }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...root.current!.querySelectorAll<HTMLButtonElement>('[role=option]')];
      if (!buttons.length) return;
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const selected = Math.max(0, options.findIndex(option => option.value === value));
      root.current!.open = true;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : index < 0 ? selected : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next].focus();
    }}><summary data-tip={summaryTip} aria-label={locked ? `${label}: ${locked}` : label} aria-haspopup="listbox" aria-disabled={locked ? true : undefined} onClick={locked ? event => event.preventDefault() : undefined}><span className="dd-label" data-tip-overflow={locked || labelOnlyTip ? undefined : ''} style={{ color: selected?.color }}><DdIcon icon={selected ? selected.icon : placeholderIcon} bars={selected?.bars} /><span className="dd-text">{selected?.label ? <ModelLabel text={selected.label} /> : placeholder}</span></span><Icon name="chevronDown" size={14} /></summary>
    <div role="listbox" popover="manual" aria-label={label} ref={list}>{options.map(option => <button type="button" role="option" tabIndex={-1} aria-selected={option.value === value} data-divider={option.divider || undefined} key={option.value} onClick={() => { onChange(option.value); close(); }}><span className="dd-label" style={{ color: option.color }}><DdIcon icon={option.icon} bars={option.bars} /><ModelLabel text={option.label} />{option.tag && <small className="cvp-tag">{option.tag}</small>}{option.hint && <small className="dd-hint">{option.hint}</small>}</span>{option.value === value && <Icon name="check" size={14} />}</button>)}</div></details>;
}
