// A remote device (the phone app, another PC's window) saves the general settings on the PC (`app/settings`), a moment after the last edit, and shows what the PC
// or another device changed (`settings/changed`). What is not shared: the settings that move trust or permissions (the PC's settings screen only) and the ones that only
// mean something on the device that holds them. The server checks both lists again (local-server/src/ui-state.js: SETTINGS_LOCKED, DEVICE_SETTINGS).
import type { Settings } from './Editor';
import { can, isRemote, readOnly } from './transport';

const LOCKED = new Set(['chatDefaultPermission', 'chatPermissionAutoSet', 'claudeArgs', 'codexArgs', 'cursorArgs', 'grokArgs', 'terminalShell', 'mcpTrust',
  'feedbackAgentTool', 'feedbackAiContext', 'wakatime', 'wakatimeAiSync', 'orchestration', 'claudeAiConnectors', 'claudeSyncedPlugins']);
const DEVICE = new Set(['uiZoom', 'appMode', 'orchestrationLayout', 'orchestrationChatWidth', 'sidebarWidth', 'sidebarCompact', 'agentDrawerWidth',
  'gitBranchesWidth', 'gitDetailsWidth', 'gitLogHeight', 'reviewWidth', 'onboarded', 'tourVersion', 'hintsSeen', 'tips', 'chatTipPending', 'gitTipPending']);

// Whether this device saves its settings on the PC: it may change things (not a viewer) and its PC's remote plugin knows `app/settings` (an older one does not:
// the settings then apply to this screen only, as before).
export const saveSettingsHere = isRemote && !readOnly && can('app/settings');
// What the PC says may be laid over the device's own: not what belongs to the device.
export function sharedSettings(told: Partial<Settings>): Partial<Settings> {
  return Object.fromEntries(Object.entries(told).filter(([key]) => !DEVICE.has(key))) as Partial<Settings>;
}
// What differs between `now` and what the PC last said (`known`), and is the PC's to keep.
export function settingsToSave(now: Settings, known: Settings): Partial<Settings> {
  const out: Record<string, unknown> = {}, a = now as unknown as Record<string, unknown>, b = known as unknown as Record<string, unknown>;
  for (const key of Object.keys(a)) if (!LOCKED.has(key) && !DEVICE.has(key) && a[key] !== undefined && JSON.stringify(a[key]) !== JSON.stringify(b[key])) out[key] = a[key];
  return out as Partial<Settings>;
}
