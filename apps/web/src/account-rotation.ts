// The list behind 여러 계정 돌려쓰기 as the settings page edits it (AccountRotation.tsx). What the server takes: apps/local-server/src/account-rotation.js `validAccountRotation`.
export type RotationAccount = { id: string; off?: boolean; session?: number; weekly?: number };
export type AccountRotation = { on: boolean; accounts: RotationAccount[] };
type Listed = { id: string; kind: string };

// Accounts with a plan to use up: an API key has none, and the environment's login is not ADE's to choose.
export const planAccount = (account: { kind: string }) => account.kind === 'claude-login' || account.kind === 'token';

/** Every plan account in the order it is used: the user's list first, then the ones that are not in it yet (not used until switched on). */
export function rotationRows<T extends Listed>(rotation: AccountRotation, accounts: T[]): { account: T; item: RotationAccount; use: boolean }[] {
  const plans = accounts.filter(planAccount), listed = rotation.accounts.flatMap(item => { const account = plans.find(one => one.id === item.id); return account ? [{ account, item, use: !item.off }] : []; });
  return [...listed, ...plans.filter(account => !rotation.accounts.some(item => item.id === account.id)).map(account => ({ account, item: { id: account.id, off: true }, use: false }))];
}

const items = (rotation: AccountRotation, accounts: Listed[]) => rotationRows(rotation, accounts).map(row => row.item);

/** One account's row changed. Every row is saved with its place; an undefined value is left out (the server takes no empty ones). */
export function applyRotation(rotation: AccountRotation, accounts: Listed[], id: string, patch: Partial<RotationAccount>): AccountRotation {
  const clean = (item: RotationAccount) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) as RotationAccount;
  return { ...rotation, accounts: items(rotation, accounts).map(item => clean(item.id === id ? { ...item, ...patch } : item)) };
}

export function moveRotation(rotation: AccountRotation, accounts: Listed[], id: string, by: -1 | 1): AccountRotation {
  const list = items(rotation, accounts), at = list.findIndex(item => item.id === id), to = at + by;
  if (at < 0 || to < 0 || to >= list.length) return rotation;
  [list[at], list[to]] = [list[to], list[at]];
  return { ...rotation, accounts: list };
}
