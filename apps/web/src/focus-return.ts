import { noKeyboard } from './mobile';
import { paneHost } from './pane-focus';

// Putting the keyboard back after a window that took it has gone: a text field (the chat box, a terminal, the editor, any input) that had the
// focus, then a dialog, a menu, a panel or a question (QuickInput) opened and took it, gets the focus back when that window closes, with the
// caret and the scroll where they were. One listener for the whole app instead of a restore in every window:
// - A *session* starts when the focus moves into an overlay (or a panel popover opens) and ends when the last overlay of it is gone. A window that
//   opens another one straight away (a question, then a dialog) stays one session, so the text field comes back only at the end.
// - What comes back: the text field the focus was in, or, when the focus was pressed away by a click on a button (the close button that opened the
//   question, a toolbar button), the field it left a moment before. Anything else that held the focus comes back as it was (a sidebar row, a button).
// - It only acts when the focus is lost (the page body, the window's own element that went away, or the button that opened it). A focus the app or the
//   user put somewhere else on purpose (an editor that just opened, the next pane, a click on another field) is left alone, and a focus that
//   moves away from an overlay that is still open ends the session.
// - Phones and touch screens are left out for text fields: focusing one raises the on-screen keyboard, which nobody asked for.

// Floating windows. The chat's own inline approval card has its own focus handling (ChatPane, `data-keys-target`).
const OVERLAY = 'dialog[open], [popover], .quick-backdrop, [role=dialog]:not(.chat-approval), [role=alertdialog]:not(.chat-approval), [role=menu], .menu';
// A panel that opens without taking the focus (a popover opened by a click) is an overlay too; tooltips, toasts and hints are not.
const PANEL = '[popover=auto], [popover=""], [role=dialog][popover], [role=menu][popover], [role=listbox][popover]';
const NOT_TEXT = /^(button|checkbox|radio|submit|reset|file|range|color|image|hidden)$/;
const BUTTONLIKE = 'button, [role=button], summary, [role=tab]';
// A focus lost to a click on a button is still "the field's" for this long; after that it was a different thing the user was doing.
const KEEP_MS = 5000, POINTER_MS = 400, TICK_MS = 50, TRIES = 30;

type Snap = { el: HTMLElement; start: number | null; end: number | null; dir: 'forward' | 'backward' | 'none'; scroll: number; value: string | null; pane: string; label: string; range: Range | null; at: number };
type Session = { overlays: Set<Element>; returnTo: Snap | null; trigger: Element | null; tries: number };

const hidden = (el: Element) => Boolean(el.closest('.monaco-editor, .xterm')); // their hidden textarea: the editor and the terminal keep their own caret
export function isTextTarget(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return !NOT_TEXT.test(el.type);
  return el.isContentEditable;
}
const overlayOf = (el: Element | null) => el?.closest?.(OVERLAY) ?? null;
const alive = (el: Element) => el.isConnected && !(el instanceof HTMLDialogElement && !el.open) && !(el.hasAttribute('popover') && !el.matches(':popover-open')) && el.getClientRects().length > 0 && !el.closest('[inert]');
const usable = (el: HTMLElement) => el.isConnected && !el.closest('[hidden], [inert]') && el.getClientRects().length > 0 && !(el as HTMLInputElement).disabled;

function snap(el: HTMLElement): Snap {
  const field = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
  let start: number | null = null, end: number | null = null, dir: Snap['dir'] = 'none';
  if (field && !hidden(el)) try { start = el.selectionStart; end = el.selectionEnd; dir = el.selectionDirection ?? 'none'; } catch { /* a number or email field has no caret to read */ }
  let range: Range | null = null;
  if (!field && el.isContentEditable) { const selection = getSelection(); if (selection?.rangeCount && el.contains(selection.anchorNode)) range = selection.getRangeAt(0).cloneRange(); }
  return { el, start, end, dir, scroll: el.scrollTop, value: field && !hidden(el) ? el.value : null, pane: el.closest('.pane-content')?.getAttribute('data-pane-id') ?? '', label: el.getAttribute('aria-label') ?? '', range, at: Date.now() };
}

// The element itself, or (a pane that was re-drawn under it) the same box in the same pane.
function resolve(saved: Snap): HTMLElement | null {
  if (saved.el.isConnected) return saved.el;
  const host = saved.pane ? paneHost(saved.pane) : null;
  return host && saved.label ? [...host.querySelectorAll<HTMLElement>('textarea, input')].find(item => item.getAttribute('aria-label') === saved.label) ?? null : null;
}

