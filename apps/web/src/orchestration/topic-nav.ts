// What the orchestration screen shows, per orchestrator, and what the sidebar needs to list it (7차 시안's left list): the screen is the whole
// view (전체 보기), one topic with its tab, the project screen or the efficiency screen. The sidebar (OrchestratorList.tsx) and the screen
// (OrchestrationView.tsx) are apart in the page, so both read and set it here. The screen also hands over the topics it built from the board,
// so the sidebar lists the same topics in the same order without reading the board a second time.
import { useSyncExternalStore } from 'react';
import type { Topic } from './topics';

export type NavTab = 'ov' | 'turn' | 'tk' | 'rs' | 'hi';
// A topic opened without a tab opens on the one the screen picks for it (TopicView.tsx firstTab), as a click on its card does.
// `focus`: the key of a turn (topics.ts Turn) to show unfolded, as when a notice of a finished task is clicked.
export type Screen = { kind: 'all' } | { kind: 'topic'; id: string; tab?: NavTab; focus?: string } | { kind: 'proj' } | { kind: 'eff' };
// What the sidebar lists for an orchestrator: its topics (in the screen's order), how many things wait on the user ("확인 필요"), and whether the
// efficiency numbers carry a warning.
export type NavFacts = { topics: Topic[]; need: number; effWarn: number; eff: boolean };

const ALL: Screen = { kind: 'all' };
type State = { screens: Record<string, Screen>; facts: Record<string, NavFacts>; needs: Record<string, number> };
let state: State = { screens: {}, facts: {}, needs: {} };
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const screenOf = (orchId: string | undefined): Screen => (orchId && state.screens[orchId]) || ALL;
export const useScreen = (orchId: string | undefined) => useSyncExternalStore(subscribe, () => screenOf(orchId));
export const factsOf = (orchId: string): NavFacts | undefined => state.facts[orchId];
// A click on the notice of a finished task: its topic opens on 내 차례 with that result unfolded (its summary, what to check, what was not verified, its
// evidence), as a decision opens; a result already checked opens its topic's 결과물. Unknown to the screen yet: the orchestrator's whole view.
export function goResult(orchId: string, taskId: string) {
  const topic = state.facts[orchId]?.topics.find(item => item.subs.some(sub => sub.task?.id === taskId));
  if (!topic) return go(orchId, ALL);
  const fresh = topic.fresh.some(task => task.id === taskId);
  go(orchId, fresh ? { kind: 'topic', id: topic.id, tab: 'turn', focus: `r:${taskId}` } : { kind: 'topic', id: topic.id, tab: 'rs', focus: `res:${taskId}` });
}
export const useNavFacts = (orchId: string | undefined) => useSyncExternalStore(subscribe, () => (orchId ? state.facts[orchId] : undefined));
export const go = (orchId: string, screen: Screen) => set({ ...state, screens: { ...state.screens, [orchId]: screen } });
export const goTab = (orchId: string, tab: NavTab) => { const now = screenOf(orchId); if (now.kind === 'topic') go(orchId, { ...now, tab }); };
export function publishFacts(orchId: string, facts: NavFacts) {
  const now = state.facts[orchId];
  if (now && now.topics === facts.topics && now.need === facts.need && now.effWarn === facts.effWarn && now.eff === facts.eff) return;
  set({ ...state, facts: { ...state.facts, [orchId]: facts }, needs: now?.need === facts.need ? state.needs : { ...state.needs, [orchId]: facts.need } });
}
// "확인 필요" of every orchestrator whose board this window has built (the others count from the server's list, store.ts needsCount): the mode switch's badge.
export const useNeeds = () => useSyncExternalStore(subscribe, () => state.needs);

// "확인 필요": every thing that waits on the user, counted the same everywhere (the sidebar, the status line, the mode switch): the questions (the
// inbox's cards, or the topics' lines that ask when that is more), the problems, the new results not checked yet, and a spending rule that stopped the runners.
export const needOf = (topics: Topic[], questions: number, stops: number) =>
  Math.max(questions, topics.reduce((sum, topic) => sum + topic.asks, 0)) + topics.reduce((sum, topic) => sum + topic.problems + topic.fresh.length, 0) + stops;
