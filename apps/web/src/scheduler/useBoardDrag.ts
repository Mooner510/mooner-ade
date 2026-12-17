// Moving a card between a board's columns by hand. Not the browser's own drag (a faded snapshot that cannot follow the pointer): the card itself is lifted
// and follows the pointer on a spring (it lags a little, leans into the move and settles), the column it would land in opens a slot of its own size as the
// preview, and on release the card flies into the place it takes (or back where it was) before the real card shows. The server move is the board's `onMove`.
// A mouse or pen starts after a few pixels; a finger after a short hold, so the board still scrolls under it. Esc puts the card back.
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export type BoardDrag = { from: string; over: string | null; height: number };

const THRESHOLD = 5, HOLD_MS = 260, EDGE = 56, SPRING = 0.24, DAMP = 0.66;
const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function useBoardDrag(onMove: (id: string, status: string) => void, enabled: boolean) {
  const [drag, setDrag] = useState<BoardDrag | null>(null);
  const move = useRef(onMove); move.current = onMove;
  const busy = useRef(false);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const board = event.currentTarget, target = event.target as HTMLElement;
    const entry = target.closest<HTMLElement>('.issue-entry[data-drag]');
    if (!enabled || busy.current || !entry || event.button !== 0 || target.closest('select, input, textarea, a')) return;
    const id = entry.dataset.issueId!, from = entry.dataset.status!, touch = event.pointerType === 'touch';
    const first = entry.getBoundingClientRect(), grab = { x: event.clientX - first.left, y: event.clientY - first.top };
    let pointer = { x: event.clientX, y: event.clientY }, started = false, ended = false, hold: ReturnType<typeof setTimeout> | undefined;
    let layer: HTMLElement | null = null, ghost: HTMLElement | null = null, frame = 0, over: string | null = null;
    const pos = { x: first.left, y: first.top, vx: 0, vy: 0, lift: 0, tx: first.left, ty: first.top, tilt: true };

    const columnAt = (x: number, y: number) => {
      for (const element of document.elementsFromPoint(x, y)) { const column = (element as HTMLElement).closest?.<HTMLElement>('.issue-col[data-status]'); if (column && board.contains(column)) return column; }
      return null;
    };
    const paint = () => {
      if (!ghost) return;
      const lean = pos.tilt && !calm() ? clamp(pos.vx * 0.55, -9, 9) : 0, scale = 1 + 0.045 * pos.lift;
      ghost.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) rotate(${lean}deg) scale(${scale})`;
    };
    // The spring: the card is pulled to its target, keeps some of its speed (it overshoots a hair and wobbles to rest).
    const step = () => {
      if (!ghost) return;
      if (calm()) { pos.x = pos.tx; pos.y = pos.ty; pos.vx = pos.vy = 0; pos.lift = started ? 1 : 0; }
      else {
        pos.vx = (pos.vx + (pos.tx - pos.x) * SPRING) * DAMP; pos.vy = (pos.vy + (pos.ty - pos.y) * SPRING) * DAMP;
        pos.x += pos.vx; pos.y += pos.vy; pos.lift += ((started && !ended ? 1 : 0) - pos.lift) * 0.22;
      }
      paint();
    };
    const scrollEdges = (lane: HTMLElement | null | undefined) => {
      const room = board.getBoundingClientRect();
      const toward = (value: number, low: number, high: number) => value < low + EDGE ? -Math.ceil((low + EDGE - value) / 6) : value > high - EDGE ? Math.ceil((value - (high - EDGE)) / 6) : 0;
      const dx = toward(pointer.x, room.left, room.right); if (dx) board.scrollLeft += dx;
      if (lane) { const box = lane.getBoundingClientRect(), dy = toward(pointer.y, box.top, box.bottom); if (dy) lane.scrollTop += dy; }
    };
    const loop = () => {
      if (!started || ended) return;
      pos.tx = pointer.x - grab.x; pos.ty = pointer.y - grab.y;
      step();
      const column = columnAt(pointer.x, pointer.y);
      scrollEdges(column?.querySelector<HTMLElement>('.issue-col-body'));
      const status = column?.dataset.status ?? null, next = status && status !== from ? status : null;
      if (next !== over) { over = next; setDrag({ from, over, height: first.height }); }
      frame = requestAnimationFrame(loop);
    };

    const begin = () => {
      if (started) return;
      started = true; busy.current = true;
      // In the body: the scheduler's own box contains fixed children (container queries), which would move the card off the pointer.
      layer = document.createElement('div'); layer.className = 'issue-col issue-ghost-layer';
      ghost = entry.cloneNode(true) as HTMLElement; ghost.removeAttribute('data-drag'); ghost.removeAttribute('data-current'); ghost.classList.add('issue-ghost');
      ghost.style.width = `${first.width}px`; ghost.style.height = `${first.height}px`;
      layer.appendChild(ghost); document.body.appendChild(layer);
      entry.dataset.dragging = ''; document.body.classList.add('issue-dragging');
      setDrag({ from, over: null, height: first.height });
      paint(); frame = requestAnimationFrame(loop);
    };

    const settleTo = (rect: { left: number; top: number }, then: () => void) => {
      cancelAnimationFrame(frame); pos.tx = rect.left; pos.ty = rect.top; pos.tilt = true;
      let calmFrames = 0;
      const fly = () => {
        step();
        const rest = Math.abs(pos.tx - pos.x) + Math.abs(pos.ty - pos.y) < 0.8 && Math.abs(pos.vx) + Math.abs(pos.vy) < 0.25 && pos.lift < 0.02;
        calmFrames = rest ? calmFrames + 1 : 0;
        if (calmFrames > 2) { then(); return; }
        frame = requestAnimationFrame(fly);
      };
      fly();
    };
    const cleanup = () => {
      cancelAnimationFrame(frame); clearTimeout(hold);
      removeEventListener('pointermove', onMoveEvent); removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onCancel); removeEventListener('keydown', onKey, true);
      removeEventListener('touchmove', stopScroll);
      layer?.remove(); layer = ghost = null;
      delete entry.dataset.dragging; document.body.classList.remove('issue-dragging');
      setDrag(null); busy.current = false;
    };
    const stop = (drop: boolean) => {
      if (ended) return;
      ended = true; clearTimeout(hold);
      if (!started) { cleanup(); return; }
      // The click that ends a drag is not a press on the card.
      const swallow = (click: Event) => { click.stopPropagation(); click.preventDefault(); };
      addEventListener('click', swallow, true); setTimeout(() => removeEventListener('click', swallow, true), 0);
      const target = drop ? over : null;
      if (!target) { settleTo(entry.getBoundingClientRect(), cleanup); return; }
      move.current(id, target);
      // The card that appears in the column is hidden until the dragged one has flown to it.
      let tries = 0;
      const find = () => {
        const landed = board.querySelector<HTMLElement>(`.issue-col[data-status="${CSS.escape(target)}"] .issue-entry[data-issue-id="${CSS.escape(id)}"]`);
        if (!landed) { if (++tries < 40) { frame = requestAnimationFrame(find); return; } ghost?.classList.add('issue-ghost-out'); setTimeout(cleanup, 180); return; }
        landed.style.visibility = 'hidden';
        settleTo(landed.getBoundingClientRect(), () => { landed.style.visibility = ''; landed.dataset.landed = ''; setTimeout(() => delete landed.dataset.landed, 400); cleanup(); });
      };
      // The slot closes as the real card opens in its place, so the card lands exactly where the slot was.
      setDrag(now => now && { ...now, over: null });
      frame = requestAnimationFrame(find);
    };

    const onMoveEvent = (moved: PointerEvent) => {
      if (moved.pointerId !== event.pointerId) return;
      pointer = { x: moved.clientX, y: moved.clientY };
      if (started || ended) return;
      const far = Math.hypot(pointer.x - event.clientX, pointer.y - event.clientY);
      if (touch) { if (far > 8) { clearTimeout(hold); stop(false); } return; }
      if (far >= THRESHOLD) begin();
    };
    const onUp = (up: PointerEvent) => { if (up.pointerId === event.pointerId) stop(true); };
    const onCancel = (up: PointerEvent) => { if (up.pointerId === event.pointerId) stop(false); };
    const onKey = (key: KeyboardEvent) => { if (key.key === 'Escape' && started) { key.preventDefault(); key.stopPropagation(); stop(false); } };
    const stopScroll = (touchEvent: TouchEvent) => { if (started && touchEvent.cancelable) touchEvent.preventDefault(); };
    addEventListener('pointermove', onMoveEvent); addEventListener('pointerup', onUp); addEventListener('pointercancel', onCancel); addEventListener('keydown', onKey, true);
    if (touch) { addEventListener('touchmove', stopScroll, { passive: false }); hold = setTimeout(begin, HOLD_MS); }
  }, [enabled]);

  return { drag, bind: { onPointerDown } };
}
