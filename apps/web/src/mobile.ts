import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { remoteClient } from './transport.ts';

// The phone layout (docs/REMOTE_UI.md): the same components, arranged for a narrow touch screen. The project sidebar becomes a drawer,
// a tab shows one pane at a time (the focused one, through the existing zoom), side panels cover the workbench, and terminals get a
// row of keys a phone keyboard lacks. A desktop window made this narrow gets the same layout.
export const MOBILE_QUERY = '(max-width: 760px)';
const media = typeof matchMedia === 'function' ? matchMedia(MOBILE_QUERY) : null;
export const isMobile = () => Boolean(media?.matches);
export function useMobile() {
  const [mobile, setMobile] = useState(isMobile);
  useEffect(() => {
    if (!media) return;
    const change = () => setMobile(media.matches);
    media.addEventListener('change', change); change();
    return () => media.removeEventListener('change', change);
  }, []);
  return mobile;
}

// No physical keyboard: the phone app, or any touch screen. The UI hides shortcut text there (key hints, keycaps; mobile.css hides the keycaps).
export const noKeyboard = () => remoteClient === 'phone' || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
// The on-screen keyboard. The viewport meta asks the browser to resize the page for it (interactive-widget=resizes-content), so the keyboard
// shows as a shorter visual viewport while a text field has the focus. `base` is the tallest the viewport has been at this width.
export const KEYBOARD_MIN = 120;
export const keyboardOpen = (base: number, height: number, typing: boolean) => typing && base - height > KEYBOARD_MIN;
const textInput = /^(button|checkbox|radio|submit|reset|file|range|color|image)$/;
const isTyping = (el: Element | null) => el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !textInput.test(el.type)));
let keyboard = false, keyboardBase = 0, keyboardWidth = 0;
const keyboardListeners = new Set<() => void>();
function measureKeyboard() {
  const viewport = window.visualViewport, height = viewport?.height ?? window.innerHeight, width = viewport?.width ?? window.innerWidth;
  if (width !== keyboardWidth) { keyboardWidth = width; keyboardBase = 0; } // a turn of the phone: the old height means nothing
  keyboardBase = Math.max(keyboardBase, height);
  const next = keyboardOpen(keyboardBase, height, isTyping(document.activeElement));
  if (next !== keyboard) { keyboard = next; keyboardListeners.forEach(listener => listener()); }
}
function subscribeKeyboard(listener: () => void) {
  if (!keyboardListeners.size) {
    const viewport = window.visualViewport;
    // Focus moves between two fields run focusout then focusin; read the result after both so the keyboard does not flicker shut.
    const later = () => setTimeout(measureKeyboard, 0);
    viewport?.addEventListener('resize', measureKeyboard); window.addEventListener('resize', measureKeyboard);
    document.addEventListener('focusin', later); document.addEventListener('focusout', later);
    keyboardUnsubscribe = () => { viewport?.removeEventListener('resize', measureKeyboard); window.removeEventListener('resize', measureKeyboard); document.removeEventListener('focusin', later); document.removeEventListener('focusout', later); };
    measureKeyboard();
  }
  keyboardListeners.add(listener);
  return () => { keyboardListeners.delete(listener); if (!keyboardListeners.size) { keyboardUnsubscribe(); keyboard = false; keyboardBase = 0; keyboardWidth = 0; } };
}
let keyboardUnsubscribe = () => {};
export const useKeyboardOpen = () => useSyncExternalStore(subscribeKeyboard, () => keyboard, () => false);

// The sidebar drawer: opened from any project's top bar, closed by the shell.
let drawerOpen = false;
const drawerListeners = new Set<() => void>();
export function setDrawer(open: boolean | ((open: boolean) => boolean)) {
  const next = typeof open === 'function' ? open(drawerOpen) : open;
  if (next === drawerOpen) return;
  drawerOpen = next; drawerListeners.forEach(listener => listener());
}
export const closeDrawer = () => setDrawer(false);
export const openDrawer = () => setDrawer(true);
export const useDrawer = () => useSyncExternalStore(listener => { drawerListeners.add(listener); return () => drawerListeners.delete(listener); }, () => drawerOpen);

