import assert from 'node:assert/strict';
import test from 'node:test';
import { createActivity, SEEN_KEEP_MS, SEEN_MAX } from '../apps/desktop/src/activity.js';

function setup({ focused = false, idle = 0 } = {}) {
  const clock = { now: 1_000_000, focused, idle };
  const activity = createActivity({ now: () => clock.now, isFocused: () => clock.focused, idleSeconds: () => clock.idle });
  return { clock, activity };
}

test('a focused window reports the system idle time, not the time since focus', () => {
  const { clock, activity } = setup({ focused: true, idle: 0 });
  assert.deepEqual(activity.snapshot(), { focused: true, idleMs: 0, seen: {} });
  clock.idle = 200; // walked away from a focused window
  assert.deepEqual(activity.snapshot(), { focused: true, idleMs: 200_000, seen: {} });
});

test('without focus the idle time counts from the moment the last window lost it', () => {
  const { clock, activity } = setup({ focused: true });
  clock.now += 10_000;
  clock.focused = false;
  activity.blurred();
  clock.now += 90_000;
  assert.deepEqual(activity.snapshot(), { focused: false, idleMs: 90_000, seen: {} });
  clock.now += 100_000;
  assert.equal(activity.snapshot().idleMs, 190_000);
});

test('moving the focus to another window of the app is not leaving the app', () => {
  const { clock, activity } = setup({ focused: true });
  clock.now += 60_000;
  activity.blurred();   // window A lost it ...
  clock.now += 5;       // ... and window B has it
  assert.deepEqual(activity.snapshot(), { focused: true, idleMs: 0, seen: {} });
});

test('coming back ends the idle time and a new blur starts it over', () => {
  const { clock, activity } = setup({ focused: false });
  clock.now += 500_000;
  assert.equal(activity.snapshot().idleMs, 500_000, 'just started: counted from the start');
  clock.focused = true;
  assert.equal(activity.snapshot().idleMs, 0);
  clock.focused = false;
  activity.blurred();
  clock.now += 1_000;
  assert.equal(activity.snapshot().idleMs, 1_000);
});

test('a bad system idle value reads as zero', () => {
  const { clock, activity } = setup({ focused: true });
  clock.idle = NaN;
  assert.equal(activity.snapshot().idleMs, 0);
});

test('what the person looked at is reported with its time, and forgotten after the keep time', () => {
  const { clock, activity } = setup({ focused: true });
  activity.seen('chat-1');
  clock.now += 1_000;
  activity.seen('term-2');
  assert.deepEqual(activity.snapshot().seen, { 'chat-1': 1_000_000, 'term-2': 1_001_000 });
  clock.now += SEEN_KEEP_MS - 500; // chat-1 is now older than the keep time, term-2 is not
  assert.deepEqual(Object.keys(activity.snapshot().seen), ['term-2']);
});

test('seeing the same id again moves it to the newest time; bad ids and too many are ignored or dropped', () => {
  const { clock, activity } = setup({ focused: true });
  activity.seen('a');
  clock.now += 5_000;
  activity.seen('a');
  assert.deepEqual(activity.snapshot().seen, { a: 1_005_000 });
  for (const bad of [undefined, null, 7, '', 'x'.repeat(129)]) activity.seen(bad);
  assert.deepEqual(Object.keys(activity.snapshot().seen), ['a']);
  for (let n = 0; n < SEEN_MAX + 20; n++) activity.seen(`id-${n}`);
  const ids = Object.keys(activity.snapshot().seen);
  assert.equal(ids.length, SEEN_MAX);
  assert.ok(ids.includes(`id-${SEEN_MAX + 19}`) && !ids.includes('a'), 'the oldest went first');
});
