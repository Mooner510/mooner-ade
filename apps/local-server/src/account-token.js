import { validToken } from './agent-accounts.js';
import { fault } from './files.js';

// The long-lived tokens an account can be added with, instead of a sign-in (agent-accounts.js, kind `token`).
//   Claude: `claude setup-token` prints one that works for a year. It can only ask the model (no profile, no claude.ai connectors, no Remote Control).
//   Codex:  an access token of a ChatGPT Business or Enterprise workspace (chatgpt.com/admin/access-tokens), for as long as its maker chose. `at-…` is a personal
//           one; a signed one (JWT) says itself whose it is and when it ends.
// The token only ever goes into an Authorization header: nothing of it is in an error or in what is returned.
export const CLAUDE_TOKEN_MS = 365 * 86_400_000;
const PROBE_URL = 'https://api.anthropic.com/v1/messages', PROBE_MODEL = 'claude-haiku-4-5';
const CODEX_AUTH_URL = 'https://auth.openai.com/api/accounts';
const bad = message => fault('INVALID_INPUT', message);
const word = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function claimsOf(token) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try { const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); return claims && typeof claims === 'object' ? claims : null; } catch { return null; }
}

// The token without what a copy brings along (line breaks of a narrow terminal, quotes, the variable's name), or a fault that says what was pasted instead.
export function readToken(agent, value) {
  const token = typeof value === 'string' ? value.replace(/\s+/g, '').replace(/^(?:export)?(?:CLAUDE_CODE_OAUTH_TOKEN|CODEX_ACCESS_TOKEN)=/, '').replace(/^["'`]+|["'`]+$/g, '') : '';
  if (!token) throw bad('토큰을 입력하세요.');
  if (agent === 'claude') {
    if (/^sk-ant-api/.test(token)) throw bad('API 키입니다. "API 키 추가"로 등록하세요.');
    if (/^sk-ant-ort/.test(token)) throw bad('로그인을 갱신할 때 쓰는 토큰이라 계정으로 쓸 수 없습니다. claude setup-token으로 발급한 토큰을 넣으세요.');
    if (!/^sk-ant-oat/.test(token) || !validToken(token)) throw bad('Claude 토큰이 아닙니다. claude setup-token이 보여 준 sk-ant-oat…로 시작하는 값을 넣으세요.');
  } else if (agent === 'codex') {
    if (/^sk-/.test(token)) throw bad('API 키입니다. "API 키 추가"로 등록하세요.');
    const claims = claimsOf(token);
    if (!validToken(token) || !(token.startsWith('at-') || claims)) throw bad('Codex 액세스 토큰이 아닙니다. ChatGPT 관리자 화면의 Access tokens에서 발급한 값을 넣으세요.');
    if (claims && !claims.agent_runtime_id && claims['https://api.openai.com/auth']) throw bad('ChatGPT 로그인의 토큰이라 며칠 뒤 만료됩니다. "ChatGPT 계정 추가"로 로그인하거나 Access tokens에서 발급한 값을 넣으세요.');
  } else throw bad('이 에이전트는 토큰 계정을 추가할 수 없습니다.');
  return token;
}

const REFUSED = { claude: '이 토큰은 만료되었거나 취소되었습니다. claude setup-token으로 새로 발급하세요.', codex: '이 토큰은 만료되었거나 취소되었습니다. ChatGPT 관리자 화면에서 새로 발급하세요.' };
const refused = agent => fault('TOKEN_REFUSED', REFUSED[agent], 409);

// Whose token it is and when it ends: { identity, expiresAt, checked }. Only a clear refusal is a fault; a provider that cannot be reached leaves both unknown (`checked` false).
// `profile(token)`: Claude's profile (account-discovery.js), which most setup tokens may not read. `logins()`: the registered accounts of this agent.
export async function identifyToken(agent, token, { profile = async () => null, logins = () => [], fetch: fetchImpl = globalThis.fetch, env = process.env, userAgent = 'MoonerADE', now = Date.now } = {}) {
  if (agent === 'claude') {
    const who = await profile(token).catch(() => null);
    if (who?.accountKey) return { identity: who, checked: true };
    // Any answer names the organization in a header, so one request of one token says what the profile would not.
    let response;
    try {
      response = await fetchImpl(PROBE_URL, { method: 'POST', signal: AbortSignal.timeout(15_000), body: JSON.stringify({ model: PROBE_MODEL, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
        headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'User-Agent': userAgent } });
    } catch { return { identity: null, checked: false }; }
    if (response.status === 401 || response.status === 403) throw refused(agent);
    const org = word(response.headers?.get?.('anthropic-organization-id'), 60).toLowerCase();
    return { identity: /^[0-9a-f-]{36}$/.test(org) ? inOrganization(org, logins()) : null, checked: response.status < 500 }; // whatever it says of the request itself, the token was accepted
  }
  const claims = claimsOf(token);
  if (claims) {
    const expiresAt = Number(claims.exp) > 0 ? Number(claims.exp) * 1000 : undefined;
    if (expiresAt && expiresAt <= now()) throw refused(agent);
    const account = word(claims.account_id ?? claims.chatgpt_account_id, 100), email = word(claims.email, 160);
    return { identity: account ? { accountKey: `codex:${account}`, email, plan: word(claims.plan_type ?? claims.chatgpt_plan_type, 80), ...(!email && { shared: true }) } : null, ...(expiresAt && { expiresAt }), checked: true };
  }
  let response;
  try { response = await fetchImpl(`${word(env.CODEX_AUTHAPI_BASE_URL, 500).replace(/\/+$/, '') || CODEX_AUTH_URL}/v1/user-auth-credential/whoami`, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': userAgent }, signal: AbortSignal.timeout(15_000) }); }
  catch { return { identity: null, checked: false }; }
  if (response.status === 401 || response.status === 403) throw refused(agent);
  const who = response.ok ? await response.json().catch(() => null) : null, account = word(who?.chatgpt_account_id, 100), email = word(who?.email, 160);
  return { identity: account ? { accountKey: `codex:${account}`, email, plan: word(who.chatgpt_plan_type, 80), ...(!email && { shared: true }) } : null, checked: Boolean(who) };
}

// A personal plan's organization has one person, so its registered login says who this is. A company's has many: the token could be anybody's there, as it could
// where no login of the organization is registered (`shared`).
function inOrganization(org, logins) {
  const same = logins.filter(account => account.kind === 'claude-login' && String(account.identity?.accountKey ?? '').toLowerCase().endsWith(`/${org}`)).map(account => account.identity);
  const known = same[0], about = { plan: known?.plan ?? '', ...(known?.org && { org: known.org }) };
  return same.length === 1 && !/team|enterprise/i.test(known.plan ?? '') ? { accountKey: known.accountKey, email: known.email ?? '', ...about } : { accountKey: `claude:${org}`, email: '', ...about, shared: true };
}

// When the token ends as the page said it (ms), checked: undefined when it did not.
export function tokenEnd(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!Number.isFinite(value) || value > now + 20 * CLAUDE_TOKEN_MS) throw bad('만료일이 올바르지 않습니다.');
  if (value <= now) throw bad('이미 만료된 토큰입니다. 새로 발급한 토큰을 넣으세요.');
  return value;
}
