// No React imports: node tests load this file as it is.
export type Auth = 'login' | 'key';
export type AuthLike = { agent?: string; turns?: number; auth?: Auth; lastAuth?: Auth | null; contextTokens?: number | null;
  account?: { id: string; label: string } | null; lastAccount?: string | null; lastAccountLabel?: string | null };
// `fromAccount` / `toAccount`: the accounts by name, when the server keeps them (each chat has its own account, agent-accounts.js).
export type AuthSendWarning = { from: Auth; to: Auth; tokens: number; cache: boolean; fromAccount?: { id: string; label: string }; toAccount?: { id: string; label: string } };

export const authWords: Record<Auth, string> = { login: 'CLI 플랜으로', key: 'API 키로' };
const named = (label: string) => `「${label}」(으)로`;
export const warningWords = (warning: AuthSendWarning, side: 'from' | 'to') => {
  const account = side === 'from' ? warning.fromAccount : warning.toAccount;
  return account ? named(account.label) : authWords[warning[side]];
};

// Switching the account is silent. The question comes when a message is about to go out on another account than the chat's last turn ran on, and
// only when a turn has been run. Claude accounts do not share a prompt cache, so that question also says the conversation is read again.
// Codex and Cursor only change which account's limit or bill the next message uses.
export function authSendWarning(state: AuthLike, options: { working: boolean }): AuthSendWarning | undefined {
  if (options.working || !state.turns) return;
  if (state.agent && state.agent !== 'claude' && state.agent !== 'codex' && state.agent !== 'cursor') return;
  const cache = (state.agent ?? 'claude') === 'claude', tokens = state.contextTokens ?? 0;
  if (state.account && state.lastAccount) {
    if (state.lastAccount === state.account.id) return;
    const to = state.auth ?? 'login', from = state.lastAuth ?? to;
    return { from, to, tokens, cache, fromAccount: { id: state.lastAccount, label: state.lastAccountLabel || '이전 계정' }, toAccount: { id: state.account.id, label: state.account.label } };
  }
  if (!state.auth || !state.lastAuth || state.lastAuth === state.auth) return;
  return { from: state.lastAuth, to: state.auth, tokens, cache };
}

export function authSendWarningText(warning: AuthSendWarning): string {
  const was = `지금까지 ${warningWords(warning, 'from')}`;
  const effect = warning.from === warning.to
    ? warning.to === 'key' ? '이 메시지부터 다른 키로 API 요금이 청구됩니다.' : '이 메시지부터 다른 계정의 플랜 한도(5시간/주간)를 씁니다.'
    : warning.to === 'key' ? '이 메시지부터 API 요금이 청구됩니다.' : '플랜 한도(5시간/주간)를 쓰게 됩니다.';
  if (!warning.cache) return `이 채팅은 ${was} 답했습니다\n${warningWords(warning, 'to')} 보내면 요금·한도를 쓰는 계정이 바뀝니다. ${effect}`;
  const size = warning.tokens >= 1000 ? `(약 ${Math.round(warning.tokens / 1000)}k 토큰)` : '';
  return `이 채팅은 ${was} 답했습니다\n${warningWords(warning, 'to')} 보내면 프롬프트 캐시를 이어 쓰지 못해 대화 전체${size}를 다시 처리하고, ${effect}`;
}
