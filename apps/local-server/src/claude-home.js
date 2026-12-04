import fs from 'node:fs/promises';
import path from 'node:path';
import { claudeAccountKey } from './usage-accounts.js';

// A Claude subscription account added by signing in (`claude auth login`) runs with CLAUDE_CONFIG_DIR set to its own folder (its "home"), because
// Claude Code keeps exactly one login per config folder: the keychain entry on macOS is named after the folder, `.credentials.json` elsewhere.
// Everything else in the home is a link to the chat's real config folder (~/.claude unless direnv or a plugin says otherwise): history (projects),
// settings, CLAUDE.md, skills, commands, plugins, sessions, so a chat that changes account keeps its conversations and settings.
// Never shared, because each belongs to one login: `.claude.json*` (who is signed in, caches), `.credentials.json`, `backups`, and what the server hands
// out per organization (`policy-limits.json*`, `remote-settings*`: one account's managed settings must never apply to another).
//   macOS and Linux: every entry is a symbolic link.
//   Windows: folders are junctions (no privilege needed). A file link needs a privilege (Developer Mode), so without it the file is a copy that is
//   brought in line at every start: the newer of the two wins, in both directions.
const ownName = name => name === '.credentials.json' || name.startsWith('.claude.json') || name === 'backups' || name === '.ade-account' || name.startsWith('policy-limits.json') || name.startsWith('remote-settings');
export const isOwnEntry = ownName;
// Made in the shared folder first, so what Claude Code writes on its first run lands there and not in a folder of the account's own.
const SHARED_FOLDERS = ['projects', 'sessions', 'session-env', 'shell-snapshots', 'plugins', 'todos', 'file-history'];

async function linkTarget(file) { try { return await fs.readlink(file); } catch { return null; } }
const lstat = file => fs.lstat(file).catch(() => null);
// A Windows junction reads back with a `\\?\` prefix and a trailing slash.
const sameTarget = (a, b) => a === b || String(a).replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '').toLowerCase();

// Removes the link itself, never what it points to.
async function dropLink(file) {
  try { await fs.unlink(file); } catch (error) { if (error.code === 'ENOENT') return; await fs.rmdir(file); }
}
async function moveInto(from, to) {
  try { await fs.rename(from, to); }
  catch (error) { if (error.code !== 'EXDEV') throw error; await fs.cp(from, to, { recursive: true }); await fs.rm(from, { recursive: true, force: true }); }
}
async function copyKeepingTime(from, to) {
  const stat = await fs.stat(from);
  await fs.copyFile(from, to);
  await fs.utimes(to, stat.atime, stat.mtime).catch(() => {});
}

// Makes `home` mirror `source` (except the login). Idempotent; run before every start, as `source` may have gained entries since.
// `stateFile`: the source's `.claude.json` (for the default folder that is ~/.claude.json, outside it); its user-scope MCP servers go to the account too.
export async function ensureClaudeHome({ home, source, stateFile = null, platform = process.platform, symlink = fs.symlink }) {
  if (path.resolve(home) === path.resolve(source)) throw new Error('계정 폴더와 기록 폴더가 같습니다.');
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.mkdir(source, { recursive: true });
  for (const dir of SHARED_FOLDERS) await fs.mkdir(path.join(source, dir), { recursive: true }).catch(() => {});
  const wanted = new Map();
  for (const name of await fs.readdir(source)) if (!ownName(name)) wanted.set(name, path.join(source, name));
  for (const name of await fs.readdir(home)) {
    if (ownName(name)) { if (await linkTarget(path.join(home, name)) !== null) await dropLink(path.join(home, name)); continue; } // never a link into the shared folder
    const file = path.join(home, name), target = await linkTarget(file);
    if (target !== null) { if (!wanted.has(name) || !sameTarget(wanted.get(name), target)) await dropLink(file); continue; }
    // A real entry Claude Code made in the account's home (saving a file replaced a link, or the folder did not exist yet in the source).
    const shared = path.join(source, name), mine = await lstat(file), theirs = await lstat(shared);
    if (mine?.isFile() && !theirs) { await moveInto(file, shared); wanted.set(name, shared); }
    else if (mine?.isFile() && theirs.isFile()) {
      // The newer copy wins: a settings file saved through this account moves to the shared folder, an older one is replaced by the shared file.
      if (mine.mtimeMs > theirs.mtimeMs) await copyKeepingTime(file, shared); else await copyKeepingTime(shared, file);
      await fs.rm(file, { force: true });
    }
    else if (mine?.isDirectory() && !theirs) { await moveInto(file, shared); wanted.set(name, shared); }
    // A folder both have stays as it is (never merged or deleted) and is not linked.
    else if (mine?.isDirectory()) wanted.delete(name);
  }
  for (const [name, target] of wanted) {
    const file = path.join(home, name), current = await linkTarget(file);
    if (current !== null && sameTarget(current, target)) continue;
    const stat = await lstat(file);
    if (stat && current === null) continue; // a real folder both have: left alone
    const info = await fs.stat(target).catch(() => null);
    if (!info) continue;
    if (info.isDirectory()) { await symlink(target, file, platform === 'win32' ? 'junction' : 'dir'); continue; }
    try { await symlink(target, file, 'file'); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL', 'UNKNOWN'].includes(error.code)) throw error;
      await copyKeepingTime(target, file); // no file links here: a copy, brought in line at the next start
    }
  }
  if (stateFile) await shareMcpServers({ from: stateFile, to: path.join(home, '.claude.json') });
  return home;
}

