// When a runner's work is over (apps/local-server/src/orchestration/lifecycle.js): it ends instead of resting, unless something comes back to it,
// and its own worktree goes with it unless it holds work that would be lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { IDLE_DONE_MS, keepReason, worktreeVerdict } from '../apps/local-server/src/orchestration/lifecycle.js';
import { createChatWorktree, detectWorktree, readOwnWorktree, worktreeStatus, writeOwnWorktree } from '../apps/local-server/src/chat-worktree.js';
import { tidyChatWorktree } from '../apps/local-server/src/chat-worktree-routes.js';
import { orchRig } from './orchestration-helpers.mjs';

test('a runner with nothing to come back to ends; pinned, an open task, a plan or a queued message keep it resting', () => {
  const tasks = [{ id: 't-done', status: 'done' }, { id: 't-wait', status: 'waiting' }, { id: 't-next', status: 'active', nextRunner: 'runner-planned' }, { id: 't-old', status: 'done', nextRunner: 'runner-old' }];
  assert.equal(keepReason({ id: 'runner-a', taskId: 't-done' }, { tasks }), null);
  assert.equal(keepReason({ id: 'runner-a' }, { tasks }), null, 'no task at all');
  assert.equal(keepReason({ id: 'runner-a', taskId: 'gone' }, { tasks }), null, 'its task was removed since');
  assert.equal(keepReason({ id: 'runner-a', taskId: 't-done', keep: true }, { tasks }), 'pinned');
  assert.equal(keepReason({ id: 'runner-a', taskId: 't-wait' }, { tasks }), 'task-open', 'it waits for the user\'s decision or a merge');
  assert.equal(keepReason({ id: 'runner-planned', taskId: 't-done' }, { tasks }), 'planned');
  assert.equal(keepReason({ id: 'runner-old', taskId: 't-done' }, { tasks }), null, 'a plan on a closed task is no plan');
  assert.equal(keepReason({ id: 'runner-queued-1', taskId: 't-done' }, { tasks, queued: ['runner-q'] }), 'queued', 'a queued message names it by the start of its id');
  assert.equal(keepReason({ id: 'runner-a', taskId: 't-done' }, { tasks, queued: ['run'] }), null, 'fewer than four characters name nobody');
  assert.equal(keepReason({ id: 'runner-a', adopted: true }, { tasks }), 'adopted', 'the user\'s own chat is never ended by ADE');
});

test('a worktree is removed only when nothing in it would be lost', () => {
  assert.deepEqual(worktreeVerdict({ exists: false }), { gone: true });
  assert.deepEqual(worktreeVerdict({ exists: true, dirty: 0 }, 0), { remove: true });
  assert.match(worktreeVerdict({ exists: true, dirty: 3 }, 0).keep, /커밋하지 않은 변경 3개/);
  assert.match(worktreeVerdict({ exists: true, dirty: 0 }, 2).keep, /푸시도 병합도 안 된 커밋 2개/);
  assert.match(worktreeVerdict({ exists: true, dirty: 0, midMerge: true }, 0).keep, /합치는 중/);
  assert.match(worktreeVerdict({ exists: true, dirty: 0 }, Infinity).keep, /확인하지 못해/, 'when git cannot tell, nothing is removed on a guess');
});

const run = promisify(execFile);
const git = (cwd, ...args) => run('git', args, { cwd }).then(result => result.stdout.trim());
const exists = file => stat(file).then(() => true, () => false);

// A repository with a remote, and a closed runner chat that owns a worktree made from it and still rests inside it.
async function setup(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ade-tidy-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const origin = path.join(root, 'repo'), remote = path.join(root, 'remote.git'), data = path.join(root, 'data');
  await mkdir(origin, { recursive: true }); await mkdir(data);
  await git(root, 'init', '-q', '--bare', remote);
  await git(origin, 'init', '-q', '-b', 'main');
  await git(origin, 'config', 'user.name', 'test'); await git(origin, 'config', 'user.email', 'test@example.invalid');
  await writeFile(path.join(origin, 'a.txt'), 'one\n');
  await git(origin, 'add', '-A'); await git(origin, 'commit', '-q', '-m', 'init');
  await git(origin, 'remote', 'add', 'origin', remote); await git(origin, 'push', '-q', 'origin', 'main');
  const id = 'runner-chat', chatRoot = path.join(data, 'chat', id);
  const own = await createChatWorktree({ directory: data, id, cwd: origin });
  await mkdir(chatRoot, { recursive: true }); await writeOwnWorktree(chatRoot, own);
  await git(own.path, 'config', 'user.name', 'test'); await git(own.path, 'config', 'user.email', 'test@example.invalid');
  // The chat as the worktree routes see it: what it keeps (its ownership record), moving out of the worktree, forgetting it.
  const seen = { opened: 0, closed: 0, left: false, forgot: null };
  const chat = {
    async refreshWorktree() {
      const kept = await readOwnWorktree(chatRoot), found = kept && await detectWorktree(kept.path);
      return found ? { ...found, base: kept.base, inside: !seen.left, managed: true, status: await worktreeStatus({ ...found, base: kept.base }) } : null;
    },
    async leaveWorktree() { seen.left = true; },
    async forgetWorktree(details) { seen.forgot = details; await writeOwnWorktree(chatRoot, null); },
  };
  const project = { directory: data, chats: new Map(), mutation: work => work() };
  const hooks = { open: async () => { seen.opened++; project.chats.set(id, chat); }, close: async () => { seen.closed++; project.chats.delete(id); } };
  return { origin, own, id, chatRoot, project, hooks, seen, tidy: () => tidyChatWorktree(project, id, hooks) };
}

