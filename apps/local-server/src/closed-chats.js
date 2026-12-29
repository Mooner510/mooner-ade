// The chats of a project that were closed a while ago, for the agent bus: another agent may name one, and ADE opens it again to deliver the message
// (index.js `chat/peers` with `closed`, `chat/wake`). Only the newest ones, and only what an agent can be shown: no runner or orchestrator chat, none
// that never had a conversation, no side chat, no helper (account-roles.js), none of an agent that is no longer supported.
import { promises as fs } from 'node:fs';
import path from 'node:path';

const ID = /^[\w-]{1,128}$/, AGENTS = new Set(['claude', 'codex', 'grok']);
export const CLOSED_LIMIT = 12, CLOSED_DAYS = 14;

async function readMeta(root, id) {
  try { return JSON.parse(await fs.readFile(path.join(root, id, 'meta.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error instanceof SyntaxError) return null; throw error; }
}
const usable = meta => Boolean(meta) && AGENTS.has(meta.agent ?? 'claude') && typeof meta.sessionId === 'string' && meta.sessionId !== '' && !meta.role && !meta.side && !meta.helper;
const entry = (id, meta, updatedAt) => ({
  id, agent: meta.agent ?? 'claude', sessionId: meta.sessionId, title: typeof meta.title === 'string' ? meta.title : '', permissionMode: meta.permissionMode,
  cwd: typeof meta.worktreePath === 'string' && meta.worktreePath ? meta.worktreePath : typeof meta.cwd === 'string' ? meta.cwd : '', updatedAt
});

// `open(id)`: whether the chat is open now. Newest first.
export async function closedChats({ directory, open, now = Date.now(), limit = CLOSED_LIMIT, days = CLOSED_DAYS }) {
  const root = path.join(directory, 'chat');
  const names = await fs.readdir(root).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  // The file times alone pick the candidates, so a long history is not read and parsed for every list_peers.
  const recent = [];
  for (let at = 0; at < names.length; at += 64) {
    const found = await Promise.all(names.slice(at, at + 64).map(async id => {
      if (!ID.test(id) || open(id)) return null;
      const updatedAt = await fs.stat(path.join(root, id, 'meta.json')).then(info => info.mtimeMs, () => 0);
      return updatedAt && now - updatedAt < days * 86_400_000 ? { id, updatedAt } : null;
    }));
    recent.push(...found.filter(Boolean));
  }
  recent.sort((a, b) => b.updatedAt - a.updatedAt);
  const list = [];
  for (const item of recent) {
    if (list.length >= limit) break;
    const meta = await readMeta(root, item.id);
    if (usable(meta)) list.push(entry(item.id, meta, item.updatedAt));
  }
  return list;
}

// What `chat/wake` needs to open one again, or null when it is not a chat the bus may wake.
export async function closedChat({ directory, id }) {
  if (!ID.test(id)) return null;
  const meta = await readMeta(path.join(directory, 'chat'), id);
  return usable(meta) ? entry(id, meta, 0) : null;
}
