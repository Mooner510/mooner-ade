// The orchestration mode's motion (docs/ORCHESTRATOR.md, "움직임"): nothing pops in or out. An item that leaves a list stays for a moment and
// fades (usePresence), and the items around it glide to their new places instead of jumping there (useFlip). Both do nothing when the user asked
// for reduced motion. The timings are the CSS ones (orchestration.css `--orch-*`), so a fade in CSS and one here end together.
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react';

export const MOTION = { leave: 320, move: 520, ease: 'cubic-bezier(.22, 1, .36, 1)' } as const;

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export type Present<T> = { item: T; key: string; leaving: boolean };

// The items as they are plus the ones that just left, each at the place it had, marked `leaving` for `ms` (CSS fades them by `data-leaving`).
// An item that comes back while it is leaving is simply there again.
export function presence<T>(items: readonly T[], keyOf: (item: T) => string, previous: readonly Present<T>[], ghosts: Map<string, { item: T; index: number }>): Present<T>[] {
  const now = items.map(item => ({ item, key: keyOf(item), leaving: false }));
  const here = new Set(now.map(entry => entry.key));
  for (const key of [...ghosts.keys()]) if (here.has(key)) ghosts.delete(key);
  previous.forEach((entry, index) => { if (!entry.leaving && !here.has(entry.key) && !ghosts.has(entry.key)) ghosts.set(entry.key, { item: entry.item, index }); });
  const out: Present<T>[] = [...now];
  for (const [key, ghost] of [...ghosts.entries()].sort((a, b) => a[1].index - b[1].index)) out.splice(Math.min(ghost.index, out.length), 0, { item: ghost.item, key, leaving: true });
  return out;
}

export function usePresence<T>(items: readonly T[], keyOf: (item: T) => string, ms: number = MOTION.leave): Present<T>[] {
  const ghosts = useRef(new Map<string, { item: T; index: number }>()), last = useRef<Present<T>[]>([]), timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [version, drop] = useReducer((count: number) => count + 1, 0);
  const shown = useMemo(() => {
    if (ms <= 0 || reducedMotion()) { ghosts.current.clear(); return items.map(item => ({ item, key: keyOf(item), leaving: false })); }
    return presence(items, keyOf, last.current, ghosts.current);
  // `keyOf` is a stable selector in every caller; `version` reads the ghosts again once one is dropped.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, version, ms]);
  last.current = shown;
  useEffect(() => {
    for (const [key, timer] of timers.current) if (!ghosts.current.has(key)) { clearTimeout(timer); timers.current.delete(key); }
    for (const key of ghosts.current.keys()) if (!timers.current.has(key)) timers.current.set(key, setTimeout(() => { timers.current.delete(key); ghosts.current.delete(key); drop(); }, ms));
  }, [shown, ms]);
  useEffect(() => () => { for (const timer of timers.current.values()) clearTimeout(timer); }, []);
  return shown;
}

// A flag that turns off `ms` after it went off, so what it shows can fade out first (a drawer, a panel).
export function useLinger(on: boolean, ms: number = MOTION.leave): { shown: boolean; leaving: boolean } {
  const [, again] = useReducer((count: number) => count + 1, 0), until = useRef(0), was = useRef(on);
  if (was.current && !on && !reducedMotion()) until.current = Date.now() + ms;
  if (on) until.current = 0;
  was.current = on;
  const leaving = !on && until.current > Date.now();
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(again, Math.max(0, until.current - Date.now()) + 16);
    return () => clearTimeout(timer);
  }, [leaving]);
  return { shown: on || leaving, leaving };
}

// The items of `box` (`selector`, each marked `data-flip="<key>"`) glide from where they were to where they are after a render that moved them
// (a card that left, a group that grew). Places are measured inside the box, so scrolling it moves nothing. Measured after every render of
// the component that calls it: each list calls it for its own items, so no item is moved twice.
export function useFlip(box: RefObject<HTMLElement | null>, selector: string) {
  const places = useRef(new Map<string, { x: number; y: number }>()), order = useRef('');
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const origin = root.getBoundingClientRect(), next = new Map<string, { x: number; y: number }>();
    // Glide only when the items themselves changed (one came, left or changed its place in the list). A card whose text grew or shrank on a refresh
    // moves everything under it by a few pixels: sliding those again on every refresh is the board shaking, so they just stay where they land.
    const signature = [...root.querySelectorAll<HTMLElement>(selector)].map(node => node.dataset.flip).join('|'), reduce = reducedMotion() || signature === order.current;
    order.current = signature;
    for (const node of root.querySelectorAll<HTMLElement>(selector)) {
      const key = node.dataset.flip!, rect = node.getBoundingClientRect();
      const place = { x: rect.left - origin.left + root.scrollLeft, y: rect.top - origin.top + root.scrollTop };
      next.set(key, place);
      const before = places.current.get(key);
      if (reduce || !before || node.dataset.leaving !== undefined) continue;
      const dx = before.x - place.x, dy = before.y - place.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      node.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: MOTION.move, easing: MOTION.ease });
    }
    places.current = next;
  });
}

// Cards of different heights in two columns without the holes a grid row leaves (a short card beside a tall one): each card, in order, goes to the column
// that ends higher, as in a masonry wall. All cards stay children of one box (a card moved to the other column keeps its state: a reply being typed, a fold),
// placed by grid line on 1px rows. When the box is one column (narrow), nothing is placed. `gap` is the space between cards in a column.
export function useLanes(box: RefObject<HTMLElement | null>, selector: string, gap: number) {
  useLayoutEffect(() => {
    const root = box.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const lay = () => {
      frame = 0;
      const items = [...root.querySelectorAll<HTMLElement>(selector)], lanes = getComputedStyle(root).gridTemplateColumns.split(' ').filter(Boolean).length;
      root.toggleAttribute('data-lanes', lanes > 1);
      if (lanes < 2) { for (const item of items) { item.style.gridColumn = ''; item.style.gridRow = ''; } return; }
      const ends = Array<number>(lanes).fill(0);
      for (const item of items) {
        const lane = ends.indexOf(Math.min(...ends)), height = Math.max(1, Math.ceil(item.getBoundingClientRect().height));
        item.style.gridColumn = String(lane + 1);
        item.style.gridRow = `${ends[lane] + 1} / span ${height}`;
        ends[lane] += height + gap;
      }
    };
    const again = () => { if (!frame) frame = requestAnimationFrame(lay); };
    lay();
    const sizes = new ResizeObserver(again);
    sizes.observe(root);
    for (const item of root.querySelectorAll<HTMLElement>(selector)) sizes.observe(item);
    return () => { sizes.disconnect(); if (frame) cancelAnimationFrame(frame); };
  });
}
