import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCron, nextRun, nextRuns, parseCron, wallOf } from '../apps/local-server/src/scheduler/cron.js';
import { calendarWindow, checkLimits } from '../apps/local-server/src/scheduler/limits.js';

const iso = list => list.map(at => new Date(at).toISOString().slice(0, 16));

test('cron reads the five fields, names, steps and aliases, and says what is wrong', () => {
  const cron = parseCron('*/15 9-17 * JAN,MAR MON-FRI');
  assert.deepEqual([...cron.minute], [0, 15, 30, 45]);
  assert.deepEqual([...cron.hour].length, 9);
  assert.deepEqual([...cron.month], [1, 3]);
  assert.deepEqual([...cron.weekday], [1, 2, 3, 4, 5]);
  assert.deepEqual([...parseCron('0 0 * * 7').weekday], [0]);
  assert.equal(parseCron('@daily').fields.join(' '), '0 0 * * *');
  for (const [expression, message] of [['', /입력/], ['* * *', /다섯/], ['60 * * * *', /0~59/], ['* * * * 8', /0~7/], ['5-1 * * * *', /시작이 끝/], ['@reboot', /지원하지 않는/], ['*/0 * * * *', /1 이상/], ['x * * * *', /읽을 수 없/]]) {
    assert.throws(() => parseCron(expression), message, expression);
  }
});

test('the next times follow the time zone, and day-of-month or weekday is either', () => {
  assert.deepEqual(iso(nextRuns('0 9 * * 1-5', Date.parse('2026-12-05T00:00:00Z'), 'Asia/Seoul', 3)), ['2026-12-07T00:00', '2026-12-08T00:00', '2026-12-09T00:00']);
  assert.deepEqual(iso(nextRuns('0 0 1,15 * 5', Date.parse('2026-12-01T00:00:00Z'), 'UTC', 4)), ['2026-12-04T00:00', '2026-12-11T00:00', '2026-12-15T00:00', '2026-12-18T00:00']);
  assert.deepEqual(iso(nextRuns('0 0 29 2 *', Date.parse('2026-01-01T00:00:00Z'), 'UTC', 2)), ['2028-02-29T00:00', '2032-02-29T00:00']);
  assert.equal(nextRun('0 0 30 2 *', Date.parse('2026-01-01T00:00:00Z'), 'UTC'), null);
  // Strictly after: a time equal to `after` is not the next one.
  assert.equal(new Date(nextRun('* * * * *', Date.parse('2026-12-01T00:01:00Z'), 'UTC')).toISOString(), '2026-12-01T00:02:00.000Z');
});

test('daylight saving: a skipped time does not run, a repeated time runs once', () => {
  // New York 2026-03-08 02:00 jumps to 03:00: 02:30 that day does not exist.
  assert.deepEqual(iso(nextRuns('30 2 * * *', Date.parse('2026-03-07T12:00:00Z'), 'America/New_York', 2)), ['2026-03-09T06:30', '2026-03-10T06:30']);
  // 2026-11-01 01:00-02:00 comes twice: 01:30 runs at the first one only.
  assert.deepEqual(iso(nextRuns('30 1 * * *', Date.parse('2026-10-31T12:00:00Z'), 'America/New_York', 2)), ['2026-11-01T05:30', '2026-11-02T06:30']);
  assert.deepEqual(iso(nextRuns('*/20 1 * * *', Date.parse('2026-11-01T05:30:00Z'), 'America/New_York', 2)), ['2026-11-01T05:40', '2026-11-02T06:00']);
});

test('the Korean description reads like a sentence', () => {
  assert.equal(describeCron('0 9 * * 1-5'), '평일 9시 0분');
  assert.equal(describeCron('*/15 9-18 * * MON-FRI'), '평일 9시~18시 15분마다');
  assert.equal(describeCron('0 0 1,15 * 5'), '매월 1일, 15일 또는 금요일 0시 0분');
  assert.equal(describeCron('* * * * *'), '매분');
  assert.equal(describeCron('@hourly'), '매시 0분');
  assert.equal(describeCron('0 0 * * 0'), '매주 일요일 0시 0분');
  assert.equal(describeCron('30 7 * * 6,0'), '주말 7시 30분');
});

test('calendar windows start on the hour, at midnight, on Monday, on the 1st, in the zone', () => {
  const at = Date.parse('2026-12-03T15:20:00Z'); // Thursday, 2026-12-04 00:20 in Seoul
  const day = calendarWindow('day', at, 'Asia/Seoul'), week = calendarWindow('week', at, 'Asia/Seoul'), month = calendarWindow('month', at, 'Asia/Seoul');
  assert.equal(new Date(day.start).toISOString(), '2026-12-03T15:00:00.000Z');
  assert.equal(new Date(day.end).toISOString(), '2026-12-04T15:00:00.000Z');
  assert.equal(wallOf(week.start, 'Asia/Seoul').weekday, 1);
  assert.equal(new Date(week.start).toISOString(), '2026-11-29T15:00:00.000Z');
  assert.equal(new Date(month.start).toISOString(), '2026-11-30T15:00:00.000Z');
  assert.equal(new Date(month.end).toISOString(), '2026-12-31T15:00:00.000Z');
});

test('limits: the total ends, a window skips until it frees, only the named results count', () => {
  const at = Date.parse('2026-12-04T10:30:00Z');
  const fires = [{ at: at - 50 * 60_000, status: 'done' }, { at: at - 20 * 60_000, status: 'failed' }, { at: at - 10 * 60_000, status: 'stopped' }];
  assert.deepEqual(checkLimits({ total: 5, windows: [], count: ['done', 'failed', 'timeout'] }, { fires, used: 5 }, at, 'UTC').ended, true);
  assert.equal(checkLimits({ total: 5, windows: [], count: ['done'] }, { fires, used: 4 }, at, 'UTC').ok, true);
  const hour = checkLimits({ total: 0, windows: [{ count: 2, unit: 'hour', mode: 'calendar' }], count: ['done', 'failed', 'stopped'] }, { fires, used: 3 }, at, 'UTC');
  assert.equal(hour.ok, false); assert.equal(new Date(hour.until).toISOString(), '2026-12-04T11:00:00.000Z'); assert.match(hour.reason, /이번 시간 2회/);
  // Stopped runs are not counted unless the schedule says so.
  assert.equal(checkLimits({ windows: [{ count: 2, unit: 'hour', mode: 'calendar' }], count: ['done', 'failed'] }, { fires, used: 2 }, at, 'UTC').ok, true);
  // Two windows at once: the day still has room, the hour does not.
  assert.equal(checkLimits({ windows: [{ count: 10, unit: 'day', mode: 'calendar' }, { count: 1, unit: 'hour', mode: 'calendar' }], count: ['done', 'failed'] }, { fires, used: 2 }, at, 'UTC').ok, false);
  // Sliding: the last 30 minutes hold one counted run (20 min ago); it frees 10 minutes from now.
  const sliding = checkLimits({ windows: [{ count: 1, unit: 'minute', mode: 'sliding', size: 30 }], count: ['done', 'failed'] }, { fires, used: 2 }, at, 'UTC');
  assert.equal(sliding.ok, false); assert.equal(sliding.until, at + 10 * 60_000);
  // A run still going counts already.
  assert.equal(checkLimits({ total: 1, windows: [] }, { fires: [{ at, status: 'running' }], used: 0 }, at, 'UTC').ok, false);
});
