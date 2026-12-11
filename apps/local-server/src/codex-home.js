import fs from 'node:fs/promises';
import path from 'node:path';

// A Codex ChatGPT account other than the CLI's own login runs with CODEX_HOME set to its own folder, because Codex keeps exactly one login
// (auth.json) per CODEX_HOME. Everything else in that folder is a link to the chat's real CODEX_HOME (~/.codex unless direnv or a plugin says
// otherwise): sessions, config.toml, AGENTS.md, skills, prompts, logs and state, so a chat that changes account keeps its threads and settings.
// auth.json is the account's own file, or (`link`) a link to the auth.json of another CODEX_HOME the user already signed in to (never a copy:
// ChatGPT refresh tokens rotate, so a copy would sign the original out).
export const AUTH_FILE = 'auth.json';
// Entries that belong to one login and are never shared between accounts.
const OWN = new Set([AUTH_FILE, `${AUTH_FILE}.lock`, 'auth.lock', '.ade-account']);

async function linkTarget(file) { try { return await fs.readlink(file); } catch { return null; } }

// Windows (no privilege for file links, as in claude-home.js): folders are junctions; a plain file is a copy brought in line at every start (the newer
// wins, in both directions); the SQLite databases (`*.sqlite`, `-wal`, `-shm`) are never shared, as two homes writing one database through copies would
// corrupt it: each account keeps its own thread index (the rollout files in `sessions` are shared). An imported login's auth.json cannot be a link
// there, and is never a copy, so such an account cannot run on Windows (`codexHomeUsable`).
const isDatabase = name => /\.(sqlite(-wal|-shm|-journal)?|lock)$/i.test(name);
const lstat = file => fs.lstat(file).catch(() => null);
const clean = value => String(value).replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '').toLowerCase();
const sameTarget = (a, b) => a === b || clean(a) === clean(b);
async function dropLink(file) { try { await fs.unlink(file); } catch (error) { if (error.code === 'ENOENT') return; await fs.rmdir(file); } }
async function copyKeepingTime(from, to) { const stat = await fs.stat(from); await fs.copyFile(from, to); await fs.utimes(to, stat.atime, stat.mtime).catch(() => {}); }

export const WINDOWS_LINK_UNSUPPORTED = 'Windows에서는 다른 폴더의 로그인을 가져온 Codex 계정을 러너·채팅에 쓸 수 없습니다. 이 계정을 지우고 설정에서 Codex 계정을 직접 로그인해 추가하세요.';
// Whether an account of this kind can start a chat on this platform: false for an imported Codex login on Windows.
export const codexHomeUsable = ({ link = null, platform = process.platform } = {}) => !(platform === 'win32' && link);

// Makes `home` mirror `source` (except auth.json). Idempotent; run before every start, as `source` may have gained entries since.
export async function ensureCodexHome({ home, source, link = null, platform = process.platform, symlink = fs.symlink }) {
  const win = platform === 'win32';
  if (!codexHomeUsable({ link, platform })) throw Object.assign(new Error(WINDOWS_LINK_UNSUPPORTED), { code: 'UNSUPPORTED' });
  if (path.resolve(home) === path.resolve(source)) throw new Error('계정 폴더와 기록 폴더가 같습니다.');
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.mkdir(source, { recursive: true });
  // Codex writes sessions/ and log/ on first use; made in the source first so the account's writes land there, not in a folder of its own.
  for (const dir of ['sessions', 'archived_sessions', 'log']) await fs.mkdir(path.join(source, dir), { recursive: true }).catch(() => {});
  const wanted = new Map();
  for (const name of await fs.readdir(source)) if (!OWN.has(name) && !(win && isDatabase(name))) wanted.set(name, path.join(source, name));
  for (const name of await fs.readdir(home)) {
    if (OWN.has(name) || (win && isDatabase(name))) continue;
    const file = path.join(home, name), target = await linkTarget(file);
    if (target !== null) { if (!wanted.has(name) || !sameTarget(wanted.get(name), target)) await dropLink(file); continue; }
    // A real file or folder Codex made in the account's home (it replaced a link while saving): move it back to the shared folder when that has none.
    // A newer file wins over the shared one (Codex saved a setting through this account); a folder is never removed: it stays as it is and unlinked.
    const shared = path.join(source, name), mine = await lstat(file), theirs = await lstat(shared);
    if (mine?.isFile() && (!theirs || (theirs.isFile() && mine.mtimeMs > theirs.mtimeMs))) {
      if (win) await copyKeepingTime(file, shared); else await fs.rename(file, shared);
      wanted.set(name, shared);
    } else if (mine?.isFile()) { if (win) { await copyKeepingTime(shared, file); wanted.delete(name); } else await fs.rm(file, { force: true }); }
    else if (mine?.isDirectory() && !theirs) { await fs.rename(file, shared); wanted.set(name, shared); }
    else wanted.delete(name);
  }
  for (const [name, target] of wanted) {
    const file = path.join(home, name), current = await linkTarget(file);
    if (current !== null && sameTarget(current, target)) continue;
    if (current === null && await lstat(file)) continue; // a real file (Windows copy) or folder both have: left alone
    const info = await fs.stat(target).catch(() => null);
    if (!info) continue;
    if (current !== null) await dropLink(file);
    if (!win) { await symlink(target, file); continue; }
    if (info.isDirectory()) await symlink(target, file, 'junction');
    else await copyKeepingTime(target, file);
  }
  const auth = path.join(home, AUTH_FILE);
  if (link) { if (await linkTarget(auth) !== link) { await fs.rm(auth, { force: true }); await fs.symlink(link, auth); } }
  return home;
}

// What auth.json says about the login without its tokens: the ChatGPT account id, the plan and the e-mail (from the id token's claims).
export async function readCodexIdentity(file) {
  let data;
  try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
  const tokens = data?.tokens;
  if (!tokens?.access_token && !data?.OPENAI_API_KEY) return null;
  let claims = {};
  try { claims = JSON.parse(Buffer.from(String(tokens?.id_token ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) ?? {}; } catch { /* no id token */ }
  const auth = claims['https://api.openai.com/auth'] ?? {};
  const accountId = typeof tokens?.account_id === 'string' ? tokens.account_id : typeof auth.chatgpt_account_id === 'string' ? auth.chatgpt_account_id : '';
  return { accountKey: accountId ? `codex:${accountId}` : '', email: typeof claims.email === 'string' ? claims.email : '', plan: typeof auth.chatgpt_plan_type === 'string' ? auth.chatgpt_plan_type : '', apiKey: Boolean(data?.OPENAI_API_KEY) && !tokens?.access_token };
}
