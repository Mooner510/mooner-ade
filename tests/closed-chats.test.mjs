import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closedChat, closedChats } from '../apps/local-server/src/closed-chats.js';

test('only recent, ordinary, supported chats that are not open are listed, newest first', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'closed-')), now = Date.now();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  assert.deepEqual(await closedChats({ directory, open: () => false }), [], 'no chat folder yet');
  const save = (id, meta, hours) => {
    const dir = path.join(directory, 'chat', id), file = path.join(dir, 'meta.json'), at = new Date(now - hours * 3_600_000);
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, typeof meta === 'string' ? meta : JSON.stringify(meta)); fs.utimesSync(file, at, at);
  };
  save('b', { agent: 'codex', sessionId: 's2', title: 'B', cwd: '/w', worktreePath: '/w/t', permissionMode: 'auto' }, 5);
  save('a', { sessionId: 's1', title: 'A', cwd: '/w' }, 2);
  save('open', { sessionId: 's3' }, 1);
  save('runner', { sessionId: 's4', role: 'runner', orch: 'o' }, 1);
  save('new', { agent: 'claude' }, 1);
  save('cursor', { agent: 'cursor', sessionId: 's5' }, 1);
  save('broken', '{', 1);
  save('old', { sessionId: 's6' }, 24 * 20);
  const list = await closedChats({ directory, open: id => id === 'open', now });
  assert.deepEqual(list.map(item => [item.id, item.agent, item.title, item.cwd]), [['a', 'claude', 'A', '/w'], ['b', 'codex', 'B', '/w/t']]);
  assert.equal((await closedChats({ directory, open: () => false, now, limit: 1 })).length, 1);
  assert.equal((await closedChat({ directory, id: 'b' })).agent, 'codex');
  for (const id of ['runner', 'cursor', 'new', 'broken', 'nope', '../b']) assert.equal(await closedChat({ directory, id }), null, id);
});
