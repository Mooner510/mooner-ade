// The pages plugins add to the scheduler (plugin API v6 `ui.page`, docs/PLUGINS.md "플러그인 페이지"): the list for the sidebar, and what the server
// relays to an open page (its plugin's messages, a change of the data it declared). Kept out of PluginPage.tsx so the sidebar does not load the frame code.
import { useEffect, useSyncExternalStore } from 'react';
import { usePluginsState } from '../PluginSettings';
import { call, can, isRemote } from '../transport';

export type PluginPageEntry = { id: string; name: string; version: string };
export type PageEvent = { plugin: string; op: 'message' | 'changed'; value: unknown };

let pages: PluginPageEntry[] = [], asked = 0;
const subs = new Set<() => void>();
export function readPages() {
  if (!can('plugins/pages')) return;
  const mine = ++asked;
  void call<{ pages: PluginPageEntry[] }>('plugins/pages').then(value => {
    if (mine !== asked) return;
    const next = Array.isArray(value?.pages) ? value.pages : [];
    if (JSON.stringify(next) === JSON.stringify(pages)) return;
    pages = next; for (const sub of subs) sub();
  }, () => {});
}
// Asked again when the window's plugins change, when the server says its list changed (`plugins/pages-changed`, main.tsx) and on focus.
export function usePluginPages(): PluginPageEntry[] {
  const plugins = usePluginsState();
  const key = isRemote ? '' : JSON.stringify(plugins?.plugins.map(item => [item.id, item.hash, item.state, item.page?.name ?? null]) ?? null);
  useEffect(() => { readPages(); }, [key]);
  useEffect(() => { addEventListener('focus', readPages); return () => removeEventListener('focus', readPages); }, []);
  return useSyncExternalStore(listener => { subs.add(listener); return () => { subs.delete(listener); }; }, () => pages);
}

// `plugin/page` from the server (main.tsx): handed to the open page of that plugin.
const listeners = new Set<(event: PageEvent) => void>();
export function pageEvent(message: { plugin?: unknown; op?: unknown; value?: unknown }) {
  if (typeof message.plugin !== 'string' || (message.op !== 'message' && message.op !== 'changed')) return;
  const event = { plugin: message.plugin, op: message.op, value: message.value ?? null } as PageEvent;
  for (const listener of listeners) listener(event);
}
export function onPageEvent(listener: (event: PageEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
