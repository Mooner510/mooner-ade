// recovery.js and its watcher with a stand-in for the app (fixtures/recovery-app.mjs), as real processes: only the app itself can be ended from outside.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DELAYS, recentRestarts, recoveryFiles, restartDelay } from '../apps/desktop/src/recovery.js';

const fixture = fileURLToPath(new URL('./fixtures/recovery-app.mjs', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what, check) => { for (let i = 0; i < 1000; i++) { const value = check(); if (value) return value; await sleep(20); } assert.fail(`${what} did not happen`); };

function rig(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-recovery-')), files = recoveryFiles(path.join(root, 'recovery'));
  fs.writeFileSync(path.join(root, 'options.json'), JSON.stringify({ checkMs: 300, delays: { settle: 200, later: 200, cameUp: 15_000 }, ...options }));
  const lines = file => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const app = {
    root, files,
    runs: () => lines(path.join(root, 'runs.jsonl')).map(line => JSON.parse(line)),
    log: () => lines(files.log).join('\n'),
    watchers: () => [...app.log().matchAll(/감시 연결 \(pid (\d+)\)/g)].map(match => Number(match[1])),
    // Renamed into place: the stand-in would take a file that is still empty for no order, and remove it.
    order: what => { fs.writeFileSync(path.join(root, 'order.new'), what); fs.renameSync(path.join(root, 'order.new'), path.join(root, 'order')); },
    start: () => { spawn(process.execPath, [fixture, root], { stdio: 'ignore', windowsHide: true }).unref(); return app.run(1); },
    // The nth start of the app, once it is up (and watched, unless told otherwise).
    async run(n, watched = true) {
      const run = await until(`start ${n}`, () => app.runs()[n - 1]);
      if (watched) await until(`the watcher of start ${n}`, () => app.log().split(`시작 (pid ${run.pid})`)[1]?.includes('감시 연결'));
      return run;
    },
    kill: run => process.kill(run.pid, 'SIGKILL')
  };
  t.after(async () => {
    const last = app.runs().at(-1);
    if (last && alive(last.pid)) { app.order('quit'); await until('the end of the app', () => !alive(last.pid)); }
    await until('the end of the watchers', () => !app.watchers().some(alive));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return app;
}

test('an app that was ended from outside is started again, knows that, and is watched again', { timeout: 60_000 }, async t => {
  const app = rig(t), first = await app.start();
  assert.equal(first.recovered, false);
  app.kill(first);
  const second = await app.run(2);
  assert.equal(second.recovered, true);
  app.kill(second);
  await app.run(3);
  assert.equal(JSON.parse(fs.readFileSync(app.files.restarts, 'utf8')).length, 2);
  assert.match(app.log(), new RegExp(`정상 종료 없이 꺼져 다시 켭니다 \\(pid ${first.pid}\\)`), 'and there is a record of it');
});

test('an app comes back even when its start cannot be counted', { timeout: 60_000 }, async t => {
  const app = rig(t), run = await app.start();
  fs.mkdirSync(app.files.restarts); // a file cannot be written there
  app.kill(run);
  await app.run(2);
  assert.match(app.log(), /다시 켠 횟수를 남기지 못했습니다/);
});

test('an app that quits stays closed, and its watcher ends', { timeout: 60_000 }, async t => {
  const app = rig(t), run = await app.start();
  app.order('quit');
  await until('the end of the app', () => !alive(run.pid));
  await until('the end of the watcher', () => !alive(app.watchers()[0]));
  assert.equal(app.runs().length, 1);
  assert.equal(fs.existsSync(app.files.state), false);
});

test('a restart the user asked for: started again, but not as an app that had been ended', { timeout: 60_000 }, async t => {
  const app = rig(t, { delays: { settle: 30_000, later: 30_000, cameUp: 15_000 } });
  await app.start();
  app.order('restart');
  assert.equal((await app.run(2)).recovered, false, 'without the wait, and with its window in front');
  assert.equal(fs.existsSync(app.files.restarts), false, 'and it does not count');
});

test('with the setting turned off the watcher ends and nothing comes back', { timeout: 60_000 }, async t => {
  const app = rig(t), run = await app.start();
  app.order('off');
  await until('the end of the watcher', () => !alive(app.watchers()[0]));
  app.kill(run);
  await until('the end of the app', () => !alive(run.pid));
  await sleep(1000);
  assert.equal(app.runs().length, 1);
});

test('a watcher that went away is replaced', { timeout: 60_000 }, async t => {
  const app = rig(t), run = await app.start();
  process.kill(app.watchers()[0], 'SIGKILL');
  await until('another watcher', () => app.watchers().length === 2);
  app.kill(run);
  await app.run(2);
});

test('a start by hand takes over from a run that was ended, and the watcher of that run ends', { timeout: 60_000 }, async t => {
  const app = rig(t, { delays: { settle: 20_000, later: 20_000, cameUp: 15_000 } }), run = await app.start();
  app.kill(run);
  await until('the end of the app', () => !alive(run.pid));
  fs.writeFileSync(path.join(app.root, 'options.json'), JSON.stringify({ on: false }));
  spawn(process.execPath, [fixture, app.root], { stdio: 'ignore', windowsHide: true }).unref();
  assert.equal((await app.run(2, false)).recovered, false);
  await until('the end of the watcher', () => !alive(app.watchers()[0]));
  assert.equal(app.runs().length, 2, 'also when the new run wants no watcher');
});

test('three starts an hour come at once, the next ones wait', () => {
  const now = Date.UTC(2026, 11, 24), minutes = (...ago) => ago.map(value => ({ at: now - value * 60_000, id: 'a' }));
  assert.equal(restartDelay([], now), DELAYS.settle);
  assert.equal(restartDelay(minutes(40, 2), now), DELAYS.settle);
  assert.equal(restartDelay(minutes(40, 2, 1), now), DELAYS.later);
  assert.equal(restartDelay(minutes(90, 70, 61, 40, 2), now), DELAYS.settle, 'older ones no longer count');
  assert.deepEqual(recentRestarts(null, now), [], 'nor does a broken file');
  assert.deepEqual(recentRestarts([null, 7, { at: 'x' }, ...minutes(-1, 1)], now), minutes(1), 'a broken entry or one from before the clock was set back');
});
