// Console tabs (plugin API v2 `console`): one channel of events that every tab listens on, the way a tab sends its requests, and the
// plugins that offer one. The desktop window has the plugins bridge. A remote device (a phone, another PC's window) gets the same events
// from the remote-access plugin while it has a console tab open (`console/watch`) and sends its requests through it (`console/request`,
// control only); MoonerADE hands them to the plugin (plugin-core.js), never through the local server.
import { useEffect, useState } from 'react';
import { pluginsBridge, usePluginsState, type ConsoleEvent, type ConsoleRequest, type PluginInfo } from './PluginSettings';
import { call, can, isRemote } from './transport';

const remote = () => isRemote && can('console/watch');
const listeners = new Set<(event: ConsoleEvent) => void>();
let detach: (() => void) | undefined;
const watch = (on: boolean) => void call('console/watch', { on }).catch(() => {});
const tell = (event: ConsoleEvent) => { for (const item of [...listeners]) item(event); };
export function listenConsole(listener: (event: ConsoleEvent) => void) {
  listeners.add(listener);
  if (!detach) {
    if (remote()) { watch(true); detach = () => watch(false); }
    else detach = pluginsBridge()?.consoleEvents?.(tell);
  }
  return () => { listeners.delete(listener); if (!listeners.size) { detach?.(); detach = undefined; } };
}
// A `plugin/console` message of the remote link (main.tsx).
export function remoteConsoleEvent(event: unknown) {
  if (event && typeof event === 'object' && typeof (event as { plugin?: unknown }).plugin === 'string' && typeof (event as { op?: unknown }).op === 'string') tell(event as ConsoleEvent);
}
// The link came back on a new session, which the plugin does not know to be watching.
export function remoteConsoleReconnected() { if (remote() && listeners.size) watch(true); }

// Whether this screen hears a console's events, and whether it may send to one (a viewer only watches).
// The pane is the one in front, and the window itself is focused. A plugin uses this to stop a quiet terminal nobody is looking at.
export function useScreenPresent(focused: boolean) {
  const [awake, setAwake] = useState(() => document.hasFocus() && !document.hidden);
  useEffect(() => {
    const sync = () => setAwake(document.hasFocus() && !document.hidden);
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  return focused && awake;
}

export const consoleReadable = () => remote() || Boolean(pluginsBridge()?.consoleEvents);
export const consoleSendable = () => remote() ? can('console/request') : Boolean(pluginsBridge()?.console);
export function sendConsole(plugin: string, request: ConsoleRequest): Promise<unknown> | undefined {
  if (remote()) return can('console/request') ? call('console/request', { plugin, request }) : undefined;
  return pluginsBridge()?.console?.(plugin, request);
}

// The plugins with a console tab: the window's plugin state, or on a remote device the PC's list (`plugins/list` marks them), read again
// at most every 30 seconds while a launcher or a tab asks.
export type ConsolePlugin = Pick<PluginInfo, 'id' | 'name' | 'icon' | 'state' | 'console'>;
type Row = { id: string; name: string; state: PluginInfo['state']; console?: boolean; icon?: string | null };
let remoteList: ConsolePlugin[] | undefined, loading = false, loadedAt = 0;
const remoteSubs = new Set<(list: ConsolePlugin[]) => void>();
function loadRemote() {
  if (loading || Date.now() - loadedAt < 30_000) return;
  loading = true;
  void call<{ plugins: Row[] }>('plugins/list').then(value => {
    remoteList = value.plugins.filter(row => row.console).map(row => ({ id: row.id, name: row.name, icon: row.icon ?? null, state: row.state, console: true }));
    loadedAt = Date.now();
    for (const sub of remoteSubs) sub(remoteList);
  }, () => {}).finally(() => { loading = false; });
}
const remoteConsoles = () => isRemote && can('plugins/list') && can('console/watch');
export function useConsolePlugins(): ConsolePlugin[] | undefined {
  const state = usePluginsState(), [list, setList] = useState(remoteList);
  useEffect(() => {
    if (!remoteConsoles()) return;
    remoteSubs.add(setList); loadRemote();
    return () => { remoteSubs.delete(setList); };
  }, []);
  return isRemote ? remoteConsoles() ? list : undefined : state?.plugins;
}
