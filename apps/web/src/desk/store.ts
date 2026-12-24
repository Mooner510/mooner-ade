// What the window knows of the desk (docs/DESK.md): the requests, the chats, what waits for the user. One copy for the window; the server says
// `desk/changed` when it is stale (main.tsx useHub). While the desk is not on screen only the two numbers that come with it are kept.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api, type ChatAgent } from '../api';
import type { Approval, ChatState } from '../chat-model';
import type { TurnFile } from '../turn-changes';
import { can, isRemote } from '../transport';
import { subscribeUsageChanges, type UsageWindow } from '../Usage';

export type DeskTarget = { projectId?: string; root: string; chatId?: string; agent?: ChatAgent; title?: string; fresh?: boolean };
export type DeskRan = { model?: string | null; effort?: string | null };
// How full a chat's context is and what it has cost (host.js useOf).
export type DeskUse = Pick<ChatState, 'contextTokens' | 'autoCompact' | 'costUsd'> & { contextWindow: number | null; liveCostUsd: number; tokens: ChatState['tokens'] | null };
// The plan windows the next new chat's Provider is chosen by, and that choice (host.js plans).
export type DeskPlans = { plans: { agent: ChatAgent; paid: boolean; windows: UsageWindow[] }[]; next: { agent: ChatAgent; why?: string } };
export type DeskLive = { say: string; doing: string; since: number | null; use?: DeskUse; steps?: { done: number; total: number; now: string } };
export type DeskNote = { state: 'merged' | 'dirty' | 'conflict' | 'failed'; branch?: string; telling?: boolean; text?: string; changes?: { from: string; to: string; files: TurnFile[]; count: number; add: number; del: number } | null; brought?: boolean };
export type DeskRequest = {
  id: string; at: number; text: string; images: number; previews: string[]; state: 'routing' | 'choose' | 'waiting' | 'working' | 'done' | 'failed' | 'stopped';
  kind?: 'fix' | 'add' | 'ask' | 'stop' | 'ship'; to?: DeskTarget; alt?: string; guess?: boolean; picks?: string[]; why?: string; ran?: DeskRan; project?: string; how?: 'new' | 'steer' | 'turn'; sentAt?: number;
  // `cut`: the answer goes on (desk/answer); `files`: the messages that name files it made; `direct`: said in the chat itself.
  reason?: string; result?: string; cut?: boolean; files?: string[]; direct?: boolean; limit?: { on: boolean; at: number | null }; asks?: boolean; note?: DeskNote; endedAt?: number; with?: string; seen?: boolean; hold?: boolean; soon?: boolean; pr?: boolean; v1?: boolean;
};
export type DeskChat = { projectId: string; root: string; project: string; chatId: string; agent: ChatAgent; model?: string | null; effort?: string | null; use?: DeskUse; title: string; working: boolean; asking: boolean; minutes: number; doing: string };
export type DeskNeed = { projectId: string; root: string; project: string; chatId: string; agent: ChatAgent; model?: string | null; effort?: string | null; title: string; cwd: string; permissionMode: string; modes: string[]; approval: Approval };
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
// What each working chat says and does right now. Asked for only while the desk is on screen and something works; a device on another network asks less often.
// Kept apart from the state: a word more redraws one row, not the conversation.
const canLive = !isRemote || can('desk/live'), LIVE_MS = isRemote ? 3000 : 1000;
let live: Record<string, DeskLive> = {};
const watchers = new Set<() => void>();
export const useLive = (chatId: string | undefined) => useSyncExternalStore(listener => { watchers.add(listener); return () => { watchers.delete(listener); }; }, () => chatId ? live[chatId] : undefined);
export function useLiveReading(on: boolean) {
  useEffect(() => {
    if (!on || !canLive) return;
    let timer: ReturnType<typeof setTimeout> | undefined, over = false;
    const look = async () => {
      if (!document.hidden) try {
        const { chats } = await api<{ chats: Record<string, DeskLive> }>('desk/live');
        if (over) return;
        const next = Object.fromEntries(Object.entries(chats ?? {}).map(([id, item]) => [id, JSON.stringify(live[id]) === JSON.stringify(item) ? live[id] : item]));
        if (Object.keys(next).length !== Object.keys(live).length || Object.keys(next).some(id => next[id] !== live[id])) { live = next; for (const listener of watchers) listener(); }
      } catch { /* the next look */ }
      if (!over) timer = setTimeout(look, LIVE_MS);
    };
    void look();
    return () => { over = true; clearTimeout(timer); };
  }, [on]);
}
// What is known, without saying the desk is looked at (the shell before it knows its screen, the settings above it).
export const useDeskState = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot);
// The settings switched between the two orchestrators (Versions.tsx); detail: 1 | 2, the one now on. The window shows its screen (main.tsx).
export const ORCH_VERSION = 'ade:orch-version';

// The plans, while the board shows them: read when it comes on screen, when a Provider tells new limits, and once a minute.
export function usePlans(on: boolean): DeskPlans | null {
  const [plans, setPlans] = useState<DeskPlans | null>(null);
  useEffect(() => {
    if (!on || (isRemote && !can('desk/usage'))) return;
    let over = false;
    const read = () => { if (!document.hidden) void api<DeskPlans>('desk/usage').then(value => { if (!over) setPlans(value); }, () => {}); };
    read(); const timer = setInterval(read, 60_000), off = subscribeUsageChanges(read);
    return () => { over = true; clearInterval(timer); off(); };
  }, [on]);
  return plans;
}
// The whole of an answer the list carries only the beginning of.
const whole = new Map<string, string>();
export function useWhole(request: DeskRequest | undefined): string {
  const [, redraw] = useState(0), id = request?.cut ? request.id : '';
  useEffect(() => {
    if (!id || whole.has(id) || (isRemote && !can('desk/answer'))) return;
    let live = true;
    void api<{ text: string }>('desk/answer', { id }).then(answer => { whole.set(id, answer.text); if (live) redraw(value => value + 1); }, () => {});
    return () => { live = false; };
  }, [id]);
  return (id && whole.get(id)) || request?.result || '';
}
