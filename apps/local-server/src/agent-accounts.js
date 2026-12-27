import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fault } from './files.js';
import { keepCorrupt } from './keep-corrupt.js';
import { personKeyOf } from './usage-accounts.js';
import { codexHomeUsable, WINDOWS_LINK_UNSUPPORTED } from './codex-home.js';

// The Claude, Codex and Grok Build accounts a chat can run on: subscription logins, API keys and Claude subscription tokens (`claude setup-token`).
// A login is one account however it was made. Signed in from Settings it is kept in a folder of ADE's (claude-home.js, codex-home.js); signed in with the CLI
// itself it stays in the CLI's folder, and that folder is where the account is stored (`inPlace`, kept in step by login-folders.js).
// Every chat keeps the id of its account in its meta (chat.js) and only ever runs on that one. `defaultId` is read once, when a chat is made:
// changing it, adding or renaming an account never touches a chat that already exists. It is also who the CLI in a terminal is signed in as: choosing an account
// moves its login into the CLI's folder, and signing in with the CLI chooses that account (login-folders.js).
// The list (no secret) is <data>/agent-accounts.json. The secrets (keys and tokens) are sealed by the app with the OS keychain (Electron safeStorage,
// `sealer`); a server started without the app (tests, verify sessions) keeps them in the same 0600 file instead, as agent-keys.json did.
export const KEY_AGENTS = ['claude', 'codex', 'grok'];
// What chats, settings and jobs saved before logins were all accounts call the CLI's login. It names the account that login became (`moved`), or, on a PC
// where nothing is registered, whatever the CLI is set up with by itself.
export const CLI = 'cli';
export const LEGACY_KEY = 'k_legacy';
// Codex app-server ignores CODEX_API_KEY/OPENAI_API_KEY and `codex login --with-api-key` would replace the user's ChatGPT login in auth.json,
// so the key goes in through a provider that reads it from the environment, added only to the chats ADE starts (`-c` overrides, nothing written).
export const CODEX_PROVIDER = 'ade-openai-key';
export const CODEX_KEY_ENV = 'ADE_CODEX_OPENAI_API_KEY';
const codexArgs = ['-c', `model_provider="${CODEX_PROVIDER}"`, '-c', `model_providers.${CODEX_PROVIDER}={name="OpenAI (API key)",base_url="https://api.openai.com/v1",env_key="${CODEX_KEY_ENV}",wire_api="responses"}`];
// What other sources (the server's environment, a plugin, an .envrc) may carry that would compete with the account ADE picked for a chat.
// A chat on an account runs without them; only an `env` account, which is that environment, keeps it as it is.
export const AUTH_VARIABLES = {
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY', CODEX_KEY_ENV],
  grok: ['XAI_API_KEY']
};
// Claude's prompt-cache lifetime as this app kept it before it became Claude Code's own setting (agent-settings.js): 'auto' leaves it to the CLI (5 minutes on an API key, 1 hour on a subscription login).
export const CACHE_TTLS = ['auto', '5m', '1h'];
// kinds: key (API key), token (Claude subscription, setup-token), claude-login (a Claude subscription signed in in a CLAUDE_CONFIG_DIR: e-mail, plan and usage
// are known), codex-login (a ChatGPT login in a CODEX_HOME), grok-login (whoever is signed in in the Grok Build folder), env (what the CLI is set up with
// without a sign-in: a cloud provider, a key in the environment or in its own settings).
const KINDS = { claude: ['key', 'token', 'claude-login', 'env'], codex: ['key', 'codex-login', 'env'], grok: ['grok-login'] };
// The kinds stored in a folder (CLAUDE_CONFIG_DIR, CODEX_HOME, GROK_HOME): one ADE made, or (`inPlace`) the one the CLI uses.
const HOME_KINDS = ['codex-login', 'claude-login', 'grok-login', 'env'];
const LOGIN_KIND = { claude: 'claude-login', codex: 'codex-login', grok: 'grok-login' };
const FOLDER_VARIABLE = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', grok: 'GROK_HOME' };
export const SIGNED_OUT = '로그아웃된 계정입니다. 설정 → AI 툴에서 다시 로그인하세요.';
const plain = value => path.resolve(value).replace(/[\\/]+$/, '');
export const samePath = (a, b, platform = process.platform) => platform === 'win32' ? plain(a).toLowerCase() === plain(b).toLowerCase() : plain(a) === plain(b);

