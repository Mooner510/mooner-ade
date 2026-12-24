// The desk's bundle (docs/DESK.md "모음 브랜치") on real git repositories in a temporary folder.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createBundles } from '../apps/local-server/src/desk/bundle.js';
import { createChatWorktree, detectWorktree } from '../apps/local-server/src/chat-worktree.js';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
async function rig(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-bundle-'))), root = path.join(dir, 'repo'), directory = path.join(dir, 'data');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(root); await fs.mkdir(directory); git(root, 'init', '-q', '-b', 'main'); git(root, 'config', 'user.name', 'T'); git(root, 'config', 'user.email', 't@example.com');
  await fs.writeFile(path.join(root, 'a.txt'), 'one\ntwo\nthree\n'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'first');
  let data = {}; const bundles = createBundles({ load: async () => structuredClone(data), save: async next => { data = next; } });
  const ports = { allocate: async () => null };
  const work = async (id, base) => detectWorktree((await createChatWorktree({ directory, id, cwd: root, base, ports })).path); // read as the desk reads it (host.js landed)
  const commit = async (tree, name, text) => { await fs.writeFile(path.join(tree.path, name), text); git(tree.path, 'add', '-A'); git(tree.path, 'commit', '-qm', name); };
  return { dir, root, directory, bundles, work, commit };
}

