// How the usage chip and its detail name the account a reading belongs to (the ADE mode's status bar and the orchestration mode's one say it the same way).
// No JSX, so a node test can read it.
export type AccountKind = 'key' | 'token' | 'claude-login' | 'codex-login' | 'grok-login' | 'env' | 'missing';
export const accountKindWord: Record<AccountKind, string> = { key: 'API 키', token: '구독', 'claude-login': '구독', 'codex-login': 'ChatGPT', 'grok-login': 'Grok', env: '환경 설정', missing: '삭제됨' };
export const accountIcon: Record<AccountKind, string> = { key: 'key', token: 'workspace_premium', 'claude-login': 'workspace_premium', 'codex-login': 'workspace_premium', 'grok-login': 'workspace_premium', env: 'tune', missing: 'error' };
// The second line under an account's name: its e-mail or key, and what it bills.
// A Claude login names its organization too: the same e-mail in a personal and a company plan is two accounts, told apart by it.
export const accountDetail = (account: { kind: string; label?: string; hint?: string; unusable?: string; signedOut?: boolean; identity?: { email?: string; plan?: string; org?: string } }) =>
  [account.signedOut ? '로그아웃됨' : account.unusable && '이 PC에서 쓸 수 없음: 직접 로그인한 계정으로 다시 추가하세요', account.hint || account.identity?.email, account.identity?.org, account.identity?.plan, accountKindWord[account.kind as AccountKind] ?? ''].filter(word => word && word !== account.label).join(', ');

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
  /** What it bills: 구독, API 키, 환경 설정. */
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
