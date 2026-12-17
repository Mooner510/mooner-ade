// How the before/after pairs of every chat are looked at (ChatCompare.tsx): picked once, it holds for all of them, in this chat and the others, and it is
// kept for the next start. Not a setting of the settings window: it is changed where it is used, on the pair itself.
import { useSyncExternalStore } from 'react';

export type CompareMode = 'side' | 'slide' | 'flip';
const KEY = 'ade-compare-mode', MODES: CompareMode[] = ['side', 'slide', 'flip'];
const listeners = new Set<() => void>();
const read = (): CompareMode => { try { const value = localStorage.getItem(KEY) as CompareMode | null; return value && MODES.includes(value) ? value : 'side'; } catch { return 'side'; } };
let current = read();

export function setCompareMode(mode: CompareMode) {
  if (!MODES.includes(mode) || mode === current) return;
  current = mode;
  try { localStorage.setItem(KEY, mode); } catch { /* a private window: it holds until the page closes */ }
  for (const listener of listeners) listener();
}
// Another window of the app changed it.
if (typeof window !== 'undefined') window.addEventListener('storage', event => { if (event.key === KEY) { current = read(); for (const listener of listeners) listener(); } });

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useCompareMode = (): [CompareMode, (mode: CompareMode) => void] => [useSyncExternalStore(subscribe, () => current, () => 'side' as CompareMode), setCompareMode];
