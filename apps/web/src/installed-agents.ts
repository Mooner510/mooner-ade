import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { cached, cachedCall, dataSaver } from './transport';

// Launcher agents whose CLI is not on the user's PATH. Rechecked when the window regains focus (at most every 30 seconds) and every five
// minutes while it is visible, so a CLI installed (or a PATH edited) while the app runs shows up without a restart.
// Saving data, a remote device asks only when a screen that shows the agents opens (the launcher, settings) and starts from what it kept.
let missing: string[] = cached<{ missing: string[] }>('agent/installed')?.missing ?? [];
const listeners = new Set<() => void>();
let timer = 0, checkedAt = 0;
async function check() {
  checkedAt = Date.now();
  try {
    const next = (await cachedCall<{ missing: string[] }>('agent/installed')).missing;
    if (next.join() !== missing.join()) { missing = next; listeners.forEach(listener => listener()); }
  } catch { /* a failed check keeps the last answer instead of hiding everything */ }
}
const onFocus = () => { if (Date.now() - checkedAt >= 30_000) void check(); };
function subscribe(listener: () => void) {
  if (!listeners.size && !dataSaver) {
    void check();
    addEventListener('focus', onFocus);
    timer = window.setInterval(() => { if (!document.hidden) void check(); }, 5 * 60_000);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { removeEventListener('focus', onFocus); clearInterval(timer); }
  };
}
// `ask`: this screen shows the agents (a launcher, settings), so it asks when it opens, also while saving data.
export function useMissingAgents(ask = false) {
  useEffect(() => { if (ask && dataSaver) void check(); }, [ask]);
  return useSyncExternalStore(subscribe, () => missing);
}
// What the launchers hide: agents switched off in settings plus agents that are not installed.
export function useHiddenAgents(off: string[], ask = false) {
  const absent = useMissingAgents(ask);
  return useMemo(() => [...off, ...absent], [off, absent]);
}
