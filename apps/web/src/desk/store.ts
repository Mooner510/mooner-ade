// What the window knows of the desk (docs/DESK.md): the requests, the chats, what waits for the user. One copy for the window; the server says
// `desk/changed` when it is stale (main.tsx useHub). While the desk is not on screen only the two numbers that come with it are kept.
import { useEffect, useSyncExternalStore } from 'react';
import { api, type ChatAgent } from '../api';
import type { Approval } from '../chat-model';
import type { TurnFile } from '../turn-changes';
import { can, isRemote } from '../transport';

export type DeskTarget = { projectId?: string; root: string; chatId?: string; agent?: ChatAgent; title?: string; fresh?: boolean };
export type DeskNote = { state: 'merged' | 'dirty' | 'conflict' | 'failed'; branch?: string; telling?: boolean; text?: string; changes?: { from: string; to: string; files: TurnFile[]; count: number; add: number; del: number } | null; brought?: boolean };
export type DeskRequest = {
  id: string; at: number; text: string; images: number; previews: string[]; state: 'routing' | 'choose' | 'waiting' | 'working' | 'done' | 'failed' | 'stopped';
  kind?: 'fix' | 'add' | 'ask' | 'stop' | 'ship'; to?: DeskTarget; alt?: string; project?: string; how?: 'new' | 'steer' | 'turn'; sentAt?: number;
  reason?: string; result?: string; asks?: boolean; note?: DeskNote; endedAt?: number; with?: string; seen?: boolean; hold?: boolean; soon?: boolean; pr?: boolean; v1?: boolean;
};
export type DeskChat = { projectId: string; root: string; project: string; chatId: string; agent: ChatAgent; title: string; working: boolean; asking: boolean; minutes: number; doing: string };
export type DeskNeed = { projectId: string; root: string; project: string; chatId: string; agent: ChatAgent; title: string; cwd: string; permissionMode: string; modes: string[]; approval: Approval };
export type DeskBundle = { branch: string; path: string; baseBranch: string; merged: { branch: string; title: string; commits: number; at: number }[] };
export type DeskState = { requests: DeskRequest[]; chats: DeskChat[]; needs: DeskNeed[]; projects: { root: string; name: string }[]; bundles: Record<string, DeskBundle>; rules: string };
// `off`: the PC uses Orchestrator V1 (the orchestration mode) instead; only one of the two is on.
type Snapshot = { state: DeskState | null; error: string; needs: number; news: boolean; off: boolean };

// A device may use the desk when its PC's remote plugin lets it ask for it.
export const deskHere = !isRemote || can('desk/state');

let snapshot: Snapshot = { state: null, error: '', needs: 0, news: false, off: false }, reading = false, again = false, watching = false;
const listeners = new Set<() => void>();
const set = (next: Partial<Snapshot>) => { snapshot = { ...snapshot, ...next }; for (const listener of listeners) listener(); };
export const needsOf = (state: DeskState) => new Set(state.needs.map(item => item.chatId)).size + state.requests.filter(item => item.state === 'choose' || (item.state === 'waiting' && item.hold) || (item.state === 'failed' && !item.seen)).length;
export const newsOf = (state: DeskState) => state.requests.some(item => item.state === 'done' && item.result && !item.seen);

export async function refreshDesk(warm = false) {
  if (reading) { again = true; return; }
  reading = true;
  try { const state = await api<DeskState | { off: true }>('desk/state', warm ? { warm } : {}); set('off' in state ? { state: null, error: '', needs: 0, news: false, off: true } : { state, off: false, error: '', needs: needsOf(state), news: newsOf(state) }); }
  catch (cause) { set({ error: cause instanceof Error ? cause.message : '불러오지 못했습니다.' }); }
  finally { reading = false; if (again) { again = false; void refreshDesk(); } }
}
export function onDeskChanged(message: { needs?: number; news?: boolean; off?: boolean }) {
  if (watching || (message.off === true) !== snapshot.off) void refreshDesk();
  else set({ needs: message.needs ?? 0, news: message.news === true });
}
// A request as the server just answered it, shown before the next read.
export const putRequest = (item: DeskRequest) => { const state = snapshot.state; if (state) set({ state: { ...state, requests: state.requests.some(one => one.id === item.id) ? state.requests.map(one => one.id === item.id ? item : one) : [...state.requests, item] } }); };
export const deskCall = <T = DeskRequest>(action: string, input: object = {}) => api<T>(action, input).finally(() => { void refreshDesk(); });

// `active`: the desk is on screen. The first look warms the sorting call up, so the first message does not wait for it to start.
export function useDesk(enabled: boolean, active: boolean): Snapshot {
  const value = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot);
  useEffect(() => { watching = enabled && active; if (enabled) void refreshDesk(watching); return () => { watching = false; }; }, [enabled, active]);
  return value;
}
// What is known, without saying the desk is looked at (the shell before it knows its screen, the settings above it).
export const useDeskState = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot);
// The settings switched between the two orchestrators (Versions.tsx); detail: 1 | 2, the one now on. The window shows its screen (main.tsx).
export const ORCH_VERSION = 'ade:orch-version';