// Each has a repository of its own, so they run side by side.
describe('the bundle', { concurrency: true }, () => {
test('finished chats go into one branch; the checkout the user works in is not touched', async t => {
  const r = await rig(t), bundle = await r.bundles.ensure(r.root, r.directory);
  assert.equal((await r.bundles.ensure(r.root, r.directory)).branch, bundle.branch);
  const [one, two] = [await r.work('11111111', bundle.branch), await r.work('22222222', bundle.branch)];
  assert.equal((await r.bundles.take(r.root, r.directory, one, '아직')).state, 'none');
  await r.commit(one, 'b.txt', 'b\n'); await r.commit(two, 'c.txt', 'c\n');
  assert.deepEqual([(await r.bundles.take(r.root, r.directory, one, '첫째')).state, (await r.bundles.take(r.root, r.directory, two, '둘째')).state], ['merged', 'merged']);
  assert.deepEqual((await fs.readdir(bundle.path)).filter(name => name.endsWith('.txt')).sort(), ['a.txt', 'b.txt', 'c.txt']);
  assert.deepEqual((await r.bundles.list())[r.root].merged.map(item => item.title), ['첫째', '둘째']);
  assert.deepEqual([git(r.root, 'status', '--porcelain'), git(r.root, 'rev-parse', '--abbrev-ref', 'HEAD')], ['', 'main']);
});

test('uncommitted work and a conflict are told, and the bundle stays clean', async t => {
  const r = await rig(t), bundle = await r.bundles.ensure(r.root, r.directory), [one, two] = [await r.work('11111111', bundle.branch), await r.work('22222222', bundle.branch)];
  await r.commit(one, 'a.txt', 'ONE\ntwo\nthree\n'); await r.bundles.take(r.root, r.directory, one, '첫째');
  await fs.writeFile(path.join(two.path, 'a.txt'), 'uno\ntwo\nthree\n');
  assert.deepEqual(await r.bundles.take(r.root, r.directory, two, '둘째'), { state: 'dirty', branch: bundle.branch, files: 1 });
  git(two.path, 'commit', '-qam', 'uno');
  assert.deepEqual(await r.bundles.take(r.root, r.directory, two, '둘째'), { state: 'conflict', branch: bundle.branch, files: ['a.txt'] });
  assert.equal(git(bundle.path, 'status', '--porcelain'), '');
  // The chat merges the bundle into its own worktree and solves it there; then it goes in.
  try { git(two.path, 'merge', bundle.branch); } catch { /* the conflict */ }
  await r.commit(two, 'a.txt', 'ONE uno\ntwo\nthree\n');
  assert.equal((await r.bundles.take(r.root, r.directory, two, '둘째')).state, 'merged');
  assert.match(await fs.readFile(path.join(bundle.path, 'a.txt'), 'utf8'), /^ONE uno/);
});

test('a chat that does not commit: its files are committed for it without running a hook, and a conflict is left marked in its folder', async t => {
  const r = await rig(t), bundle = await r.bundles.ensure(r.root, r.directory), [one, two] = [await r.work('11111111', bundle.branch), await r.work('22222222', bundle.branch)], ran = path.join(r.dir, 'ran');
  for (const hook of ['pre-commit', 'post-commit', 'prepare-commit-msg']) await fs.writeFile(path.join(r.root, '.git/hooks', hook), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  await fs.writeFile(path.join(one.path, 'a.txt'), 'ONE\ntwo\nthree\n'); await fs.writeFile(path.join(one.path, 'new.txt'), 'n\n');
  assert.equal((await r.bundles.take(r.root, r.directory, one, '첫째 일', { commit: true })).state, 'merged');
  assert.equal(git(one.path, 'log', '-1', '--format=%s'), '첫째 일');
  assert.equal((await r.bundles.take(r.root, r.directory, one, '질문', { commit: true })).state, 'none'); // nothing changed: no empty commit
  await fs.writeFile(path.join(two.path, 'a.txt'), 'uno\ntwo\nthree\n');
  const clash = await r.bundles.take(r.root, r.directory, two, '둘째', { commit: true });
  assert.deepEqual([clash.state, clash.files, clash.open], ['conflict', ['a.txt'], undefined]);
  await r.bundles.meet(two, clash.branch);
  assert.match(await fs.readFile(path.join(two.path, 'a.txt'), 'utf8'), /^<<<<<<< /);
  assert.equal((await r.bundles.take(r.root, r.directory, two, '둘째', { commit: true })).open, true); // the marks are still there: nothing is committed
  await fs.writeFile(path.join(two.path, 'a.txt'), 'ONE uno\ntwo\nthree\n');
  assert.equal((await r.bundles.take(r.root, r.directory, two, '둘째', { commit: true })).state, 'merged');
  assert.match(await fs.readFile(path.join(bundle.path, 'a.txt'), 'utf8'), /^ONE uno/);
  await assert.rejects(fs.stat(ran), { code: 'ENOENT' });
});

test('once its work is in the base branch the next work starts a new bundle; a folder without git has none', async t => {
  const r = await rig(t), bundle = await r.bundles.ensure(r.root, r.directory), one = await r.work('11111111', bundle.branch);
  await r.commit(one, 'b.txt', 'b\n'); await r.bundles.take(r.root, r.directory, one, '첫째');
  assert.equal((await r.bundles.ensure(r.root, r.directory)).branch, bundle.branch);
  git(r.root, 'merge', '-q', '--no-ff', '--no-edit', bundle.branch);
  // A correction of merged work goes into the next bundle, and a branch that did not start from a bundle into none.
  await r.commit(one, 'd.txt', 'd\n'); const again = await r.bundles.take(r.root, r.directory, one, '정정');
  assert.equal(again.state, 'merged'); assert.notEqual(again.branch, bundle.branch);
  const users = await r.work('33333333', 'main'); await r.commit(users, 'e.txt', 'e\n');
  assert.equal((await r.bundles.take(r.root, r.directory, users, '따로')).state, 'none');
  await fs.mkdir(path.join(r.dir, 'plain')); assert.equal(await r.bundles.ensure(path.join(r.dir, 'plain'), r.directory), null);
});

test('the user takes what is ready into their own folder; the next work goes on from it', async t => {
  const r = await rig(t), bundle = await r.bundles.ensure(r.root, r.directory), [one, two] = [await r.work('11111111', bundle.branch), await r.work('22222222', bundle.branch)];
  await assert.rejects(r.bundles.bring(r.root), { code: 'NOT_FOUND' });
  await r.commit(one, '한글 이름.txt', 'b\n'); const taken = await r.bundles.take(r.root, r.directory, one, '첫째');
  assert.deepEqual([taken.changes.files, taken.changes.count, taken.changes.add], [[{ path: '한글 이름.txt', status: 'A', add: 1, del: 0 }], 1, 1]);
  await fs.writeFile(path.join(r.root, 'a.txt'), 'mine\n');
  await assert.rejects(r.bundles.bring(r.root), error => error.code === 'ORIGIN_DIRTY' && /커밋하지 않은 변경.*a\.txt/.test(error.message));
  assert.equal(await fs.readFile(path.join(r.root, 'a.txt'), 'utf8'), 'mine\n');
  git(r.root, 'commit', '-qam', 'mine');
  assert.deepEqual(await r.bundles.bring(r.root), { branch: bundle.branch, into: 'main', count: 1 });
  assert.equal(await fs.readFile(path.join(r.root, '한글 이름.txt'), 'utf8'), 'b\n');
  assert.deepEqual((await r.bundles.list())[r.root].merged, []);
  // A chat that still worked on the old one: its work is not lost, and the new bundle has what the user did meanwhile.
  await r.commit(two, 'c.txt', 'c\n'); const later = await r.bundles.take(r.root, r.directory, two, '둘째'), next = (await r.bundles.list())[r.root];
  assert.deepEqual([later.state, later.changes.files.map(file => file.path)], ['merged', ['c.txt']]);
  assert.notEqual(next.branch, bundle.branch); assert.equal(await fs.readFile(path.join(next.path, 'a.txt'), 'utf8'), 'mine\n');
});

test('what overlaps with the user\'s own change is not forced in, and a bundle ended early does not lose a running chat\'s work', async t => {
  const r = await rig(t), bundle = await r.bundles.ensure(r.root, r.directory), [one, two] = [await r.work('11111111', bundle.branch), await r.work('22222222', bundle.branch)];
  await r.commit(one, 'a.txt', 'ONE\ntwo\nthree\n'); await r.bundles.take(r.root, r.directory, one, '첫째');
  await fs.writeFile(path.join(r.root, 'a.txt'), 'mine\ntwo\nthree\n'); git(r.root, 'commit', '-qam', 'mine');
  await assert.rejects(r.bundles.bring(r.root), error => error.code === 'MERGE_CONFLICT' && /겹쳐/.test(error.message));
  assert.deepEqual([git(r.root, 'status', '--porcelain'), (await r.bundles.list())[r.root].merged.length, await r.bundles.checkedOut(r.root)], ['', 1, 'main']);
  await r.bundles.retire(r.root); await r.commit(two, 'c.txt', 'c\n');
  assert.equal((await r.bundles.take(r.root, r.directory, two, '둘째')).state, 'merged');
  assert.deepEqual((await r.bundles.list())[r.root].merged.map(item => item.title), ['둘째']);
});
});
