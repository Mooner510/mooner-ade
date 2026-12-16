// What the orchestration dock's run chip (OrchDock.tsx) is made of, apart from the screen: the account readings as the server's `usage` tool
// gives them (orch/usage) and the numbers taken from the board.
import type { Board } from './store';

export type UsageWindowLine = { window: string; key?: string; usedPercent: number; leftPercent: number; resetsAt?: string; resetsInMinutes?: number };
export type UsageAccount = {
  agent: 'claude' | 'codex' | 'cursor' | 'grok'; account: string; name: string; default?: boolean; billing: string; plan?: string; windows?: UsageWindowLine[];
  credit?: { allowed: boolean; capUsd?: number; spentUsd?: number }; error?: string; note?: string; stopped?: string[];
  // stale: the provider did not answer this time, so the windows are the last good reading (readMinutesAgo old): the real use is at least that high.
  stale?: boolean; readMinutesAgo?: number;
};
export type OrchUsage = { accounts: UsageAccount[]; stops?: { scope: string; rule: string }[] };

// The windows a chip shows. With the user's meter choice (Settings > 상태바, the same one the ADE mode's bar follows) those windows, the 5-hour one
// left out where the plan has none (`sessionOn`); with no choice, or when it leaves nothing, the plan's 5-hour and weekly ones (what an account
// runs out of first), and any other account shows its first two.
export const chipWindows = (windows: UsageWindowLine[] = [], choice?: { meters?: string[]; sessionOn?: boolean }) => {
  const usable = windows.filter(item => item.key !== 'session' || choice?.sessionOn !== false);
  const chosen = choice?.meters ? usable.filter(item => item.key !== undefined && choice.meters!.includes(item.key)) : [];
  if (chosen.length) return chosen;
  const plan = usable.filter(item => item.key === 'session' || item.key === 'weekly');
  return (plan.length ? plan : usable).slice(0, 2);
};
const useKey = (agent: string, account: string) => `${agent}:${account}`;
// How many runners at work each account carries ("agent:account"); one that rests between turns uses nothing. A runner with no account of its own (adopted before accounts were kept) runs on its agent's default.
export function accountUse(accounts: UsageAccount[], board: Board | null) {
  const use = new Map<string, number>(), defaults = new Map<string, string>(accounts.filter(item => item.default).map(item => [item.agent, item.account]));
  for (const runner of board?.runners ?? []) {
    if (runner.state !== 'live' || runner.status !== 'working') continue;
    const account = runner.account ?? defaults.get(runner.agent);
    if (account) use.set(useKey(runner.agent, account), (use.get(useKey(runner.agent, account)) ?? 0) + 1);
  }
  return use;
}
// The accounts that get a chip on the bar: those a runner is working on and each agent's default (where a new runner starts). The rest are in the detail.
// An API key shows only where credit is allowed (the others can never be spent on).
export const spendable = (accounts: UsageAccount[]) => accounts.filter(account => account.billing === 'subscription' || account.credit?.allowed);
export const chipAccounts = (accounts: UsageAccount[], use: Map<string, number>) => spendable(accounts).filter(account => account.default || use.has(useKey(account.agent, account.account)));
export const accountRunners = (use: Map<string, number>, account: UsageAccount) => use.get(useKey(account.agent, account.account)) ?? 0;
// How the runners stand: those at work out of the most allowed (the places the limit holds, which a runner resting between turns still holds in ADE's own count
// but does not use here), those that wait on the user, and those that rest. `live` is every open session; the screen shows `working` as what is running.
export function runnerCounts(board: Board | null, max: number) {
  const live = (board?.runners ?? []).filter(item => item.state === 'live');
  const asking = live.filter(item => item.approvals || item.asked || item.status === 'attention').length, working = live.filter(item => item.status === 'working').length;
  // The places ADE's limit holds (runners.js occupies): a runner at rest still holds one unless it reported its work done (a handed-over chat only while it works).
  const held = live.filter(item => item.adopted ? item.status === 'working' || item.status === 'attention' : !(item.report?.status === 'done' && item.status !== 'working' && item.status !== 'attention')).length;
  return { live: live.length, held, max, working, asking, waiting: Math.max(0, live.length - working - asking) };
}

// The detail panel: each provider once, with all of its accounts under it (in the order the server lists them, the default first within a provider).
export const PROVIDER_ORDER = ['claude', 'codex', 'grok', 'cursor'] as const;
export function accountsByProvider(accounts: UsageAccount[]) {
  return PROVIDER_ORDER.map(agent => ({ agent, accounts: [...accounts.filter(item => item.agent === agent)].sort((a, b) => Number(Boolean(b.default)) - Number(Boolean(a.default))) })).filter(group => group.accounts.length);
}
// A percent for people: one decimal at most, no float tails (30.700000000000003 reads 30.7, 29.53 reads 29.5, 10 stays 10).
export const percentText = (value: number) => `${Math.round(value * 10) / 10}`;
// The credit line of an account where credit may be spent: what was spent against the cap. Nothing where it may not (the panel stays quiet about it).
export function creditLine(account: UsageAccount) {
  const credit = account.credit;
  if (!credit?.allowed) return null;
  const cap = credit.capUsd && credit.capUsd > 0 ? credit.capUsd : undefined, spent = credit.spentUsd;
  return { spent, cap, percent: cap !== undefined && spent !== undefined ? Math.min(100, Math.max(0, spent / cap * 100)) : undefined };
}
