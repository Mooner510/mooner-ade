// Shared width for a side panel the user drags. The same rules as the panels that already resize
// (handle, min and max, saved width, double-click back to the default, arrow keys): a missing
// saved value means the CSS default, so a percentage width stays a percentage until it is dragged.
export const PANEL_STEP = 24;

export type WidthStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

const listeners = new Map<string, Set<() => void>>();

function browserStore(): WidthStore | null {
  try {
    const store = globalThis.localStorage;
    if (!store) return null;
    return store;
  } catch {
    return null;
  }
}

/** Keeps a panel between its limits, and inside the row when the row's width is known (0 = unknown). */
export function clampPanelWidth(wanted: number, min: number, max: number, body = 0, reserve = 0): number {
  const base = Number.isFinite(wanted) ? Math.round(wanted) : min;
  let cap = max;
  if (body > 0) {
    const room = reserve > 0 ? body - reserve : body;
    cap = Math.min(max, Math.max(min, room));
  }
  return Math.min(cap, Math.max(min, base));
}

export function readPanelWidth(key: string, min: number, max: number, store: WidthStore | null = browserStore()): number | null {
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (raw == null || raw === '') return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    return Math.min(max, Math.max(min, Math.round(value)));
  } catch {
    return null;
  }
}

export function writePanelWidth(key: string, value: number | null, store: WidthStore | null = browserStore()): void {
  if (store) {
    try {
      if (value == null) store.removeItem(key);
      else store.setItem(key, String(value));
    } catch { /* private mode: this page only */ }
  }
  listeners.get(key)?.forEach(fn => fn());
}

/** Other panels that share the key hear a committed width (not each pixel of a drag). */
export function subscribePanelWidth(key: string, fn: () => void): () => void {
  let set = listeners.get(key);
  if (!set) listeners.set(key, set = new Set());
  set.add(fn);
  return () => set!.delete(fn);
}
