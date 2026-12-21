// What this PC keeps about a project's chat worktrees (docs/CHAT_MODE_FEATURES.md §20): whether a new chat starts in one ("always", "ask" = the start
// screen's checkbox, today's behaviour, "never" = no checkbox). It lives in the project's data folder next to last-picks.json, never in the
// repository: it is one person's habit, not the project's rule.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fault } from './files.js';

export const WORKTREE_DEFAULTS = ['always', 'ask', 'never'];
const settingsFile = directory => path.join(directory, 'worktree-settings.json');

export async function readWorktreeSettings(directory) {
  try { const data = JSON.parse(await fs.readFile(settingsFile(directory), 'utf8')); return data && typeof data === 'object' && !Array.isArray(data) ? data : {}; } catch { return {}; }
}
// Unset, or anything this version does not know, is "ask".
export const worktreeDefaultOf = settings => WORKTREE_DEFAULTS.includes(settings?.default) ? settings.default : 'ask';
export async function worktreeDefault(directory) { return worktreeDefaultOf(await readWorktreeSettings(directory)); }

// One write at a time per file: the default and the approvals share it.
const chains = new Map();
export function updateWorktreeSettings(directory, change) {
  const file = settingsFile(directory), before = chains.get(file) ?? Promise.resolve();
  const next = before.catch(() => {}).then(async () => {
    const current = await readWorktreeSettings(directory), updated = change({ ...current });
    await fs.mkdir(directory, { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify(updated, null, 2), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, file); }
    finally { await fs.unlink(tmp).catch(() => {}); }
    return updated;
  });
  chains.set(file, next);
  return next;
}
export async function setWorktreeDefault(directory, value) {
  if (!WORKTREE_DEFAULTS.includes(value)) throw fault('INVALID_INPUT', 'worktree 기본값을 확인하세요.');
  // "ask" is the same as never having chosen: the key goes, so a later version's own default can apply.
  const saved = await updateWorktreeSettings(directory, settings => { if (value === 'ask') delete settings.default; else settings.default = value; return settings; });
  return worktreeDefaultOf(saved);
}

// ---- the repository's setup command (`.ade/worktree.json`) ----
// `{ "setup": "<command>" | ["cmd1", "cmd2"], "archive": ... }` in the repository (read from the checkout the worktree is made from). `setup` runs in a new
// chat worktree once it is made and its files are copied (chat.js runWorktreeSetup), after the user approved that exact content. `archive` (a command before
// a worktree is removed) is read and checked but not run yet. Unknown fields are ignored; a file that cannot be read as this shape is reported, never fatal.
export const SETUP_FILE = '.ade/worktree.json';
export const SETUP_LIMITS = { commands: 20, chars: 20_000, timeoutMs: 10 * 60_000, outputBytes: 8 * 1024 * 1024 };
function commandsOf(value, field) {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
  if (!list || list.some(item => typeof item !== 'string')) throw new Error(`"${field}"는 명령 문자열이나 그 배열이어야 합니다.`);
  const commands = list.map(item => item.trim()).filter(Boolean);
  if (commands.length > SETUP_LIMITS.commands) throw new Error(`"${field}" 명령은 ${SETUP_LIMITS.commands}개까지입니다.`);
  if (commands.some(item => item.length > SETUP_LIMITS.chars || item.includes('\0'))) throw new Error(`"${field}"의 명령이 너무 길거나 올바르지 않습니다.`);
  return commands;
}
// What the user approves: the commands exactly as they will run (trimmed, one per entry). A string and a one-item array are the same content.
export const setupHash = commands => createHash('sha256').update(JSON.stringify(commands)).digest('hex');
// null: no file. { error }: there is one, but it says nothing usable. Else { setup, archive, hash }.
export async function readSetupConfig(root) {
  const file = path.join(root, ...SETUP_FILE.split('/'));
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat) return null;
  if (!stat.isFile()) return { error: `${SETUP_FILE}이(가) 일반 파일이 아닙니다.` };
  if (stat.size > 256 * 1024) return { error: `${SETUP_FILE}이(가) 너무 큽니다.` };
  let data;
  try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return { error: `${SETUP_FILE}의 JSON 형식이 올바르지 않습니다.` }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: `${SETUP_FILE}은(는) 객체여야 합니다.` };
  try {
    const setup = commandsOf(data.setup, 'setup'), archive = commandsOf(data.archive, 'archive');
    return { setup, archive, hash: setupHash(setup) };
  } catch (error) { return { error: `${SETUP_FILE}: ${error.message}` }; }
}
// The setup contents the user said to remember (their hashes, newest last). `changed`: another content was approved before, so this one is a change.
export async function setupApproval(directory, hash) {
  const approved = (await readWorktreeSettings(directory)).setupApproved;
  const list = Array.isArray(approved) ? approved.filter(item => typeof item === 'string') : [];
  return { approved: list.includes(hash), changed: list.length > 0 && !list.includes(hash) };
}
export function approveSetup(directory, hash) {
  return updateWorktreeSettings(directory, settings => {
    const list = (Array.isArray(settings.setupApproved) ? settings.setupApproved : []).filter(item => typeof item === 'string' && item !== hash);
    settings.setupApproved = [...list, hash].slice(-20);
    return settings;
  });
}
