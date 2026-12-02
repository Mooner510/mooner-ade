// What the window knows about the orchestration mode (docs/ORCHESTRATOR.md): the orchestrators and the internal project their chats live in.
// One copy for the whole window; the server says `orch/changed` when it is stale (main.tsx useHub), and a burst of those is one reload.
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';
import type { FinishPolicy, OrchAgent, OrchestrationSettings } from './settings';
import { isOrchEvent, type OrchEvent } from './notify';

export type OrchConfig = {
  access: 'auto' | 'manual'; projects: string[]; adeChats: 'coordinate' | 'delegate';
  commit?: { policy: FinishPolicy; prBase: string; note: string }; model?: OrchestrationSettings['model']; runners?: OrchestrationSettings['runners']; compact?: OrchestrationSettings['compact'];
};
export type Orchestrator = {
  id: string; chatId: string; title: string; agent: OrchAgent; createdAt: number; order: number; archivedAt?: number;
  config: OrchConfig; rev: number; needs: number; active: number; status?: 'idle' | 'working' | 'attention'; model?: string | null; effort?: string | null;
};
export type OrchState = { homeId: string; orchestrators: Orchestrator[]; settings: OrchestrationSettings };
type Snapshot = { state: OrchState | null; error: string };

let snapshot: Snapshot = { state: null, error: '' }, pending: Promise<void> | null = null, again = false;
const listeners = new Set<() => void>();
const publish = (next: Snapshot) => { snapshot = next; for (const listener of listeners) listener(); };

export function refreshOrchestration(): Promise<void> {
  if (pending) { again = true; return pending; }
  pending = api<OrchState>('orch/state').then(state => publish({ state, error: '' }), cause => publish({ state: snapshot.state, error: cause instanceof Error ? cause.message : String(cause) }))
    .finally(() => { pending = null; if (again) { again = false; void refreshOrchestration(); } });
  return pending;
}
// `enabled`: nothing is asked of the server (and no internal project is opened there) until the mode is first shown.
export function useOrchestration(enabled: boolean): Snapshot {
  const value = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot);
  useEffect(() => { if (enabled && !snapshot.state) void refreshOrchestration(); }, [enabled]);
  return value;
}
// What waits on the user across every orchestrator: the number on the mode switch.
export const needsCount = (state: OrchState | null) => (state?.orchestrators ?? []).reduce((sum, item) => sum + (item.archivedAt ? 0 : item.needs + (item.status === 'attention' ? 1 : 0)), 0);
// A change the user made: the answer is applied by the reload the server's `orch/changed` triggers; this reload covers a window that missed it.
export const orchCall = <T = any>(action: string, input: object = {}) => api<T>(action, input).finally(() => { void refreshOrchestration(); });

// What the server says a window may notify about, with its `orch/changed` (main.tsx useHub passes them on; the shell decides by the user's switches).
const watchers = new Set<(event: OrchEvent) => void>();
export const onOrchEvent = (watcher: (event: OrchEvent) => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; };
export function tellOrchEvents(events: unknown) { if (Array.isArray(events)) for (const event of events) if (isOrchEvent(event)) for (const watcher of watchers) watcher(event); }
