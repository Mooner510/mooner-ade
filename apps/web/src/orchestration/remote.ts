// The orchestration mode on a remote device (the phone app, another PC's window; docs/ORCHESTRATOR.md "원격과 폰"). Such a device saves no app
// settings on the PC (main.tsx), so what is its own (which screen it shows, the board's layout, the conversation's width) stays on the device, and
// the app-wide orchestration settings are the PC's one value: read with `orch/state`, saved whole with `orch/settings/set`.
import type { Settings } from '../Editor';
import { can, isRemote } from '../transport';
import { migrateOrchestration, type OrchestrationSettings } from './settings';

// The device may use the mode when its PC's remote plugin lets it ask for it (an older plugin does not: the switch stays hidden).
export const orchHere = !isRemote || can('orch/state');
// …and change the app-wide settings when it may save them (a device paired for viewing reads them only).
export const orchSettingsHere = !isRemote || can('orch/settings/set');

export type DeviceView = Pick<Settings, 'appMode' | 'orchestrationLayout' | 'orchestrationChatWidth'>;
const KEY = 'ade-remote-orch';
export function deviceView(): Partial<DeviceView> {
  let saved: Record<string, unknown> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* unreadable: the defaults */ }
  return {
    ...(saved.appMode === 'orchestration' && orchHere && { appMode: 'orchestration' as const }),
    ...(saved.appMode === 'desk' && can('desk/state') && { appMode: 'desk' as const }),
    ...(saved.appMode === 'scheduler' && (can('sched/list')) && { appMode: 'scheduler' as const }),
    ...((saved.orchestrationLayout === 'board' || saved.orchestrationLayout === 'columns') && { orchestrationLayout: saved.orchestrationLayout }),
    ...(Number.isInteger(saved.orchestrationChatWidth) && { orchestrationChatWidth: saved.orchestrationChatWidth as number })
  };
}
// The way out of a screen that fails every time it opens (the error screen, error-boundary.tsx): the device starts again in the ADE mode, everything else it keeps.
export function resetDeviceMode() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
    localStorage.setItem(KEY, JSON.stringify({ ...saved, appMode: 'ade' }));
  } catch { /* private mode or unreadable: the reload then starts as it did */ }
}
export function keepDeviceView(view: DeviceView) {
  try { localStorage.setItem(KEY, JSON.stringify({ appMode: view.appMode, orchestrationLayout: view.orchestrationLayout, orchestrationChatWidth: view.orchestrationChatWidth })); } catch { /* private mode: this page only */ }
}
// One form for comparing what the device holds with what the PC said (the same value can come with its keys in another order).
export const sameOrchSettings = (a: unknown, b: unknown) => JSON.stringify(migrateOrchestration(a)) === JSON.stringify(migrateOrchestration(b));
export const orchSettingsOf = (value: unknown): OrchestrationSettings => migrateOrchestration(value);
// The phone's back gesture (main.tsx onRemoteBack): the orchestration screen closes what it has open (a runner's conversation, the board) before the drawer.
export const orchBack: { current: (() => boolean) | null } = { current: null };
