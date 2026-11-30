import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setupHaptic } from '../apps/desktop/src/haptic.js';
import { edgeHaptic, haptic, hapticSupported, hapticTarget, setHapticEnabled } from '../apps/web/src/haptic.ts';
import { validateAppState } from '../apps/local-server/src/ui-state.js';

// ---- the desktop side: helper process and IPC ----
function rig({ platform = 'darwin', exists = true, trusted = true } = {}) {
  const listeners = {}, spawned = [], clock = { t: 1000 };
  const ipcMain = { on: (channel, listener) => { listeners[channel] = listener; } };
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), { written: [], stdin: Object.assign(new EventEmitter(), { write(line) { child.written.push(line); } }) });
    spawned.push(child);
    return child;
  };
  const result = setupHaptic({ ipcMain, spawn, file: '/x/haptic', exists: () => exists, trusted: () => trusted, platform, now: () => clock.t });
  const ask = kind => listeners['ade:haptic']?.({}, kind);
  return { result, spawned, clock, ask, listeners };
}

test('macOS with a helper: starts it on the first request and writes one pattern per line', () => {
  const { result, spawned, ask, clock } = rig();
  assert.equal(result.available, true);
  assert.equal(spawned.length, 0);
  ask('levelChange');
  clock.t += 100;
  ask('generic');
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].written, ['levelChange\n', 'generic\n']);
});

test('requests closer than 50ms are dropped, whatever the page does', () => {
  const { spawned, ask, clock } = rig();
  ask('alignment');
  clock.t += 49;
  ask('alignment');
  clock.t += 1;
  ask('alignment');
  assert.equal(spawned[0].written.length, 2);
});

test('only the three known patterns and only the trusted window get through', () => {
  const { spawned, ask, clock } = rig();
  for (const kind of ['', 'strong', 'alignment\nlevelChange', undefined, 3, '../x']) { ask(kind); clock.t += 100; }
  assert.equal(spawned.length, 0);
  const untrusted = rig({ trusted: false });
  untrusted.ask('generic');
  assert.equal(untrusted.spawned.length, 0);
});

test('a helper that died is started again on the next request', () => {
  const { spawned, ask, clock } = rig();
  ask('generic');
  spawned[0].emit('exit');
  clock.t += 100;
  ask('generic');
  assert.equal(spawned.length, 2);
  // a late exit of the old helper must not drop the new one
  spawned[0].emit('exit');
  clock.t += 100;
  ask('generic');
  assert.equal(spawned.length, 2);
});

test('Windows, or no helper file: unavailable and nothing is ever spawned', () => {
  for (const options of [{ platform: 'win32' }, { exists: false }]) {
    const { result, spawned, ask, listeners } = rig(options);
    assert.equal(result.available, false);
    ask('generic');
    assert.equal(spawned.length, 0);
    assert.equal(listeners['ade:haptic'], undefined);
  }
});

// ---- the page side: switch, limits, drop targets ----
const withDesktop = fn => {
  const calls = [];
  globalThis.adeDesktop = { haptic: kind => calls.push(kind) };
  setHapticEnabled(true);
  try { fn(calls); } finally { delete globalThis.adeDesktop; setHapticEnabled(true); }
};

test('the settings switch turns every tap off, and a window without the bridge never throws', () => {
  withDesktop(calls => {
    assert.equal(hapticSupported(), true);
    haptic('generic');
    setHapticEnabled(false);
    haptic('generic');
    assert.deepEqual(calls, ['generic']);
  });
  assert.equal(hapticSupported(), false);
  assert.doesNotThrow(() => haptic('generic'));
});

test('pushing against a limit taps once, and again only after coming back inside', () => {
  withDesktop(calls => {
    const edge = edgeHaptic();
    for (const hit of [false, true, true, true, false, false, true, true]) edge(hit);
    assert.deepEqual(calls, ['levelChange', 'levelChange']);
  });
});

test('a drag over a list snaps once per change of place', () => {
  withDesktop(calls => {
    for (const key of ['a:1', 'a:1', 'a:2', 'a:2', 'a:1']) hapticTarget(key);
    assert.deepEqual(calls, ['alignment', 'alignment', 'alignment']);
  });
});

// ---- the setting ----
test('hapticFeedback is saved as a boolean only', () => {
  const state = hapticFeedback => ({ openProjects: [], activeProjectId: '', settings: { hapticFeedback } });
  assert.doesNotThrow(() => validateAppState(state(false)));
  assert.throws(() => validateAppState(state('yes')));
});
