import fs from 'node:fs/promises';
import path from 'node:path';
import { claudeJobNotice } from './chat-claude.js';

// <config>/projects/<cwd with non-alphanumerics as '-'>: the same folder cli-sessions.js reads (not imported: it imports chat.js).
const projectFolder = (dir, cwd) => path.join(dir, 'projects', String(cwd).replace(/[^a-zA-Z0-9]/g, '-'));

// A Monitor line that wakes an idle Claude child is not on its stream (it only starts a turn with system/init), but the CLI writes it to the session's
// transcript as a user row before it answers. This reads the notices of that file recorded since `since` (ms) that `seen` does not hold yet.
// Only the file's tail is read: the notice is the newest thing in it.
export async function recentJobNotices({ configDir, cwd, sessionId, since, seen }) {
  if (!configDir || !cwd || !sessionId) return [];
  let handle;
  try { handle = await fs.open(path.join(projectFolder(configDir, cwd), `${sessionId}.jsonl`), 'r'); } catch { return []; }
  try {
    const { size } = await handle.stat(), length = Math.min(size, 256 * 1024), buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const found = [];
    for (const line of buffer.toString('utf8').split('\n')) {
      if (!line.includes('task-notification')) continue;
      let raw; try { raw = JSON.parse(line); } catch { continue; } // the torn first line of a tail, or one being written
      if (raw?.type !== 'user' || raw.origin?.kind !== 'task-notification' || (Date.parse(raw.timestamp) || 0) < since) continue;
      const notice = claudeJobNotice(raw);
      if (notice?.uuid && !seen.has(notice.uuid)) found.push(notice);
    }
    return found;
  } finally { await handle.close(); }
}
