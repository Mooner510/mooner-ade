// An orchestrator has one name, kept in the orchestration store; its chat shows that name as its title (what the agent bus lists), whichever way it was renamed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { openChatSession } from '../apps/local-server/src/chat.js';

const fake = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));
const cleanup = dir => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

test('every rename of an orchestrator goes through the store, which tells whoever shows the name', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ade-orch-name-'));
  t.after(() => cleanup(root));
  const told = [];
  const store = createOrchStore({ root, onTitle: entry => told.push([entry.id, entry.title]) });
  const made = await store.create({});
  assert.deepEqual(told, [], 'making one is not a rename');
  await store.update(made.id, { title: '아카이브' });
  await store.update(made.id, { title: '아카이브' });
  await store.update(made.id, { order: 5 });
  await store.update(made.id, { archived: true });
  assert.deepEqual(told, [[made.id, '아카이브']], 'once per real change of the name, nothing for order or archiving');
  const broken = createOrchStore({ root, onTitle: () => { throw new Error('screen gone'); } });
  assert.equal((await broken.update(made.id, { title: '다른 이름' })).title, '다른 이름', 'the name is saved even when showing it fails');
});

test('a chat given a name shows it over its own titles, and the bus-facing title follows every change', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-orch-name-chat-'));
  const chat = await openChatSession({ directory, id: 'orchname', cwd: directory, agent: 'claude', executable: process.execPath, executableArgs: [fake], env: {}, defaults: {} });
  t.after(async () => { await chat.close(); await cleanup(directory); });
  chat.rename('옛 제목');
  assert.equal(chat.state().chatTitle, '옛 제목');
  chat.setName('아카이브');
  assert.equal(chat.state().chatTitle, '아카이브', 'the kept name wins over the chat\'s own /rename title');
  assert.equal(chat.ownTitle(), '옛 제목', 'the chat\'s own title is still there underneath (the automatic name reads it)');
  chat.rename('또 다른 제목');
  assert.equal(chat.state().chatTitle, '아카이브', 'a title the chat makes itself does not replace the kept name');
  chat.setName('새 이름');
  assert.equal(chat.state().chatTitle, '새 이름');
  chat.setName('');
  assert.equal(chat.state().chatTitle, '또 다른 제목', 'without a kept name the chat\'s own title shows again');
});
