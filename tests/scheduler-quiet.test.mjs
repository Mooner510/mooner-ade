import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQuiet, quietAt, validQuiet } from '../apps/local-server/src/scheduler/quiet.js';

// Quiet hours (docs/SCHEDULER.md "방해 금지"): local times, a span over midnight, held notices summed up once when the hours end.
const local = (h, m = 0) => new Date(2026, 11, 11, h, m).getTime();

test('the hours: off by default, a span within a day and one over midnight, and when they end', () => {
  assert.equal(validQuiet({ on: true, from: '22:00', to: '08:00' }), true);
  assert.equal(validQuiet({ on: true, from: '24:00', to: '08:00' }), false);
  assert.equal(validQuiet({ on: true, from: '22:00', to: '08:00', extra: 1 }), false);
  const night = { on: true, from: '22:00', to: '08:00' };
  assert.deepEqual(quietAt(night, local(23)), { quiet: true, until: new Date(2026, 11, 12, 8).getTime() });
  assert.deepEqual(quietAt(night, local(7, 59)), { quiet: true, until: local(8) });
  assert.equal(quietAt(night, local(8)).quiet, false);
  assert.equal(quietAt({ ...night, on: false }, local(23)).quiet, false);
  assert.equal(quietAt({ on: true, from: '12:00', to: '13:00' }, local(12, 30)).quiet, true);
  assert.equal(quietAt({ on: true, from: '12:00', to: '13:00' }, local(13, 30)).quiet, false);
});

test('a notice in the hours is held, the end sends one that counts them; outside them it goes at once', () => {
  const clock = { at: local(23) }, sent = [], timers = [];
  const quiet = createQuiet({ send: (notice, info) => sent.push({ ...notice, ...info }), now: () => clock.at, setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; }, clearTimer: timer => { timer.cleared = true; } });
  quiet.configure({ on: true, from: '22:00', to: '08:00' });
  assert.equal(quiet.notify({ title: '조사', status: 'attention', workflowId: 'a' }), true);
  assert.equal(quiet.notify({ title: '빌드', status: 'failed', workflowId: 'b' }), true);
  assert.equal(quiet.notify({ title: '백업', status: 'done', workflowId: 'c' }), true);
  assert.equal(sent.length, 0); assert.equal(quiet.held(), 3);
  const live = timers.filter(timer => !timer.cleared).at(-1);
  assert.equal(live.ms, 9 * 3600_000);
  clock.at = local(8) + 86_400_000; live.fn();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, '방해 금지 동안 알림 3건'); assert.equal(sent[0].held, 3); assert.equal(sent[0].status, 'attention');
  assert.match(sent[0].body, /확인 필요 1건, 실패 1건, 그 밖 1건\. 조사, 빌드, 백업/);
  assert.equal(quiet.notify({ title: '낮', status: 'done' }), false);
  assert.equal(sent.length, 2);
  // Turning the hours off lets what was held go at once.
  clock.at = local(23); quiet.notify({ title: '밤', status: 'done' });
  quiet.configure({ on: false, from: '22:00', to: '08:00' });
  assert.equal(sent.length, 3); assert.equal(sent[2].title, '방해 금지 동안 알림 1건');
});
