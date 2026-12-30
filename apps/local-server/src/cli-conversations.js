import { StringDecoder } from 'node:string_decoder';
import { spawnAgent } from './agent-spawn.js';
import { killAgentTree } from './agent-tree.js';
import { seedChat } from './chat.js';
import { createChatProtocol } from './chat-rpc.js';
import { fault } from './files.js';

const CODEX_THREAD_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// Short-lived protocol client for history and metadata only; never starts a model turn or resumes a writer.
export async function withAgentRpc({ agent, cwd, env = {}, executable = agent, executableArgs = [], spawnProcess = spawnAgent }, read) {
  const child = spawnProcess(executable, [...executableArgs, 'app-server'], {
    cwd, env: { ...process.env, ...env }, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const protocol = createChatProtocol(agent, { write: async line => { child.stdin.write(line); }, emit: () => {} });
  let buffer = '';
  const decoder = new StringDecoder('utf8');
  child.stderr.resume(); child.stdin.on('error', () => protocol.dispose());
  child.once('error', () => protocol.dispose()); child.once('close', () => protocol.dispose());
  child.stdout.on('data', chunk => {
    buffer += decoder.write(chunk);
    if (Buffer.byteLength(buffer) > 16 * 1024 * 1024) { protocol.dispose(); child.kill(); return; }
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      let raw; try { raw = JSON.parse(line); } catch { continue; }
      protocol.handle(raw);
    }
  });
  try {
    await protocol.request('initialize', { clientInfo: { name: 'mooner_ade', version: '0.5.10' }, capabilities: { experimentalApi: true } });
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    return await read(protocol.request);
  } finally {
    protocol.dispose(); killAgentTree(child);
    const timer = setTimeout(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL'); }, 3000); timer.unref();
  }
}

export function codexHistoryEvents(thread) {
  const events = [], protocol = createChatProtocol('codex', { write: async () => {}, emit: event => events.push(event) });
  try { protocol.replayCodex(thread); }
  finally { protocol.dispose(); }
  return events.map((event, index) => ({ ...event, seq: index + 1, at: (thread.updatedAt || thread.createdAt) ? (thread.updatedAt || thread.createdAt) * 1000 : Date.now() }));
}

export async function readCodexConversation(options, sessionId) {
  if (typeof sessionId !== 'string' || !CODEX_THREAD_ID.test(sessionId)) throw fault('INVALID_INPUT', '잘못된 세션 ID입니다.');
  return withAgentRpc({ ...options, agent: 'codex' }, async request => {
    const { thread } = await request('thread/read', { threadId: sessionId, includeTurns: true });
    if (!thread.turns?.length) {
      const turns = []; let cursor;
      do {
        const page = await request('thread/turns/list', { threadId: sessionId, limit: 100, sortDirection: 'asc', itemsView: 'full', ...(cursor && { cursor }) });
        turns.push(...page.data); cursor = page.nextCursor;
        if (turns.length > 4000) throw fault('CHAT_UNSUPPORTED', '대화가 너무 큽니다. CLI에서 대화를 줄인 뒤 전환하세요.', 409);
      } while (cursor);
      thread.turns = turns;
    }
    return { thread, events: codexHistoryEvents(thread) };
  });
}

export async function codexCliConversations(options, { resolveCwd, known, running, query }) {
  const searching = query !== undefined, limit = searching ? 40 : 50;
  return withAgentRpc({ ...options, agent: 'codex' }, async request => {
    const results = [], cursors = new Set(), seen = new Set(known);
    let cursor;
    for (let index = 0; index < 8; index++) {
      const method = searching ? 'thread/search' : 'thread/list';
      const page = await request(method, { currentAccountOnly: true, limit: 100, sortKey: searching ? 'updated_at' : 'created_at',
        ...(searching && { searchTerm: query }), ...(cursor && { cursor }) }, 5000);
      const rows = await Promise.all((page.data ?? []).map(async match => {
        const thread = searching ? match.thread : match;
        if (!thread || !CODEX_THREAD_ID.test(thread.id ?? '') || seen.has(thread.id) || thread.ephemeral || thread.parentThreadId || thread.attachedToThreadId) return null;
        if (typeof thread.cwd !== 'string' || !(await resolveCwd(thread.cwd))) return null;
        const title = String(thread.name || thread.preview || `대화 ${thread.id.slice(0, 8)}`).replace(/\s+/g, ' ').trim().slice(0, 120);
        return { sessionId: thread.id, title, createdAt: (thread.createdAt || thread.updatedAt) * 1000, updatedAt: (thread.updatedAt || thread.createdAt) * 1000,
          ...(thread.model && { model: thread.model }), running: running.has(thread.id) || thread.status?.type === 'active',
          ...(searching && { snippet: String(match.snippet ?? '').replace(/\s+/g, ' ').slice(0, 250) }) };
      }));
      for (const row of rows) if (row && !seen.has(row.sessionId)) { seen.add(row.sessionId); results.push(row); }
      cursor = page.nextCursor;
      if (results.length >= limit || !cursor || cursors.has(cursor)) break;
      cursors.add(cursor);
    }
    return { results: results.slice(0, limit), partial: Boolean(cursor) || results.length > limit };
  });
}
