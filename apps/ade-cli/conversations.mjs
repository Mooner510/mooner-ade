import { randomUUID } from 'node:crypto';
import { openStateDatabase, stateDirectory } from './hub.mjs';

const fields = { alias: 120, note: 2000, memory: 4000 };
const invalidControl = /[\x00-\x08\x0b-\x1f\x7f]/u;

function text(value, limit, allowEmpty = false) {
  if (typeof value !== 'string') throw new Error('Expected text.');
  const normalized = value.replaceAll('\r\n', '\n').trim();
  if ((!allowEmpty && !normalized) || Buffer.byteLength(normalized) > limit || invalidControl.test(normalized)) {
    throw new Error('Text is empty, too long, or contains unsupported control characters.');
  }
  return normalized;
}

export const MESSAGE_LIMIT = 4000;

export function provider(value) {
  if (value !== 'desktop' && value !== 'code') throw new Error('Choose Claude Desktop or Claude Code.');
  return value;
}

function messageId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) throw new Error('Invalid message ID.');
  return value;
}

export function conversations(scope, directory = stateDirectory()) {
  const db = openStateDatabase(directory, 'conversations');
  db.exec(`
    CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, provider TEXT NOT NULL, id TEXT NOT NULL,
      direction TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL,
      replyTo TEXT, UNIQUE(scope, provider, id), UNIQUE(scope, provider, replyTo)
    );
    CREATE INDEX IF NOT EXISTS conversation_log ON messages(scope, provider, seq);
    CREATE TABLE IF NOT EXISTS code_sessions (scope TEXT PRIMARY KEY, id TEXT NOT NULL)
  `);

  const row = db.prepare('SELECT seq, id, direction, text, state, replyTo FROM messages WHERE scope = ? AND provider = ? AND id = ?');
  const insert = db.prepare(`INSERT INTO messages (scope, provider, id, direction, text, state, updated, replyTo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(scope, provider, id) DO NOTHING`);
  const update = db.prepare('UPDATE messages SET state = ?, updated = ? WHERE scope = ? AND provider = ? AND id = ?');
  const getProfile = () => ({
    alias: '', note: '', memory: '', ...Object.fromEntries(db.prepare('SELECT key, value FROM profile').all().map(({ key, value }) => [key, value]))
  });
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function reply(kind, id, body, session) {
    messageId(id);
    const response = text(body, MESSAGE_LIMIT);
    return transaction(() => {
      const target = row.get(scope, kind, id);
      if (target?.direction !== 'in') throw new Error('This message is no longer available.');
      const prior = db.prepare('SELECT id FROM messages WHERE scope = ? AND provider = ? AND replyTo = ?').get(scope, kind, id);
      if (prior) return row.get(scope, kind, prior.id);
      if (kind === 'code' && target.state !== 'running') throw new Error('Claude Code is no longer processing this message.');
      const replyId = randomUUID();
      insert.run(scope, kind, replyId, 'out', response, 'done', Date.now(), id);
      if (session) {
        db.prepare('INSERT OR REPLACE INTO code_sessions (scope, id) VALUES (?, ?)').run(scope, session);
      }
      update.run('done', Date.now(), scope, kind, id);
      return row.get(scope, kind, replyId);
    });
  }
  return {
    close: () => db.close(),
    getProfile,
    setProfile(input) {
      const entries = Object.entries(fields).filter(([key]) => Object.hasOwn(input, key))
        .map(([key, limit]) => [key, text(input[key], limit, true)]);
      if (entries[0]?.[0] === 'alias' && /[\t\n]/.test(entries[0][1])) throw new Error('Alias must be one line.');
      const save = db.prepare('INSERT OR REPLACE INTO profile (key, value) VALUES (?, ?)');
      return transaction(() => {
        for (const [key, value] of entries) save.run(key, value);
        return getProfile();
      });
    },
    list(kind, before) {
      provider(kind);
      if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new Error('Invalid message cursor.');
      const rows = db.prepare(`SELECT seq, id, direction, text, state, replyTo FROM messages
        WHERE scope = ? AND provider = ? AND seq < ? ORDER BY seq DESC LIMIT 5`).all(scope, kind, before ?? Number.MAX_SAFE_INTEGER);
      return { more: rows.length > 4, messages: rows.slice(0, 4).reverse() };
    },
    send(kind, id, body) {
      provider(kind);
      messageId(id);
      const message = text(body, MESSAGE_LIMIT);
      return transaction(() => {
        insert.run(scope, kind, id, 'in', message, 'pending', Date.now(), null);
        const saved = row.get(scope, kind, id);
        if (saved.direction !== 'in' || saved.text !== message) throw new Error('This message ID is already in use.');
        return saved;
      });
    },
    desktopInbox() {
      return db.prepare(`SELECT id, text FROM messages WHERE scope = ? AND provider = 'desktop'
        AND direction = 'in' AND state = 'pending' ORDER BY seq LIMIT 4`).all(scope);
    },
    desktopSend(body) {
      const id = randomUUID();
      insert.run(scope, 'desktop', id, 'out', text(body, MESSAGE_LIMIT), 'done', Date.now(), null);
      return row.get(scope, 'desktop', id);
    },
    reply,
    claimCode() {
      return transaction(() => {
        db.prepare(`UPDATE messages SET state = 'failed', updated = ? WHERE scope = ? AND provider = 'code'
          AND state = 'running' AND updated < ?`).run(Date.now(), scope, Date.now() - 6 * 60_000);
        const task = db.prepare(`SELECT id, text FROM messages WHERE scope = ? AND provider = 'code' AND state = 'pending'
          AND NOT EXISTS (SELECT 1 FROM messages WHERE scope = ? AND provider = 'code' AND state = 'running')
          ORDER BY seq LIMIT 1`).get(scope, scope);
        if (!task) return null;
        update.run('running', Date.now(), scope, 'code', task.id);
        return { ...task, session: db.prepare('SELECT id FROM code_sessions WHERE scope = ?').get(scope)?.id };
      });
    },
    failCode(id) { update.run('failed', Date.now(), scope, 'code', id); }
  };
}
