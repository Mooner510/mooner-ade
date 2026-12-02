import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSystemInfo, SYSTEM_INFO_TTL_MS } from '../apps/local-server/src/system-info.js';

// A host whose cores add `busy` and `idle` ticks per second of its own clock.
function fakeHost({ cores = 2 } = {}) {
  const host = { clock: 0, reads: 0, load: 0.5, ticks: Array.from({ length: cores }, () => ({ user: 0, nice: 0, sys: 0, idle: 0, irq: 0 })) };
  host.advance = ms => { host.clock += ms; for (const core of host.ticks) { core.user += Math.round(ms * host.load); core.idle += Math.round(ms * (1 - host.load)); } };
  host.os = { cpus: () => { host.reads++; return host.ticks.map(core => ({ times: { ...core } })); }, totalmem: () => 1000, freemem: () => 400, uptime: () => 12.4, hostname: () => 'pc' };
  return host;
}

test('a reading is shared by every caller for a second: the cores are read once, not once per window', () => {
  const host = fakeHost();
  const info = createSystemInfo({ osApi: host.os, now: () => host.clock, platform: 'darwin' });
  const start = host.reads;
  host.advance(2000);
  const first = info();
  assert.deepEqual([first.cpu, first.cores, first.memory, first.uptime, first.platform, first.hostname], [50, 2, { total: 1000, used: 600 }, 12, 'darwin', 'pc']);
  assert.equal(host.reads, start + 1);
  host.advance(100);
  host.load = 1;
  assert.equal(info(), first, 'a second window asking 100 ms later gets the same reading');
  host.advance(SYSTEM_INFO_TTL_MS - 101);
  assert.equal(info(), first);
  assert.equal(host.reads, start + 1, 'still one read of the cores');
  host.advance(1);
  const next = info();
  assert.notEqual(next, first);
  assert.equal(host.reads, start + 2);
});

test('with two windows polling out of step, every reading covers the time since the last reading, never a few milliseconds', () => {
  const host = fakeHost();
  const info = createSystemInfo({ osApi: host.os, now: () => host.clock });
  host.advance(5000);
  assert.equal(info().cpu, 50);
  // Window A asks at every 5 s, window B 40 ms after it, while the load changes between the calls: B must not report the load of a 40 ms slice.
  const seen = [];
  for (let round = 0; round < 4; round++) {
    host.load = round % 2 ? 0.2 : 0.8;
    host.advance(4960);
    seen.push(info().cpu);
    host.advance(40);
    seen.push(info().cpu);
  }
  for (let round = 0; round < 4; round++) assert.equal(seen[round * 2], seen[round * 2 + 1], 'both windows see the same value');
  assert.deepEqual(seen.filter((_, index) => index % 2 === 0), [80, 20, 80, 20]);
});

test('an idle host and a changed number of cores do not break the reading', () => {
  const host = fakeHost({ cores: 1 });
  const info = createSystemInfo({ osApi: host.os, now: () => host.clock });
  assert.equal(info().cpu, 0, 'no time has passed: 0, not NaN');
  host.load = 0;
  host.advance(1500);
  assert.equal(info().cpu, 0);
  host.ticks.push({ user: 5, nice: 0, sys: 0, idle: 5, irq: 0 });
  host.advance(1500);
  assert.equal(info().cores, 2);
});