export const maskAgentKey = key => key ? `${'•'.repeat(8)}${key.slice(-4)}` : '';
export const validKey = key => typeof key === 'string' && key.length >= 8 && key.length <= 2048 && /^[\x21-\x7e]+$/.test(key);
export const keyHash = key => createHash('sha256').update(String(key)).digest('hex').slice(0, 16);
const text = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
const validId = id => typeof id === 'string' && /^[a-z0-9_]{2,40}$/.test(id);

function cleanAccount(agent, raw) {
  if (!raw || !validId(raw.id) || raw.id === CLI || !KINDS[agent].includes(raw.kind)) return null;
  // `org`: the organization a Claude login belongs to (its name; the id is part of `accountKey`). One e-mail can have several, each a login of its own.
  const identity = raw.identity && typeof raw.identity === 'object' ? { accountKey: text(raw.identity.accountKey, 160), email: text(raw.identity.email, 160), plan: text(raw.identity.plan, 80), org: text(raw.identity.org, 80) } : null;
  return { id: raw.id, kind: raw.kind, label: text(raw.label, 60) || '계정', hint: text(raw.hint, 80), addedAt: Number(raw.addedAt) || 0,
    ...(identity?.accountKey || identity?.email || identity?.plan || identity?.org ? { identity } : {}),
    ...(HOME_KINDS.includes(raw.kind) && typeof raw.home === 'string' && { home: raw.home }),
    ...(raw.kind === 'codex-login' && typeof raw.link === 'string' && raw.link && { link: raw.link }),
    ...(HOME_KINDS.includes(raw.kind) && raw.inPlace === true && { inPlace: true, ...(raw.viaVariable === true && { viaVariable: true }) }),
    ...(typeof raw.ref === 'string' && raw.ref && { ref: text(raw.ref, 80) }), ...(raw.signedOut === true && { signedOut: true }) };
}
// What makes two sign-ins the same account: who is signed in (person and organization), or for one that does not say, what it is (`ref`).
const keyOf = account => account.identity?.accountKey || account.ref || '';