test('an ended runner\'s worktree with nothing new is removed: its conversation moves out first and its branch goes', async t => {
  const s = await setup(t);
  const done = await s.tidy();
  assert.deepEqual([done.removed, done.branchDeleted, done.branch], [true, true, s.own.branch]);
  assert.equal(await exists(s.own.path), false, 'the folder is gone');
  assert.equal(await git(s.origin, 'branch', '--list', s.own.branch), '', 'and its branch');
  assert.deepEqual([s.seen.left, s.seen.opened, s.seen.closed], [true, 1, 1], 'the chat left the worktree (its transcript follows it) and was closed again');
  assert.equal(await readOwnWorktree(s.chatRoot), null, 'the chat no longer keeps a worktree');
  assert.deepEqual(await s.tidy(), { none: true }, 'a second look finds nothing');
});

test('uncommitted changes or unpushed commits keep the worktree, with the reason; once pushed it goes and the branch stays', async t => {
  const s = await setup(t);
  await writeFile(path.join(s.own.path, 'wip.txt'), 'half done\n');
  const dirty = await s.tidy();
  assert.match(dirty.kept, /커밋하지 않은 변경 1개/);
  assert.equal(await exists(s.own.path), true);
  assert.equal(s.seen.opened, 0, 'deciding to keep it opens no chat');

  await git(s.own.path, 'add', '-A'); await git(s.own.path, 'commit', '-q', '-m', 'work');
  const unpushed = await s.tidy();
  assert.match(unpushed.kept, /푸시도 병합도 안 된 커밋 1개/);
  assert.deepEqual([unpushed.path, unpushed.branch], [s.own.path, s.own.branch]);

  await git(s.own.path, 'push', '-q', 'origin', s.own.branch);
  const pushed = await s.tidy();
  assert.deepEqual([pushed.removed, pushed.branchDeleted], [true, false], 'the pushed branch is not merged yet: git keeps it');
  assert.equal(await exists(s.own.path), false);
  assert.notEqual(await git(s.origin, 'branch', '--list', s.own.branch), '', 'its commits are still on the branch');
});

test('commits merged into the branch the repository has checked out count as kept', async t => {
  const s = await setup(t);
  await writeFile(path.join(s.own.path, 'feature.txt'), 'x\n');
  await git(s.own.path, 'add', '-A'); await git(s.own.path, 'commit', '-q', '-m', 'feature');
  await git(s.origin, 'merge', '-q', '--no-ff', '-m', 'merge', s.own.branch);
  const done = await s.tidy();
  assert.deepEqual([done.removed, done.branchDeleted], [true, true]);
});

test('a link in the worktree to another folder (node_modules pointed at another checkout) goes, never what it points to', async t => {
  const s = await setup(t), other = path.join(path.dirname(s.origin), 'other-checkout', 'node_modules');
  await mkdir(path.join(other, 'pkg'), { recursive: true }); await writeFile(path.join(other, 'pkg', 'index.js'), 'kept\n');
  await writeFile(path.join(s.own.path, '.gitignore'), 'node_modules\n');
  await git(s.own.path, 'add', '-A'); await git(s.own.path, 'commit', '-q', '-m', 'ignore'); await git(s.own.path, 'push', '-q', 'origin', s.own.branch);
  await mkdir(path.join(s.own.path, 'apps'), { recursive: true });
  await symlink(other, path.join(s.own.path, 'node_modules'), 'junction');
  await symlink(other, path.join(s.own.path, 'apps', 'node_modules'), 'junction');
  const done = await s.tidy();
  assert.equal(done.removed, true);
  assert.equal(await exists(s.own.path), false);
  assert.equal(await readFile(path.join(other, 'pkg', 'index.js'), 'utf8'), 'kept\n', 'git on Windows follows a junction and would have emptied it');
});

