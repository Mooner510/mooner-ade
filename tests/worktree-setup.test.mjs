import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { copyIncluded, createChatWorktree, isRepository } from '../apps/local-server/src/chat-worktree.js';
import { chatWorktreeRoute } from '../apps/local-server/src/chat-worktree-routes.js';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { setWorktreeDefault, worktreeDefault, worktreeDefaultOf } from '../apps/local-server/src/worktree-setup.js';

const run = promisify(execFile);
const git = (cwd, ...args) => run('git', args, { cwd }).then(result => result.stdout.trim());
const exists = file => stat(file).then(() => true, () => false);

async function repo(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ade-wtsetup-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const origin = path.join(root, 'repo'), data = path.join(root, 'data');
  await mkdir(origin); await mkdir(data);
  await git(origin, 'init', '-q', '-b', 'main'); await git(origin, 'config', 'user.name', 't'); await git(origin, 'config', 'user.email', 't@example.invalid');
  await writeFile(path.join(origin, '.gitignore'), '.env\n*.log\nsecret/\nlinked.env\nout/\nbig/\n');
  await writeFile(path.join(origin, 'tracked.txt'), 'committed\n');
  await git(origin, 'add', '-A'); await git(origin, 'commit', '-q', '-m', 'init');
  return { root, origin, data };
}

test('the project default: unset and unknown values are "ask", "ask" forgets the key, a bad value is refused', async t => {
  const { data } = await repo(t);
  assert.equal(await worktreeDefault(data), 'ask');
  assert.equal(worktreeDefaultOf({ default: 'sometimes' }), 'ask');
  assert.equal(await setWorktreeDefault(data, 'always'), 'always');
  assert.equal(await worktreeDefault(data), 'always');
  assert.deepEqual(JSON.parse(await readFile(path.join(data, 'worktree-settings.json'), 'utf8')), { default: 'always' });
  assert.equal(await setWorktreeDefault(data, 'ask'), 'ask');
  assert.deepEqual(JSON.parse(await readFile(path.join(data, 'worktree-settings.json'), 'utf8')), {});
  await assert.rejects(setWorktreeDefault(data, 'yes'), { code: 'INVALID_INPUT' });
  // The window's request: read without `value`, set with it.
  const project = { directory: data, chats: new Map() };
  assert.deepEqual(await chatWorktreeRoute('chat/worktree/default', {}, project), { value: 'ask' });
  assert.deepEqual(await chatWorktreeRoute('chat/worktree/default', { value: 'never' }, project), { value: 'never' });
  assert.equal(await worktreeDefault(data), 'never');
});

test('a new chat opened with defaults.worktree starts with "worktree에서 시작" ticked; a saved chat keeps its own', async t => {
  const { origin, data } = await repo(t);
  assert.equal(await isRepository(origin), true);
  assert.equal(await isRepository(data), false);
  const options = { directory: data, id: 'wtdef001-aaaa-bbbb-cccc-dddddddddddd', cwd: origin, agent: 'claude', executable: process.execPath, executableArgs: ['-e', ''], env: {} };
  let chat = await openChatSession({ ...options, defaults: { worktree: true } });
  assert.equal(chat.state().worktree, true);
  await chat.set({ worktree: false }); await chat.close();
  chat = await openChatSession({ ...options, defaults: { worktree: true } });
  assert.equal(chat.state().worktree, false, 'defaults only apply to a brand-new chat');
  await chat.close();
  const other = await openChatSession({ ...options, id: 'wtdef002-aaaa-bbbb-cccc-dddddddddddd', defaults: {} });
  assert.equal(other.state().worktree, false);
  await other.close();
});

