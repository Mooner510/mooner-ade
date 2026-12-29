// "이전 대화 불러오기" looks inside the conversations too: what the user wrote and what the agent answered, in ADE's stored chats and, for Claude, the CLI's
// transcripts of this project. There is no index: the files are read newest first and only lines that hold the words are parsed, within a time budget.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fault } from './files.js';
import { listChatSessions } from './chat.js';
import { transcriptEvents } from './chat-claude.js';
import { cliProjectFolder, cliTitleOf } from './cli-sessions.js';

const CHUNK = 4 * 1024 * 1024, MAX_LINE = 32 * 1024 * 1024, BUDGET_MS = 4000, MAX_RESULTS = 40, NEWLINE = 10;
const UUID_FILE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/i;
const fold = text => text.normalize('NFC').toLowerCase();
// Words around the hit, on one line.
export function searchSnippet(text, needle, before = 40, after = 120) {
  // A file or colour chip reads as what it names, not as its markup.
  const line = text.normalize('NFC').replace(/\[\[(?:file|c):([^\]]*)\]\]/g, '$1').replace(/\s+/g, ' ').trim(), at = line.toLowerCase().indexOf(needle.replace(/\s+/g, ' '));
  if (at < 0) return null;
  const from = Math.max(0, at - before), to = Math.min(line.length, at + needle.length + after);
  return `${from ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`;
}
// The words of a stored event a person would look for: their own messages and the agent's answers, not tools, thinking or a subagent's steps.
function spoken(event) {
  if (event?.kind === 'user') return [{ by: 'user', text: event.text }];
  if (event?.kind !== 'message' || event.parentToolUseId || event.role === 'user') return [];
  return (event.blocks ?? []).filter(block => block?.type === 'text').map(block => ({ by: 'agent', text: block.text }));
}
// The first hit in one .jsonl file, or null. `parse`: a line's events. The file is read in pieces, so a long transcript never holds the server up.
async function searchFile(file, needle, parse, expired) {
  // The words as they stand inside a JSON string, compared with the raw line first: parsing every line is what would take the time.
  const raw = JSON.stringify(needle).slice(1, -1), handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    let carry = Buffer.alloc(0);
    for (let position = 0; position < size;) {
      if (expired()) return null;
      const piece = Buffer.alloc(Math.min(CHUNK, size - position)), { bytesRead } = await handle.read(piece, 0, piece.length, position);
      if (!bytesRead) break;
      position += bytesRead;
      const data = carry.length ? Buffer.concat([carry, piece.subarray(0, bytesRead)]) : piece.subarray(0, bytesRead);
      const end = position >= size ? data.length : data.lastIndexOf(NEWLINE) + 1;
      carry = data.length - end > MAX_LINE ? Buffer.alloc(0) : Buffer.from(data.subarray(end));
      const text = data.toString('utf8', 0, end);
      if (!fold(text).includes(raw)) continue;
      for (const line of text.split('\n')) {
        if (!line || !fold(line).includes(raw)) continue;
        for (const event of parse(line)) for (const { by, text: said } of spoken(event)) {
          const snippet = typeof said === 'string' ? searchSnippet(said, needle) : null;
          if (snippet) return { by, snippet };
        }
      }
    }
    return null;
  } finally { await handle.close(); }
}
const parseEvent = line => { try { return [JSON.parse(line)]; } catch { return []; } };
const parseTranscript = line => { try { return transcriptEvents(line); } catch { return []; } };

// { results: [{ id | sessionId, title, createdAt, updatedAt, by, snippet }], partial }: `partial` when the budget ran out before the oldest was read.
export async function searchChats({ directory, agent, query, exclude, cwd, configDirs = [], budgetMs = BUDGET_MS }) {
  if (typeof query !== 'string' || query.length > 200) throw fault('INVALID_INPUT', '잘못된 검색어입니다.');
  const needle = fold(query).replace(/\s+/g, ' ').trim();
  if (needle.length < 2) return { results: [], partial: false };
  // The excluded chat's transcript is not listed either, nor a side chat's: it begins with a copy of the chat it belongs to.
  // Nor a session that a chat left for another tool: it is a part of that chat, whichever tool runs it now.
  const stored = await listChatSessions({ directory, agent, sides: true }), known = new Set(stored.map(chat => chat.sessionId)), chats = stored.filter(chat => !chat.side);
  const targets = chats.filter(chat => chat.id !== exclude).map(chat => ({ row: { id: chat.id, sessionId: chat.sessionId, title: chat.title, createdAt: chat.createdAt, updatedAt: chat.updatedAt, model: chat.model }, file: path.join(directory, 'chat', chat.id, 'events.jsonl'), parse: parseEvent, updatedAt: chat.updatedAt }));
  if (agent === 'claude') for (const dir of new Set(configDirs)) {
    const folder = cliProjectFolder(dir, cwd);
    for (const name of await fs.readdir(folder).catch(() => [])) {
      const sessionId = name.slice(0, -'.jsonl'.length);
      if (!UUID_FILE.test(name) || known.has(sessionId)) continue;
      known.add(sessionId); // the same conversation in a second account folder
      const file = path.join(folder, name), stat = await fs.stat(file).catch(() => null);
      if (stat) targets.push({ row: { sessionId, createdAt: stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs, updatedAt: stat.mtimeMs, size: stat.size }, file, parse: parseTranscript, updatedAt: stat.mtimeMs, cli: true });
    }
  }
  targets.sort((a, b) => b.updatedAt - a.updatedAt);
  const until = Date.now() + budgetMs, expired = () => Date.now() > until, results = [];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < targets.length && results.length < MAX_RESULTS && !expired()) {
      const target = targets[next++];
      const hit = await searchFile(target.file, needle, target.parse, expired).catch(() => null); // vanished or unreadable
      if (!hit) continue;
      const title = target.cli ? await cliTitleOf(target.file).catch(() => '') : target.row.title;
      results.push({ ...target.row, title: title || hit.snippet, ...hit });
    }
  }));
  return { results: results.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_RESULTS), partial: next < targets.length || expired() };
}
