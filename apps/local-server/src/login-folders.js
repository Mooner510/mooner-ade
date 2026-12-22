import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readClaudeStateIdentity } from './claude-home.js';
import { readCodexIdentity } from './codex-home.js';
import { readClaudeLogin } from './usage.js';

// A sign-in made with the CLI itself (`claude`, `codex login`, `grok`) is an account like one added in Settings. Nothing is copied to make it one: a login
// renews its tokens, and two folders holding the same refresh token would sign each other out. The folder the CLI keeps the login in simply IS the place that
// account is stored (`inPlace` in agent-accounts.js). This module reads who is signed in in such a folder, and createLoginSync keeps the accounts in step:
//   - a login appears in the folder: it becomes an account (or is recognised as the one already there);
//   - the CLI signs in as somebody else: the new login becomes an account, and the one before moves to a folder of its own with the login it had. The CLI
//     overwrote that login, so only one folder holds it again (macOS keeps Claude's login in the keychain, which ADE does not write: signed out there);
//   - the CLI signs out: the account stays in the list and asks for a sign-in.
const VARIABLE = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', grok: 'GROK_HOME' };
const FOLDER = { claude: '.claude', codex: '.codex', grok: '.grok' };
const hash = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 16);

// Where a Claude config folder keeps its state file (.claude.json): inside it, except the default folder, whose file is ~/.claude.json.
export function claudeStateFile(configDir, home = os.homedir()) {
  const inside = path.join(configDir, '.claude.json');
  return configDir === path.join(home, '.claude') && !fsSync.existsSync(inside) ? path.join(home, '.claude.json') : inside;
}

// The folder a plain CLI on this PC uses. `viaVariable`: only because the environment names it (Claude keeps its state and keychain entry elsewhere then).
export function cliFolder(agent, { env = process.env, home = os.homedir() } = {}) {
  const named = env[VARIABLE[agent]];
  return named ? { folder: named, viaVariable: true } : { folder: path.join(home, FOLDER[agent]), viaVariable: false };
}

const readJson = async file => {
  let text;
  try { text = await fs.readFile(file, 'utf8'); } catch (error) { return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? { none: true } : { bad: true }; }
  try { return { data: JSON.parse(text), text }; } catch { return { bad: true }; }
};
const stateFileOf = (folder, viaVariable, home) => viaVariable || folder !== path.join(home, '.claude') ? path.join(folder, '.claude.json') : path.join(home, '.claude.json');

// Who is signed in in a folder: { state: 'in', key, identity, keep } | { state: 'out' } | { state: 'unknown' } (a file being written, or a login that does not say whose it is).
// `keep`: the login itself, so the account can have it back in a folder of its own once the CLI has replaced it; sealed like the API keys, never sent to the page.
export async function readFolderLogin(agent, { folder, viaVariable = false, home = os.homedir(), platform = process.platform, readClaude = readClaudeLogin } = {}) {
  if (agent === 'claude') {
    const stateFile = stateFileOf(folder, viaVariable, home);
    let credentials = null;
    if (platform === 'darwin') { if (!await readClaude({ env: viaVariable ? { CLAUDE_CONFIG_DIR: folder } : {}, home, strict: true }).catch(() => null)) return { state: 'out' }; }
    else {
      const read = await readJson(path.join(folder, '.credentials.json'));
      if (read.bad) return { state: 'unknown' };
      if (read.none || !read.data?.claudeAiOauth?.accessToken) return { state: 'out' };
      credentials = read.data.claudeAiOauth;
    }
    const who = await readClaudeStateIdentity(stateFile);
    if (!who?.accountKey) return { state: 'unknown' };
    const account = (await readJson(stateFile)).data?.oauthAccount;
    return { state: 'in', key: who.accountKey, identity: who, keep: credentials && account ? { credentials, oauthAccount: account } : null };
  }
  if (agent === 'codex') {
    const file = path.join(folder, 'auth.json'), read = await readJson(file);
    if (read.bad) return { state: 'unknown' };
    const who = read.none ? null : await readCodexIdentity(file);
    if (!who || who.apiKey) return { state: 'out' };
    if (!who.accountKey) return { state: 'unknown' };
    return { state: 'in', key: who.accountKey, identity: { accountKey: who.accountKey, email: who.email, plan: who.plan }, keep: { auth: read.data } };
  }
  // Grok Build does not say who is signed in: its folder is one account, whoever it is.
  return await fs.stat(folder).then(stat => stat.isDirectory(), () => false) ? { state: 'in', key: 'grok', identity: null, keep: null } : { state: 'out' };
}

