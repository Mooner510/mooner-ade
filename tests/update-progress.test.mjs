import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../apps/desktop/src/updater.js', import.meta.url), 'utf8');
const progressSource = source.slice(source.indexOf('function progressWindow('), source.indexOf('// One check or update at a time:'));
const launchSource = source.slice(source.indexOf('const COUNTDOWN_MS'), source.indexOf('// `remote`: macOS keeps the previous version'));

test('update progress uses the main window on Windows and macOS, and clears it on close', () => {
  for (const platform of ['win32', 'darwin']) {
    const events = [], bars = [];
    let destroyed = false, now = 1000;
    const parent = { isDestroyed: () => destroyed, webContents: { send: (...args) => events.push(args) }, setProgressBar: (...args) => bars.push(args) };
    const progress = runInNewContext(`let status = null; const publishStatus = value => { status = value; }; ${progressSource}; progressWindow(parent)`, { parent, process: { platform }, Date: { now: () => now } });
    progress.set('준비 중…');
    assert.equal(events[0][0], 'ade:update-progress');
    assert.equal(events[0][1].kind, 'progress');
    assert.equal(events[0][1].fraction, null);
    assert.equal(bars[0][1].mode, 'indeterminate');
    now += 50;
    progress.set('다운로드 중…', .5, false);
    assert.equal(events.length, 1, 'download events are throttled');
    now += 100;
    progress.set('다운로드 중…', .5, false);
    assert.equal(events[1][1].fraction, .5);
    progress.close();
    assert.equal(events[2][1], null);
    assert.deepEqual(bars[2], [-1]);
    destroyed = true;
    progress.set('앱 종료 중…');
    progress.close();
    assert.equal(events.length, 3, 'destroyed windows are ignored');
  }
  const progress = runInNewContext(`let status = null; const publishStatus = value => { status = value; }; ${progressSource}; progressWindow(null)`, { Date });
  assert.doesNotThrow(() => { progress.set('준비 중…'); progress.close(); });
});

test('restart countdown lasts 30 seconds and uses the position saved when it starts; a quit installs without one', async () => {
  let position = 'middle-center';
  const events = [], waits = [];
  const current = { version: '9.9.9', launch: async () => { position = 'bottom-right'; }, getCountdownPosition: () => position };
  const launchPrepared = runInNewContext(`${launchSource}; launchPrepared`, {
    Date: { now: () => 1000 },
    setTimeout: (done, delay) => { waits.push(delay); done(); },
    progressWindow: () => ({ set() {}, close: status => events.push(status) }),
  });
  await launchPrepared(current, { isDestroyed: () => false });
  assert.deepEqual({ ...events[0] }, { kind: 'countdown', version: '9.9.9', restartAt: 31000, position: 'bottom-right' });
  assert.deepEqual(waits, [30000]);
  await launchPrepared(current, { isDestroyed: () => false }, false, false);
  assert.equal(events.length, 1, 'no countdown when installing on quit');
  assert.deepEqual(waits, [30000]);
});

test('the countdown ends at once when the PC asks to skip it, and there is nothing to skip afterwards', async () => {
  const skipLine = source.slice(source.indexOf('const skipRestartCountdown'), source.indexOf('// The countdown before the restart')).trim();
  const cleared = [], events = [];
  const context = runInNewContext(`${skipLine}\n${launchSource}; ({ launchPrepared, skipRestartCountdown })`, {
    Date: { now: () => 1000 },
    setTimeout: () => 7,
    clearTimeout: id => cleared.push(id),
    progressWindow: () => ({ set() {}, close: status => events.push(status) }),
  });
  assert.equal(context.skipRestartCountdown(), false, 'no countdown yet');
  let done = false;
  const running = context.launchPrepared({ version: '9.9.9', launch: async () => {}, getCountdownPosition: () => 'middle-center' }, { isDestroyed: () => false }).then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false, 'still counting down');
  assert.equal(context.skipRestartCountdown(), true);
  await running;
  assert.deepEqual(cleared, [7], 'the 30 second timer is dropped');
  assert.equal(context.skipRestartCountdown(), false, 'the wait is over');
});

// A PC that found the update itself waits on its prompt with the one-check lock held; a remote update must not be refused while nobody is there
// to answer. It closes the prompt (as cancelled, without counting as "나중에") and goes on.
test('a remote update closes an update prompt left open on the PC instead of being refused', async () => {
  const promptSource = source.slice(source.indexOf('const openPrompts = new Set();'), source.indexOf('const say = (window, options)'));
  const remoteSource = source.slice(source.indexOf('  if (running && !applying && openPrompts.size) await closePrompts();'), source.indexOf("  running = true;\n  let started = false;"));
  const shown = [];
  const dialog = { showMessageBox: (...args) => { const options = args.at(-1); shown.push(options); return new Promise(resolve => options.signal.addEventListener('abort', () => resolve({ response: 0, checkboxChecked: false }), { once: true })); } };
  const context = { dialog, answers: [], AbortController, setTimeout, Date, Promise, coded: (message, code) => Object.assign(new Error(message), { code }) };
  const run = runInNewContext(`let running = false, applying = false;
    ${promptSource}
    const declined = new Set();
    // The PC's own check: the lock held for as long as its prompt is open; a closed prompt sets nothing aside.
    async function check() {
      running = true;
      try {
        const { response, takenOver } = await ask(null, { buttons: ['지금 업데이트', '나중에'], defaultId: 1, cancelId: 1 });
        if (takenOver) return 'updating';
        if (response !== 0) declined.add('9.9.9');
        return response === 0 ? 'now' : 'declined';
      } finally { running = false; }
    }
    async function remote() {
${remoteSource}      return 'started';
    }
    ({ check, remote, declined, lock: () => running })`, context);
  const own = run.check();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(shown.length, 1);
  assert.equal(run.lock(), true, 'the open prompt holds the lock');
  assert.equal(await run.remote(), 'started');
  assert.equal(await own, 'updating');
  assert.equal(run.declined.size, 0, 'a closed prompt is not a "나중에"');
  assert.equal(run.lock(), false);
});