// Swiping the open drawer to the left (on the drawer or the scrim beside it) drags it along and closes it past a third of its width or a quick flick.
// Plain functions of two elements, so the gesture can be tested without a browser.
export function swipeClose(root: HTMLElement, nav: HTMLElement, close: () => void) {
  let id = -1, x0 = 0, y0 = 0, t0 = 0, dx = 0, dragging = false;
  const down = (event: PointerEvent) => { if (event.pointerType === 'mouse' || id >= 0) return; id = event.pointerId; x0 = event.clientX; y0 = event.clientY; t0 = event.timeStamp; dx = 0; dragging = false; };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== id) return;
    dx = Math.min(0, event.clientX - x0);
    if (!dragging) {
      const dy = event.clientY - y0;
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { id = -1; return; } // a vertical scroll of the list
      if (-dx < 12) return;
      dragging = true; root.setPointerCapture(id); nav.style.transition = 'none';
    }
    nav.style.transform = `translateX(${dx}px)`;
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== id) return;
    id = -1;
    if (!dragging) return;
    dragging = false; nav.style.transition = ''; nav.style.transform = '';
    if (-dx > nav.offsetWidth / 3 || dx / Math.max(1, event.timeStamp - t0) < -0.5) close();
  };
  root.addEventListener('pointerdown', down); root.addEventListener('pointermove', move); root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up);
  return () => { root.removeEventListener('pointerdown', down); root.removeEventListener('pointermove', move); root.removeEventListener('pointerup', up); root.removeEventListener('pointercancel', up); nav.style.transition = ''; nav.style.transform = ''; };
}
export function useSwipeClose(shell: RefObject<HTMLElement | null>, enabled: boolean, close: () => void) {
  useEffect(() => {
    const root = shell.current, nav = root?.querySelector<HTMLElement>(':scope > .projects');
    if (!enabled || !root || !nav) return;
    return swipeClose(root, nav, close);
  }, [shell, enabled, close]);
}

// Swiping right anywhere on an ordinary screen opens the drawer. A choice of this device (Settings › 외관 › 모바일), kept here and not in the
// PC's settings: the PC does not know which of its windows is a phone. On unless switched off.
const SWIPE_OPEN = 'ade.swipeOpenSidebar';
const swipeListeners = new Set<() => void>();
export const swipeOpenChoice = (): boolean => { try { return localStorage.getItem(SWIPE_OPEN) !== '0'; } catch { return true; } };
export function setSwipeOpenChoice(on: boolean) {
  try { localStorage.setItem(SWIPE_OPEN, on ? '1' : '0'); } catch { /* private mode: kept until the page closes */ }
  swipeListeners.forEach(listener => listener());
}
export const useSwipeOpenChoice = () => useSyncExternalStore(listener => { swipeListeners.add(listener); return () => swipeListeners.delete(listener); }, swipeOpenChoice);

// Where a rightward drag belongs to something else: a dialog or popover on top, a field, a slider, the terminal and editor (they select and scroll
// sideways themselves), anything that scrolls sideways, and what is marked data-no-swipe. Pure functions of an element, so tests need no browser.
const OWN_DRAG = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm, .cm-editor, .monaco-editor, [data-no-swipe]';
export function sidewaysScrollable(start: Element | null, stop: Element | null = null) {
  for (let node = start; node && node !== stop; node = node.parentElement) {
    if (node.scrollWidth <= node.clientWidth + 1) continue;
    const overflow = getComputedStyle(node).overflowX;
    if (overflow === 'auto' || overflow === 'scroll') return true;
  }
  return false;
}
export function swipeOpenBlocked(target: EventTarget | null, root: ParentNode = document) {
  if (root.querySelector('dialog[open], [aria-modal="true"]')) return true;
  try { if (root.querySelector(':popover-open')) return true; } catch { /* a browser without popovers has none open */ }
  const element = target instanceof Element ? target : null;
  return !element || Boolean(element.closest(OWN_DRAG)) || sidewaysScrollable(element);
}

