import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { keyHash, validKey } from './agent-accounts.js';
import { readCodexIdentity } from './codex-home.js';
import { cursorUserId, readCursorLogin } from './cursor-usage.js';
import { claudeAccountKey } from './usage-accounts.js';
import { readClaudeLogin } from './usage.js';

// The logins and keys already on this PC, for Settings > AI 툴 to show and register in one step. Nothing secret leaves the server:
// each find carries an opaque `source` the server resolves again when the user picks it (agent-accounts/import).
//   Claude: the CLI's own login, other CLAUDE_CONFIG_DIRs (~/.claude-*, the folders projects' .envrc name), ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN.
//   Codex:  ~/.codex and other CODEX_HOMEs (~/.codex-*, CODEX_HOME, .envrc), OPENAI_API_KEY.
//   Cursor: the CLI's login (one per PC), CURSOR_API_KEY.
const PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile';
const short = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 12);

// { email, plan, org, accountKey } of a Claude OAuth token (a login's or a setup-token's); null when the profile does not answer.
export async function claudeProfile(token, { fetch: fetchImpl = globalThis.fetch, userAgent = 'MoonerADE' } = {}) {
  const response = await fetchImpl(PROFILE_URL, { headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': userAgent }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return null;
  const body = await response.json();
  const accountId = body?.account?.uuid || '', orgId = body?.organization?.uuid || '';
  // Without an account id the organization's stands in for the person (as before); with both, the organization is part of the key.
  const accountKey = accountId ? claudeAccountKey(accountId, orgId) : orgId ? `claude:${orgId}` : '';
  return { accountKey, org: String(body?.organization?.name || '').slice(0, 80), email: String(body?.account?.email_address || body?.account?.email || ''), plan: String(body?.organization?.plan_display_name || body?.organization?.organization_type || '') };
}

async function folders(home, prefix) {
  const names = await fs.readdir(home).catch(() => []);
  return names.filter(name => name === prefix || (name.startsWith(`${prefix}-`) || name.startsWith(`${prefix}_`) || name.startsWith(`${prefix}.`))).map(name => path.join(home, name));
}
const isDir = dir => fs.stat(dir).then(stat => stat.isDirectory(), () => false);

// `registered`: what agent-accounts already holds ({ identities: Set of accountKey, keys: Set of keyHash, links: Set of auth.json paths }).
// `extraDirs`: folders the projects' .envrc name for this agent. `env`: the server's environment plus the plugins'.
export async function discoverAccounts(agent, { env = process.env, home = os.homedir(), registered, extraDirs = [], profile = claudeProfile, readClaude = readClaudeLogin, readCursor = readCursorLogin } = {}) {
  const found = [];
  const known = item => (item.accountKey && registered.identities.has(item.accountKey)) || (item.secretHash && registered.keys.has(item.secretHash)) || (item.link && registered.links.has(item.link));
  const push = item => { const { secretHash, ...rest } = item; found.push({ ...rest, registered: known(item) }); };
  if (agent === 'claude') {
    const defaultDir = path.join(home, '.claude');
    const dirs = new Set([defaultDir, ...(await folders(home, '.claude')), ...(env.CLAUDE_CONFIG_DIR ? [env.CLAUDE_CONFIG_DIR] : []), ...extraDirs]);
    for (const dir of dirs) {
      if (!(await isDir(dir))) continue;
      const own = dir === defaultDir && !env.CLAUDE_CONFIG_DIR ? {} : { CLAUDE_CONFIG_DIR: dir };
      const login = await readClaude({ env: own }).catch(() => null);
      if (!login) continue;
      const who = await profile(login.token).catch(() => null);
      const cli = dir === (env.CLAUDE_CONFIG_DIR || defaultDir);
      // A folder's login renews itself every few hours, so it is not copied: registering it signs the same account in once more (setup-token).
      push({ source: `login:${short(dir)}`, kind: cli ? 'cli' : 'login-dir', path: dir, email: who?.email ?? '', plan: who?.plan || login.plan || '', org: who?.org ?? '', accountKey: who?.accountKey ?? '', action: cli ? null : 'login' });
    }
    if (validKey(env.ANTHROPIC_API_KEY)) push({ source: 'env:ANTHROPIC_API_KEY', kind: 'env-key', path: 'ANTHROPIC_API_KEY', hint: env.ANTHROPIC_API_KEY.slice(-4), secretHash: keyHash(env.ANTHROPIC_API_KEY), action: 'import' });
    if (validKey(env.CLAUDE_CODE_OAUTH_TOKEN)) {
      const who = await profile(env.CLAUDE_CODE_OAUTH_TOKEN).catch(() => null);
      push({ source: 'env:CLAUDE_CODE_OAUTH_TOKEN', kind: 'env-token', path: 'CLAUDE_CODE_OAUTH_TOKEN', email: who?.email ?? '', plan: who?.plan ?? '', org: who?.org ?? '', accountKey: who?.accountKey ?? '', secretHash: keyHash(env.CLAUDE_CODE_OAUTH_TOKEN), action: 'import' });
    }
  } else if (agent === 'codex') {
    const defaultDir = path.join(home, '.codex'), cliDir = env.CODEX_HOME || defaultDir;
    const dirs = new Set([defaultDir, ...(await folders(home, '.codex')), cliDir, ...extraDirs]);
    for (const dir of dirs) {
      const file = path.join(dir, 'auth.json'), who = await readCodexIdentity(file);
      if (!who) continue;
      const cli = dir === cliDir;
      if (who.apiKey) { push({ source: `codex-key:${short(dir)}`, kind: 'login-dir', path: dir, email: '', plan: 'API 키 로그인', accountKey: '', action: null }); continue; }
      push({ source: `codex-home:${short(dir)}`, kind: cli ? 'cli' : 'login-dir', path: dir, email: who.email, plan: who.plan, accountKey: who.accountKey, link: file, action: cli ? null : 'import' });
    }
    if (validKey(env.OPENAI_API_KEY)) push({ source: 'env:OPENAI_API_KEY', kind: 'env-key', path: 'OPENAI_API_KEY', hint: env.OPENAI_API_KEY.slice(-4), secretHash: keyHash(env.OPENAI_API_KEY), action: 'import' });
  } else if (agent === 'cursor') {
    const login = await readCursor({ env }).catch(() => null);
    const id = login?.token ? cursorUserId(login.token) : null;
    if (login) push({ source: 'login:cursor', kind: 'cli', path: '', email: '', plan: '', accountKey: id ? `cursor:${id}` : '', action: null });
    if (validKey(env.CURSOR_API_KEY)) push({ source: 'env:CURSOR_API_KEY', kind: 'env-key', path: 'CURSOR_API_KEY', hint: env.CURSOR_API_KEY.slice(-4), secretHash: keyHash(env.CURSOR_API_KEY), action: 'import' });
  }
  return found;
}

// The secret or folder behind a `source` from discoverAccounts, looked up again (the page only ever had the opaque id).
export async function resolveSource(agent, source, { env = process.env, home = os.homedir(), extraDirs = [] } = {}) {
  if (typeof source !== 'string') return null;
  if (source.startsWith('env:')) {
    const name = source.slice(4), allowed = { claude: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'], codex: ['OPENAI_API_KEY'], cursor: ['CURSOR_API_KEY'] }[agent] ?? [];
    if (!allowed.includes(name) || !validKey(env[name])) return null;
    return { kind: name === 'CLAUDE_CODE_OAUTH_TOKEN' ? 'token' : 'key', secret: env[name], name };
  }
  if (agent === 'codex' && source.startsWith('codex-home:')) {
    const dirs = new Set([path.join(home, '.codex'), ...(await folders(home, '.codex')), ...(env.CODEX_HOME ? [env.CODEX_HOME] : []), ...extraDirs]);
    for (const dir of dirs) if (`codex-home:${short(dir)}` === source) { const file = path.join(dir, 'auth.json'); return { kind: 'codex-home', dir, link: file, identity: await readCodexIdentity(file) }; }
  }
  return null;
}
