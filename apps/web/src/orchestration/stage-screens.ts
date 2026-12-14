// Which orchestration screens the PC's plugins offer (plugin API v5 `ui.orchestration`), for the view switch. Kept out of PluginStage.tsx, so the app's
// first bundle (main.tsx hears `plugins/ui-changed`) does not carry the stage itself.
import { useEffect, useSyncExternalStore } from 'react';
import { usePluginsState } from '../PluginSettings';
import { call, can, isRemote } from '../transport';

export type StageScreen = { id: string; name: string; version: string };

// The screens the PC's plugins offer, for the view switch. Asked again when the window's plugins change (approve, turn off, update), when the server
// says its list changed (`plugins/ui-changed`, main.tsx: the plugin state may arrive before the server has the list), and on focus (a window of another PC
// hears of no plugin change).
let screens: StageScreen[] = [], asked = 0;
const subs = new Set<() => void>();
export function readScreens() {
  if (!can('plugins/ui')) return;
  const mine = ++asked;
  void call<{ screens: StageScreen[] }>('plugins/ui').then(value => {
    if (mine !== asked) return;
    const next = Array.isArray(value?.screens) ? value.screens : [];
    if (JSON.stringify(next) === JSON.stringify(screens)) return;
    screens = next; for (const sub of subs) sub();
  }, () => {});
}
export function useStageScreens(): StageScreen[] {
  const plugins = usePluginsState();
  const key = isRemote ? '' : JSON.stringify(plugins?.plugins.map(item => [item.id, item.hash, item.state, item.orchestration?.name ?? null]) ?? null);
  useEffect(() => { readScreens(); }, [key]);
  useEffect(() => { addEventListener('focus', readScreens); return () => removeEventListener('focus', readScreens); }, []);
  return useSyncExternalStore(listener => { subs.add(listener); return () => { subs.delete(listener); }; }, () => screens);
}