// The user-scope MCP servers live in `.claude.json`, which is the account's own file; the servers are copied from the source's, nothing else.
// The same goes for the local-scope ones (`claude mcp add` without --scope: `projects[<folder>].mcpServers`); the rest of a project's entry (trust, tool grants) stays the account's.
async function shareMcpServers({ from, to }) {
  let source, own;
  try { source = JSON.parse(await fs.readFile(from, 'utf8')); } catch { return; }
  try { own = JSON.parse(await fs.readFile(to, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return; return; } // not signed in yet, or unreadable: left alone
  const next = { ...own };
  const servers = source?.mcpServers && typeof source.mcpServers === 'object' ? source.mcpServers : null;
  if (servers && JSON.stringify(own.mcpServers ?? {}) !== JSON.stringify(servers)) next.mcpServers = servers;
  if (source?.projects && typeof source.projects === 'object') {
    let projects = own.projects && typeof own.projects === 'object' ? own.projects : {}, changed = false;
    for (const [folder, entry] of Object.entries(source.projects)) {
      const local = entry?.mcpServers;
      if (!local || typeof local !== 'object' || !Object.keys(local).length || JSON.stringify(projects[folder]?.mcpServers ?? {}) === JSON.stringify(local)) continue;
      projects = { ...projects, [folder]: { ...projects[folder], mcpServers: local } }; changed = true;
    }
    if (changed) next.projects = projects;
  }
  if (next.mcpServers === own.mcpServers && next.projects === own.projects) return;
  const temp = `${to}.ade-${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  await fs.rename(temp, to);
}

// Takes the links away (never what they point to), so what is left in the home is the account's own.
export async function unlinkClaudeHome(home) {
  for (const name of await fs.readdir(home).catch(() => [])) {
    const file = path.join(home, name);
    if ((await lstat(file))?.isSymbolicLink()) await dropLink(file).catch(() => {});
  }
}
// Deleting an account: the links go, never what they point to; then the folder.
export async function removeClaudeHome(home) {
  await unlinkClaudeHome(home);
  await fs.rm(home, { recursive: true, force: true });
}

// Who is signed in in this home, from its `.claude.json` (no token): the account id, e-mail and plan.
export async function readClaudeHomeIdentity(home) {
  let data;
  try { data = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8')); } catch { return null; }
  const account = data?.oauthAccount;
  if (!account || typeof account !== 'object') return null;
  const text = value => typeof value === 'string' ? value : '';
  return { accountKey: claudeAccountKey(text(account.accountUuid), text(account.organizationUuid)), email: text(account.emailAddress), plan: text(account.planDisplayName) || text(account.seatTier), ...(text(account.organizationName) && { org: text(account.organizationName).slice(0, 80) }) };
}
