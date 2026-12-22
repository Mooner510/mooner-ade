// How the usage chip and its detail name the account a reading belongs to (the ADE mode's status bar and the orchestration mode's one say it the same way).
// No JSX, so a node test can read it.
export type AccountKind = 'key' | 'token' | 'claude-login' | 'codex-login' | 'grok-login' | 'env' | 'missing';
export const accountKindWord: Record<AccountKind, string> = { key: 'API 키', token: '구독', 'claude-login': '구독', 'codex-login': 'ChatGPT', 'grok-login': 'Grok', env: '환경 설정', missing: '삭제됨' };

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
