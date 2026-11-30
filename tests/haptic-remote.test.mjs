import test from 'node:test';
import assert from 'node:assert/strict';

// transport.ts reads AdeRemoteNative and the #remote= hello once, when it is first loaded, so this file (its own process) sets them up first.
const posted = [];
globalThis.AdeRemoteNative = { postMessage: text => posted.push(JSON.parse(text)), addEventListener() {} };
const hello = { scope: 'control', api: [], messages: [], features: [] };
globalThis.location = { hash: `#remote=${Buffer.from(JSON.stringify(hello)).toString('base64url')}` };
const { haptic, hapticSupported, setHapticEnabled, edgeHaptic } = await import('../apps/web/src/haptic.ts');
const { remoteHaptic, remoteVibrate } = await import('../apps/web/src/transport.ts');

test('on a phone every haptic moment goes to the app with its kind, whatever this PC\'s own haptic setting says', () => {
  posted.length = 0;
  setHapticEnabled(false);
  haptic('levelChange');
  haptic('alignment');
  haptic('generic');
  setHapticEnabled(true);
  assert.deepEqual(posted, [{ k: 'haptic', kind: 'levelChange' }, { k: 'haptic', kind: 'alignment' }, { k: 'haptic', kind: 'generic' }]);
});

test('the PC settings row stays hidden on a phone: the app owns that switch', () => {
  assert.equal(hapticSupported(), false);
});

test('a limit still taps once per push when it goes through the app', () => {
  posted.length = 0;
  const edge = edgeHaptic();
  for (const hit of [false, true, true, false, true]) edge(hit);
  assert.deepEqual(posted, [{ k: 'haptic', kind: 'levelChange' }, { k: 'haptic', kind: 'levelChange' }]);
});

test('the plain key tap keeps its old shape, and vibrate carries only the event', () => {
  posted.length = 0;
  remoteHaptic();
  remoteVibrate('done');
  remoteVibrate('ask');
  assert.deepEqual(posted, [{ k: 'haptic' }, { k: 'vibrate', event: 'done' }, { k: 'vibrate', event: 'ask' }]);
});