test('a worktree folder that is already gone is forgotten without opening the chat', async t => {
  const s = await setup(t);
  await git(s.origin, 'worktree', 'remove', '--force', s.own.path);
  assert.deepEqual(await s.tidy(), { gone: true });
  assert.equal(await readOwnWorktree(s.chatRoot), null);
  assert.equal(s.seen.opened, 0);
});

// ---- the orchestrator's side: runners.js with lifecycle.js ----
const stateOf = async (r, id) => (await r.store.ledger(r.entry.id)).runners.find(item => item.id === id)?.state;
async function finish(r, runner, report = { status: 'done', summary: '끝' }) {
  await (await r.runnerCall(r, runner))('task_done', { check: [], ...report });
  r.runners.onChatEvent('p-allowed', runner, { kind: 'result', status: 'success', costUsd: 0.1, seq: 1, at: r.now() });
}

test('a runner that finished its task ends at once: off the board, its session closed, its conversation kept, and continued later', async t => {
  const r = await orchRig(t);
  const one = await r.call('runner_start', { project: r.allowed, task: '로그인 고치기', new_task: { title: '로그인' } });
  const chat = r.projects.get('p-allowed').chats.get(one.runner);
  await finish(r, one.runner);
  await r.until(async () => await stateOf(r, one.runner) === 'archived');
  assert.deepEqual(chat.closed, { forget: false }, 'the session ends, the conversation stays on disk');
  await r.until(() => r.tidied.includes(one.runner));
  const seen = await r.call('overview');
  assert.deepEqual([seen.runners.length, seen.archived], [0, 1], 'nothing of it left on the orchestrator\'s list');
  assert.ok((await r.store.readJournal(r.entry.id)).some(line => line.kind === 'runner_close' && line.runner === one.runner && line.state === 'archived' && line.by === 'done'));
  await r.fire();
  assert.match(r.chat.sent.map(item => item.text).join('\n'), /and ended the runner \(its conversation is kept: runner_send continues it\)/);

  // Reopened: the finished task goes on with the same runner and the same conversation.
  const again = await r.call('runner_send', { runner: one.runner, message: '병합해 줘', task_id: one.task, steps: ['병합'] });
  assert.deepEqual([again.status, await stateOf(r, one.runner)], ['sent', 'live']);
  assert.match(r.projects.get('p-allowed').chats.get(one.runner).sent.at(-1).text, /병합해 줘/);
});

test('a runner whose task still waits, and a pinned one rest instead; they end once that is over', async t => {
  const r = await orchRig(t);
  const waits = await r.call('runner_start', { project: r.allowed, task: 'PR 열기', new_task: { title: 'PR' } });
  const pinned = await r.call('runner_start', { project: r.allowed, task: '조사', new_task: { title: '조사' } });
  await r.call('runner_set', { runner: pinned.runner, keep: true });
  await finish(r, waits.runner, { status: 'done', summary: 'PR을 열었다', blocked_on: { kind: 'user_decision', what: 'PR #1 병합?', summary: '병합하면 반영된다', detail: '시험 통과, 화면 확인함', options: [{ label: '병합' }, { label: '나중에' }] } });
  await finish(r, pinned.runner);
  await r.until(async () => await stateOf(r, waits.runner) === 'parked' && await stateOf(r, pinned.runner) === 'parked');
  const board = await r.route('orch/board', { id: r.entry.id });
  assert.equal(board.runners.find(item => item.id === pinned.runner).keep, true, 'the board can say it is pinned');

  await r.runners.sweep({ wait: true });
  assert.deepEqual([await stateOf(r, waits.runner), await stateOf(r, pinned.runner)], ['parked', 'parked'], 'nothing changed: they still rest');
  await r.call('task_upsert', { task: waits.task, status: 'done', summary: '병합했다', outcome: '병합됨', check: [] });
  await r.call('runner_set', { runner: pinned.runner, keep: false });
  await r.runners.sweep({ wait: true });
  assert.deepEqual([await stateOf(r, waits.runner), await stateOf(r, pinned.runner)], ['archived', 'archived']);
  assert.deepEqual((await r.store.readJournal(r.entry.id)).filter(line => line.kind === 'runner_close' && line.by === 'ended').map(line => line.runner).sort(), [waits.runner, pinned.runner].sort());
});

