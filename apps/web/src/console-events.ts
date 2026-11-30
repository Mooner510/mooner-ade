// Every console tab listens on one channel of the plugins bridge; each keeps only what concerns it.
import { pluginsBridge, type ConsoleEvent } from './PluginSettings';

const listeners = new Set<(event: ConsoleEvent) => void>();
let detach: (() => void) | undefined;
export function listenConsole(listener: (event: ConsoleEvent) => void) {
  listeners.add(listener);
  detach ??= pluginsBridge()?.consoleEvents?.(event => { for (const item of listeners) item(event); });
  return () => { listeners.delete(listener); if (!listeners.size) { detach?.(); detach = undefined; } };
}
