// What the orchestration mode's status bar (StatusBar.tsx) is made of, apart from the screen: the account readings as the server's `usage` tool
// gives them (orch/usage) and the numbers taken from the board.
import type { Board } from './store';

export type UsageWindowLine = { window: string; key?: string; usedPercent: number; leftPercent: number; resetsAt?: string; resetsInMinutes?: number };
export type UsageAccount = {
  agent: 'claude' | 'codex' | 'cursor'; account: string; name: string; default?: boolean; billing: string; plan?: string; windows?: UsageWindowLine[];
  credit?: { allowed: boolean; capUsd?: number; spentUsd?: number }; error?: string; note?: string; stopped?: string[];
};
export type OrchUsage = { accounts: UsageAccount[]; stops?: { scope: string; rule: string }[] };

// The windows a chip shows: the plan's 5-hour and weekly ones (what an account runs out of first); any other account shows its first two.
export const chipWindows = (windows: UsageWindowLine[] = []) => {
  const plan = windows.filter(item => item.key === 'session' || item.key === 'weekly');
  return (plan.length ? plan : windows).slice(0, 2);
};
// How the runners stand: live out of the most allowed, those at work, those that rest between turns, and those that wait on the user.
export function runnerCounts(board: Board | null, max: number) {
  const live = (board?.runners ?? []).filter(item => item.state === 'live');
  const asking = live.filter(item => item.approvals || item.asked || item.status === 'attention').length, working = live.filter(item => item.status === 'working').length;
  return { live: live.length, max, working, asking, waiting: Math.max(0, live.length - working - asking) };
}
