import fs from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fault } from './files.js';
import { keepCorrupt } from './keep-corrupt.js';
import { personKeyOf } from './usage-accounts.js';
import { codexHomeUsable, WINDOWS_LINK_UNSUPPORTED } from './codex-home.js';

// The Claude, Codex and Grok Build accounts a chat can run on: the CLI's own login (`cli`, always there), API keys, Claude subscription tokens
// (`claude setup-token`) and Codex ChatGPT logins kept in their own CODEX_HOME (codex-home.js).
// Every chat keeps the id of its account in its meta (chat.js) and only ever runs on that one. `defaultId` is read once, when a chat is made:
// changing it, adding or renaming an account never touches a chat that already exists.
// The list (no secret) is <data>/agent-accounts.json. The secrets (keys and tokens) are sealed by the app with the OS keychain (Electron safeStorage,
// `sealer`); a server started without the app (tests, verify sessions) keeps them in the same 0600 file instead, as agent-keys.json did.
export const KEY_AGENTS = ['claude', 'codex', 'grok'];
export const CLI = 'cli';
export const LEGACY_KEY = 'k_legacy';
// Codex app-server ignores CODEX_API_KEY/OPENAI_API_KEY and `codex login --with-api-key` would replace the user's ChatGPT login in auth.json,
// so the key goes in through a provider that reads it from the environment, added only to the chats ADE starts (`-c` overrides, nothing written).
export const CODEX_PROVIDER = 'ade-openai-key';
export const CODEX_KEY_ENV = 'ADE_CODEX_OPENAI_API_KEY';
const codexArgs = ['-c', `model_provider="${CODEX_PROVIDER}"`, '-c', `model_providers.${CODEX_PROVIDER}={name="OpenAI (API key)",base_url="https://api.openai.com/v1",env_key="${CODEX_KEY_ENV}",wire_api="responses"}`];
// What other sources (the server's environment, a plugin, an .envrc) may carry that would compete with the account ADE picked for a chat.
// A chat on a registered key or token runs without them; a chat on `cli` keeps the environment as it is.
export const AUTH_VARIABLES = {
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY', CODEX_KEY_ENV],
  grok: ['XAI_API_KEY']
};
// Claude's prompt-cache lifetime: 'auto' leaves it to the CLI (5 minutes on an API key, 1 hour on a subscription login), the others force it with the CLI's own switches.
export const CACHE_TTLS = ['auto', '5m', '1h'];
const cacheEnv = { '5m': { FORCE_PROMPT_CACHING_5M: '1' }, '1h': { ENABLE_PROMPT_CACHING_1H: '1' } };
// kinds: cli (the CLI's login: the chat's config folder, direnv included), key (API key), token (Claude subscription, setup-token), claude-login (a Claude
// subscription signed in to its own CLAUDE_CONFIG_DIR: e-mail, plan and usage are known), codex-login (a ChatGPT login in its own CODEX_HOME).
const KINDS = { claude: ['key', 'token', 'claude-login'], codex: ['key', 'codex-login'], grok: [] };
// The kinds that run in a folder of their own (CODEX_HOME, CLAUDE_CONFIG_DIR), made by codex-home.js / claude-home.js.
const HOME_KINDS = ['codex-login', 'claude-login'];

export const maskAgentKey = key => key ? `${'•'.repeat(8)}${key.slice(-4)}` : '';
export const validKey = key => typeof key === 'string' && key.length >= 8 && key.length <= 2048 && /^[\x21-\x7e]+$/.test(key);
export const keyHash = key => createHash('sha256').update(String(key)).digest('hex').slice(0, 16);
const text = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
const validId = id => typeof id === 'string' && /^[a-z0-9_]{2,40}$/.test(id);
const cliLabel = { claude: 'CLI 로그인', codex: 'CLI 로그인', grok: 'CLI 로그인' };