// Focus it and put the caret and the scroll back, but only when the text is what it was (a field that was cleared or re-filled in the meantime
// keeps wherever the browser put the caret, instead of a position in text that is gone).
// 'gone': the element is not there to be focused (its pane closed, its tab is hidden, a phone): give up. 'later': it did not take the focus (another modal is still fading out and blocks the page).
function put(saved: Snap): 'ok' | 'later' | 'gone' {
  const el = resolve(saved);
  if (!el || !usable(el) || (isTextTarget(el) && noKeyboard())) return 'gone';
  el.focus({ preventScroll: true });
  if (document.activeElement !== el) return 'later';
  if ((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && saved.start !== null && saved.end !== null && el.value === saved.value) {
    try { if (el.selectionStart !== saved.start || el.selectionEnd !== saved.end) el.setSelectionRange(saved.start, saved.end, saved.dir); } catch { /* not a field with a caret */ }
    if (el instanceof HTMLTextAreaElement) el.scrollTop = saved.scroll;
  } else if (saved.range?.startContainer.isConnected && el.isContentEditable) {
    const selection = getSelection(); selection?.removeAllRanges(); selection?.addRange(saved.range);
  }
  return 'ok';
}

export function installFocusReturn(): () => void {
  if (typeof document === 'undefined') return () => {};
  let session: Session | null = null, memo: Snap | null = null, outside: Element | null = null, lastPointer = 0, putting = false, timer = 0;

  const end = () => { session = null; if (timer) { clearInterval(timer); timer = 0; } };
  const start = (overlay: Element) => {
    if (session) { session.overlays.add(overlay); session.tries = 0; return; }
    const fresh = memo && memo.el.isConnected && Date.now() - memo.at < KEEP_MS;
    const returnTo = fresh ? memo : outside?.isConnected && outside instanceof HTMLElement ? snap(outside) : null;
    session = { overlays: new Set([overlay]), returnTo, trigger: outside, tries: 0 };
    if (!timer) timer = window.setInterval(evaluate, TICK_MS);
  };

  // Every overlay of the session is gone: put the keyboard back if it is lost, otherwise leave it where the app or the user put it.
  function evaluate() {
    const current = session; if (!current) return;
    for (const overlay of current.overlays) if (!alive(overlay)) current.overlays.delete(overlay);
    if (current.overlays.size) return;
    const active = document.activeElement, target = current.returnTo;
    const lost = !active || active === document.body || active === document.documentElement || !active.isConnected || active === current.trigger || active === target?.el;
    if (!target || !lost) return end();
    if (active === target.el) return end();
    putting = true;
    let result: ReturnType<typeof put>;
    try { result = put(target); } finally { putting = false; }
    if (result === 'ok') { outside = document.activeElement; memo = null; }
    if (result !== 'later' || ++current.tries >= TRIES) end(); // 'later': try again on the next ticks, then give up
  }

  const onPointer = () => { lastPointer = Date.now(); };
  const onOut = (event: FocusEvent) => {
    const el = event.target as Element;
    if (putting || overlayOf(el) || !isTextTarget(el)) return;
    memo = snap(el);
  };
  const onIn = (event: FocusEvent) => {
    if (putting) return;
    const el = event.target as Element, overlay = overlayOf(el);
    if (overlay) { start(overlay); return; }
    outside = el;
    if (session) {
      if (![...session.overlays].some(alive)) evaluate(); // the window is already gone: this focus may be the app putting it back on the button that opened it
      else if (el !== session.trigger) end(); // the focus left a window that is still open: on purpose, leave it
    }
    // A field that took the focus again has nothing to bring back. A click on a button took it from the field and will probably open something: keep the field for a moment.
    if (isTextTarget(el) || !(Date.now() - lastPointer < POINTER_MS && el.closest(BUTTONLIKE))) memo = null;
  };
  const onToggle = (event: Event) => {
    const el = event.target as Element, open = (event as Event & { newState?: string }).newState === 'open';
    if (!open || !(el instanceof HTMLElement) || !el.matches(PANEL) || session?.overlays.has(el)) return;
    if (!session) { const active = document.activeElement; if (active && active !== document.body) outside = active; }
    start(el);
  };

  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('focusout', onOut, true);
  document.addEventListener('focusin', onIn, true);
  document.addEventListener('toggle', onToggle, true);
  return () => {
    document.removeEventListener('pointerdown', onPointer, true); document.removeEventListener('focusout', onOut, true);
    document.removeEventListener('focusin', onIn, true); document.removeEventListener('toggle', onToggle, true); end();
  };
}

// Vite's hot reload evaluates this file again: drop the listeners of the old copy first.
const slot = globalThis as unknown as { __adeFocusReturn?: () => void };
export function startFocusReturn() { slot.__adeFocusReturn?.(); slot.__adeFocusReturn = installFocusReturn(); }
