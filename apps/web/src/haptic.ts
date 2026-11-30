// Trackpad haptics (macOS desktop app only; `adeDesktop.haptic` is absent in a browser, on a phone and on Windows, so every call is then a no-op).
// The system gives three patterns and no strength dial, so each moment picks the one that feels right for it:
//   levelChange: a firm detent, for hitting a limit (a panel or the sidebar at its smallest or largest, the settings window at the screen edge)
//   alignment:   a light snap, for landing on something (a drop target changing, sizes made equal)
//   generic:     a soft tap, for something being done (a drop, a copy)
// Settings › 외관 › 햅틱 피드백 switches all of it off (setHapticEnabled, kept in step with the setting by main.tsx).
// On the phone app the same moments go to the app as {k:'haptic', kind} (transport.ts). The app plays them with its own "진동 피드백"
// setting, so the PC's hapticFeedback setting (which is the Mac's) never switches a phone's haptics off, and the PC settings row stays
// hidden there (hapticSupported() is false).
import { isRemote, remoteHaptic, type RemoteHapticKind } from './transport.ts'; // with the extension, so node --test can load this file

export type Haptic = RemoteHapticKind;
type Desktop = { haptic?(kind: Haptic): void };
const desktop = () => (globalThis as unknown as { adeDesktop?: Desktop }).adeDesktop;

let enabled = true;
export const setHapticEnabled = (on: boolean) => { enabled = on; };
/** Whether this window can play haptics at all: the settings row only shows then. */
export const hapticSupported = () => typeof desktop()?.haptic === 'function';
export function haptic(kind: Haptic) {
  if (isRemote) { remoteHaptic(kind); return; }
  if (enabled) desktop()?.haptic?.(kind);
}

/**
 * For a drag that keeps pushing against a limit: pass whether the pointer is past it on every move. It buzzes once when the limit is
 * reached and again only after the pointer has come back inside, never on every frame of the push.
 */
export function edgeHaptic(kind: Haptic = 'levelChange') {
  let was = false;
  return (hit: boolean) => { if (hit && !was) haptic(kind); was = hit; };
}

/**
 * For a drag over a list: call with a key naming where the drop would land on every dragover; it snaps once per change of that place.
 * A drop or the end of a drag forgets the place, so the next drag starts fresh.
 */
let place = '';
export function hapticTarget(key: string) { if (key !== place) { place = key; haptic('alignment'); } }
if (typeof document !== 'undefined') for (const type of ['drop', 'dragend']) document.addEventListener(type, () => { place = ''; }, true);
