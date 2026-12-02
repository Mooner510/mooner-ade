import test from 'node:test';
import assert from 'node:assert/strict';
import { createPerfCounters } from '../apps/local-server/src/perf-counters.js';

test('perf counters count actions and message bytes, and reset on request', () => {
  let clock = 1000;
  const counters = createPerfCounters({ now: () => clock });
  counters.api('git/status'); counters.api('git/status'); counters.ws('chat/state', 120); counters.ws(undefined, 5);
  clock = 2000;
  const first = counters.snapshot({ reset: true });
  assert.deepEqual(first.api, { 'git/status': { count: 2, bytes: 0 } });
  assert.deepEqual(first.ws, { 'chat/state': { count: 1, bytes: 120 }, '?': { count: 1, bytes: 5 } });
  assert.equal(first.since, 1000);
  const second = counters.snapshot();
  assert.deepEqual(second.api, {}); assert.equal(second.since, 2000);
});
