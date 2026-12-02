import fs from 'node:fs/promises';
import path from 'node:path';

// A Codex ChatGPT account other than the CLI's own login runs with CODEX_HOME set to its own folder, because Codex keeps exactly one login
// (auth.json) per CODEX_HOME. Everything else in that folder is a link to the chat's real CODEX_HOME (~/.codex unless direnv or a plugin says
// otherwise): sessions, config.toml, AGENTS.md, skills, prompts, logs and state, so a chat that changes account keeps its threads and settings.
// auth.json is the account's own file, or (`link`) a link to the auth.json of another CODEX_HOME the user already signed in to (never a copy:
// ChatGPT refresh tokens rotate, so a copy would sign the original out).
export const AUTH_FILE = 'auth.json';
// Entries that belong to one login and are never shared between accounts.
const OWN = new Set([AUTH_FILE, '.ade-account']);

async function linkTarget(file) { try { return await fs.readlink(file); } catch { return null; } }

// Makes `home` mirror `source` (except auth.json). Idempotent; run before every start, as `source` may have gained entries since.
export async function ensureCodexHome({ home, source, link = null, platform = process.platform }) {
  if (platform === 'win32') throw Object.assign(new Error('Windows에서는 Codex 계정을 여러 개 쓸 수 없습니다. API 키를 등록하세요.'), { code: 'UNSUPPORTED' });
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.mkdir(source, { recursive: true });
  // Codex writes sessions/ and log/ on first use; made in the source first so the account's writes land there, not in a folder of its own.
  for (const dir of ['sessions', 'archived_sessions', 'log']) await fs.mkdir(path.join(source, dir), { recursive: true }).catch(() => {});
  const wanted = new Map();
  for (const name of await fs.readdir(source)) if (!OWN.has(name)) wanted.set(name, path.join(source, name));
  for (const name of await fs.readdir(home)) {
    if (OWN.has(name)) continue;
    const file = path.join(home, name), target = await linkTarget(file);
    // A real file or folder Codex made in the account's home (it replaced a link while saving): move it back to the shared folder when that has none.
    // A newer file wins over the shared one (Codex saved a setting through this account); a folder is never removed: it stays as it is and unlinked.
    if (target === null) {
      const shared = path.join(source, name), mine = await fs.lstat(file).catch(() => null), theirs = await fs.lstat(shared).catch(() => null);
      if (mine?.isFile() && (!theirs || (theirs.isFile() && mine.mtimeMs > theirs.mtimeMs))) { await fs.rename(file, shared); wanted.set(name, shared); }
      else if (mine?.isFile()) await fs.rm(file, { force: true });
      else if (!theirs) { await fs.rename(file, shared); wanted.set(name, shared); }
      else wanted.delete(name);
      continue;
    }
    if (wanted.get(name) !== target) await fs.rm(file, { force: true });
  }
  for (const [name, target] of wanted) {
    const file = path.join(home, name);
    if (await linkTarget(file) === target) continue;
    await fs.rm(file, { recursive: true, force: true });
    await fs.symlink(target, file);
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
