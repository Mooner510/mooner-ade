import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { clearErrors, dismissError, errorLog, subscribeErrors, type AppError } from './errors';
import { Icon, IconButton } from './Icon';
import { errorToastMaxWidth } from './window-chrome';

const useLog = (scope: string) => useSyncExternalStore(fn => subscribeErrors(scope, fn), () => errorLog(scope), () => errorLog(scope));

function errorButton(scope: string) {
  const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(scope) : scope.replace(/"/g, '\\"');
  return document.querySelector<HTMLElement>(`.app:not([hidden]) [data-error-scope="${esc}"]`) ?? document.querySelector<HTMLElement>(`[data-error-scope="${esc}"]`);
}

// Fixed just under the header. Leaving shrinks into the header button (translate + scale only).
export function ErrorToast({ scope, active = true }: { scope: string; active?: boolean }) {
  const log = useLog(scope);
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  const [view, setView] = useState<{ id: number; message: string; phase: 'in' | 'out' } | null>(null);

  useLayoutEffect(() => {
    if (!active || !log.toastId) { setView(null); return; }
    if (shown.current === log.toastAt || Date.now() - log.toastAt >= 10_000) return;
    const item = errorLog(scope).items.find(entry => entry.id === log.toastId);
    if (!item) return;
    shown.current = log.toastAt;
    setView({ id: item.id, message: item.message, phase: 'in' });
    const hide = window.setTimeout(() => setView(current => current && current.id === item.id ? { ...current, phase: 'out' } : current), 10_000);
    return () => clearTimeout(hide);
  }, [active, scope, log.toastId, log.toastAt]);

  useLayoutEffect(() => {
    if (view?.phase !== 'out') return;
    const hide = window.setTimeout(() => setView(current => current?.phase === 'out' ? null : current), 420);
    return () => clearTimeout(hide);
  }, [view?.phase, view?.id]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !view) return;
    try { if (!el.matches(':popover-open')) el.showPopover(); } catch { /* closed before it connected */ }
    const btn = errorButton(scope);
    if (!btn || view.phase !== 'in') return;
    const box = btn.getBoundingClientRect();
    el.style.top = `${box.bottom + 8}px`;
    // clientWidth, not innerWidth: a fixed box is positioned inside the page's scrollbar (the welcome screen scrolls in a short window).
    const viewport = document.documentElement.clientWidth, right = Math.max(8, viewport - box.right);
    el.style.right = `${right}px`;
    // Leave room for the right inset, or a long message runs off the left edge when the button sits well inside the window (Windows controls, narrow windows).
    el.style.maxWidth = `${errorToastMaxWidth(viewport, right)}px`;
    el.style.left = 'auto';
    el.style.bottom = 'auto';
  }, [view, scope]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || view?.phase !== 'out') return;
    const btn = errorButton(scope);
    if (!btn) return;
    const from = el.getBoundingClientRect(), to = btn.getBoundingClientRect();
    el.style.setProperty('--dx', `${to.left + to.width / 2 - (from.left + from.width / 2)}px`);
    el.style.setProperty('--dy', `${to.top + to.height / 2 - (from.top + from.height / 2)}px`);
  }, [view?.phase, scope]);

  if (!view) return null;
  return <div ref={ref} popover="manual" role="alert" className={`error-toast ${view.phase}`} onAnimationEnd={event => { if (event.target === event.currentTarget && view.phase === 'out') setView(null); }}>
    <Icon name="error" size={16} /><p>{view.message}</p>
    <IconButton icon="x" label="닫기" onClick={() => setView(current => current ? { ...current, phase: 'out' } : current)} />
  </div>;
}

export function ErrorTabButton({ scope, pressed, onClick, className = '', showLabel = false }: { scope: string; pressed: boolean; onClick(): void; className?: string; showLabel?: boolean }) {
  const { items } = useLog(scope);
  // Only there once something failed (or while its panel is open, so clearing the list does not pull the button out from under the pointer).
  if (!items.length && !pressed) return null;
  return <button type="button" data-error-scope={scope} className={`bar-button error-tab ${pressed ? 'on' : ''} ${items.length ? 'hot' : ''} ${className}`} title="오류" aria-label={items.length ? `오류 ${items.length}개` : '오류'} aria-pressed={pressed} onClick={onClick}>
    <Icon name="error" />{showLabel && <span>오류</span>}{items.length > 0 && <span className="error-count">{items.length}</span>}
  </button>;
}

/** One entry of the error panel: the sentence, when it happened, and a button to clear it. */
export function ErrorRow({ message, at, onDismiss }: { message: string; at: number; onDismiss(): void }) {
  return <article className="error-row">
    <Icon name="error" size={15} />
    <div><p>{message}</p><time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time></div>
    <IconButton icon="x" label="이 오류 지우기" onClick={onDismiss} />
  </article>;
}

export function ErrorPanel({ scope, wide, toggleWide }: { scope: string; wide: boolean; toggleWide(): void }) {
  const { items } = useLog(scope);
  return <div className="review-panel error-panel">
    <header className="panel-head">
      <Icon name="error" /><strong>오류</strong>
      <span className="spacer" />
      {items.length > 0 && <button type="button" onClick={() => clearErrors(scope)}>모두 지우기</button>}
      <IconButton icon={wide ? 'minimize' : 'maximize'} tip="header" label={wide ? '패널 크기 줄이기' : '패널 넓게 보기'} onClick={toggleWide} />
    </header>
    <div className="review-list">
      {!items.length && <div className="review-empty"><Icon name="check" size={22} /><strong>오류 없음</strong><p>문제가 생기면 여기에 남습니다.</p></div>}
      {items.map(item => <ErrorRow key={item.id} message={item.message} at={item.at} onDismiss={() => dismissError(scope, item.id)} />)}
    </div>
  </div>;
}

// Welcome screen: there is no project header yet, so the button floats at the top-right once something fails.
export function ErrorCorner({ scope, inHeader = false }: { scope: string; inHeader?: boolean }) {
  const log = useLog(scope);
  const [open, setOpen] = useState(false), [wide, setWide] = useState(false);
  return <>
    <ErrorToast scope={scope} />
    {log.items.length > 0 && <ErrorTabButton scope={scope} pressed={open} className={inHeader ? '' : 'floating-error-tab'} onClick={() => setOpen(value => !value)} />}
    {open && log.items.length > 0 && <aside className={`right-panel floating-errors ${wide ? 'wide' : ''}`} aria-label="오류">
      <ErrorPanel scope={scope} wide={wide} toggleWide={() => setWide(value => !value)} />
    </aside>}
  </>;
}
