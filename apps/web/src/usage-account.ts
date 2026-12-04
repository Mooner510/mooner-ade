// How the usage chip and its detail name the account a reading belongs to (the ADE mode's status bar and the orchestration mode's one say it the same way).
// No JSX, so a node test can read it.
export type AccountKind = 'cli' | 'key' | 'token' | 'claude-login' | 'codex-login' | 'missing';
export const accountKindWord: Record<AccountKind, string> = { cli: 'CLI 로그인', key: 'API 키', token: '구독', 'claude-login': '구독', 'codex-login': 'ChatGPT', missing: '삭제됨' };

export type UsageAccountView = {
  /** The account's name, for the detail's header and its account line. */
  name: string;
  /** The name on the chip itself: only a registered account (key, token, login) is named there; the CLI login is what a bare chip means. */
  chip: string;
  /** What it bills: 구독, API 키, CLI 로그인. */
  kind: string;
  /** Its e-mail or the tail of its key. */
  hint: string;
  /** The Claude organization of a subscription login (one e-mail can have several), when it is known. */
  org?: string;
};

/** `account`: the focused chat's account; none for a terminal or an editor, which read the project's CLI login. */
export function usageAccountView(account: { label?: string; kind?: string; hint?: string; org?: string } | null | undefined): UsageAccountView {
  if (!account || account.kind === 'missing') return { name: accountKindWord.cli, chip: '', kind: accountKindWord.cli, hint: '' };
  const kind = account.kind as AccountKind, name = account.label?.trim() || accountKindWord[kind] || '계정';
  return { name, chip: kind === 'cli' ? '' : name, kind: accountKindWord[kind] ?? '', hint: account.hint ?? '', ...(account.org && { org: account.org }) };
}
