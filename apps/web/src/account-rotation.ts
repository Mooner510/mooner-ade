// The lists behind 여러 계정 as the settings page edits them (AccountRotation.tsx, AccountRoles.tsx). What the server takes: apps/local-server/src/account-rotation.js
// `validAccountRotation`, account-roles.js `validAccountRoles`. No JSX, so a node test can read it.
import type { ChatAccount, ChatState } from './chat-model';

export type AccountTool = 'claude' | 'codex';
export const accountTools: AccountTool[] = ['claude', 'codex'];
export const toolName: Record<AccountTool, string> = { claude: 'Claude', codex: 'Codex' };
/** `agent` is left out for Claude, as the setting began with Claude alone. */
export type RotationAccount = { id: string; agent?: 'codex'; off?: boolean; session?: number; weekly?: number };
export type AccountRotation = { on: boolean; accounts: RotationAccount[] };
export type AccountRole = { id: string; name: string; work: string; agent: AccountTool; account: string; model?: string; effort?: string; off?: boolean };
type Listed = { id: string; kind: string; agent?: string };

// Two tools may have an account of the same id (each has a `default`).
export const accountKey = (account: { id: string; agent?: string }) => `${account.agent ?? 'claude'}:${account.id}`;
const same = (one: { id: string; agent?: string }, other: { id: string; agent?: string }) => accountKey(one) === accountKey(other);

// Accounts with a plan to use up: an API key has none, and the environment's login is not ADE's to choose.
export const planAccount = (account: { kind: string }) => account.kind === 'claude-login' || account.kind === 'token' || account.kind === 'codex-login';

/** Every plan account in the order it is used: the user's list first, then the ones that are not in it yet (not used until switched on). */
export function rotationRows<T extends Listed>(rotation: AccountRotation, accounts: T[]): { account: T; item: RotationAccount; use: boolean }[] {
  const plans = accounts.filter(planAccount), listed = rotation.accounts.flatMap(item => { const account = plans.find(one => same(one, item)); return account ? [{ account, item, use: !item.off }] : []; });
  return [...listed, ...plans.filter(account => !rotation.accounts.some(item => same(item, account))).map(account => ({ account, item: { ...rotationItem(account), off: true }, use: false }))];
}
export const rotationItem = (account: Listed): RotationAccount => ({ id: account.id, ...(account.agent === 'codex' && { agent: 'codex' as const }) });

const items = (rotation: AccountRotation, accounts: Listed[]) => rotationRows(rotation, accounts).map(row => row.item);

/** One account's row changed. Every row is saved with its place; an undefined value is left out (the server takes no empty ones). */
export function applyRotation(rotation: AccountRotation, accounts: Listed[], target: Listed, patch: Partial<RotationAccount>): AccountRotation {
  const clean = (item: RotationAccount) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) as RotationAccount;
  return { ...rotation, accounts: items(rotation, accounts).map(item => clean(same(item, target) ? { ...item, ...patch } : item)) };
}

export function moveRotation(rotation: AccountRotation, accounts: Listed[], target: Listed, by: -1 | 1): AccountRotation {
  const list = items(rotation, accounts), at = list.findIndex(item => same(item, target)), to = at + by;
  if (at < 0 || to < 0 || to >= list.length) return rotation;
  [list[at], list[to]] = [list[to], list[at]];
  return { ...rotation, accounts: list };
}

export type UsedAccount = ChatAccount & { roles?: string[] };
/** The accounts a chat uses, each once: the ones it goes through (while it does), else its own, and the ones it hands work to. Undefined for a chat with the one it runs on alone. */
export function usedAccounts(state: Pick<ChatState, 'agent' | 'account' | 'rotation' | 'roleAccounts'>): UsedAccount[] | undefined {
  const own = state.account && { ...state.account, agent: state.agent === 'codex' ? 'codex' as const : 'claude' as const };
  if (!own || own.kind === 'missing' || own.kind === 'key' || (state.agent && state.agent !== own.agent)) return undefined;
  const list: UsedAccount[] = state.rotation?.on && state.rotation.accounts.length > 1 ? state.rotation.accounts.map(account => ({ ...account })) : [];
  if (!list.some(account => same(account, own))) list.unshift(own);
  for (const { role, ...account } of state.roleAccounts ?? []) {
    if (account.kind === 'key') continue; // no plan, so nothing to measure
    const known = list.find(item => same(item, account));
    if (known) known.roles = [...known.roles ?? [], role]; else list.push({ ...account, roles: [role] });
  }
  return list.length > 1 ? list : undefined;
}
