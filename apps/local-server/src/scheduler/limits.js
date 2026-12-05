// How many times a schedule may run (docs/SCHEDULER.md): a total, and any number of windows ("3 per hour", "10 per day") checked together.
// A window is a calendar one (this minute, hour, day, week from Monday, month, in the schedule's time zone) or a sliding one (the last n units).
// Only what the schedule itself ran counts, and of that only the results the schedule names (by default done, failed, timeout). A run still going
// counts already, so that runs allowed to overlap cannot pass the limit together.
import { instantAtOrAfter, wallOf, zoneOf } from './cron.js';

export const UNITS = ['minute', 'hour', 'day', 'week', 'month'];
export const UNIT_NAMES = { minute: '분', hour: '시간', day: '일', week: '주', month: '개월' };
export const COUNTABLE = ['done', 'failed', 'timeout', 'stopped', 'skipped', 'interrupted'];
export const DEFAULT_COUNT = ['done', 'failed', 'timeout'];
const UNIT_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };

const shift = (wall, unit, by) => {
  const out = { ...wall, second: 0 };
  if (unit === 'minute') out.minute += by;
  else if (unit === 'hour') out.hour += by;
  else if (unit === 'day' || unit === 'week') out.day += by * (unit === 'week' ? 7 : 1);
  else out.month += by;
  const normal = new Date(Date.UTC(out.year, out.month - 1, out.day, out.hour, out.minute));
  return { year: normal.getUTCFullYear(), month: normal.getUTCMonth() + 1, day: normal.getUTCDate(), hour: normal.getUTCHours(), minute: normal.getUTCMinutes(), second: 0 };
};
// The calendar window `at` falls in: [start, end).
export function calendarWindow(unit, at, zone) {
  const tz = zoneOf(zone), wall = wallOf(at, tz);
  let start = { year: wall.year, month: wall.month, day: wall.day, hour: wall.hour, minute: wall.minute, second: 0 };
  if (unit !== 'minute') start.minute = 0;
  if (unit === 'day' || unit === 'week' || unit === 'month') start.hour = 0;
  if (unit === 'week') start = shift(start, 'day', -((wall.weekday + 6) % 7));
  if (unit === 'month') start.day = 1;
  return { start: instantAtOrAfter(start, tz), end: instantAtOrAfter(shift(start, unit, 1), tz) };
}
export const windowOf = (limit, at, zone) => limit.mode === 'sliding' ? { start: at - limit.size * UNIT_MS[limit.unit], end: null } : calendarWindow(limit.unit, at, zone);

// `fires`: what the schedule ran lately, [{ at, status }]; `used`: how many of its ended runs counted, ever. Answers { ok } or { ok: false, reason,
// until?, ended? }: `ended` when the total is used up (the schedule stops), `until` when a window is full (it may run again then).
export const counts = (limits, status) => status === 'running' || (limits?.count ?? DEFAULT_COUNT).includes(status);
export function checkLimits(limits, { fires = [], used = 0 } = {}, at, zone) {
  const counted = fires.filter(item => counts(limits, item.status)), running = fires.filter(item => item.status === 'running').length;
  if (limits?.total && used + running >= limits.total) return { ok: false, ended: true, reason: `총 ${limits.total}회를 모두 실행했습니다.` };
  let blocked = null;
  for (const limit of limits?.windows ?? []) {
    const window = windowOf(limit, at, zone), used = counted.filter(item => item.at >= window.start && (window.end === null || item.at < window.end)).length;
    if (used < limit.count) continue;
    // A sliding window frees a place when its oldest counted run leaves it.
    const until = window.end ?? Math.min(...counted.filter(item => item.at >= window.start).map(item => item.at)) + limit.size * UNIT_MS[limit.unit];
    const text = limit.mode === 'sliding' ? `최근 ${limit.size}${UNIT_NAMES[limit.unit]}에 ${limit.count}회` : `${{ minute: '이번 분', hour: '이번 시간', day: '오늘', week: '이번 주', month: '이번 달' }[limit.unit]} ${limit.count}회`;
    if (!blocked || until > blocked.until) blocked = { ok: false, until, reason: `${text} 제한에 닿았습니다.` };
  }
  return blocked ?? { ok: true };
}

// How far back a schedule must remember its runs to judge its windows.
export const memoryMs = limits => Math.max(0, ...(limits?.windows ?? []).map(limit => (limit.mode === 'sliding' ? limit.size : 1) * UNIT_MS[limit.unit] + (limit.unit === 'month' ? 2 * UNIT_MS.day : 0)));
