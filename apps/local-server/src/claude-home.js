import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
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
// Which history folder an account folder belongs to (its absolute path). A folder is made for one (account, history folder) pair and never relinked to another.
export const SOURCE_MARK = '.ade-source';
// Every history folder the account folder was linked to (one absolute path per line), so a session made while it pointed elsewhere can still be found.
export const SOURCES_LOG = '.ade-sources';
const ownName = name => name === '.credentials.json' || name.startsWith('.claude.json') || name === 'backups' || name === '.ade-account' || name === SOURCE_MARK || name === SOURCES_LOG || name.startsWith('policy-limits.json') || name.startsWith('remote-settings');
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
export const readClaudeHomeIdentity = home => readClaudeStateIdentity(path.join(home, '.claude.json'));
// The same from a `.claude.json` anywhere (the default folder keeps its own at ~/.claude.json, outside it).
export async function readClaudeStateIdentity(file) {
  let data;
  try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
  const account = data?.oauthAccount;
  if (!account || typeof account !== 'object') return null;
  const text = value => typeof value === 'string' ? value : '';
  return { accountKey: claudeAccountKey(text(account.accountUuid), text(account.organizationUuid)), email: text(account.emailAddress), plan: text(account.planDisplayName) || text(account.seatTier), ...(text(account.organizationName) && { org: text(account.organizationName).slice(0, 80) }) };
}

const sameFolder = (a, b) => sameTarget(path.resolve(a), path.resolve(b));
// The account folder a chat on `source` (its history folder) runs in. An account folder is linked to one history folder at a time. A running CLI reads its
// sessions through those links, so relinking the folder under it would hide its session. Hence:
//   1. the folder is linked to `source` already: it is used as it is;
//   2. it is linked to another one, but no running CLI uses it for that one (`busy` says so): it is relinked to `source`, the account moves freely;
//   3. a running CLI does use it for another history folder: a sibling folder (`<home>--<hash of the folder>`) with its own sign-in, linked to `source` only.
// Legacy folders without a mark take the folder their links point to now.
// `busy({ home, source })`: true while a running CLI uses `home` for a history folder other than `source`.
export async function claudeHomeFor({ home, source, busy = async () => false }) {
  const wanted = path.resolve(source), markFile = path.join(home, SOURCE_MARK);
  let owner = null;
  try { owner = (await fs.readFile(markFile, 'utf8')).trim() || null; } catch { /* no mark yet */ }
  if (!owner) {
    const linked = await linkTarget(path.join(home, 'projects'));
    owner = linked ? path.dirname(linked) : wanted;
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    await fs.writeFile(markFile, owner, { mode: 0o600 });
  }
  if (sameFolder(owner, wanted)) return { home, derived: false };
  if (!(await busy({ home, source: wanted }))) {
    await rememberSource(home, owner);
    await fs.writeFile(markFile, wanted, { mode: 0o600 });
    return { home, derived: false, moved: true };
  }
  const derived = `${home}--${createHash('sha256').update(wanted).digest('hex').slice(0, 8)}`;
  await fs.mkdir(derived, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(derived, SOURCE_MARK), wanted, { mode: 0o600 });
  return { home: derived, derived: true };
}
async function rememberSource(home, source) {
  const file = path.join(home, SOURCES_LOG), known = (await fs.readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean);
  if (!known.some(line => sameFolder(line, source))) await fs.writeFile(file, [...known, path.resolve(source)].join('\n'), { mode: 0o600 });
}
// The sibling folders `claudeHomeFor` made for an account (deleting the account removes them too).
export async function derivedClaudeHomes(home) {
  const base = path.basename(home), parent = path.dirname(home);
  return (await fs.readdir(parent).catch(() => [])).filter(name => name.startsWith(`${base}--`)).map(name => path.join(parent, name));
}
// The history folders ADE knows of: each account folder's mark and the folders it was linked to before, plus the CLI's default one.
export async function knownSources(homesRoot, extra = []) {
  const found = new Set(extra.map(dir => path.resolve(dir)));
  for (const name of await fs.readdir(homesRoot).catch(() => [])) {
    for (const file of [SOURCE_MARK, SOURCES_LOG]) {
      const text = await fs.readFile(path.join(homesRoot, name, file), 'utf8').catch(() => '');
      for (const line of text.split('\n')) if (line.trim()) found.add(path.resolve(line.trim()));
    }
  }
  return [...found];
}
// A session that lives in another history folder (the chat ran there while the account folder pointed to it) is copied into `source`, so --resume finds it.
// Copies only, never moves or overwrites; returns the file made, or null.
export async function restoreSession({ source, sessionId, others }) {
  if (!/^[a-f0-9-]{36}$/i.test(String(sessionId))) return null;
  const projects = path.join(source, 'projects'), name = `${sessionId}.jsonl`;
  const find = async root => { for (const dir of await fs.readdir(root).catch(() => [])) if (await lstat(path.join(root, dir, name))) return dir; return null; };
  if (await find(projects)) return null;
  for (const other of others) {
    if (sameFolder(other, source)) continue;
    const dir = await find(path.join(other, 'projects'));
    if (dir === null) continue;
    const to = path.join(projects, dir);
    await fs.mkdir(to, { recursive: true });
    await fs.copyFile(path.join(other, 'projects', dir, name), path.join(to, name), fs.constants.COPYFILE_EXCL).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const extra = path.join(other, 'projects', dir, String(sessionId));
    if (await lstat(extra)) await fs.cp(extra, path.join(to, String(sessionId)), { recursive: true, force: false, errorOnExist: false }).catch(() => {});
    return path.join(to, name);
  }
  return null;
}

