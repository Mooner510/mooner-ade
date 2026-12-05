// Cron expressions for the scheduler (docs/SCHEDULER.md): the five standard fields (minute hour day-of-month month day-of-week), `*`, lists, ranges,
// steps, month and weekday names (JAN, MON), 0 and 7 both Sunday, and the @yearly/@monthly/@weekly/@daily/@hourly aliases. No dependency.
// Times are wall-clock times in an IANA time zone ('' = this machine's). A time a DST change skips does not run; a time it repeats runs once.
// When both day-of-month and day-of-week are restricted, either matching is enough (as in every cron).
import { fault } from '../files.js';
import { josa } from './josa.js';

const ALIASES = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' };
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const FIELDS = [
  { name: '분', min: 0, max: 59 },
  { name: '시', min: 0, max: 23 },
  { name: '일', min: 1, max: 31 },
  { name: '월', min: 1, max: 12, names: MONTHS, base: 1 },
  { name: '요일', min: 0, max: 7, names: DAYS, base: 0 }
];
const bad = message => fault('INVALID_INPUT', message, 400);

function value(text, field) {
  const upper = text.toUpperCase(), named = field.names?.indexOf(upper) ?? -1;
  if (named >= 0) return named + field.base;
  if (!/^\d+$/.test(text)) throw bad(`${field.name} 값 "${text}"${josa(text, '을/를')} 읽을 수 없습니다.`);
  const number = Number(text);
  if (number < field.min || number > field.max) throw bad(`${field.name} 값 ${number}${josa(number, '은/는')} ${field.min}~${field.max} 사이여야 합니다.`);
  return number;
}
function field(text, spec) {
  const out = new Set();
  for (const part of text.split(',')) {
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined || !range) throw bad(`${spec.name} 필드 "${text}"를 읽을 수 없습니다.`);
    const step = stepText === undefined ? 1 : /^\d+$/.test(stepText) && Number(stepText) > 0 ? Number(stepText) : NaN;
    if (!step) throw bad(`${spec.name} 간격 "${stepText}"는 1 이상의 수여야 합니다.`);
    let from, to;
    if (range === '*') { from = spec.min; to = spec.name === '요일' ? 6 : spec.max; }
    else if (range.includes('-')) {
      const [a, b, more] = range.split('-');
      if (more !== undefined) throw bad(`${spec.name} 범위 "${range}"를 읽을 수 없습니다.`);
      from = value(a, spec); to = value(b, spec);
      if (from > to) throw bad(`${spec.name} 범위 "${range}"의 시작이 끝보다 큽니다.`);
    } else { from = value(range, spec); to = stepText === undefined ? from : spec.name === '요일' ? 6 : spec.max; }
    for (let item = from; item <= to; item += step) out.add(spec.name === '요일' && item === 7 ? 0 : item);
  }
  return out;
}

// { minute, hour, day, month, weekday: Set, dayAny, weekdayAny, source } or a 400 error with a Korean message.
export function parseCron(expression) {
  const source = String(expression ?? '').trim().replace(/\s+/g, ' ');
  if (!source) throw bad('Cron 식을 입력하세요.');
  const text = ALIASES[source.toLowerCase()] ?? source;
  if (text.startsWith('@')) throw bad(`"${source}"는 지원하지 않는 별칭입니다. @yearly, @monthly, @weekly, @daily, @hourly를 쓸 수 있습니다.`);
  const parts = text.split(' ');
  if (parts.length !== 5) throw bad('Cron 식은 분 시 일 월 요일의 다섯 칸이어야 합니다.');
  const [minute, hour, day, month, weekday] = parts.map((part, index) => field(part, FIELDS[index]));
  return { minute, hour, day, month, weekday, dayAny: parts[2] === '*', weekdayAny: parts[4] === '*', fields: parts, source };
}

// ---- wall-clock times in a time zone ----
const formats = new Map();
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export const zoneOf = zone => zone || localZone();
export function validZone(zone) {
  if (!zone) return true;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}
function format(zone) {
  let made = formats.get(zone);
  if (!made) {
    made = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    formats.set(zone, made);
  }
  return made;
}
// { year, month (1-12), day, hour, minute, second, weekday (0 = Sunday) } of an instant in `zone`.
export function wallOf(instant, zone) {
  const out = {};
  for (const part of format(zoneOf(zone)).formatToParts(new Date(instant))) {
    if (part.type === 'weekday') out.weekday = DAYS.indexOf(part.value.toUpperCase().slice(0, 3));
    else if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  if (out.hour === 24) out.hour = 0;
  return out;
}
const asUtc = wall => Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour ?? 0, wall.minute ?? 0, wall.second ?? 0);
const offsetAt = (instant, zone) => asUtc(wallOf(instant, zone)) - Math.floor(instant / 1000) * 1000;
// The instants whose wall clock in `zone` reads `wall`, earliest first: none in a DST gap, two in a DST overlap.
export function instantsOf(wall, zone) {
  const target = asUtc(wall), out = new Set();
  for (const probe of [target - 12 * 3600_000, target + 12 * 3600_000]) {
    const instant = target - offsetAt(probe, zone), back = wallOf(instant, zone);
    if (asUtc(back) === target) out.add(instant);
  }
  return [...out].sort((a, b) => a - b);
}
// The first instant at or after `wall` that exists (a time in a DST gap moves to the end of the gap).
export function instantAtOrAfter(wall, zone) {
  const found = instantsOf(wall, zone);
  if (found.length) return found[0];
  for (let minute = 1; minute <= 180; minute++) {
    const later = new Date(asUtc(wall) + minute * 60_000);
    const next = instantsOf({ year: later.getUTCFullYear(), month: later.getUTCMonth() + 1, day: later.getUTCDate(), hour: later.getUTCHours(), minute: later.getUTCMinutes(), second: 0 }, zone);
    if (next.length) return next[0];
  }
  return asUtc(wall);
}

