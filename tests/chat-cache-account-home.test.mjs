import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';

// A chat on a signed-in account runs in the account's own folder, whose history is a link to some other chat's folder. The chat's own `configDir` can then hold a
// copy that stopped growing; the cache timer must follow the transcript Claude writes now, not the copy (it showed "expired" within the hour).
const script = fileURLToPath(new URL('./fixtures/fake-claude-idle.mjs', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (predicate, ms = 8000) => { for (let i = 0; i < ms / 20; i++) { if (predicate()) return; await sleep(20); } assert.fail('chat did not settle'); };

test('the cache timer reads the transcript of the account folder when the chat folder holds a stale copy', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-cache-home-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const stale = path.join(directory, 'stale-config'), shared = path.join(directory, 'shared-config'), home = path.join(directory, 'account-home');
  await mkdir(path.join(shared, 'projects'), { recursive: true }); await mkdir(home, { recursive: true }); await mkdir(stale, { recursive: true });
  await symlink(path.join(shared, 'projects'), path.join(home, 'projects'), 'dir'); // the account folder links its history to another folder
  const accounts = { get: () => ({ kind: 'claude-login' }), legacyId: () => 'cli', authOf: () => 'login', keyId: () => '', identity: () => null,
    prepare: async () => ({ claudeHome: home }), homeOf: () => home };
  const session = await openChatSession({ directory, id: 'home', cwd: directory, executable: process.execPath, executableArgs: [script], env: { CLAUDE_CONFIG_DIR: stale }, accounts });
  t.after(() => session.close());
  await session.send('hello');
  await until(() => session.state().cache);
  assert.ok(session.state().cache.at > 0 && Date.now() - session.state().cache.at < 60_000, 'the timer follows the request Claude just made');
  assert.equal(session.state().cache.ttl, 3600);
});