// Drags the closed drawer in from the left while a finger moves right, opens it past a third of its width or on a quick flick, and puts it back
// otherwise. Touch events, not pointer events: with the page left free to scroll sideways, the browser may cancel a pointer stream once a pan starts,
// while touch events keep coming (and the drag is only a hint to the finger; the page itself does not scroll sideways under it).
export function swipeOpen(root: HTMLElement, nav: HTMLElement, open: () => void) {
  let x0 = 0, y0 = 0, t0 = 0, dx = 0, state: 'idle' | 'watch' | 'drag' | 'skip' = 'idle';
  const width = () => nav.offsetWidth || 1;
  const reset = () => { nav.style.transition = ''; nav.style.transform = ''; };
  const start = (event: TouchEvent) => {
    if (event.touches.length !== 1) { state = 'skip'; return; }
    if (swipeOpenBlocked(event.target)) { state = 'skip'; return; }
    const touch = event.touches[0]; x0 = touch.clientX; y0 = touch.clientY; t0 = event.timeStamp; dx = 0; state = 'watch';
  };
  const move = (event: TouchEvent) => {
    if (state === 'idle' || state === 'skip') return;
    if (event.touches.length !== 1) { if (state === 'drag') reset(); state = 'skip'; return; }
    const touch = event.touches[0], moveX = touch.clientX - x0, moveY = touch.clientY - y0;
    if (state === 'watch') {
      if (Math.abs(moveY) > 12 && Math.abs(moveY) > Math.abs(moveX)) { state = 'skip'; return; } // a vertical scroll
      if (moveX < -12) { state = 'skip'; return; } // leftward: not ours
      if (moveX < 14 || moveX < Math.abs(moveY) * 1.5) return; // not clearly sideways yet
      state = 'drag'; nav.style.transition = 'none';
    }
    dx = Math.max(0, moveX);
    if (event.cancelable) event.preventDefault();
    nav.style.transform = `translateX(calc(-102% + ${Math.min(dx, width() * 1.02)}px))`;
  };
  const end = (event: TouchEvent) => {
    if (event.touches.length > 0) return;
    const wasDragging = state === 'drag'; state = 'idle';
    if (!wasDragging) return;
    const commit = dx > width() / 3 || dx / Math.max(1, event.timeStamp - t0) > 0.5;
    if (commit) {
      // Keep the dragged position until the open class has drawn, so the drawer slides on from where the finger left it.
      nav.style.transform = `translateX(calc(-102% + ${Math.min(dx, width())}px))`; open();
      requestAnimationFrame(() => requestAnimationFrame(reset));
    } else reset();
  };
  const cancel = () => { if (state === 'drag') reset(); state = 'idle'; };
  root.addEventListener('touchstart', start, { passive: true }); root.addEventListener('touchmove', move, { passive: false });
  root.addEventListener('touchend', end, { passive: true }); root.addEventListener('touchcancel', cancel, { passive: true });
  return () => { root.removeEventListener('touchstart', start); root.removeEventListener('touchmove', move); root.removeEventListener('touchend', end); root.removeEventListener('touchcancel', cancel); reset(); };
}
export function useSwipeOpen(shell: RefObject<HTMLElement | null>, enabled: boolean, open: () => void) {
  useEffect(() => {
    const root = shell.current, nav = root?.querySelector<HTMLElement>(':scope > .projects');
    if (!enabled || !root || !nav) return;
    return swipeOpen(root, nav, open);
  }, [shell, enabled, open]);
}

// Keys for the terminal key row. `ctrl` is sticky: it changes the next key typed (on the row or the phone keyboard).
export type TerminalKey = { id: string; label: string; data?: string; ctrl?: true; aria?: string };
export const TERMINAL_KEYS: TerminalKey[] = [
  { id: 'esc', label: 'Esc', data: '\x1b' },
  { id: 'tab', label: 'Tab', data: '\t' },
  { id: 'ctrl', label: 'Ctrl', ctrl: true },
  { id: 'up', label: '↑', data: '\x1b[A', aria: '위' },
  { id: 'down', label: '↓', data: '\x1b[B', aria: '아래' },
  { id: 'left', label: '←', data: '\x1b[D', aria: '왼쪽' },
  { id: 'right', label: '→', data: '\x1b[C', aria: '오른쪽' },
  { id: 'ctrl-c', label: '^C', data: '\x03', aria: 'Ctrl+C' },
  { id: 'pipe', label: '|', data: '|' },
  { id: 'slash', label: '/', data: '/' },
  { id: 'dash', label: '-', data: '-' },
  { id: 'tilde', label: '~', data: '~' },
  { id: 'shift-tab', label: '⇤', data: '\x1b[Z', aria: 'Shift+Tab' }
];
// Ctrl plus one character, as a terminal sends it: letters and @[\]^_ map to 0-31, space to NUL, ? to DEL. Anything else goes as typed.
export function withCtrl(data: string) {
  if (data.length !== 1) return data;
  const code = data.toUpperCase().charCodeAt(0);
  if (data === ' ') return '\x00';
  if (data === '?') return '\x7f';
  if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  return data;
}
