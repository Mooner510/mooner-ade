// The tool cards on a remote device's screen are fetched before they are pressed (docs/REMOTE_UI.md, "미리 받기"): the same answer opening one would ask
// for, a few at a time, and only small ones (`max`: the PC says `skipped` for a bigger one, which then comes when it is opened as before).
import type { LazyFetched } from './lazy-output';

export type AheadFetch = (ref: string, limit: number | undefined, withInput: boolean, max: number) => Promise<LazyFetched & { skipped?: boolean }>;
export type LazyAhead = ReturnType<typeof createLazyAhead>;
export const AHEAD_MAX = 4000; // characters of one card's text and of its input
const LANES = 3, KEEP = 200;
export const aheadKey = (ref: string, limit: number | undefined, withInput: boolean) => `${ref} ${limit ?? 'all'} ${withInput}`;

export function createLazyAhead(fetch: AheadFetch) {
  type Entry = { value?: LazyFetched; pending?: Promise<LazyFetched | null> };
  const held = new Map<string, Entry>(), queue = new Map<string, () => Promise<LazyFetched | null>>();
  let running = 0;
  const pump = () => {
    while (running < LANES && queue.size) {
      const [key, start] = queue.entries().next().value!;
      queue.delete(key); running++;
      const entry: Entry = {}; held.set(key, entry);
      if (held.size > KEEP) held.delete(held.keys().next().value!);
      entry.pending = start().then(value => { if (value) entry.value = value; return value; }, () => { held.delete(key); return null; })
        .finally(() => { entry.pending = undefined; running--; pump(); });
    }
  };
  return {
    // Asks for a card once; the returned function takes it back if it has not been sent yet (the card left the screen).
    want(ref: string, limit: number | undefined, withInput: boolean) {
      const key = aheadKey(ref, limit, withInput);
      if (held.has(key) || queue.has(key)) return () => {};
      queue.set(key, () => fetch(ref, limit, withInput, AHEAD_MAX).then(({ skipped, ...value }) => skipped ? null : value));
      pump();
      return () => { queue.delete(key); };
    },
    peek: (key: string) => held.get(key)?.value,
    pending: (key: string) => held.get(key)?.pending
  };
}

const REST_MS = 300; // a card scrolled past is not fetched
const watched = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | null = null;
// Calls `seen` when the element has been on screen for a moment; what `seen` returns runs when it leaves.
export function whenSeen(element: Element, seen: () => () => void) {
  observer ??= new IntersectionObserver(entries => { for (const entry of entries) watched.get(entry.target)?.(entry.isIntersecting); });
  let timer: ReturnType<typeof setTimeout> | undefined, left: (() => void) | undefined;
  const leave = () => { clearTimeout(timer); timer = undefined; left?.(); left = undefined; };
  watched.set(element, visible => { if (!visible) leave(); else if (!timer) timer = setTimeout(() => { left = seen(); }, REST_MS); });
  observer.observe(element);
  return () => { leave(); watched.delete(element); observer!.unobserve(element); };
}