function cleanAccount(agent, raw) {
  if (!raw || !validId(raw.id) || raw.id === CLI || !KINDS[agent].includes(raw.kind)) return null;
  // `org`: the organization a Claude login belongs to (its name; the id is part of `accountKey`). One e-mail can have several, each a login of its own.
  const identity = raw.identity && typeof raw.identity === 'object' ? { accountKey: text(raw.identity.accountKey, 160), email: text(raw.identity.email, 160), plan: text(raw.identity.plan, 80), org: text(raw.identity.org, 80) } : null;
  return { id: raw.id, kind: raw.kind, label: text(raw.label, 60) || '계정', hint: text(raw.hint, 80), addedAt: Number(raw.addedAt) || 0,
    ...(identity?.accountKey || identity?.email || identity?.plan || identity?.org ? { identity } : {}),
    ...(HOME_KINDS.includes(raw.kind) && typeof raw.home === 'string' && { home: raw.home }),
    ...(raw.kind === 'codex-login' && typeof raw.link === 'string' && raw.link && { link: raw.link }) };
}

// `sealer`: { seal(text) → Promise<base64>, open(base64) → Promise<text> } from the app, or null (no app: the secrets stay in the 0600 file).
// `cliIdentity(agent)`: who the CLI itself is signed in as ({ accountKey, email, plan, org } or null, cli-login.js): the CLI login is shown with it and an
// account added with the same login is refused as the same account.
export function createAgentAccounts({ file, legacyFile = null, sealer = null, cliIdentity = async () => null, now = Date.now }) {
  const empty = () => Object.fromEntries(KEY_AGENTS.map(agent => [agent, { defaultId: CLI, accounts: [] }]));
  let agents = empty(), cacheTtl = 'auto', secrets = {}, sealed = null, locked = false, recovered = null, storage = sealer ? 'keychain' : 'file';
  let writing = Promise.resolve();
  const save = () => {
    const run = async () => {
      requireUnlocked(); // the last guard: whatever called this, never seal the empty set of a keychain that was not read
      let stored;
      if (sealer) {
        try { stored = { sealed: await sealer.seal(JSON.stringify(secrets)) }; storage = 'keychain'; sealed = stored.sealed; }
        catch (error) { throw fault('NO_SECURE_STORAGE', `키체인에 저장하지 못했습니다: ${error.message}`, 409); }
      } else stored = { plain: secrets };
      const body = JSON.stringify({ version: 2, cacheTtl, agents, ...stored });
      const tmp = `${file}.${randomUUID()}.tmp`;
      try { await fs.writeFile(tmp, body, { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, file); }
      finally { await fs.unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    };
    const next = writing.then(run, run);
    writing = next.catch(() => {});
    return next;
  };
  const list = agent => agents[agent].accounts;
  const find = (agent, id) => list(agent).find(account => account.id === id) ?? null;
  const cliAccount = agent => ({ id: CLI, kind: 'cli', label: cliLabel[agent], hint: '', addedAt: 0 });
  // Without an e-mail to name an account, a second one of the same kind is not called the same as the first.
  const numbered = (base, agent, kind) => { const count = list(agent).filter(account => account.kind === kind).length; return count ? `${base} ${count + 1}` : base; };
  // What an account is called when the user gave no name: its e-mail, and with the organization when another account has the same e-mail
  // (one person in a personal and a company plan); without an e-mail, the numbered fallback.
  const autoLabel = (agent, kind, identity, fallback) => {
    const email = text(identity?.email, 60), org = text(identity?.org, 60);
    if (!email) return numbered(fallback, agent, kind);
    return org && list(agent).some(account => account.identity?.email === email) ? text(`${email} (${org})`, 60) : email;
  };
  const newId = prefix => `${prefix}_${randomBytes(6).toString('hex')}`;
  const requireAgent = agent => { if (!KEY_AGENTS.includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.'); };
  const requireUnlocked = () => { if (locked) throw fault('SECRETS_LOCKED', '키체인이 잠겨 있어 계정을 바꿀 수 없습니다. 잠금을 푼 뒤 다시 시도하세요.', 409); };
  // One login is one account: the CLI login counts too, so signing in (or importing) with what the CLI already uses adds nothing.
  const refuseCliLogin = async (agent, identity) => {
    if (!identity?.accountKey) return;
    const cli = await cliIdentity(agent).catch(() => null);
    if (cli?.accountKey && cli.accountKey === identity.accountKey) throw fault('ACCOUNT_EXISTS', `이미 CLI 로그인으로 쓰고 있는 계정입니다${identity.email ? ` (${identity.email})` : ''}. 따로 추가하지 않아도 'CLI 로그인'을 고르면 됩니다.`, 409);
  };
  const sameSecret = (agent, secret) => list(agent).find(account => secretOf(agent, account.id) === secret) ?? null;

  async function openSealed() {
    if (!sealed || !sealer) return;
    try { const opened = JSON.parse(await sealer.open(sealed)); secrets = opened && typeof opened === 'object' ? opened : {}; locked = false; }
    catch { locked = true; }
  }

  // Every change rewrites the sealed file from `secrets`, which is empty while the keychain has not been read: a change made then would seal an empty
  // set over the user's keys and tokens. So a change first tries the keychain once more (a slow answer right after an update), and stops while it is locked.
  const ensureUnlocked = async () => { if (locked) await openSealed(); requireUnlocked(); };

  async function migrate() {
    if (!legacyFile) return false;
    let raw;
    try { raw = JSON.parse(await fs.readFile(legacyFile, 'utf8')); } catch { return false; }
    for (const agent of KEY_AGENTS) {
      const entry = raw?.[agent], key = typeof entry?.key === 'string' ? entry.key.trim() : '';
      if (!validKey(key)) continue;
      agents[agent].accounts.push({ id: LEGACY_KEY, kind: 'key', label: 'API 키', hint: key.slice(-4), addedAt: now() });
      secrets[LEGACY_KEY + ':' + agent] = key;
      if (entry.use === true) agents[agent].defaultId = LEGACY_KEY;
    }
    if (CACHE_TTLS.includes(raw?.cacheTtl)) cacheTtl = raw.cacheTtl;
    return true;
  }

  // Secrets are kept by `<id>:<agent>`, so the same id (k_legacy) can exist for every agent.
  const secretOf = (agent, id) => secrets[`${id}:${agent}`];
  const setSecret = (agent, id, value) => { if (value === undefined) delete secrets[`${id}:${agent}`]; else secrets[`${id}:${agent}`] = value; };

  // Why an account cannot start a chat on this PC (shown beside it, and kept out of what runners may pick), or undefined.
  const unusableReason = account => account.kind === 'codex-login' && !codexHomeUsable({ link: account.link }) ? WINDOWS_LINK_UNSUPPORTED : undefined;
  const publicAccount = (agent, account) => ({ ...account, ...(unusableReason(account) && { unusable: unusableReason(account) }), ...(account.kind === 'key' && { hint: maskAgentKey(secretOf(agent, account.id) || account.hint || '') }), ...(locked && account.kind !== 'cli' && !HOME_KINDS.includes(account.kind) && { locked: true }) });

  const api = {
    async load() {
      let raw = null;
      try { raw = JSON.parse(await fs.readFile(file, 'utf8')); }
      catch (error) {
        if (error.code !== 'ENOENT') console.error('agent-accounts.json을 읽지 못했습니다:', error.message);
        recovered = await keepCorrupt(file, error);
        if (recovered) console.error(`읽지 못한 원본을 ${recovered}로 보관했습니다.`);
      }
      if (raw) {
        for (const agent of KEY_AGENTS) {
          const entry = raw.agents?.[agent];
          const accounts = (Array.isArray(entry?.accounts) ? entry.accounts : []).map(item => cleanAccount(agent, item)).filter(Boolean);
          const ids = new Set(accounts.map(account => account.id));
          agents[agent] = { accounts: accounts.filter((account, index) => accounts.findIndex(other => other.id === account.id) === index), defaultId: ids.has(entry?.defaultId) ? entry.defaultId : CLI };
        }
        cacheTtl = CACHE_TTLS.includes(raw.cacheTtl) ? raw.cacheTtl : 'auto';
        if (typeof raw.sealed === 'string') { sealed = raw.sealed; storage = 'keychain'; if (sealer) await openSealed(); else locked = true; }
        else if (raw.plain && typeof raw.plain === 'object') {
          secrets = Object.fromEntries(Object.entries(raw.plain).filter(([, value]) => typeof value === 'string'));
          // A file written without the app moves into the keychain the first time the app is there.
          if (sealer && Object.keys(secrets).length) await save().catch(() => {});
        }
        return;
      }
      // The old file goes only once the new one is written; a keychain that refuses now leaves both, and this run uses the keys from memory.
      if (await migrate()) {
        try { await save(); await fs.rm(legacyFile, { force: true }).catch(() => {}); }
        catch (error) { console.warn(`API 키를 새 저장소로 옮기지 못했습니다: ${error.message}`); }
      }
    },
    // Tries the keychain again (it was locked at start or the user just allowed it). Resolves true when the secrets can be read.
    async unlock() { if (locked) await openSealed(); return !locked; },
    get locked() { return locked; },
    status() {
      return { storage, locked, ...(recovered && { recovered }), cacheTtl, agents: Object.fromEntries(KEY_AGENTS.map(agent => [agent, { defaultId: agents[agent].defaultId, accounts: [cliAccount(agent), ...list(agent)].map(account => publicAccount(agent, account)) }])) };
    },
    // status() with the CLI login's own e-mail and plan, which are read from the CLI's files and so are async.
    async statusWithCli() {
      const status = api.status();
      for (const agent of ['claude', 'codex']) {
        const identity = await cliIdentity(agent).catch(() => null);
        if (!identity) continue;
        const [cli, ...others] = status.agents[agent].accounts;
        status.agents[agent].accounts = [{ ...cli, identity: { accountKey: identity.accountKey, email: text(identity.email, 160), plan: text(identity.plan, 80), org: text(identity.org, 80) } }, ...others];
      }
      return status;
    },
    // The shape agent-keys/status used to return, for callers that still ask it (one key per agent: the default one when it is a key).
    legacyStatus() {
      return { ...Object.fromEntries(KEY_AGENTS.map(agent => { const id = agents[agent].defaultId, account = find(agent, id); return [agent, { use: account?.kind === 'key', key: account?.kind === 'key' ? maskAgentKey(secretOf(agent, id) || '') : '' }]; })), cacheTtl };
    },
    get(agent, id) { if (!KEY_AGENTS.includes(agent)) return null; return id === CLI ? cliAccount(agent) : find(agent, id); },
    defaultId(agent) { return agents[agent]?.defaultId ?? CLI; },
    // The id a chat made before accounts existed is pinned to: what it ran on then. Only one key per agent could exist, so 'key' is that key (now k_legacy).
    legacyId(agent, auth) { return auth === 'key' && find(agent, LEGACY_KEY) ? LEGACY_KEY : CLI; },
    // 'key' when the account bills an API key, 'login' for a plan (the CLI login, a subscription token, a ChatGPT login).
    authOf(agent, id) { return find(agent, id)?.kind === 'key' ? 'key' : 'login'; },
    // The key a chat asking for the older 'key' choice gets: the one new chats start on, else the first one.
    keyId(agent) { const preferred = find(agent, agents[agent]?.defaultId); return preferred?.kind === 'key' ? preferred.id : list(agent).find(account => account.kind === 'key')?.id ?? null; },
    unusable(agent, id) { const account = find(agent, id); return account ? unusableReason(account) ?? null : null; },
    // The stable login a token or a ChatGPT account is (for the usage ledger), when it is known; null for keys and the CLI login (the ledger works those out).
    identity(agent, id) { const account = find(agent, id); return account && account.kind !== 'key' && account.identity?.accountKey ? { accountKey: account.identity.accountKey, ...(personKeyOf(account.identity.accountKey) && { legacyKey: personKeyOf(account.identity.accountKey) }), label: account.label, plan: account.identity.plan || '', ...(account.identity.org && { org: account.identity.org }), stable: true, provider: agent, auth: 'login' } : null; },
    // The secret of a token account, for reading its plan usage (usage.js); never sent to the page.
    tokenOf(agent, id) { const account = find(agent, id); return account?.kind === 'token' ? secretOf(agent, id) ?? null : null; },
    secretHash(agent, id) { const secret = secretOf(agent, id); return secret ? keyHash(secret) : ''; },
    async addKey(agent, { key, label } = {}) {
      requireAgent(agent); await ensureUnlocked();
      const trimmed = typeof key === 'string' ? key.trim() : '';
      if (!validKey(trimmed)) throw fault('INVALID_INPUT', 'API 키 형식이 올바르지 않습니다. 공백 없이 8자 이상이어야 합니다.');
      const existing = sameSecret(agent, trimmed);
      if (existing) throw fault('ACCOUNT_EXISTS', `이미 등록된 키입니다 (${existing.label}).`, 409);
      const account = { id: newId('k'), kind: 'key', label: text(label, 60) || `API 키 ${trimmed.slice(-4)}`, hint: trimmed.slice(-4), addedAt: now() };
      list(agent).push(account); setSecret(agent, account.id, trimmed);
      await save();
      return publicAccount(agent, account);
    },
    // A Claude subscription token from `claude setup-token` (sk-ant-oat…). `identity` is what /api/oauth/profile said about it, if it answered.
    async addToken(agent, { token, label, identity } = {}) {
      requireAgent(agent); await ensureUnlocked();
      if (agent !== 'claude') throw fault('INVALID_INPUT', '구독 토큰은 Claude만 등록할 수 있습니다.');
      const trimmed = typeof token === 'string' ? token.trim() : '';
      if (!validKey(trimmed)) throw fault('INVALID_INPUT', '토큰 형식이 올바르지 않습니다.');
      const existing = sameSecret(agent, trimmed);
      if (existing) throw fault('ACCOUNT_EXISTS', `이미 등록된 계정입니다 (${existing.label}).`, 409);
      await refuseCliLogin(agent, identity);
      const clean = cleanAccount(agent, { id: newId('t'), kind: 'token', label: text(label, 60) || autoLabel(agent, 'token', identity, '구독 계정'), hint: text(identity?.email, 80), addedAt: now(), identity });
      list(agent).push(clean); setSecret(agent, clean.id, trimmed);
      await save();
      return publicAccount(agent, clean);
    },
    // A Codex ChatGPT login in its own CODEX_HOME (`home`, made by codex-home.js). `link`: the auth.json of another CODEX_HOME it uses in place, never a copy.
    async addCodexLogin({ id, home, link, label, identity } = {}) {
      await ensureUnlocked();
      if (!validId(id) || typeof home !== 'string' || !home) throw fault('INVALID_INPUT', '잘못된 Codex 계정입니다.');
      if (identity?.accountKey && list('codex').some(account => account.identity?.accountKey === identity.accountKey)) throw fault('ACCOUNT_EXISTS', '이미 등록된 ChatGPT 계정입니다.', 409);
      await refuseCliLogin('codex', identity);
      const clean = cleanAccount('codex', { id, kind: 'codex-login', label: text(label, 60) || text(identity?.email, 60) || numbered('ChatGPT 계정', 'codex', 'codex-login'), hint: text(identity?.email || identity?.plan, 80), addedAt: now(), identity, home, link });
      list('codex').push(clean);
      await save();
      return publicAccount('codex', clean);
    },
    // A Claude subscription signed in to its own CLAUDE_CONFIG_DIR (`home`, made by account-login.js). The tokens stay in that folder (macOS: its keychain entry).
    async addClaudeLogin({ id, home, label, identity } = {}) {
      await ensureUnlocked();
      if (!validId(id) || typeof home !== 'string' || !home) throw fault('INVALID_INPUT', '잘못된 Claude 계정입니다.');
      if (identity?.accountKey && list('claude').some(account => account.identity?.accountKey === identity.accountKey)) throw fault('ACCOUNT_EXISTS', `이미 등록된 구독 계정입니다${identity.org ? ` (${identity.org})` : ''}. 같은 이메일이어도 조직이 다르면 따로 추가할 수 있습니다.`, 409);
      await refuseCliLogin('claude', identity);
      const clean = cleanAccount('claude', { id, kind: 'claude-login', label: text(label, 60) || autoLabel('claude', 'claude-login', identity, '구독 계정'), hint: text(identity?.email || identity?.plan, 80), addedAt: now(), identity, home });
      list('claude').push(clean);
      await save();
      return publicAccount('claude', clean);
    },
    async update(agent, id, { label, identity } = {}) {
      await ensureUnlocked();
      requireAgent(agent);
      const account = find(agent, id);
      if (!account) throw fault('NOT_FOUND', '계정을 찾지 못했습니다.', 404);
      if (label !== undefined) { const next = text(label, 60); if (!next) throw fault('INVALID_INPUT', '이름을 입력하세요.'); account.label = next; }
      if (identity && typeof identity === 'object') { Object.assign(account, cleanAccount(agent, { ...account, identity })); if (identity.email && account.kind !== 'key') { account.hint = text(identity.email, 80); if (label === undefined && /^(구독 계정|ChatGPT 계정)( \d+)?$/.test(account.label)) {
        const shared = identity.org && list(agent).some(other => other !== account && other.identity?.email === identity.email);
        account.label = text(shared ? `${identity.email} (${identity.org})` : identity.email, 60);
      } } }
      await save();
      return publicAccount(agent, account);
    },
    // Removing an account never moves a chat to another one: a chat still pinned to it is asked to pick one at its next start (chat.js ACCOUNT_MISSING).
    async remove(agent, id) {
      await ensureUnlocked();
      requireAgent(agent);
      if (id === CLI) throw fault('INVALID_INPUT', 'CLI 로그인은 지울 수 없습니다.');
      const account = find(agent, id);
      if (!account) throw fault('NOT_FOUND', '계정을 찾지 못했습니다.', 404);
      agents[agent].accounts = list(agent).filter(item => item.id !== id); setSecret(agent, id, undefined);
      if (agents[agent].defaultId === id) agents[agent].defaultId = CLI;
      await save();
      return account;
    },
    async setDefault(agent, id) {
      await ensureUnlocked();
      requireAgent(agent);
      if (id !== CLI && !find(agent, id)) throw fault('NOT_FOUND', '계정을 찾지 못했습니다.', 404);
      agents[agent].defaultId = id;
      await save();
    },
    async setCacheTtl(ttl) {
      await ensureUnlocked();
      if (!CACHE_TTLS.includes(ttl)) throw fault('INVALID_INPUT', '잘못된 캐시 시간입니다.');
      cacheTtl = ttl; await save();
    },
    // What a chat of `agent` on account `id` adds to its launch: { env, args }. An env value of `undefined` means "remove it" (another source's login).
    // `missing`: the account is gone (removed) or its secret cannot be read (keychain locked); the chat must not start on something else.
    launch(agent, id) {
      const extra = agent === 'claude' ? { ...(cacheEnv[cacheTtl] ?? {}) } : {};
      if (id === CLI || id === undefined || id === null) return { env: extra, args: [] };
      const account = find(agent, id);
      if (!account) return { env: extra, args: [], missing: 'removed' };
      const unset = Object.fromEntries(AUTH_VARIABLES[agent].map(name => [name, undefined]));
      // CODEX_HOME itself is set by the chat (it also decides the folder the history lives in), from `codexHome`.
      if (account.kind === 'codex-login') return { env: unset, args: [], codexHome: account.home, link: account.link ?? null };
      // CLAUDE_CONFIG_DIR itself is set by the chat (it also decides the folder the history is read from), from `claudeHome`.
      if (account.kind === 'claude-login') return { env: { ...unset, ...extra }, args: [], claudeHome: account.home };
      const secret = secretOf(agent, id);
      if (!secret) return { env: extra, args: [], missing: locked ? 'locked' : 'removed' };
      if (agent === 'claude') return { env: { ...unset, ...extra, ...(account.kind === 'token' ? { CLAUDE_CODE_OAUTH_TOKEN: secret } : { ANTHROPIC_API_KEY: secret }) }, args: [] };
      if (agent === 'codex') return { env: { ...unset, [CODEX_KEY_ENV]: secret }, args: codexArgs };
      return { env: { ...unset, XAI_API_KEY: secret }, args: [] };
    },
    // Changes whenever what `launch(agent, id)` returns would change, without carrying the secret (for cache keys).
    signature(agent, id = agents[agent]?.defaultId) {
      const account = id === CLI ? null : find(agent, id);
      const base = !account ? 'login' : HOME_KINDS.includes(account.kind) ? `home:${keyHash(account.home)}` : `${account.kind}:${keyHash(secretOf(agent, id) || id)}`;
      return base + (agent === 'claude' && cacheTtl !== 'auto' ? `:${cacheTtl}` : '');
    },
    flush: () => writing
  };
  return api;
}
