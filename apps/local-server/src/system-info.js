import os from 'node:os';

// The host load the status bar shows (`system/info`). CPU usage is the busy share between two samples of the cores' times, so a reading is only as good as
// the time between its two samples. Every window polls on its own, and a call used to measure "since the previous call, from whichever window": with two
// windows one of them got a few milliseconds of CPU time (a noisy 0 or 100) and the other the rest. A reading is now taken at most once per `ttlMs` and
// every caller inside that time gets it (the cores are read once, not once per window), so a sample always spans at least that long.
export const SYSTEM_INFO_TTL_MS = 1000;

export function createSystemInfo({ osApi = os, now = Date.now, ttlMs = SYSTEM_INFO_TTL_MS, platform = process.platform } = {}) {
  const times = () => osApi.cpus().map(cpu => ({ ...cpu.times }));
  let sample = times(), last = null;
  return function systemInfo() {
    const at = now();
    if (last && at - last.at >= 0 && at - last.at < ttlMs) return last.value;
    const current = times();
    let busy = 0, total = 0;
    current.forEach((core, index) => {
      const before = sample[index] || core;
      const all = Object.values(core).reduce((a, b) => a + b, 0) - Object.values(before).reduce((a, b) => a + b, 0);
      total += all; busy += all - (core.idle - before.idle);
    });
    sample = current;
    const memory = { total: osApi.totalmem(), used: osApi.totalmem() - osApi.freemem() };
    last = { at, value: { cpu: total > 0 ? Math.round(busy / total * 100) : 0, cores: current.length, memory, uptime: Math.round(osApi.uptime()), platform, hostname: osApi.hostname() } };
    return last.value;
  };
}
