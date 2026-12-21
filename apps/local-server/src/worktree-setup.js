// What this PC keeps about a project's chat worktrees (docs/CHAT_MODE_FEATURES.md §20): whether a new chat starts in one ("always", "ask" = the start
// screen's checkbox, today's behaviour, "never" = no checkbox). It lives in the project's data folder next to last-picks.json, never in the
// repository: it is one person's habit, not the project's rule.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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