// A conversation goes on in another history folder (the account it moved to lives in one of its own): its transcript is copied there. The longer one wins (a transcript
// is only ever added to), so coming back later brings what was said meanwhile. `agent` 'codex': the rollout file of the thread. Returns the file made, or null.
export async function carrySession({ agent = 'claude', from, to, sessionId }) {
  if (!/^[a-f0-9-]{36}$/i.test(String(sessionId)) || sameFolder(from, to)) return null;
  const root = agent === 'codex' ? 'sessions' : 'projects', wanted = name => agent === 'codex' ? name.endsWith(`-${sessionId}.jsonl`) : name === `${sessionId}.jsonl`;
  const find = async dir => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(dir, entry.name);
      if (entry.isFile() ? wanted(entry.name) : false) return file;
      if (entry.isDirectory() && dir.split(path.sep).length - path.join(from, root).split(path.sep).length < (agent === 'codex' ? 3 : 1)) { const inside = await find(file); if (inside) return inside; }
    }
    return null;
  };
  const file = await find(path.join(from, root));
  if (!file) return null;
  const target = path.join(to, path.relative(from, file)), [mine, theirs] = await Promise.all([fs.stat(file), fs.stat(target).catch(() => null)]);
  if (theirs && theirs.size >= mine.size) return null;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(file, target);
  const extra = file.slice(0, -'.jsonl'.length);
  if (agent === 'claude' && await lstat(extra)) await fs.cp(extra, target.slice(0, -'.jsonl'.length), { recursive: true }).catch(() => {});
  return target;
}

// The running CLIs that use an account folder, each with the history folder it was started for. `claudeHomeFor` relinks a folder only while none of them
// reads sessions through the links for another history folder. Chats register their process, terminals their pty.
// `hold(home, source, alive, stopIdle)` returns the release. `stopIdle()` (chats): stops the CLI when nothing runs in it (it starts again with --resume at the
// next message) and resolves true once it is gone. `busy({ home, source })` is the `busy` of `claudeHomeFor`: an idle CLI is stopped, so an account
// moves between chats without a new sign-in; only a working one (or a terminal) keeps the folder.
export function createClaudeHomeHolds() {
  const holds = new Map();
  return {
    hold(home, source, alive = () => true, stopIdle = null) {
      const item = { source: path.resolve(source), alive, stopIdle }, set = holds.get(home) ?? new Set();
      set.add(item); holds.set(home, set);
      return () => { set.delete(item); if (!set.size && holds.get(home) === set) holds.delete(home); };
    },
    async busy({ home, source }) {
      const others = [...holds.get(home) ?? []].filter(item => item.source !== path.resolve(source) && item.alive());
      const stillBusy = await Promise.all(others.map(async item => !(item.stopIdle && await item.stopIdle().catch(() => false)) && item.alive()));
      return stillBusy.some(Boolean);
    }
  };
}
