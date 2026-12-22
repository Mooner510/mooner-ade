// The screens plugins draw: pages in the scheduler (API v6 `ui.page`) and panels in the workspace (API v7 `ui.panels`), docs/PLUGINS.md. The lists for the
// sidebar, the launchers and open panes, and what the server relays to an open one (its plugin's messages, a change of the data it declared).
// Kept out of PluginFrame.tsx so the sidebar does not load the frame code.
import { useEffect, useSyncExternalStore } from 'react';
import { usePluginsState, type PluginInfo } from './PluginSettings';
import { call, can, isRemote } from './transport';

export type PluginPageEntry = { id: string; name: string; version: string };
export type PluginPanelEntry = PluginPageEntry & { panel: string };
export type PageEvent = { plugin: string; panel?: string; op: 'message' | 'changed'; value: unknown };

// One list of the server's, shared by every component that shows it; undefined until it answered once.
function screenList<T>(action: string, field: string, mark: (plugin: PluginInfo) => unknown) {
  let list: T[] | undefined, asked = 0;
  const subs = new Set<() => void>();
  const read = () => {
    if (!can(action)) return;
    const mine = ++asked;
    void call<Record<string, T[]>>(action).then(value => {
      if (mine !== asked) return;
      const next = Array.isArray(value?.[field]) ? value[field] : [];
      if (JSON.stringify(next) === JSON.stringify(list)) return;
      list = next; for (const sub of subs) sub();
    }, () => {});
  };
  const subscribe = (listener: () => void) => { subs.add(listener); return () => { subs.delete(listener); }; };
  // Asked again when the window's plugins change, when the server says its list changed (main.tsx) and on focus.
  const use = (): T[] | undefined => {
    const plugins = usePluginsState();
    const key = isRemote ? '' : JSON.stringify(plugins?.plugins.map(item => [item.id, item.hash, item.state, mark(item) ?? null]) ?? null);
    useEffect(() => { read(); }, [key]);
    useEffect(() => { addEventListener('focus', read); return () => removeEventListener('focus', read); }, []);
    return useSyncExternalStore(subscribe, () => list);
  };
  return { read, use };
}
const NONE: PluginPageEntry[] = [];
const pages = screenList<PluginPageEntry>('plugins/pages', 'pages', plugin => plugin.page?.name);
const panels = screenList<PluginPanelEntry>('plugins/panels', 'panels', plugin => plugin.panels);
export const readPages = pages.read, readPanels = panels.read;
export const usePluginPages = () => pages.use() ?? NONE;
export const usePluginPanels = panels.use;

// `plugin/page` from the server (main.tsx): handed to the open screens of that plugin (one panel when it names one).
const listeners = new Set<(event: PageEvent) => void>();
export function pageEvent(message: { plugin?: unknown; panel?: unknown; op?: unknown; value?: unknown }) {
  if (typeof message.plugin !== 'string' || (message.op !== 'message' && message.op !== 'changed')) return;
  const event = { plugin: message.plugin, ...(typeof message.panel === 'string' && { panel: message.panel }), op: message.op, value: message.value ?? null } as PageEvent;
  for (const listener of listeners) listener(event);
}
export function onPageEvent(listener: (event: PageEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

// The key an `ade:frame-key` event carries (PluginFrame.tsx), in the shape shortcuts.ts `matches` reads. It comes from the plugin's frame: every part is checked.
export function frameKey(event: Event) {
  const key = (event as CustomEvent<Partial<KeyboardEventInit>>).detail;
  if (typeof key?.key !== 'string' || typeof key.code !== 'string') return null;
  return { key: key.key, code: key.code, metaKey: key.metaKey === true, ctrlKey: key.ctrlKey === true, altKey: key.altKey === true, shiftKey: key.shiftKey === true };
}