test('.worktreeinclude copies the ignored files it names, never tracked or merely untracked ones, never over a file already there, never through a link', async t => {
  const { root, origin, data } = await repo(t);
  await writeFile(path.join(origin, '.worktreeinclude'), '.env\nsecret/\ntracked.txt\nnotignored.txt\nlinked.env\nout/\n');
  await writeFile(path.join(origin, '.env'), 'TOKEN=1\n');
  await mkdir(path.join(origin, 'secret', 'deep'), { recursive: true }); await writeFile(path.join(origin, 'secret', 'deep', 'a.json'), '{}');
  await writeFile(path.join(origin, 'debug.log'), 'ignored but not included\n');
  await writeFile(path.join(origin, 'notignored.txt'), 'untracked, not ignored\n');
  await writeFile(path.join(origin, 'tracked.txt'), 'changed in the origin\n');
  const outside = path.join(root, 'outside'); await mkdir(outside); await writeFile(path.join(outside, 'x.env'), 'outside\n');
  await symlink(path.join(outside, 'x.env'), path.join(origin, 'linked.env'));
  await mkdir(path.join(origin, 'out')); await writeFile(path.join(origin, 'out', 'x.env'), 'origin out\n');

  const made = await createChatWorktree({ directory: data, id: 'cp000001', cwd: origin });
  assert.equal(await readFile(path.join(made.path, '.env'), 'utf8'), 'TOKEN=1\n');
  assert.equal(await readFile(path.join(made.path, 'secret', 'deep', 'a.json'), 'utf8'), '{}');
  assert.equal(await exists(path.join(made.path, 'debug.log')), false, 'ignored but not included');
  assert.equal(await exists(path.join(made.path, 'notignored.txt')), false, 'included but not ignored');
  assert.equal(await readFile(path.join(made.path, 'tracked.txt'), 'utf8'), 'committed\n', 'a tracked file is left as the commit has it');
  assert.equal(await exists(path.join(made.path, 'linked.env')), false, 'a link is not followed');
  assert.deepEqual(made.copy.skipped.filter(item => item.reason === 'link').map(item => item.path), ['linked.env']);
  assert.equal(made.copy.copied, 3); // .env, secret/deep/a.json, out/x.env

  // Again into the same worktree: what is there is kept, a link in the worktree that leads out is refused.
  await writeFile(path.join(made.path, '.env'), 'mine\n');
  await rm(path.join(made.path, 'out'), { recursive: true });
  await symlink(outside, path.join(made.path, 'out'));
  const again = await copyIncluded(origin, made.path);
  assert.equal(await readFile(path.join(made.path, '.env'), 'utf8'), 'mine\n', 'never overwritten');
  assert.equal(await readFile(path.join(outside, 'x.env'), 'utf8'), 'outside\n', 'nothing written outside the worktree');
  assert.ok(again.skipped.some(item => item.path === 'out/x.env' && item.reason === 'outside'), JSON.stringify(again));
  assert.ok(again.kept >= 2);
});

test('.worktreeinclude caps: past the file count or the byte total the rest is skipped and said so; no .worktreeinclude, no copy', async t => {
  const { origin, data } = await repo(t);
  const plain = await createChatWorktree({ directory: data, id: 'cp000002', cwd: origin });
  assert.equal(plain.copy, undefined);
  await writeFile(path.join(origin, '.worktreeinclude'), 'big/\n');
  await mkdir(path.join(origin, 'big'));
  for (let i = 0; i < 5; i++) await writeFile(path.join(origin, 'big', `f${i}.bin`), Buffer.alloc(100));
  const made = await createChatWorktree({ directory: data, id: 'cp000003', cwd: origin });
  assert.equal(made.copy.copied, 5);
  await rm(path.join(made.path, 'big'), { recursive: true });
  const byCount = await copyIncluded(origin, made.path, { maxFiles: 2 });
  assert.equal(byCount.copied, 2); assert.equal(byCount.skipped.filter(item => item.reason === 'limit').length, 3);
  await rm(path.join(made.path, 'big'), { recursive: true });
  const byBytes = await copyIncluded(origin, made.path, { maxBytes: 250 });
  assert.equal(byBytes.copied, 2); assert.equal(byBytes.bytes, 200); assert.equal(byBytes.skipped.filter(item => item.reason === 'limit').length, 3);
});

test('the thread line of a new worktree says what .worktreeinclude copied, and only when there was something', async () => {
  const { worktreeLine } = await import('../apps/web/src/chat-worktree.ts');
  assert.equal(worktreeLine({ kind: 'worktree', phase: 'create', branch: 'ade/chat-1', entered: true, by: 'user' }).text, 'worktree에서 시작 (ade/chat-1)');
  assert.equal(worktreeLine({ kind: 'worktree', phase: 'create', branch: 'ade/chat-1', entered: true, by: 'user', copied: 3, copySkipped: 1 }).text, 'worktree에서 시작 (ade/chat-1), 파일 3개 복사, 1개 건너뜀');
  assert.match(worktreeLine({ kind: 'worktree', phase: 'create', branch: 'b', entered: true, copyError: 'x' }).text, /파일 복사 실패$/);
});