test('what an older version left: runners resting after their task closed end on the first sweep; a done runner left live ends after a while idle', async t => {
  const r = await orchRig(t);
  const old = await r.call('runner_start', { project: r.allowed, task: '옛 일', new_task: { title: '옛 일' } });
  const idle = await r.call('runner_start', { project: r.allowed, task: '둘째', new_task: { title: '둘째' } });
  // As an older version left them: parked with its task long closed, and live after reporting done (its turn's end did not park it).
  await r.call('task_upsert', { task: old.task, status: 'done', summary: '끝', outcome: '끝남', check: [] });
  await r.store.mutate(r.entry.id, ledger => { ledger.runners.find(item => item.id === old.runner).state = 'parked'; });
  await (await r.runnerCall(r, idle.runner))('task_done', { check: [], status: 'done', summary: '끝' });
  r.tidyAnswer.set(old.runner, { kept: '커밋하지 않은 변경 2개가 있어 남겨 두었어요', path: '/w', branch: 'ade/chat-x' });
  await r.runners.sweep({ wait: true });
  assert.equal(await stateOf(r, old.runner), 'archived');
  assert.equal(await stateOf(r, idle.runner), 'live', 'it only just reported');
  const kept = (await r.route('orch/board', { id: r.entry.id })).runners.find(item => item.id === old.runner);
  assert.deepEqual(kept.worktreeKept, { why: '커밋하지 않은 변경 2개가 있어 남겨 두었어요', path: '/w', branch: 'ade/chat-x' }, 'the board says why its folder stayed');
  r.tick(IDLE_DONE_MS + 1000);
  await r.runners.sweep({ wait: true });
  assert.equal(await stateOf(r, idle.runner), 'archived');
  // A kept worktree is looked at again later (it may be pushed by now), not on every sweep.
  const looks = r.tidied.filter(id => id === old.runner).length;
  await r.runners.sweep({ wait: true });
  assert.equal(r.tidied.filter(id => id === old.runner).length, looks);
  r.tidyAnswer.set(old.runner, { removed: true, branch: 'ade/chat-x', branchDeleted: false });
  r.tick(3_600_000); await r.runners.sweep({ wait: true });
  assert.equal((await r.route('orch/board', { id: r.entry.id })).runners.find(item => item.id === old.runner).worktreeKept, undefined);
});

// Seen on a real ledger: a runner's three task_done calls all fell in a server restart, so its turn ended with no report. Its orchestrator closed the task
// itself, and the runner stayed live for two days, holding a place; once the closed task was removed, the board showed it as a card of its own, waiting.
test('a runner whose turn ended with no task_done ends too once its task is closed or gone; one whose task is still open stays', async t => {
  const r = await orchRig(t);
  const lost = await r.call('runner_start', { project: r.allowed, task: '보고 못 함', new_task: { title: '보고 못 함' } });
  const open = await r.call('runner_start', { project: r.allowed, task: '아직 열림', new_task: { title: '아직 열림' } });
  const gone = await r.call('runner_start', { project: r.allowed, task: '지워질 일', new_task: { title: '지워질 일' } });
  const project = r.projects.get('p-allowed');
  for (const id of [lost.runner, open.runner, gone.runner]) r.runners.onChatEvent('p-allowed', id, project.chats.get(id).answer('끝냈지만 task_done이 거절됐다'));
  await r.settled();
  await r.call('task_upsert', { task: lost.task, status: 'done', summary: '러너 대신 닫음', outcome: '끝남', check: [] });
  await r.call('task_upsert', { task: gone.task, status: 'done', summary: '끝', outcome: '끝남', check: [] });
  await r.ledger.remove(r.entry.id, { tasks: [gone.task] }); // the user's 끝난 작업 모두 지우기
  await r.runners.sweep({ wait: true });
  assert.deepEqual([await stateOf(r, lost.runner), await stateOf(r, open.runner), await stateOf(r, gone.runner)], ['live', 'live', 'live'], 'it only just ended its turn');
  r.tick(IDLE_DONE_MS + 1000);
  await r.runners.sweep({ wait: true });
  assert.equal(await stateOf(r, lost.runner), 'archived', 'its task was closed for it');
  assert.equal(await stateOf(r, gone.runner), 'archived', 'its closed task was removed since');
  assert.equal(await stateOf(r, open.runner), 'live', 'its task is still open: the orchestrator is reminded of it, the runner is not ended');
  const closed = (await r.store.readJournal(r.entry.id)).filter(line => line.kind === 'runner_close' && line.by === 'idle').map(line => line.runner).sort();
  assert.deepEqual(closed, [lost.runner, gone.runner].sort());
});