// Puts a kept login into an account's own folder. The folder the CLI uses holds another login by now, so nothing else renews this one.
export async function plantLogin(agent, home, keep) {
  if (!keep) return false;
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const write = (name, data) => fs.writeFile(path.join(home, name), JSON.stringify(data, null, 2), { mode: 0o600 });
  if (agent === 'codex' && keep.auth) { await write('auth.json', keep.auth); return true; }
  if (agent !== 'claude' || !keep.credentials || !keep.oauthAccount || process.platform === 'darwin') return false;
  const state = (await readJson(path.join(home, '.claude.json'))).data ?? {};
  await write('.claude.json', { ...state, hasCompletedOnboarding: true, oauthAccount: keep.oauthAccount });
  await write('.credentials.json', { claudeAiOauth: keep.credentials });
  return true;
}

// What the CLI runs on when it is set up without a sign-in: a cloud provider, a key in the environment or in its own settings. { key, label, first } or null.
// `first`: the CLI prefers it to a sign-in in its folder. A key only ever shows its last four characters.
export async function readEnvLogin(agent, { env = process.env, folder, viaVariable = false, home = os.homedir() } = {}) {
  const tail = value => `••••${String(value).slice(-4)}`;
  if (agent === 'claude') {
    const settings = (await readJson(path.join(folder, 'settings.json'))).data ?? {};
    const all = { ...env, ...(settings.env && typeof settings.env === 'object' ? settings.env : {}) }, on = name => all[name] && !['0', 'false'].includes(String(all[name]).toLowerCase());
    for (const [name, label] of [['CLAUDE_CODE_USE_BEDROCK', 'Amazon Bedrock'], ['CLAUDE_CODE_USE_VERTEX', 'Google Vertex AI'], ['CLAUDE_CODE_USE_FOUNDRY', 'Microsoft Foundry']]) if (on(name)) return { key: `env:${name}`, label, first: true };
    if (all.ANTHROPIC_AUTH_TOKEN) return { key: 'env:ANTHROPIC_AUTH_TOKEN', label: `환경 변수 토큰 ${tail(all.ANTHROPIC_AUTH_TOKEN)}`, first: true };
    if (all.ANTHROPIC_API_KEY) return { key: 'env:ANTHROPIC_API_KEY', label: `환경 변수 API 키 ${tail(all.ANTHROPIC_API_KEY)}`, first: true };
    if (settings.apiKeyHelper) return { key: 'env:apiKeyHelper', label: 'apiKeyHelper', first: true };
    if (all.CLAUDE_CODE_OAUTH_TOKEN) return { key: 'env:CLAUDE_CODE_OAUTH_TOKEN', label: `환경 변수 구독 토큰 ${tail(all.CLAUDE_CODE_OAUTH_TOKEN)}`, first: true };
    const key = (await readJson(stateFileOf(folder, viaVariable, home))).data?.primaryApiKey;
    return typeof key === 'string' && key ? { key: 'env:primaryApiKey', label: `Console API 키 ${tail(key)}`, first: false } : null;
  }
  if (agent === 'codex') {
    const provider = /^\s*model_provider\s*=\s*["']([\w.-]{1,40})["']/m.exec((await fs.readFile(path.join(folder, 'config.toml'), 'utf8').catch(() => '')).split(/^\s*\[/m)[0])?.[1];
    if (provider && provider !== 'openai') return { key: 'env:model_provider', label: `Codex ${provider}`, first: true };
    const auth = (await readJson(path.join(folder, 'auth.json'))).data;
    if (typeof auth?.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY && !auth.tokens?.access_token) return { key: 'env:auth.json', label: `API 키 ${tail(auth.OPENAI_API_KEY)}`, first: false };
  }
  return null;
}

// `accounts`: agent-accounts.js. `env()`: the server's environment with the plugins'. `onChange()`: the list changed.
// `confirmMs`: a login that seems to have changed is read again after this long, so a sign-in half written (tokens of one, name of the other) is never acted on.
export function createLoginSync({ accounts, env = () => process.env, home = os.homedir(), onChange = () => {}, confirmMs = 1200, platform = process.platform, readClaude = readClaudeLogin, agents = ['claude', 'codex', 'grok'] }) {
  const stamps = new Map(), queues = new Map();
  const filesOf = (agent, { folder, viaVariable }) => agent === 'claude' ? [stateFileOf(folder, viaVariable, home), path.join(folder, '.credentials.json'), path.join(folder, 'settings.json')]
    : agent === 'codex' ? [path.join(folder, 'auth.json'), path.join(folder, 'config.toml')] : [];
  const stampOf = async (agent, at) => hash(JSON.stringify([await Promise.all(filesOf(agent, at).map(file => fs.stat(file).then(stat => `${stat.mtimeMs}:${stat.size}`, () => '-'))), Object.entries(env()).filter(([name]) => /^(ANTHROPIC|CLAUDE_CODE_(USE|OAUTH)|CLAUDE_CONFIG|CODEX_HOME|GROK_HOME)/.test(name))]));
  const read = (agent, at) => readFolderLogin(agent, { ...at, home, platform, readClaude });

  async function look(agent, at, { main = false, force = false } = {}) {
    const id = `${agent}\0${at.folder}`, stamp = await stampOf(agent, at);
    if (!force && stamps.get(id) === stamp) return false;
    let login = await read(agent, at);
    const here = accounts.inFolder(agent, at.folder);
    if (login.state !== 'unknown' && here && here.key !== (login.key ?? '')) {
      await new Promise(resolve => setTimeout(resolve, confirmMs));
      const again = await read(agent, at);
      if (again.state !== login.state || again.key !== login.key) return false; // still changing: looked at again next time
      login = again;
    }
    if (login.state === 'unknown') return false;
    const found = main ? await readEnvLogin(agent, { env: env(), ...at, home }) : null;
    const changed = await accounts.sync(agent, { ...at, main, login: login.state === 'in' ? login : null, environment: found, force });
    stamps.set(id, stamp);
    return changed;
  }
  // One look at a time per agent. A keychain that is locked changes nothing now; the next look tries again.
  const run = (agent, work) => {
    const next = (queues.get(agent) ?? Promise.resolve()).then(work).then(changed => { if (changed) onChange(agent); return changed; }).catch(error => { if (error.code !== 'SECRETS_LOCKED') console.warn(`${agent} 로그인을 계정에 반영하지 못했습니다: ${error.message}`); return false; });
    queues.set(agent, next);
    return next;
  };
  const api = {
    // The CLI's own folder and every other folder an account is stored in in place.
    check: agent => run(agent, async () => {
      const own = cliFolder(agent, { env: env(), home });
      let changed = await look(agent, own, { main: true });
      for (const at of accounts.folders(agent)) if (!accounts.samePath(at.folder, own.folder)) changed = await look(agent, at) || changed;
      return changed;
    }),
    // Another folder (a project's .envrc names it, or the user picked it in Settings: `force`). Resolves to the account its login is, or null.
    async folder(agent, folder, { force = false } = {}) {
      const own = cliFolder(agent, { env: env(), home }), main = accounts.samePath(folder, own.folder);
      const at = main ? own : { folder, viaVariable: agent !== 'claude' || !accounts.samePath(folder, path.join(home, FOLDER.claude)) };
      await run(agent, () => look(agent, at, { main, force }));
      const login = await read(agent, at);
      return login.state === 'in' ? accounts.byKey(agent, login.key) : null;
    },
    checkAll: () => Promise.all(agents.map(api.check)),
    watch(everyMs = 5000) { const timer = setInterval(() => { if (!accounts.locked) void api.checkAll(); }, everyMs); timer.unref?.(); return () => clearInterval(timer); }
  };
  return api;
}
