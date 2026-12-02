// Which chat an orchestration tool call comes from (docs/ORCHESTRATOR.md). The chat's ids travel in headers of its MCP file, and every chat reaches
// the same MCP endpoint with the same plugin token, so an agent could name another chat's ids. ADE therefore signs each chat's ids with a secret only
// the local server holds (`<data>/orchestration/key`) and writes the signature next to them: a call counts as a chat's own only with that chat's key.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createChatKeys(file) {
  let secret = '';
  // Read (or made) once; it outlives the server so chats started earlier keep their key.
  const load = () => {
    if (secret) return secret;
    try { const saved = fs.readFileSync(file, 'utf8').trim(); if (/^[0-9a-f]{64}$/.test(saved)) return secret = saved; } catch { /* first use */ }
    secret = randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  };
  const sign = (projectId, chatId) => createHmac('sha256', load()).update(`${projectId}\0${chatId}`).digest('hex');
  return {
    // Made when the server starts, so the first chat does not pay for it.
    ready() { try { load(); } catch { /* an unwritable data folder: signing fails later, where it is reported */ } },
    sign,
    valid(projectId, chatId, key) {
      if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key) || !projectId || !chatId) return false;
      return timingSafeEqual(Buffer.from(key), Buffer.from(sign(projectId, chatId)));
    }
  };
}
