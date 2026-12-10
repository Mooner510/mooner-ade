// A card goes the moment the user sends something from it (docs: orchestration cards). What is checked here is the part that does not need a screen:
// a word to the orchestrator says whether a conversation took it (so a card whose word did not go can come back), and the inbox keeps a sent card away
// until the server itself stops listing it. The screen itself is checked by scripts/verify/t-orchestration-send-away.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('speak tells whether a conversation took the words', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-send-away-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const outfile = join(directory, 'speak.cjs');
  await build({ stdin: { contents: `export { speak } from './orchestration/speak';`, resolveDir: 'apps/web/src', loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile, jsx: 'automatic', logLevel: 'silent',
    loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty', '.woff2': 'empty' }, alias: {} });
  const listeners = new Set();
  globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  globalThis.window = { dispatchEvent: event => { for (const listener of [...listeners]) listener(event); return true; } };
  t.after(() => { delete globalThis.window; delete globalThis.CustomEvent; });
  const { speak } = require(outfile);
  const orch = { chatId: 'chat-1' };
  // Nobody listens (the conversation is not on screen): not sent, answered at once.
  assert.equal(await speak(orch, 'hello'), false);
  // A conversation takes it and says so.
  const taker = event => { event.detail.claimed = true; event.detail.sent(true); };
  listeners.add(taker); assert.equal(await speak(orch, 'hello'), true); listeners.delete(taker);
  // A conversation that found itself not ready, or the user declined to send.
  const refuser = event => { event.detail.claimed = true; setTimeout(() => event.detail.sent(false), 5); };
  listeners.add(refuser); assert.equal(await speak(orch, 'hello'), false); listeners.delete(refuser);
});

test('a card the user sent stays away until the server stops listing it', () => {
  const inbox = readFileSync('apps/web/src/orchestration/Inbox.tsx', 'utf8').replace(/\r\n/g, '\n');
  // The reading that comes back no longer wipes what was sent: only what the server no longer lists (or listed for too long) is let go.
  assert.doesNotMatch(inbox, /setData\(\{[^}]*\}\);\s*setGone\(new Set\(\)\)/, 'a reading must not clear the cards that were sent');
  assert.match(inbox, /listed\.has\(key\)/);
  assert.match(inbox, /HIDDEN_MS/);
  const chat = readFileSync('apps/web/src/ChatPane.tsx', 'utf8').replace(/\r\n/g, '\n');
  assert.match(chat, /detail\.claimed = true/, 'the conversation that takes the words says so');
});
