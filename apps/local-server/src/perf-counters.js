// Counts what the server does per action and per outgoing message type, for scripts/perf/census.mjs. Off (null) unless ADE_PERF_COUNT=1,
// so a normal run pays nothing. `perf/counters` reads (and with `reset` clears) them.
export function createPerfCounters({ now = Date.now } = {}) {
  let since = now(), api = new Map(), ws = new Map();
  const bump = (map, key, bytes = 0) => { const entry = map.get(key) ?? { count: 0, bytes: 0 }; entry.count += 1; entry.bytes += bytes; map.set(key, entry); };
  return {
    api(action) { bump(api, String(action).slice(0, 80)); },
    ws(type, bytes) { bump(ws, String(type ?? '?').slice(0, 80), bytes); },
    snapshot({ reset = false } = {}) {
      const value = { since, at: now(), api: Object.fromEntries(api), ws: Object.fromEntries(ws) };
      if (reset) { since = now(); api = new Map(); ws = new Map(); }
      return value;
    }
  };
}
export const perfCounters = process.env.ADE_PERF_COUNT === '1' ? createPerfCounters() : null;
