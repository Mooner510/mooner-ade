// The cache timer chip's state, kept apart from CacheTimer.tsx so node tests can load it (no React imports).
export type CacheTimerInput = { at: number; ttl: number; compactAt?: number; compacted?: unknown };
export type CacheTimerState = 'hot' | 'warm' | 'cold' | 'compacted';

// The moment the chip counts down to: the idle compaction when one is expected, else the cache's TTL.
export const cacheExpires = (cache: CacheTimerInput) => cache.compactAt ?? cache.at + cache.ttl * 1000;

// A compaction ends the old cache whatever time it had left (manual /compact, CLI auto-compact, idle compaction), so `compacted`
// decides first and the chip shows no countdown (left 0). The next main-thread request arrives without `compacted` and counts down again.
export function cacheTimerState(cache: CacheTimerInput, now: number, warn: number): { state: CacheTimerState; left: number; total: number } {
  const expires = cacheExpires(cache), total = expires - cache.at;
  if (cache.compacted) return { state: 'compacted', left: 0, total };
  const left = Math.max(0, expires - now);
  return { state: !left ? 'cold' : left <= total * warn / 100 ? 'warm' : 'hot', left, total };
}

// The sidebar's "close tabs whose cache expired": a tab qualifies when every pane in it is a chat, each chat has a cache that ran out
// (a compacted one is not "expired"), and none is working or waiting for an answer. A tab with a terminal or editor never qualifies.
type ExpiryUnit = { working: boolean; asking: boolean; cache?: CacheTimerInput };
export type ExpiryTab = ExpiryUnit & { id: string; kind?: string; panes: (ExpiryUnit & { kind: string })[] };
export function expiredCacheTabIds(tabs: ExpiryTab[], now: number): string[] {
  const cold = (unit: ExpiryUnit) => !unit.working && !unit.asking && !!unit.cache && cacheTimerState(unit.cache, now, 0).state === 'cold';
  return tabs.filter(tab => tab.panes.length ? tab.panes.every(pane => pane.kind === 'chat' && cold(pane)) : tab.kind === 'chat' && cold(tab)).map(tab => tab.id);
}
