import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readClaudeStateIdentity } from './claude-home.js';
import { readCodexIdentity } from './codex-home.js';
import { replaceFile } from './settings-file.js';
import { readClaudeLogin } from './usage.js';

// A sign-in made with the CLI itself (`claude`, `codex login`, `grok`) is an account like one added in Settings. Nothing is copied to make it one: a login
// renews its tokens, and two folders holding the same refresh token would sign each other out. The folder the CLI keeps the login in simply IS the place that
// account is stored (`inPlace` in agent-accounts.js). This module reads who is signed in in such a folder, and createLoginSync keeps the accounts in step:
//   - a login appears in the folder: it becomes an account (or is recognised as the one already there);
//   - the CLI signs in as somebody else: the new login becomes an account, and the one before moves to a folder of its own with the login it had. The CLI
//     overwrote that login, so only one folder holds it again (macOS keeps Claude's login in the keychain, which ADE does not write: signed out there);
//   - the CLI signs out: the account stays in the list and asks for a sign-in.
// It goes the other way too: the account chosen for new chats is who the CLI in a terminal is signed in as (`follow`). The two logins change places: the chosen
// one moves into the CLI's folder, the one that was there into a folder of its own. A refresh token is never in two folders; what stays behind in the folder a
// login left is its access token alone (`mirror`), so a chat still answering there goes on, and cannot renew it.
// A sign-in made in Settings to an account that has a login already is a new login for that account (`renew`). A login its provider has ended looks like any other in
// its files, so which of two logins of one account counts is never read from whether there is one, only from which is the later (`later`).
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
    return { state: 'in', key: who.accountKey, identity: who, keep: credentials && account ? { credentials, oauthAccount: account } : null, token: credentials ? hash(credentials.refreshToken || credentials.accessToken) : null };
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

const pretty = data => JSON.stringify(data, null, 2);
// Writes a login into a folder and leaves everything else in its files as it is: the CLI's own state, and the MCP servers' sign-ins, which share a file with it.
async function writeLogin(agent, { folder, stateFile }, keep) {
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  if (agent === 'codex') return replaceFile(path.join(folder, 'auth.json'), pretty(keep.auth));
  const file = path.join(folder, '.credentials.json'), [state, stored] = [await readJson(stateFile), await readJson(file)];
  if (state.bad || stored.bad) throw new Error('CLI의 로그인 파일을 읽지 못했습니다.');
  await replaceFile(stateFile, pretty({ ...state.data, hasCompletedOnboarding: true, oauthAccount: keep.oauthAccount }));
  await replaceFile(file, pretty({ ...stored.data, claudeAiOauth: keep.credentials }));
}
// Puts a kept login into an account's own folder. The folder the CLI uses holds another login by now, so nothing else renews this one.
export async function plantLogin(agent, home, keep, { platform = process.platform } = {}) {
  if (!keep || !(agent === 'codex' ? keep.auth : agent === 'claude' && keep.credentials && keep.oauthAccount && platform !== 'darwin')) return false;
  await writeLogin(agent, { folder: home, stateFile: path.join(home, '.claude.json') }, keep);
  return true;
}
const canRenew = (agent, keep) => Boolean(agent === 'codex' ? keep?.auth?.tokens?.refresh_token : keep?.credentials?.refreshToken);
// When a login was made or last renewed, as its own file says it (Claude: when its access token ends, always the same time after that).
const madeAt = (agent, keep) => agent === 'codex' ? Date.parse(keep?.auth?.last_refresh) : Number(keep?.credentials?.expiresAt);
// Whether login `a` counts over `b`, another one of the same account: it can be renewed, and `b` cannot or is older. Not told: `b` stays.
const later = (agent, a, b) => canRenew(agent, a) && (!canRenew(agent, b) || madeAt(agent, a) > madeAt(agent, b));
const accessOnly = (agent, keep) => agent === 'codex' ? { auth: { ...keep.auth, tokens: { ...keep.auth.tokens, refresh_token: '' } } } : { ...keep, credentials: { ...keep.credentials, refreshToken: '' } };

