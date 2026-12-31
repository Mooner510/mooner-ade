// How the usage chip and its detail name the account a reading belongs to (the ADE mode's status bar and the orchestration mode's one say it the same way).
// No JSX, so a node test can read it.
export type AccountKind = 'key' | 'token' | 'claude-login' | 'codex-login' | 'grok-login' | 'env' | 'missing';
export const accountKindWord: Record<AccountKind, string> = { key: 'API 키', token: '토큰', 'claude-login': '구독', 'codex-login': 'ChatGPT', 'grok-login': 'Grok', env: '환경 설정', missing: '삭제됨' };
export const accountIcon: Record<AccountKind, string> = { key: 'key', token: 'token', 'claude-login': 'workspace_premium', 'codex-login': 'workspace_premium', 'grok-login': 'workspace_premium', env: 'tune', missing: 'error' };
// How a list of accounts is parted: a sign-in and a long-lived token of the same subscription are two accounts, with different limits on what they can do.
export type AccountGroup = 'login' | 'token' | 'key' | 'env';
export const accountGroupWord: Record<AccountGroup, string> = { login: '로그인', token: '토큰', key: 'API 키', env: '환경 설정' };
export const accountGroup = (kind: string): AccountGroup => kind === 'token' || kind === 'key' ? kind : kind === 'env' || kind === 'missing' ? 'env' : 'login';
/** The accounts of a list under their headings, in the order of the headings; one without any is left out. */
export const accountGroups = <T extends { kind: string }>(accounts: readonly T[]) =>
  (Object.keys(accountGroupWord) as AccountGroup[]).map(id => ({ id, name: accountGroupWord[id], accounts: accounts.filter(account => accountGroup(account.kind) === id) })).filter(group => group.accounts.length > 0);

/** An account's name for a narrow chip, with the word that tells a token from the sign-in of the same e-mail beside it, where it is never cut off: "me@corp.com (토큰)" → "me@corp.com" and "토큰". */
export function accountNameParts(account: { label?: string; kind?: string }): { name: string; mark: string } {
  const label = account.label ?? '';
  if (account.kind !== 'token') return { name: label, mark: '' };
  return { name: label.replace(/ \((?:(.+), )?토큰\)$/, (_, org?: string) => org ? ` (${org})` : '') || label, mark: accountKindWord.token };
}

const DAY = 86_400_000;
export const dayText = (at: number) => { const day = new Date(at); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`; };
/** When a token ends (`expiresAt`, ms), for its row and wherever it can be picked. `soon`: within 30 days, time to make the next one. */
export function tokenEnd(expiresAt: number | null | undefined, now = Date.now()): { text: string; state: 'ok' | 'soon' | 'over' } | null {
  if (!expiresAt) return null;
  const left = expiresAt - now;
  if (left <= 0) return { text: '만료됨', state: 'over' };
  if (left > 30 * DAY) return { text: `${dayText(expiresAt)} 만료`, state: 'ok' };
  return { text: left < DAY ? '오늘 안에 만료' : `${Math.floor(left / DAY)}일 뒤 만료`, state: 'soon' };
}
/** When a token ends (ms) by what the form's date box says: a Claude one a year after the day it was made, a Codex one with the day it ends. Undefined: not said. */
export function tokenEndFrom(agent: 'claude' | 'codex', day: string): number | undefined {
  const at = new Date(`${day}T${agent === 'claude' ? '00:00:00' : '23:59:59'}`).getTime();
  return Number.isFinite(at) ? agent === 'claude' ? at + 365 * DAY : at : undefined;
}

// The second line under an account's name: its e-mail or key (unless the name begins with it), what it bills, and when a token ends.
// A Claude login names its organization too: the same e-mail in a personal and a company plan is two accounts, told apart by it.
export const accountDetail = (account: { kind: string; label?: string; hint?: string; unusable?: string; signedOut?: boolean; expiresAt?: number; identity?: { email?: string; plan?: string; org?: string } }) =>
  [account.signedOut ? '로그아웃됨' : account.unusable && '이 PC에서 쓸 수 없음: 직접 로그인한 계정으로 다시 추가하세요', account.hint || account.identity?.email, account.identity?.org, account.identity?.plan, accountKindWord[account.kind as AccountKind] ?? '', account.kind === 'token' && tokenEnd(account.expiresAt)?.text].filter(word => word && word !== account.label && !account.label?.startsWith(`${word} (`)).join(', ');

// A reading that could not be read again stays, with the reason in `error`. How long ago it was read, or '' for one that is current.
export function readingAge(usage: { windows: readonly unknown[]; error: string | null; at: number; readAt?: number } | null | undefined, now = Date.now()) {
  const from = usage?.readAt || usage?.at;
  if (!usage?.error || !usage.windows.length || !from) return '';
  const minutes = Math.max(1, Math.round((now - from) / 60_000));
  return minutes < 60 ? `${minutes}분` : minutes < 48 * 60 ? `${Math.round(minutes / 60)}시간` : `${Math.round(minutes / 1440)}일`;
}
// A window whose reset has passed since it was read starts again from nothing (account-rotation.js counts it the same way).
export const currentWindows = <T extends { percent: number; resetsAt: number | null }>(windows: readonly T[], now = Date.now()): T[] =>
  windows.map(item => item.resetsAt && item.resetsAt <= now ? { ...item, percent: 0, resetsAt: null } : item);

export type UsageAccountView = {
  /** The account's name, for the detail's header and its account line. */
  name: string;
  /** The name on the chip itself; empty when no account is registered (the CLI runs as it is set up on this PC). */
  chip: string;
  /** What it bills: 구독, 토큰, API 키, 환경 설정. */
  kind: string;
  /** Its e-mail or the tail of its key. */
  hint: string;
  /** The Claude organization of a subscription login (one e-mail can have several), when it is known. */
  org?: string;
};

/** `account`: the focused chat's account, or for a terminal the one signed in in its folder (the reading names it). */
export function usageAccountView(account: { label?: string; kind?: string; hint?: string; org?: string } | null | undefined): UsageAccountView {
  if (!account || account.kind === 'missing') return { name: '이 PC의 설정', chip: '', kind: '', hint: '' };
  const kind = account.kind as AccountKind, name = account.label?.trim() || accountKindWord[kind] || '계정';
  return { name, chip: name, kind: accountKindWord[kind] ?? '', hint: account.hint ?? '', ...(account.org && { org: account.org }) };
}
