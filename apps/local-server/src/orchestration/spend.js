// The cost window of the orchestration screen (시안 7차 54): what the orchestrator and its runners spent in the last hour, and what a usual hour costs.
// A usual hour: the median of what each clock hour of the last 7 days that spent anything cost (the hour now, still running, left out).
const HOUR = 3_600_000;
export const SPEND_WEEK = 7 * 24 * HOUR;

export function hourlySpend(rows, now = Date.now()) {
  let lastHour = 0;
  const hours = new Map(), current = Math.floor(now / HOUR);
  for (const row of rows) {
    if (!Number.isFinite(row?.at) || !Number.isFinite(row?.costUsd) || row.at > now) continue;
    if (row.at > now - HOUR) lastHour += row.costUsd;
    const hour = Math.floor(row.at / HOUR);
    if (row.at >= now - SPEND_WEEK && hour !== current) hours.set(hour, (hours.get(hour) ?? 0) + row.costUsd);
  }
  const spent = [...hours.values()].filter(value => value > 0).sort((a, b) => a - b), middle = spent.length >> 1;
  const usual = !spent.length ? null : spent.length % 2 ? spent[middle] : (spent[middle - 1] + spent[middle]) / 2;
  return { lastHour, usual, hours: spent.length };
}