// What Claude Code takes while it renews a login, saves one, or writes its state (all are folders): ADE takes them too while it moves a login, so a token
// renewed at that very moment is the one that moves. One older than STALE was left by a program that died.
const LOCK_STALE = 60_000, LOCK_WAIT = 8000;
async function locked(paths, work) {
  const held = [], until = Date.now() + LOCK_WAIT;
  try {
    for (const lock of paths) for (;;) {
      try { await fs.mkdir(lock); held.push(lock); break; }
      catch (error) {
        if (error.code === 'ENOENT') break; // no such folder: nobody uses it
        if (!['EEXIST', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
        const stat = await fs.stat(lock).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > LOCK_STALE) { await fs.rmdir(lock).catch(() => {}); continue; }
        if (Date.now() > until) throw Object.assign(new Error('CLI가 로그인을 쓰는 중입니다.'), { code: 'LOGIN_BUSY' });
        await new Promise(resolve => setTimeout(resolve, 60));
      }
    }
    return await work();
  } finally { for (const lock of held.reverse()) await fs.rmdir(lock).catch(() => {}); }
}
const locksOf = (agent, { folder, stateFile }) => agent === 'claude' ? [path.join(folder, '.oauth_refresh.lock'), `${folder}.lock`, `${stateFile}.lock`, path.join(folder, '.storage-write.lock')] : [];
// What the server handed out to one organization (its managed settings): it goes with the login (claude-home.js never shares it either).
async function moveOrganizationFiles(from, to) {
  for (const name of (await fs.readdir(from).catch(() => [])).filter(item => item.startsWith('policy-limits.json') || item.startsWith('remote-settings'))) {
    await fs.rm(path.join(to, name), { recursive: true, force: true });
    await fs.rename(path.join(from, name), path.join(to, name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
// The MCP servers' sign-ins made in the folder a login leaves come along where the CLI's folder has none for that server: moved, as they renew themselves too.
async function moveServerLogins(from, to) {
  const [source, target] = [(await readJson(path.join(from, '.credentials.json'))).data, (await readJson(path.join(to, '.credentials.json'))).data], moved = Object.entries(source?.mcpOAuth ?? {}).filter(([name]) => !target?.mcpOAuth?.[name]);
  if (!moved.length || !target) return;
  await replaceFile(path.join(to, '.credentials.json'), pretty({ ...target, mcpOAuth: { ...target.mcpOAuth, ...Object.fromEntries(moved) } }));
  await replaceFile(path.join(from, '.credentials.json'), pretty({ ...source, mcpOAuth: Object.fromEntries(Object.entries(source.mcpOAuth).filter(([name]) => !moved.some(([other]) => other === name))) }));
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
    if (env.CODEX_ACCESS_TOKEN) return { key: 'env:CODEX_ACCESS_TOKEN', label: `환경 변수 액세스 토큰 ${tail(env.CODEX_ACCESS_TOKEN)}`, first: true };
    const auth = (await readJson(path.join(folder, 'auth.json'))).data;
    if (typeof auth?.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY && !auth.tokens?.access_token) return { key: 'env:auth.json', label: `API 키 ${tail(auth.OPENAI_API_KEY)}`, first: false };
  }
  return null;
}

// `accounts`: agent-accounts.js. `env()`: the server's environment with the plugins'. `onChange()`: the list changed.
// `confirmMs`: a login that seems to have changed is read again after this long, so a sign-in half written (tokens of one, name of the other) is never acted on.
// `busy(agent, id)`: how many chats are answering on that account right now; the idle ones have stopped their CLI by the time it says none.
// `ready()`: no login moves before the server knows which chats run. `mayWrite(at)`: whether a login may be moved into that CLI folder (not by a test server that would reach the user's own).
export function createLoginSync({ accounts, busy = async () => 0, ready = () => true, mayWrite = () => true, env = () => process.env, home = os.homedir(), onChange = () => {}, confirmMs = 1200, platform = process.platform, readClaude = readClaudeLogin, agents = ['claude', 'codex', 'grok'] }) {
  const stamps = new Map(), queues = new Map(), notes = new Map(), last = new Map();
  const filesOf = (agent, { folder, viaVariable }) => agent === 'claude' ? [stateFileOf(folder, viaVariable, home), path.join(folder, '.credentials.json'), path.join(folder, 'settings.json')]
    : agent === 'codex' ? [path.join(folder, 'auth.json'), path.join(folder, 'config.toml')] : [];
  const stampOf = async (agent, at) => hash(JSON.stringify([await Promise.all(filesOf(agent, at).map(file => fs.stat(file).then(stat => `${stat.mtimeMs}:${stat.size}`, () => '-'))), Object.entries(env()).filter(([name]) => /^(ANTHROPIC|CLAUDE_CODE_(USE|OAUTH)|CLAUDE_CONFIG|CODEX_HOME|CODEX_ACCESS|GROK_HOME)/.test(name))]));
  const read = (agent, at) => readFolderLogin(agent, { ...at, home, platform, readClaude });

  async function look(agent, at, { main = false, force = false } = {}) {
    const id = `${agent}\0${at.folder}`, stamp = await stampOf(agent, at);
    if (!force && stamps.get(id) === stamp) return false;
    let login = await read(agent, at);
    const here = accounts.inFolder(agent, at.folder), before = last.get(id);
    // The same login under another name: a CLI that was running while the login changed saved its state with the name it knew. Put right, not believed.
    if (login.state === 'in' && before?.token && before.token === login.token && before.key !== login.key && here?.key === before.key) {
      const stateFile = stateFileOf(at.folder, at.viaVariable, home);
      await locked([`${stateFile}.lock`], async () => { const state = await readJson(stateFile); if (state.data) await replaceFile(stateFile, pretty({ ...state.data, oauthAccount: before.oauthAccount })); });
      login = await read(agent, at);
      if (login.key !== before.key) return false;
    }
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
    if (login.state === 'in') last.set(id, { key: login.key, token: login.token, oauthAccount: login.keep?.oauthAccount }); else last.delete(id);
    if (login.state === 'in' && login.keep) { const holder = accounts.inFolder(agent, at.folder); if (holder?.key === login.key) await mirror(agent, holder.id, login.keep); }
    return changed;
  }
  // The folder an account had before its login moved into the CLI's: a chat that was answering there goes on with the access token, which is kept up to date.
  async function mirror(agent, id, keep) {
    const folder = accounts.homeFor(agent, id), stateFile = path.join(folder, '.claude.json'), now = await read(agent, { folder, viaVariable: true });
    if (now.state !== 'in' || !now.keep) return;
    const wanted = accessOnly(agent, keep);
    if (JSON.stringify(now.keep) !== JSON.stringify(wanted)) await locked(locksOf(agent, { folder, stateFile }), () => writeLogin(agent, { folder, stateFile }, wanted));
  }
  // Signs the CLI in as the account the user chose. Resolves to whether it did; a note says why not (yet), for the settings page. Asked again at every look.
  async function follow(agent, own) {
    const id = accounts.wanted(agent), account = id && accounts.get(agent, id), not = (code, text) => { notes.set(agent, { id, code, text }); return false; };
    if (!account || !ready()) { notes.delete(agent); return false; }
    const done = async () => { notes.delete(agent); await accounts.settled(agent); return true; };
    if (account.inPlace && account.kind !== 'env' && accounts.samePath(account.home, own.folder)) return done();
    if (account.signedOut) return not('signed-out', '이 계정이 로그아웃되어 있어 터미널에는 적용하지 못했습니다. 다시 로그인하면 적용됩니다.');
    const found = await readEnvLogin(agent, { env: env(), ...own, home });
    if (account.kind === 'env') return found?.key === account.ref ? done() : not('env', '터미널은 이 설정으로 실행되지 않습니다.');
    if (account.kind === 'key' || account.kind === 'token') return not('key', `${account.kind === 'key' ? 'API 키는' : '토큰은'} 새 채팅에만 쓰이고 터미널에는 적용되지 않습니다.`);
    if (account.inPlace || account.link) return not('folder', '이 계정의 로그인은 다른 CLI 폴더에 있어 새 채팅에만 쓰입니다. 터미널에도 쓰려면 여기서 이 계정을 추가로 로그인하세요.');
    if (agent === 'claude' && platform === 'darwin') return not('platform', 'macOS에서는 Claude 로그인이 키체인에 있어 터미널에 적용하지 못합니다. 터미널에서 /login으로 바꾸면 기본 계정도 따라 바뀝니다.');
    if (found?.first || (agent === 'codex' && found)) return not('env', `터미널은 ${found.label}(으)로 설정되어 있어 이 계정을 쓰지 않습니다.`);
    if (agent === 'codex' && /^\s*cli_auth_credentials_store\s*=\s*["'](?!file)/m.test((await fs.readFile(path.join(own.folder, 'config.toml'), 'utf8').catch(() => '')).split(/^\s*\[/m)[0])) return not('keyring', 'Codex가 로그인을 키체인에 저장하도록 설정되어 있어 터미널에 적용하지 못합니다.');
    if (!mayWrite(own)) return not('off', '이 서버는 터미널의 로그인을 바꾸지 않습니다.');
    let main = await read(agent, own);
    if (main.state === 'unknown') return false;
    // A login the user had taken off the list would be lost here: it comes back as an account of its own.
    if (main.state === 'in' && main.key !== keyIn(account) && accounts.inFolder(agent, own.folder)?.key !== main.key) { await look(agent, own, { force: true }); main = await read(agent, own); }
    const left = accounts.inFolder(agent, own.folder), from = { folder: account.home, stateFile: path.join(account.home, '.claude.json') }, to = { folder: own.folder, stateFile: stateFileOf(own.folder, own.viaVariable, home) };
    if (main.state === 'in' && main.key !== keyIn(account) && left?.key !== main.key) return not('error', '터미널의 지금 로그인을 읽지 못해 바꾸지 않았습니다.');
    const working = left ? await busy(agent, left.id) : 0;
    if (working) return not('busy', `터미널이 지금 쓰는 계정으로 채팅 ${working}개가 일하고 있습니다. 끝나면 터미널도 이 계정으로 바뀝니다.`);
    await fs.mkdir(own.folder, { recursive: true });
    return locked([...locksOf(agent, to), ...locksOf(agent, from)], async () => {
      // Read again under the locks: a token renewed a moment ago is the one that counts.
      const [there, mine] = [await read(agent, own), await read(agent, { folder: account.home, viaVariable: true })], already = there.state === 'in' && there.key === keyIn(account);
      if (there.state !== main.state || there.key !== main.key) return false;
      if (!already && (mine.state !== 'in' || mine.key !== keyIn(account) || !canRenew(agent, mine.keep))) return not('signed-out', '이 계정의 로그인을 읽지 못해 터미널에는 적용하지 못했습니다. 이 계정을 다시 로그인하세요.');
      if (!already) {
        const away = left && there.state === 'in' ? accounts.homeFor(agent, left.id) : null;
        if (away) {
          if (!canRenew(agent, there.keep)) return not('error', '터미널의 지금 로그인을 옮길 수 없어 바꾸지 않았습니다.');
          await writeLogin(agent, { folder: away, stateFile: path.join(away, '.claude.json') }, there.keep);
          if (agent === 'claude') await moveOrganizationFiles(own.folder, away);
        }
        await writeLogin(agent, to, mine.keep);
        if (agent === 'claude') await moveOrganizationFiles(account.home, own.folder);
      }
      // Signed in as this account there already: with the login made last. One made in Settings after the terminal's (which may have been ended) replaces it.
      const newer = already && mine.state === 'in' && mine.key === there.key && later(agent, mine.keep, there.keep), keep = already && !newer ? there.keep : mine.keep;
      if (newer) await writeLogin(agent, to, keep);
      if (mine.state === 'in' && mine.keep) await writeLogin(agent, from, accessOnly(agent, keep));
      if (agent === 'claude') await moveServerLogins(account.home, own.folder);
      await accounts.tookFolder(agent, id, { ...own, keep, left: already ? null : left?.id });
      const key = `${agent}\0${own.folder}`;
      stamps.delete(key); last.set(key, { key: keyIn(account), token: agent === 'claude' ? hash(keep.credentials.refreshToken || keep.credentials.accessToken) : undefined, oauthAccount: keep.oauthAccount });
      notes.delete(agent);
      return true;
    });
  }
  // What went wrong is told next to the choice: nothing here may leave a choice silently undone.
  const followed = (agent, own) => follow(agent, own).catch(error => {
    if (error.code === 'SECRETS_LOCKED') throw error;
    notes.set(agent, { id: accounts.wanted(agent), code: error.code === 'LOGIN_BUSY' ? 'busy' : 'error', text: `터미널에 적용하지 못했습니다: ${error.message} 잠시 뒤 다시 시도합니다.` });
    return false;
  });
  const keyIn = account => account.identity?.accountKey || account.ref || '';
  // One look at a time per agent. A keychain that is locked changes nothing now; the next look tries again.
  const run = (agent, work) => {
    const next = (queues.get(agent) ?? Promise.resolve()).then(work).then(changed => { if (changed) onChange(agent); return changed; }).catch(error => { if (error.code !== 'SECRETS_LOCKED') console.warn(`${agent} 로그인을 계정에 반영하지 못했습니다: ${error.message}`); return false; });
    queues.set(agent, next);
    return next;
  };
  const api = {
    // A sign-in made in Settings, in the new folder `from` (account-login.js). When it is to an account of the list, it is a new login for that account, however the one
    // it has looks. It goes where the account is stored, in place of the old one, so the account, its chats and the terminal go on with it and `from` goes away.
    // Where ADE cannot write it (macOS keeps Claude's in the keychain; a server that leaves the user's folder alone) the account moves to `from`, and the
    // terminal follows if it can (`follow`). Resolves to the account ({ renewed: true }), or null: not a login of the list, or one that agent-accounts.js brings back.
    renew(agent, from) {
      const next = (queues.get(agent) ?? Promise.resolve()).then(async () => {
        if (!await accounts.unlock()) return null; // adding it says why
        const login = await read(agent, { folder: from, viaVariable: true }), account = login.state === 'in' ? accounts.byKey(agent, login.key) : null;
        if (!account || account.signedOut || account.kind !== `${agent}-login`) return null;
        // Its idle chats let go of the old login: their CLI starts again with the next message. One that is answering is not waited for, it is the same account.
        await busy(agent, account.id).catch(() => 0);
        const at = { folder: account.home, viaVariable: !account.inPlace || account.viaVariable === true }, to = { folder: at.folder, stateFile: stateFileOf(at.folder, at.viaVariable, home) };
        const written = Boolean(login.keep) && !account.link && (!account.inPlace || mayWrite(at)) && await locked(locksOf(agent, to), () => writeLogin(agent, to, login.keep)).then(() => true, error => {
          console.warn(`${agent} 계정의 폴더에 새 로그인을 쓰지 못해 새 폴더를 씁니다: ${error.message}`);
          return false;
        });
        if (!written) return accounts.renewedIn(agent, account.id, { home: from, identity: login.identity });
        await fs.rm(from, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}); // nothing runs in it
        stamps.delete(`${agent}\0${at.folder}`);
        if (account.inPlace) await look(agent, at, { main: accounts.samePath(at.folder, cliFolder(agent, { env: env(), home }).folder) });
        else await accounts.update(agent, account.id, { identity: login.identity });
        return { ...accounts.byKey(agent, login.key), renewed: true };
      });
      queues.set(agent, next.catch(() => false));
      return next;
    },
    // The CLI's own folder and every other folder an account is stored in in place.
    check: agent => run(agent, async () => {
      const own = cliFolder(agent, { env: env(), home });
      let changed = await look(agent, own, { main: true });
      changed = await followed(agent, own) || changed;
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
    // For the settings page: the account a terminal's CLI is signed in as (null: none of the list), and why that is not the chosen one while it is not.
    terminal(agent) {
      const at = accounts.inFolder(agent, cliFolder(agent, { env: env(), home }).folder), note = notes.get(agent);
      return { id: at && !accounts.get(agent, at.id)?.signedOut ? at.id : null, ...(note && note.id === accounts.wanted(agent) && { note: note.text, code: note.code }) };
    },
    checkAll: () => Promise.all(agents.map(api.check)),
    watch(everyMs = 5000) { const timer = setInterval(() => { if (!accounts.locked) void api.checkAll(); }, everyMs); timer.unref?.(); return () => clearInterval(timer); }
  };
  return api;
}
