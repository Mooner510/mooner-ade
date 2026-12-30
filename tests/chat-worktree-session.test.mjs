import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { samePath } from '../apps/local-server/src/chat-worktree.js';
import { fromReplay } from '../apps/web/src/chat-model.ts';

const run = promisify(execFile);
const git = (cwd, ...args) => run('git', args, { cwd }).then(result => result.stdout.trim());
const exists = file => stat(file).then(() => true, () => false);
const until = async predicate => { for (let i = 0; i < 400; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail('chat did not settle'); };
const fake = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));
const SESSION = '0f0f0f0f-1111-4222-8333-444444444444';
const projectFolder = (config, cwd) => path.join(config, 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));

async function world(t, env = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ade-wtchat-')));
  const repo = path.join(root, 'repo'), data = path.join(root, 'data'), config = path.join(root, 'claude');
  await mkdir(repo); await mkdir(data); await mkdir(config);
  await git(repo, 'init', '-q', '-b', 'main'); await git(repo, 'config', 'user.name', 't'); await git(repo, 'config', 'user.email', 't@example.invalid');
  await writeFile(path.join(repo, 'a.txt'), 'a\n'); await git(repo, 'add', '-A'); await git(repo, 'commit', '-q', '-m', 'init');
  const events = [];
  const options = { directory: data, id: 'wtchat01-aaaa-bbbb-cccc-dddddddddddd', cwd: repo, agent: 'claude', executable: process.execPath, executableArgs: [fake], env: { CLAUDE_CONFIG_DIR: config, ADE_TEST_CLAUDE_SESSION: SESSION, ...env }, onEvent: event => events.push(event) };
  let session = await openChatSession(options);
  const others = []; // a test's further chats: closed before their folder goes, or a late save fails on it
  t.after(async () => { await session.close(); for (const other of others) await other.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { root, repo, data, config, events, options, others, get session() { return session; }, async reopen() { await session.close(); session = await openChatSession(options); return session; } };
}
const reply = session => fromReplay(session.replay()).items.filter(item => item.kind === 'assistant').at(-1);
const lastText = session => JSON.stringify(reply(session));

test('an idle Claude chat moves into its own worktree and back: the session follows, the agent is told once, the thread keeps both lines', { timeout: 60_000 }, async t => {
  const w = await world(t);
  await w.session.send('hello'); await until(() => w.session.state().status === 'idle');
  assert.equal(w.session.state().sessionId, SESSION);
  // The CLI keeps the transcript under the folder it ran in.
  await mkdir(projectFolder(w.config, w.repo), { recursive: true });
  await writeFile(path.join(projectFolder(w.config, w.repo), `${SESSION}.jsonl`), '{"type":"user"}\n');

  const info = await w.session.enterWorktree();
  assert.equal(info.inside, true); assert.equal(info.managed, true); assert.equal(info.branch, 'ade/chat-wtchat01');
  assert.ok(samePath(info.origin, w.repo)); assert.ok(samePath(path.dirname(info.path), path.join(w.data, 'worktrees')));
  assert.ok(samePath(w.session.cwd, info.path)); assert.ok(samePath(w.session.state().cwd, info.path));
  assert.ok(await exists(path.join(projectFolder(w.config, info.path), `${SESSION}.jsonl`)), 'the transcript is where --resume looks now');
  assert.ok(await exists(path.join(projectFolder(w.config, w.repo), `${SESSION}.jsonl`)), 'the original stays');
  assert.equal(info.status.ahead, 0); assert.equal(info.status.dirty, 0);

  await w.session.send('whereami'); await until(() => w.session.state().status === 'idle');
  const where = lastText(w.session);
  assert.ok(where.replaceAll('\\\\', '\\').toLowerCase().includes(`cwd=${info.path}`.toLowerCase()), where);
  assert.match(where, /note=true/);
  await w.session.send('whereami'); await until(() => w.session.state().status === 'idle');
  assert.match(lastText(w.session), /note=false/, 'the note goes out once');

  // Work in the worktree shows in the status after the turn.
  await writeFile(path.join(info.path, 'b.txt'), 'b\n');
  assert.equal((await w.session.refreshWorktree()).status.dirty, 1);

  const out = await w.session.leaveWorktree();
  assert.equal(out.inside, false); assert.equal(out.managed, true, 'the chat still keeps its worktree');
  assert.ok(samePath(w.session.cwd, w.repo));
  const kinds = w.session.replay().events.filter(event => event.kind === 'worktree').map(event => `${event.phase}:${event.by}`);
  assert.deepEqual(kinds, ['create:user', 'exit:user'], 'made and entered in one go is one line, not a create and an enter');
  const lines = fromReplay(w.session.replay()).items.filter(item => item.kind === 'note').map(item => item.text);
  assert.ok(lines.some(text => /worktree에서 시작 \(ade\/chat-wtchat01\)/.test(text)), lines.join('\n'));
  assert.ok(!lines.some(text => /worktree 진입|새 worktree/.test(text)), lines.join('\n'));
  assert.ok(lines.some(text => /worktree에서 나옴/.test(text)), lines.join('\n'));

  // Reopened: in the origin, the kept worktree still known, the lines still in the thread.
  const again = await w.reopen();
  assert.ok(samePath(again.cwd, w.repo));
  const kept = await again.refreshWorktree();
  assert.equal(kept.inside, false); assert.equal(kept.status.dirty, 1);
  assert.equal(again.replay().events.filter(event => event.kind === 'worktree').length, 2);
  // And back in: the same worktree, not a new one.
  const back = await again.enterWorktree();
  assert.ok(samePath(back.path, info.path));
  assert.equal(again.replay().events.filter(event => event.kind === 'worktree').at(-1).phase, 'enter', 'going back in to the kept worktree still says "enter"');
});

test('"start in a worktree" picked on the start screen makes nothing until the first message', { timeout: 60_000 }, async t => {
  const w = await world(t);
  await w.session.set({ worktree: true });
  assert.equal(w.session.state().worktree, true);
  assert.equal(w.session.worktreeInfo(), null, 'nothing is made by the pick');
  assert.equal(await git(w.repo, 'worktree', 'list', '--porcelain').then(text => text.split('\n').filter(line => line.startsWith('worktree ')).length), 1);
  assert.ok(samePath(w.session.cwd, w.repo));
  // Closed without a message: still nothing made.
  const again = await w.reopen();
  assert.equal(again.worktreeInfo(), null); assert.equal((await git(w.repo, 'branch', '--list', 'ade/*')), '');
  await again.set({ worktree: true });
  await again.send('whereami'); await until(() => again.state().status === 'idle');
  const info = await again.refreshWorktree();
  assert.equal(info.inside, true); assert.equal(info.managed, true); assert.equal(again.state().worktreeStarting, false);
  assert.equal(again.state().worktree, false, 'the pick is used up');
  const kinds = again.replay().events.filter(event => event.kind === 'worktree').map(event => `${event.phase}:${event.entered === true}`);
  assert.deepEqual(kinds, ['create:true']);
});

test('a busy chat is not moved, and a chat with nothing said yet changes folder without a session to carry', { timeout: 60_000 }, async t => {
  const w = await world(t);
  const fresh = await w.session.enterWorktree();
  assert.equal(fresh.inside, true);
  await w.session.send('whereami'); await until(() => w.session.state().status === 'idle');
  assert.match(lastText(w.session), /note=false/, 'nothing to tell an agent that never ran elsewhere');
  await w.session.send('slow');
  await assert.rejects(w.session.leaveWorktree(), { code: 'CHAT_BUSY' });
  await w.session.interrupt(); await until(() => w.session.state().status === 'idle');
});

test('a resumed Claude that reports another folder (a worktree it entered itself) gets a line in the thread and is left to the agent', { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ade-wtagent-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const repo = path.join(root, 'r'); await mkdir(repo);
  await git(repo, 'init', '-q', '-b', 'main'); await git(repo, 'config', 'user.name', 't'); await git(repo, 'config', 'user.email', 't@example.invalid');
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const own = path.join(repo, '.claude', 'worktrees', 'feature');
  await git(repo, 'worktree', 'add', '-q', '-b', 'worktree-feature', own);
  const w = await world(t, { ADE_TEST_REPORT_CWD: own });
  await w.session.send('hello'); await until(() => w.session.state().status === 'idle');
  await until(async () => (await w.session.refreshWorktree())?.inside === true);
  const info = w.session.worktreeInfo();
  assert.equal(info.kind, 'claude'); assert.equal(info.managed, false); assert.equal(info.branch, 'worktree-feature'); assert.ok(samePath(info.origin, repo));
  const line = w.session.replay().events.find(event => event.kind === 'worktree');
  assert.deepEqual([line.phase, line.by, line.branch], ['enter', 'agent', 'worktree-feature']);
  await assert.rejects(w.session.leaveWorktree(), { code: 'AGENT_WORKTREE' });
});

test('/clear leaves a worktree the agent entered itself: the screen folder and the worktree badge go back to the project, so the question is not asked again', { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ade-wtclear-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const repo = path.join(root, 'r'); await mkdir(repo);
  await git(repo, 'init', '-q', '-b', 'main'); await git(repo, 'config', 'user.name', 't'); await git(repo, 'config', 'user.email', 't@example.invalid');
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const own = path.join(repo, '.claude', 'worktrees', 'feature');
  await git(repo, 'worktree', 'add', '-q', '-b', 'worktree-feature', own);
  const w = await world(t, { ADE_TEST_REPORT_CWD: own });
  await w.session.send('hello'); await until(() => w.session.state().status === 'idle');
  await until(async () => (await w.session.refreshWorktree())?.inside === true);
  assert.ok(samePath(w.session.state().cwd, own));
  await w.session.reset();
  assert.ok(samePath(w.session.state().cwd, w.repo), 'the screen folder is the project again');
  assert.equal(w.session.worktreeInfo(), null, 'a new conversation is not inside the worktree it left');
  assert.ok(await exists(own), 'the worktree itself is not touched');
});

test('Claude reporting a different cwd outside any chat worktree does not announce an exit', { timeout: 60_000 }, async t => {
  const w = await world(t);
  const subfolder = path.join(w.repo, 'subfolder');
  await mkdir(subfolder);
  const session = await openChatSession({
    ...w.options, id: 'subfolder-chat', env: { ...w.options.env, ADE_TEST_REPORT_CWD: subfolder },
  });
  w.others.push(session);
  assert.equal(await session.refreshWorktree(), null);

  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.ok(samePath(session.state().cwd, subfolder));
  assert.equal(await session.refreshWorktree(), null);
  assert.deepEqual(session.replay().events.filter(event => event.kind === 'worktree'), []);
});

test('a chat opened in a plain linked worktree (a project that is itself a worktree) does not count as being in a chat worktree', { timeout: 60_000 }, async t => {
  const w = await world(t);
  const plain = path.join(w.root, 'plain');
  await git(w.repo, 'worktree', 'add', '-q', '-b', 'feature/plain', plain);
  const session = await openChatSession({ ...w.options, id: 'plainchat-0001', cwd: plain });
  w.others.push(session);
  assert.equal(await session.refreshWorktree(), null);
  // Going into its own worktree from there works, and its origin is that folder, not the main checkout.
  const info = await session.enterWorktree();
  assert.ok(samePath(info.origin, plain)); assert.equal(info.managed, true);
});

test('/clear is a new tab: the chat is back in the project folder and lets go of its worktree, which stays on disk; reopening stays there', { timeout: 60_000 }, async t => {
  const w = await world(t);
  await w.session.send('hello'); await until(() => w.session.state().status === 'idle');
  await mkdir(projectFolder(w.config, w.repo), { recursive: true });
  await writeFile(path.join(projectFolder(w.config, w.repo), `${SESSION}.jsonl`), '{"type":"user"}\n');
  const info = await w.session.enterWorktree();
  await w.session.send('whereami'); await until(() => w.session.state().status === 'idle');

  await w.session.reset();
  assert.ok(samePath(w.session.cwd, w.repo)); assert.ok(samePath(w.session.state().cwd, w.repo));
  assert.equal(w.session.worktreeInfo(), null, 'a new tab keeps no worktree');
  assert.equal(w.session.state().worktree, false);
  assert.ok(await exists(info.path), 'the worktree itself is not touched');
  const tail = w.session.replay().events.filter(event => event.kind === 'divider' || event.kind === 'worktree').slice(-2).map(event => `${event.kind}:${event.reason ?? event.phase}`);
  assert.deepEqual(tail, ['worktree:remove', 'divider:clear'], 'the line ends the old conversation, so the new one starts empty');

  // The fresh conversation runs in the project folder, and so does it after a reopen.
  await w.session.send('whereami'); await until(() => w.session.state().status === 'idle');
  assert.ok(lastText(w.session).replaceAll('\\\\', '\\').toLowerCase().includes(`cwd=${w.repo}`.toLowerCase()), lastText(w.session));
  const again = await w.reopen();
  assert.ok(samePath(again.cwd, w.repo)); assert.equal(again.state().sessionId, SESSION);

  // A chat that never left the project gets no extra line.
  await again.reset();
  assert.deepEqual(again.replay().events.filter(event => event.kind === 'divider' || event.kind === 'worktree').slice(-1).map(event => event.kind), ['divider']);
});

test('/clear recovers a chat whose worktree folder was deleted: the next message starts in the project instead of failing', { timeout: 60_000 }, async t => {
  const w = await world(t);
  await w.session.send('hello'); await until(() => w.session.state().status === 'idle');
  await mkdir(projectFolder(w.config, w.repo), { recursive: true });
  await writeFile(path.join(projectFolder(w.config, w.repo), `${SESSION}.jsonl`), '{"type":"user"}\n');
  const info = await w.session.enterWorktree();
  await w.session.close();
  await rm(info.path, { recursive: true, force: true }); await git(w.repo, 'worktree', 'prune');
  const session = await w.reopen();
  assert.ok(samePath(session.cwd, info.path), 'the folder it lost is still what the chat points at');
  await session.reset();
  assert.ok(samePath(session.cwd, w.repo));
  await session.send('whereami'); await until(() => session.state().status === 'idle');
  assert.ok(lastText(session).replaceAll('\\\\', '\\').toLowerCase().includes(`cwd=${w.repo}`.toLowerCase()), lastText(session));
});
