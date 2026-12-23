import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createKeepAwake } from '../apps/desktop/src/keep-awake.js';

test('the PC is held awake while work runs, on wall power only', () => {
  const calls = []; let battery = false, next = 0;
  const powerMonitor = Object.assign(new EventEmitter(), { isOnBatteryPower: () => battery });
  const awake = createKeepAwake({ powerMonitor, powerSaveBlocker: { start: type => { calls.push(type); return next++; }, stop: id => calls.push(id) } });
  awake.set(true); awake.set(true);
  assert.deepEqual(calls, ['prevent-app-suspension'], 'held once'); assert.equal(awake.active(), true);
  battery = true; powerMonitor.emit('on-battery');
  assert.deepEqual(calls, ['prevent-app-suspension', 0], 'the first blocker has the id 0'); assert.equal(awake.active(), false);
  battery = false; powerMonitor.emit('on-ac'); assert.equal(awake.active(), true);
  awake.set(false); assert.equal(calls.at(-1), 1); assert.equal(awake.active(), false);
  powerMonitor.emit('on-ac'); assert.equal(awake.active(), false);
});
