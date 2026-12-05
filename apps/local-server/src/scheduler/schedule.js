// A schedule (docs/SCHEDULER.md): when a Command runs by itself. A cron expression in a time zone, an optional start and end, what to do with the
// times the app missed (it was off or asleep), how many times it may run, and for a service whether it turns it on or off.
import { fault } from '../files.js';
import { parseCron, validZone } from './cron.js';
import { COUNTABLE, DEFAULT_COUNT, UNITS } from './limits.js';
import { josa } from './josa.js';

export const MISSED = ['skip', 'once', 'all'];
export const SCHEDULE_LIMITS = { schedules: 500, windows: 10 };
const ID = /^[A-Za-z0-9-]{8,64}$/;
const bad = message => fault('INVALID_INPUT', message);
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const when = (value, name) => {
  if (value === undefined || value === null || value === '') return null;
  const at = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(at)) throw bad(`${name}${josa(name, '을/를')} 읽을 수 없습니다.`);
  return at;
};
const count = (value, name, { min = 1, max = 1_000_000 } = {}) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name}${josa(name, '은/는')} ${min}에서 ${max} 사이의 정수여야 합니다.`);
  return n;
};

export function cleanSchedule(input, { by = 'user', previous = null, command, newId, now = Date.now() } = {}) {
  const value = object(input);
  if (!command) throw fault('NOT_FOUND', '스케줄의 Command를 찾을 수 없습니다.', 404);
  if (previous && previous.commandId !== command.id) throw bad('스케줄의 Command는 바꿀 수 없습니다.');
  // A person's Bypass chat stays theirs: an agent cannot make it run by itself, nor change when it does.
  if (by === 'agent' && command.chat?.mode === 'bypass') throw fault('FORBIDDEN', 'Bypass 모드인 Command의 스케줄은 사용자만 정할 수 있습니다.', 403);
  const cron = String(value.cron ?? '').trim().replace(/\s+/g, ' ');
  parseCron(cron);
  const zone = typeof value.zone === 'string' ? value.zone.trim() : '';
  if (!validZone(zone)) throw bad(`시간대 "${zone.slice(0, 60)}"를 알 수 없습니다.`);
  const start = when(value.start, '시작 일시'), end = when(value.end, '종료 일시');
  if (start !== null && end !== null && end <= start) throw bad('종료 일시는 시작 일시보다 뒤여야 합니다.');
  const limits = object(value.limits), windows = Array.isArray(limits.windows) ? limits.windows : [];
  if (windows.length > SCHEDULE_LIMITS.windows) throw bad(`기간 제한은 ${SCHEDULE_LIMITS.windows}개까지 넣을 수 있습니다.`);
  const counted = Array.isArray(limits.count) ? [...new Set(limits.count.filter(item => COUNTABLE.includes(item)))] : DEFAULT_COUNT;
  return {
    id: previous?.id ?? (ID.test(value.id ?? '') ? value.id : newId()),
    commandId: command.id,
    name: String(value.name ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60),
    enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
    cron, zone, start, end,
    missed: MISSED.includes(value.missed) ? value.missed : 'skip',
    ...(command.kind === 'service' && { action: value.action === 'off' ? 'off' : 'on' }),
    limits: {
      total: limits.total === undefined || limits.total === null || limits.total === 0 || limits.total === '' ? 0 : count(limits.total, '총 횟수'),
      windows: windows.map(item => {
        const limit = object(item);
        if (!UNITS.includes(limit.unit)) throw bad('기간 제한의 단위를 고르세요.');
        const mode = limit.mode === 'sliding' ? 'sliding' : 'calendar';
        return { count: count(limit.count, '기간 제한 횟수'), unit: limit.unit, mode, ...(mode === 'sliding' && { size: count(limit.size ?? 1, '기간 길이', { max: 1000 }) }) };
      }),
      count: counted
    },
    createdBy: previous?.createdBy ?? (by === 'agent' ? 'agent' : 'user'),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now
  };
}
