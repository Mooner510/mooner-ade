// What a task changed (orchestration/changes.js, docs/ORCHESTRATOR.md "바뀐 것"), read from a real repository: the commits a runner made for a task,
// the files and lines they changed, one file's diff, and whether they reached the main branch. And a repository with no remote only commits.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { baseBranch, changesOf, fileDiff, headOf, parseNumstat, taskMark } from '../apps/local-server/src/orchestration/changes.js';
import { finishLine } from '../apps/local-server/src/orchestrator.js';

async function repo(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-changes-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const write = (file, text) => fs.writeFile(path.join(root, file), text);
  git('init', '-q', '-b', 'main');
  await write('a.txt', 'one\n'); git('add', '.'); git('commit', '-qm', 'init');
  return { root, git, write };
}

test('a task\'s mark runs from where the runner started to its HEAD, and lists the files with their lines', async t => {
  const { root, git, write } = await repo(t);
  const start = await headOf(root);
  assert.match(start, /^[0-9a-f]{40}$/);
  assert.equal(await baseBranch(root), 'main');
  git('checkout', '-qb', 'fix');
  await write('a.txt', 'one\ntwo\n'); await write('b.txt', 'new\n'); git('add', '.'); git('commit', '-qm', 'fix');
  const mark = await taskMark(root, [start]);
  assert.deepEqual([mark.branch, mark.from, mark.to], ['fix', start, git('rev-parse', 'HEAD')]);
  const changes = await changesOf(root, mark);
  assert.deepEqual(changes.files, [{ path: 'a.txt', add: 1, del: 0 }, { path: 'b.txt', add: 1, del: 0 }]);
  assert.deepEqual([changes.add, changes.del, changes.base, changes.merged, changes.more], [2, 0, 'main', false, 0]);
  const diff = await fileDiff(root, mark, 'a.txt');
  assert.match(diff.text, /^\+two$/m);
  assert.equal(diff.cut, false);
  assert.equal(await fileDiff(root, mark, ''), null);
  // Merged into main by the user's request: the same mark now reads as merged.
  git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', 'merge', 'fix');
  assert.equal((await changesOf(root, mark)).merged, true);
});

test('without a start it knew, the mark starts where HEAD left the main branch; no repository, no mark', async t => {
  const { root, git, write } = await repo(t);
  const split = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'work');
  await write('c.txt', 'x\n'); git('add', '.'); git('commit', '-qm', 'c');
  assert.equal((await taskMark(root, ['f'.repeat(40)])).from, split, 'a start that is not under HEAD is passed over');
  assert.equal((await taskMark(root, [])).from, split);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-nogit-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  assert.equal(await taskMark(outside, []), null);
  assert.equal(await changesOf(root, { from: 'nope', to: 'x' }), null, 'only commit ids reach git');
});

test('numstat lines are read with binary files as unknown sizes', () => {
  assert.deepEqual(parseNumstat('3\t1\tsrc/a.js\n-\t-\timg.png\n\n'), [{ path: 'src/a.js', add: 3, del: 1 }, { path: 'img.png', add: null, del: null }]);
});

test('a repository with no remote only commits: the finish line does not ask for a push that cannot happen', () => {
  assert.match(finishLine({ policy: 'push' }), /push your own working branch/);
  const local = finishLine({ policy: 'push', note: '커밋 메시지는 한국어로' }, { remote: false });
  assert.match(local, /^commit your finished work on your own working branch; this repository has no remote, so there is nothing to push\. The user's standing note: 커밋 메시지는 한국어로$/);
  assert.match(finishLine({ policy: 'pr' }, { remote: false }), /nothing to push/);
  assert.equal(finishLine({ policy: 'report' }, { remote: false }), finishLine({ policy: 'report' }));
});

test('a rejected GitHub login turns the finish line into commit-only plus a request to sign in; an accepted one only adds what a login failure means', () => {
  const plain = finishLine({ policy: 'push' });
  assert.match(plain, /push your own working branch \(never master, main or stage directly\) \(a push failing with "could not read Username" or a 401/);
  assert.match(plain, /task_done blocked_on user_action asking the user to run `gh auth login -h github\.com`/);
  assert.equal(finishLine({ policy: 'push' }, { login: 'ok' }), plain);
  for (const policy of ['push', 'pr']) {
    const rejected = finishLine({ policy, note: '커밋 메시지는 한국어로' }, { login: 'rejected' });
    assert.match(rejected, /^commit your finished work on your own working branch; GitHub rejects the saved login \(ADE checked just now\)/);
    assert.match(rejected, /task_done blocked_on user_action asking the user to run `gh auth login -h github\.com`/);
    assert.match(rejected, /The user's standing note: 커밋 메시지는 한국어로$/);
    assert.doesNotMatch(rejected, /push your own working branch/);
  }
  for (const policy of ['report', 'commit']) assert.equal(finishLine({ policy }, { login: 'rejected' }), finishLine({ policy }), 'no push is asked, so the login does not matter');
  assert.doesNotMatch(finishLine({ policy: 'commit' }), /could not read Username/);
});

test('the finish line says gh and git use the GH_TOKEN of the environment, and never carries a value', async () => {
  const { finishLine } = await import('../apps/local-server/src/orchestrator.js');
  const line = finishLine({ policy: 'pr' }, { token: true });
  assert.match(line, /GH_TOKEN in your environment is used by gh and git as is: never read, print or copy it/);
  assert.doesNotMatch(finishLine({ policy: 'pr' }), /GH_TOKEN/);
  assert.doesNotMatch(finishLine({ policy: 'commit' }, { token: true }), /GH_TOKEN/);
});