// `sealer`: { seal(text) → Promise<base64>, open(base64) → Promise<text> } from the app, or null (no app: the secrets stay in the 0600 file).
// `homeFor(agent, id)`: the folder of ADE's own an account moves to when the CLI's folder goes to another login; `plant(agent, home, keep)` puts its login there
// (login-folders.js plantLogin) and resolves to whether it could.
export function createAgentAccounts({ file, legacyFile = null, sealer = null, homeFor = (agent, id) => path.join(path.dirname(file), `${agent}-homes`, id), plant = async () => false, now = Date.now }) {
  // defaultId: null while nothing is registered. moved: the account 'cli' became ({ id, sure }: `sure` when it is that very login, not the default standing in
  // for one that was signed out). ignored: logins the user removed that are still signed in in a CLI folder ([{ home, key }]), so they are not added again.
  // want: the account the CLI in a terminal is still to be signed in as (login-folders.js follow), or null: it is, or the user signed out there.
  const empty = () => Object.fromEntries(KEY_AGENTS.map(agent => [agent, { defaultId: null, accounts: [], moved: null, ignored: [], want: null }]));
  let agents = empty(), cacheTtl = 'auto', secrets = {}, sealed = null, locked = false, recovered = null, storage = sealer ? 'keychain' : 'file';
  let writing = Promise.resolve();
  const movingDefault = new Set(); // agents whose saved default was the CLI's login: it follows that login to its account
  const save = () => {
    const run = async () => {
      requireUnlocked(); // the last guard: whatever called this, never seal the empty set of a keychain that was not read
      let stored;
      if (sealer) {
        try { stored = { sealed: await sealer.seal(JSON.stringify(secrets)) }; storage = 'keychain'; sealed = stored.sealed; }
        catch (error) { throw fault('NO_SECURE_STORAGE', `키체인에 저장하지 못했습니다: ${error.message}`, 409); }
      } else stored = { plain: secrets };
      const body = JSON.stringify({ version: 4, cacheTtl, agents, ...stored });
      const tmp = `${file}.${randomUUID()}.tmp`;
      try { await fs.writeFile(tmp, body, { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, file); }
      finally { await fs.unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    };
    const next = writing.then(run, run);
    writing = next.catch(() => {});
    return next;
  };
  const list = agent => agents[agent]?.accounts ?? [];
  // An account that is a login (not a key: using one is paid, so nothing falls on a key by itself): the one new chats start on when it is one, else the first that can run.
  const loginOf = agent => { const can = account => account.kind !== 'key' && !unusableReason(account), all = list(agent); return all.find(account => account.id === agents[agent]?.defaultId && can(account)) ?? all.find(can) ?? null; };
  const real = (agent, id) => id === CLI || id === undefined || id === null ? agents[agent]?.moved?.id ?? loginOf(agent)?.id : id;
  const find = (agent, id) => list(agent).find(account => account.id === real(agent, id)) ?? null;
  const settleDefault = agent => { if (!list(agent).some(account => account.id === agents[agent].defaultId)) agents[agent].defaultId = loginOf(agent)?.id ?? null; };
  // The first account there is, whatever it is, is the one to start on, and the one a terminal is signed in as.
  const register = (agent, account) => {
    list(agent).push(account); settleDefault(agent);
    if (list(agent).length === 1 && !movingDefault.has(agent)) agents[agent].defaultId = account.id;
    if (agents[agent].defaultId === account.id) agents[agent].want = account.id;
    return account;
  };
  // Without an e-mail to name an account, a second one of the same kind is not called the same as the first.
  const numbered = (base, agent, kind) => { const count = list(agent).filter(account => account.kind === kind).length; return count ? `${base} ${count + 1}` : base; };
  // What an account is called when the user gave no name: its e-mail, and with the organization when another account has the same e-mail
  // (one person in a personal and a company plan); without an e-mail, the numbered fallback.
  const autoLabel = (agent, kind, identity, fallback) => {
    // Codex names no organization; its plan tells two workspaces of one e-mail apart (feedback #56).
    const email = text(identity?.email, 60), org = text(identity?.org || (agent === 'codex' && identity?.plan), 60);
    if (!email) return numbered(fallback, agent, kind);
    return org && list(agent).some(account => account.identity?.email === email) ? text(`${email} (${org})`, 60) : email;
  };
  const newId = prefix => `${prefix}_${randomBytes(6).toString('hex')}`;
  const requireAgent = agent => { if (!KEY_AGENTS.includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.'); };
  const requireUnlocked = () => { if (locked) throw fault('SECRETS_LOCKED', '키체인이 잠겨 있어 계정을 바꿀 수 없습니다. 잠금을 푼 뒤 다시 시도하세요.', 409); };
  // One login is one account. Signing in again to one that was signed out brings it back (its id, name and chats stay), on the new folder.
  // (To one that is not: login-folders.js renew, before any of the add functions here is asked. `renewed` on what they return: no account was added.)
  const returning = (agent, identity) => identity?.accountKey ? list(agent).find(account => account.signedOut && keyOf(account) === identity.accountKey) ?? null : null;
  const comeBack = async (agent, account, { home, identity, inPlace = false, viaVariable = false }) => {
    delete account.signedOut; delete account.inPlace; delete account.viaVariable; delete account.link;
    Object.assign(account, { kind: account.kind === 'env' ? 'env' : LOGIN_KIND[agent], home }, inPlace && { inPlace: true }, viaVariable && { viaVariable: true });
    if (identity) Object.assign(account, cleanAccount(agent, { ...account, identity }));
    settleDefault(agent);
    if (agents[agent].defaultId === account.id) agents[agent].want = account.id;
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
  const unusableReason = account => account.signedOut ? SIGNED_OUT : account.kind === 'codex-login' && !codexHomeUsable({ link: account.link }) ? WINDOWS_LINK_UNSUPPORTED : undefined;
  const publicAccount = (agent, account) => ({ ...account, ...(unusableReason(account) && { unusable: unusableReason(account) }), ...(account.kind === 'key' && { hint: maskAgentKey(secretOf(agent, account.id) || account.hint || '') }), ...(locked && !HOME_KINDS.includes(account.kind) && { locked: true }) });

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
          if (entry?.defaultId === CLI) movingDefault.add(agent);
          agents[agent] = { accounts: accounts.filter((account, index) => accounts.findIndex(other => other.id === account.id) === index), defaultId: ids.has(entry?.defaultId) ? entry.defaultId : null,
            // Before the two went together, the account chosen for new chats said nothing about the terminal: it does from the first start after that.
            want: raw.version >= 4 ? ids.has(entry?.want) ? entry.want : null : ids.has(entry?.defaultId) ? entry.defaultId : null,
            moved: validId(entry?.moved?.id) ? { id: entry.moved.id, sure: entry.moved.sure === true } : null,
            ignored: (Array.isArray(entry?.ignored) ? entry.ignored : []).filter(item => typeof item?.home === 'string' && typeof item?.key === 'string').slice(0, 32) };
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
      return { storage, locked, ...(recovered && { recovered }), cacheTtl, agents: Object.fromEntries(KEY_AGENTS.map(agent => [agent, { defaultId: agents[agent].defaultId, accounts: list(agent).map(account => publicAccount(agent, account)) }])) };
    },
    samePath,
    // The folders accounts are stored in in place, and the account in one: { id, key }.
    folders: agent => list(agent).filter(account => account.inPlace && account.kind !== 'env').map(account => ({ folder: account.home, viaVariable: account.viaVariable === true })),
    inFolder(agent, folder) { const account = list(agent).find(item => item.inPlace && item.kind !== 'env' && samePath(item.home, folder)); return account ? { id: account.id, key: keyOf(account) } : null; },
    byKey(agent, key) { const account = key ? list(agent).find(item => keyOf(item) === key) : null; return account ? publicAccount(agent, account) : null; },
    // Brings the accounts in step with what a CLI folder holds now (login-folders.js): `login` { key, identity, keep } or null when nobody is signed in there,
    // `environment` { key, label, first } or null, what the CLI uses without a sign-in. `main`: the folder a plain CLI uses. `force`: the user asked for this login,
    // so one they had removed is added again. Resolves to whether anything changed.
    async sync(agent, { folder, viaVariable = false, main = false, login = null, environment = null, force = false }) {
      await ensureUnlocked();
      const before = JSON.stringify([agents[agent], secrets]), entry = agents[agent], known = entry.moved !== null;
      const here = list(agent).find(account => account.inPlace && account.kind !== 'env' && samePath(account.home, folder)) ?? null;
      let account = here && login && keyOf(here) === login.key ? here : null;
      if (here && !account) {
        // The CLI signed in as somebody else (or out). The account goes on in a folder of its own, with its login when another one took its place.
        const keep = login && secretOf(agent, here.id), home = homeFor(agent, here.id);
        const planted = keep ? await plant(agent, home, JSON.parse(keep)).catch(() => false) : false;
        delete here.inPlace; delete here.viaVariable; here.home = home; setSecret(agent, here.id, undefined);
        if (!planted) here.signedOut = true;
        if (main) entry.want = null; // signed out or in as somebody else there: that stands, until an account is chosen again
      }
      if (login && !account) {
        account = list(agent).find(item => keyOf(item) === login.key) ?? null;
        if (account?.signedOut) await comeBack(agent, account, { home: folder, identity: login.identity, inPlace: true, viaVariable });
        else if (!account && (force || !entry.ignored.some(item => item.key === login.key && samePath(item.home, folder)))) {
          const kind = LOGIN_KIND[agent], identity = login.identity;
          account = register(agent, cleanAccount(agent, { id: newId(agent === 'codex' ? 'c' : 'l'), kind, label: agent === 'grok' ? 'Grok 계정' : autoLabel(agent, kind, identity, agent === 'codex' ? 'ChatGPT 계정' : '구독 계정'),
            hint: text(identity?.email || identity?.plan, 80), addedAt: now(), identity, home: folder, inPlace: true, viaVariable, ...(!identity?.accountKey && { ref: login.key }) }));
        }
        // Signed in with the CLI: the account the user chose last, for new chats too. (An environment the CLI prefers to any sign-in stays what it was.)
        if (main && known && account && !environment?.first) { entry.defaultId = account.id; entry.want = account.id; }
      }
      if (account?.inPlace && login) {
        if (login.identity) Object.assign(account, cleanAccount(agent, { ...account, identity: login.identity }));
        // Only the app keeps the login itself: a server started without it (tests, verify sessions, beside the installed app) must not become a second holder of it.
        if (login.keep && sealer) setSecret(agent, account.id, JSON.stringify(login.keep));
      }
      entry.ignored = entry.ignored.filter(item => !samePath(item.home, folder) || item.key.startsWith('env:') || (login && item.key === login.key && !account));
      if (main) {
        let other = null;
        for (const item of list(agent)) if (item.kind === 'env' && item.ref !== environment?.key && !item.signedOut) item.signedOut = true;
        if (environment) {
          other = list(agent).find(item => item.kind === 'env' && item.ref === environment.key) ?? null;
          if (other) { Object.assign(other, { home: folder, inPlace: true, hint: text(environment.label, 80) }); delete other.signedOut; delete other.viaVariable; if (viaVariable) other.viaVariable = true; }
          else if (!entry.ignored.some(item => item.key === environment.key)) other = register(agent, cleanAccount(agent, { id: newId('e'), kind: 'env', label: environment.label, addedAt: now(), home: folder, inPlace: true, viaVariable, ref: environment.key }));
          entry.ignored = entry.ignored.filter(item => !item.key.startsWith('env:') || item.key === environment.key);
        }
        // What a chat saved as running on 'cli' runs on from now on, settled once: the login the CLI has, else the account new chats start on.
        const own = environment?.first ? other ?? account : account ?? other;
        if (!entry.moved && own) { entry.moved = { id: own.id, sure: true }; if (movingDefault.delete(agent)) entry.defaultId = own.id; }
        settleDefault(agent);
        if (!entry.moved && loginOf(agent)) entry.moved = { id: loginOf(agent).id, sure: false };
      }
      // An account that cannot start a chat does not stay the one new chats start on while another can.
      if (list(agent).find(item => item.id === entry.defaultId)?.signedOut) entry.defaultId = loginOf(agent)?.id ?? entry.defaultId;
      if (JSON.stringify([entry, secrets]) === before) return false;
      await save();
      return true;
    },
    // The account a terminal's CLI is to be signed in as, and where an account's own folder is (made or not).
    wanted: agent => agents[agent]?.want ?? null,
    homeFor,
    async settled(agent) { if (!agents[agent].want) return; agents[agent].want = null; await save(); },
    // The CLI's folder now holds the login of `id`; the one that was there (`left`) went to a folder of its own (login-folders.js follow).
    async tookFolder(agent, id, { folder, viaVariable = false, keep = null, left = null }) {
      const account = list(agent).find(item => item.id === id), other = left && list(agent).find(item => item.id === left);
      if (other) { delete other.inPlace; delete other.viaVariable; delete other.signedOut; other.home = homeFor(agent, left); setSecret(agent, left, undefined); }
      delete account.viaVariable; delete account.signedOut;
      Object.assign(account, { home: folder, inPlace: true }, viaVariable && { viaVariable: true });
      if (keep && sealer) setSecret(agent, id, JSON.stringify(keep));
      agents[agent].ignored = agents[agent].ignored.filter(item => !samePath(item.home, folder) || item.key.startsWith('env:'));
      agents[agent].want = null;
      await save();
    },
    // A new login for an account that has one, in a folder that is the account's from now on (login-folders.js renew, when it cannot be put in the old one's place).
    async renewedIn(agent, id, { home, identity }) {
      await ensureUnlocked();
      const account = list(agent).find(item => item.id === id);
      if (account.inPlace) setSecret(agent, id, undefined); // the CLI's login, kept to be given back: not the one it goes on with
      await comeBack(agent, account, { home, identity });
      await save();
      return { ...publicAccount(agent, account), renewed: true };
    },
    // The account 'cli' in a saved chat means, once that is known; `sure`: only when it is that very login.
    movedId: (agent, { sure = false } = {}) => { const moved = agents[agent]?.moved; return moved && (!sure || moved.sure) ? moved.id : null; },
    // No login is registered (and the user removed none): a chat runs on whatever the CLI is set up with, and has no account to name.
    unnamed: (agent, id) => !agents[agent] || ((id === CLI || id === undefined || id === null) && !agents[agent].moved && !agents[agent].ignored.length && !loginOf(agent)),
    // The shape agent-keys/status used to return, for callers that still ask it (one key per agent: the default one when it is a key).
    legacyStatus() {
      return { ...Object.fromEntries(KEY_AGENTS.map(agent => { const id = agents[agent].defaultId, account = find(agent, id); return [agent, { use: account?.kind === 'key', key: account?.kind === 'key' ? maskAgentKey(secretOf(agent, id) || '') : '' }]; })), cacheTtl };
    },
    get(agent, id) { if (!KEY_AGENTS.includes(agent)) return null; return id === undefined || id === null ? null : find(agent, id); },
    defaultId(agent) { return agents[agent]?.defaultId ?? CLI; },
    // The account a caller that only says 'login' (not a key) means: the one new chats start on when it is one, else the first there is.
    loginId: agent => loginOf(agent)?.id ?? CLI,
    // The id a chat made before accounts existed is pinned to: what it ran on then. Only one key per agent could exist, so 'key' is that key (now k_legacy).
    legacyId(agent, auth) { return auth === 'key' && find(agent, LEGACY_KEY) ? LEGACY_KEY : agents[agent]?.moved?.id ?? CLI; },
    // 'key' when the account bills an API key, 'login' for a plan (a subscription login or token, a ChatGPT login).
    authOf(agent, id) { return find(agent, id)?.kind === 'key' ? 'key' : 'login'; },
    // The key a chat asking for the older 'key' choice gets: the one new chats start on, else the first one.
    keyId(agent) { const preferred = find(agent, agents[agent]?.defaultId); return preferred?.kind === 'key' ? preferred.id : list(agent).find(account => account.kind === 'key')?.id ?? null; },
    unusable(agent, id) { const account = find(agent, id); return account ? unusableReason(account) ?? null : null; },
    // The stable login a token or a ChatGPT account is (for the usage ledger), when it is known; null for keys and the environment's login (the ledger works those out).
    identity(agent, id) { const account = find(agent, id); return account && account.kind !== 'key' && account.identity?.accountKey ? { accountKey: account.identity.accountKey, ...(personKeyOf(account.identity.accountKey) && { legacyKey: personKeyOf(account.identity.accountKey) }), label: account.label, plan: account.identity.plan || '', ...(account.identity.org && { org: account.identity.org }), stable: true, provider: agent, auth: 'login' } : null; },
    // The secret of a token account, for reading its plan usage (usage.js); never sent to the page.
    tokenOf(agent, id) { const account = find(agent, id); return account?.kind === 'token' ? secretOf(agent, account.id) ?? null : null; },
    secretHash(agent, id) { const secret = secretOf(agent, id); return secret ? keyHash(secret) : ''; },
    async addKey(agent, { key, label } = {}) {
      requireAgent(agent); await ensureUnlocked();
      const trimmed = typeof key === 'string' ? key.trim() : '';
      if (!validKey(trimmed)) throw fault('INVALID_INPUT', 'API 키 형식이 올바르지 않습니다. 공백 없이 8자 이상이어야 합니다.');
      const existing = sameSecret(agent, trimmed);
      if (existing) throw fault('ACCOUNT_EXISTS', `이미 등록된 키입니다 (${existing.label}).`, 409);
      const account = { id: newId('k'), kind: 'key', label: text(label, 60) || `API 키 ${trimmed.slice(-4)}`, hint: trimmed.slice(-4), addedAt: now() };
      register(agent, account); setSecret(agent, account.id, trimmed);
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
      const same = identity?.accountKey && list(agent).find(account => keyOf(account) === identity.accountKey && !account.signedOut);
      if (same) throw fault('ACCOUNT_EXISTS', `이미 등록된 계정입니다 (${same.label}).`, 409);
      const clean = cleanAccount(agent, { id: newId('t'), kind: 'token', label: text(label, 60) || autoLabel(agent, 'token', identity, '구독 계정'), hint: text(identity?.email, 80), addedAt: now(), identity });
      register(agent, clean); setSecret(agent, clean.id, trimmed);
      await save();
      return publicAccount(agent, clean);
    },
    // A Codex ChatGPT login in its own CODEX_HOME (`home`, made by codex-home.js). `link`: the auth.json of another CODEX_HOME it uses in place, never a copy.
    async addCodexLogin({ id, home, link, label, identity } = {}) {
      await ensureUnlocked();
      if (!validId(id) || typeof home !== 'string' || !home) throw fault('INVALID_INPUT', '잘못된 Codex 계정입니다.');
      const back = returning('codex', identity);
      if (back) { await comeBack('codex', back, { home, identity }); if (link) back.link = link; await save(); return { ...publicAccount('codex', back), renewed: true }; }
      if (identity?.accountKey && list('codex').some(account => account.identity?.accountKey === identity.accountKey)) throw fault('ACCOUNT_EXISTS', '이미 등록된 ChatGPT 계정입니다.', 409);
      const clean = cleanAccount('codex', { id, kind: 'codex-login', label: text(label, 60) || autoLabel('codex', 'codex-login', identity, 'ChatGPT 계정'), hint: text(identity?.email || identity?.plan, 80), addedAt: now(), identity, home, link });
      register('codex', clean);
      await save();
      return publicAccount('codex', clean);
    },
    // A Claude subscription signed in to its own CLAUDE_CONFIG_DIR (`home`, made by account-login.js). The tokens stay in that folder (macOS: its keychain entry).
    async addClaudeLogin({ id, home, label, identity } = {}) {
      await ensureUnlocked();
      if (!validId(id) || typeof home !== 'string' || !home) throw fault('INVALID_INPUT', '잘못된 Claude 계정입니다.');
      const back = returning('claude', identity);
      if (back) { await comeBack('claude', back, { home, identity }); await save(); return { ...publicAccount('claude', back), renewed: true }; }
      if (identity?.accountKey && list('claude').some(account => account.identity?.accountKey === identity.accountKey)) throw fault('ACCOUNT_EXISTS', `이미 등록된 구독 계정입니다${identity.org ? ` (${identity.org})` : ''}. 같은 이메일이어도 조직이 다르면 따로 추가할 수 있습니다.`, 409);
      const clean = cleanAccount('claude', { id, kind: 'claude-login', label: text(label, 60) || autoLabel('claude', 'claude-login', identity, '구독 계정'), hint: text(identity?.email || identity?.plan, 80), addedAt: now(), identity, home });
      register('claude', clean);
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
      const account = list(agent).find(item => item.id === id);
      if (!account) throw fault('NOT_FOUND', '계정을 찾지 못했습니다.', 404);
      agents[agent].accounts = list(agent).filter(item => item.id !== id); setSecret(agent, id, undefined);
      // Only the list forgets a login kept in the CLI's folder: the CLI stays signed in, and the same login is not added again by itself.
      if (account.inPlace && !account.signedOut) agents[agent].ignored.push({ home: account.home, key: keyOf(account) });
      if (agents[agent].want === id) agents[agent].want = null;
      settleDefault(agent);
      await save();
      return account;
    },
    async setDefault(agent, id) {
      await ensureUnlocked();
      requireAgent(agent);
      const account = find(agent, id);
      if (!account && !api.unnamed(agent, id)) throw fault('NOT_FOUND', '계정을 찾지 못했습니다.', 404);
      agents[agent].defaultId = account?.id ?? null;
      agents[agent].want = account?.id ?? null;
      await save();
    },
    // The cache lifetime this app kept itself before it became the CLI's own setting (agent-settings.js adopt).
    oldCacheTtl: () => cacheTtl,
    // What a chat of `agent` on account `id` adds to its launch: { env, args }. An env value of `undefined` means "remove it" (another source's login).
    // `missing`: the account is gone (removed) or its secret cannot be read (keychain locked); the chat must not start on something else.
    launch(agent, id) {
      const account = find(agent, id);
      if (!account && api.unnamed(agent, id)) return { env: {}, args: [] };
      if (!account) return { env: {}, args: [], missing: 'removed' };
      if (account.signedOut) return { env: {}, args: [], missing: 'signed-out' };
      const unset = Object.fromEntries(AUTH_VARIABLES[agent].map(name => [name, undefined]));
      // Stored in the folder the CLI uses: the chat runs in that folder as it is. A default folder is not named (Claude would look for its login elsewhere then).
      if (account.inPlace) return { env: { ...(account.kind !== 'env' && unset), [FOLDER_VARIABLE[agent]]: account.viaVariable || agent === 'codex' ? account.home : undefined }, args: [], folder: account.home, viaVariable: account.viaVariable === true };
      // CODEX_HOME itself is set by the chat (it also decides the folder the history lives in), from `codexHome`.
      if (account.kind === 'codex-login') return { env: unset, args: [], codexHome: account.home, link: account.link ?? null };
      // CLAUDE_CONFIG_DIR itself is set by the chat (it also decides the folder the history is read from), from `claudeHome`.
      if (account.kind === 'claude-login') return { env: unset, args: [], claudeHome: account.home };
      const secret = secretOf(agent, account.id);
      if (!secret) return { env: {}, args: [], missing: locked ? 'locked' : 'removed' };
      if (agent === 'claude') return { env: { ...unset, ...(account.kind === 'token' ? { CLAUDE_CODE_OAUTH_TOKEN: secret } : { ANTHROPIC_API_KEY: secret }) }, args: [] };
      if (agent === 'codex') return { env: { ...unset, [CODEX_KEY_ENV]: secret }, args: codexArgs };
      return { env: { ...unset, XAI_API_KEY: secret }, args: [] };
    },
    // Changes whenever what `launch(agent, id)` returns would change, without carrying the secret (for cache keys).
    signature(agent, id = agents[agent]?.defaultId) {
      const account = find(agent, id);
      const base = !account ? 'login' : HOME_KINDS.includes(account.kind) ? `home:${keyHash(account.home)}` : `${account.kind}:${keyHash(secretOf(agent, account.id) || account.id)}`;
      return base;
    },
    flush: () => writing
  };
  return api;
}