const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
function dayMatches(cron, year, month, day) {
  if (!cron.month.has(month)) return false;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (cron.dayAny && cron.weekdayAny) return true;
  if (cron.dayAny) return cron.weekday.has(weekday);
  if (cron.weekdayAny) return cron.day.has(day);
  return cron.day.has(day) || cron.weekday.has(weekday);
}

// The next time `expression` fires strictly after `after` (ms), in `zone`; null when there is none within `years` (e.g. Feb 30).
export function nextRun(expression, after, zone = '', { years = 8 } = {}) {
  const cron = typeof expression === 'string' ? parseCron(expression) : expression, tz = zoneOf(zone);
  const start = wallOf(after, tz), hours = [...cron.hour].sort((a, b) => a - b), minutes = [...cron.minute].sort((a, b) => a - b);
  let { year, month, day } = start;
  for (let step = 0; step < years * 366; step++) {
    if (dayMatches(cron, year, month, day)) {
      const today = step === 0;
      for (const hour of hours) {
        if (today && hour < start.hour) continue;
        for (const minute of minutes) {
          if (today && hour === start.hour && minute <= start.minute) continue;
          // The earliest instant reading this time: a time that comes twice runs at its first, and is not run again at its second.
          const instant = instantsOf({ year, month, day, hour, minute, second: 0 }, tz)[0];
          if (instant !== undefined && instant > after) return instant;
        }
      }
    }
    day += 1;
    if (day > daysIn(year, month)) { day = 1; month += 1; if (month > 12) { month = 1; year += 1; } }
  }
  return null;
}
export function nextRuns(expression, after, zone = '', count = 5) {
  const cron = parseCron(expression), out = [];
  let at = after;
  while (out.length < count) { const next = nextRun(cron, at, zone); if (next === null) break; out.push(next); at = next; }
  return out;
}

// ---- in Korean: "평일 9~18시 매시 0분" ----
const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
function list(text, spec, show) {
  return text.split(',').map(part => {
    const [range, step] = part.split('/');
    if (range === '*') return step ? `${step}${spec.every}마다` : '';
    const [a, b] = range.split('-'), from = show(value(a, FIELDS[spec.index])), to = b === undefined ? null : show(value(b, FIELDS[spec.index]));
    if (to === null) return step ? `${from}부터 ${step}${spec.every}마다` : from;
    return step ? `${from}~${to} ${step}${spec.every}마다` : `${from}~${to}`;
  }).filter(Boolean).join(', ');
}
export function describeCron(expression) {
  const cron = parseCron(expression), [minute, hour, day, month, weekday] = cron.fields;
  const out = [];
  const weekdayText = () => {
    const days = [...cron.weekday].sort((a, b) => a - b).join(',');
    return days === '1,2,3,4,5' ? '평일' : days === '0,6' ? '주말' : `${list(weekday, { index: 4, every: '일' }, n => DAY_NAMES[n % 7])}요일`;
  };
  const dayText = () => list(day, { index: 2, every: '일' }, n => `${n}일`);
  if (month !== '*') out.push(list(month, { index: 3, every: '개월' }, n => `${n}월`));
  if (day !== '*' && weekday !== '*') out.push(`${month === '*' ? '매월 ' : ''}${dayText()} 또는 ${weekdayText()}`);
  else if (day !== '*') out.push(`${month === '*' ? '매월 ' : ''}${dayText()}`);
  else if (weekday !== '*') { const text = weekdayText(); out.push(text === '평일' || text === '주말' ? text : `매주 ${text}`); }
  else if (hour !== '*') out.push('매일');
  if (/^\d+$/.test(hour) && /^\d+$/.test(minute)) out.push(`${hour}시 ${minute}분`);
  else if (hour === '*' && minute === '*') out.push('매분');
  else {
    out.push(hour === '*' ? '매시' : list(hour, { index: 1, every: '시간' }, n => `${n}시`));
    out.push(minute === '*' ? '매분' : list(minute, { index: 0, every: '분' }, n => `${n}분`));
  }
  return out.filter(Boolean).join(' ');
}
