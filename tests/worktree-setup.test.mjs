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
  assert.equal(worktreeLine({ kind: 'worktree', phase: 'create', branch: 'ade/chat-1', entered: true, by: 'user', copied: 3, copySkipped: 1 }).text.replace(/\u2060/g, '').replace(/\u00a0/g, ' '), 'worktree에서 시작 (ade/chat-1), 파일 3개 복사, 1개 건너뜀'); // joiners keep each phrase on one line
  assert.match(worktreeLine({ kind: 'worktree', phase: 'create', branch: 'b', entered: true, copyError: 'x' }).text.replace(/\u2060/g, '').replace(/\u00a0/g, ' '), /파일 복사 실패$/);
});

// ---- the setup command (.ade/worktree.json) ----
import { approveSetup, readSetupConfig, setupApproval, setupHash } from '../apps/local-server/src/worktree-setup.js';
import { fileURLToPath } from 'node:url';

test('.ade/worktree.json: a string or a list of commands, unknown fields ignored, archive checked too, a bad file is an error not a throw', async t => {
  const { origin, data } = await repo(t);
  const write = text => mkdir(path.join(origin, '.ade'), { recursive: true }).then(() => writeFile(path.join(origin, '.ade', 'worktree.json'), text));
  assert.equal(await readSetupConfig(origin), null);
  await write(JSON.stringify({ setup: ' pnpm install ', other: 1 }));
  const one = await readSetupConfig(origin);
  assert.deepEqual(one.setup, ['pnpm install']); assert.deepEqual(one.archive, []);
  assert.equal(one.hash, setupHash(['pnpm install']));
  await write(JSON.stringify({ setup: ['pnpm install'] }));
  assert.equal((await readSetupConfig(origin)).hash, one.hash, 'a string and a one-item list are the same content');
  await write(JSON.stringify({ setup: ['a', 'b'], archive: 'docker compose down' }));
  const two = await readSetupConfig(origin);
  assert.deepEqual(two.setup, ['a', 'b']); assert.deepEqual(two.archive, ['docker compose down']); assert.notEqual(two.hash, one.hash);
  await write('{ not json'); assert.match((await readSetupConfig(origin)).error, /JSON/);
  await write(JSON.stringify({ setup: 3 })); assert.match((await readSetupConfig(origin)).error, /setup/);
  await write(JSON.stringify({ setup: ['ok'], archive: [1] })); assert.match((await readSetupConfig(origin)).error, /archive/);
  await write(JSON.stringify([])); assert.match((await readSetupConfig(origin)).error, /객체/);

  // Approvals: per project, by content.
  assert.deepEqual(await setupApproval(data, one.hash), { approved: false, changed: false });
  await approveSetup(data, one.hash);
  assert.deepEqual(await setupApproval(data, one.hash), { approved: true, changed: false });
  assert.deepEqual(await setupApproval(data, two.hash), { approved: false, changed: true });
});

const fake = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));
const until = async (predicate, what = 'chat did not settle') => { for (let i = 0; i < 600; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(what); };
async function setupChat(t, origin, data, id) {
  const config = path.join(data, '..', 'claude'); await mkdir(config, { recursive: true });
  const events = [];
  const chat = await openChatSession({ directory: data, id, cwd: origin, agent: 'claude', executable: process.execPath, executableArgs: [fake], env: { CLAUDE_CONFIG_DIR: config, ADE_TEST_CLAUDE_SESSION: '0f0f0f0f-1111-4222-8333-55555555555' + id.slice(-1) }, onEvent: event => events.push({ ...event, at: Date.now() }) });
  t.after(() => chat.close());
  await chat.set({ worktree: true });
  return { chat, events };
}

test('the first message waits for the setup: asked in the thread, run in the worktree with its variables, and only then the agent starts', { timeout: 60_000 }, async t => {
  const { origin, data } = await repo(t);
  await mkdir(path.join(origin, '.ade'));
  await writeFile(path.join(origin, '.ade', 'worktree.json'), JSON.stringify({ setup: ['sleep 0.3', 'printf "%s|%s|%s" "$ADE_BRANCH" "$ADE_WORKTREE_PATH" "$ADE_ORIGIN_PATH" > setup-env.txt'] }));
  const { chat, events } = await setupChat(t, origin, data, 'wtsetup1-aaaa-bbbb-cccc-dddddddddd01');
  const sending = chat.send('whereami');
  await until(() => events.some(event => event.kind === 'worktree' && event.phase === 'setup-ask'), 'no setup question');
  const ask = events.find(event => event.phase === 'setup-ask');
  assert.deepEqual(ask.commands, ['sleep 0.3', 'printf "%s|%s|%s" "$ADE_BRANCH" "$ADE_WORKTREE_PATH" "$ADE_ORIGIN_PATH" > setup-env.txt']);
  assert.equal(chat.state().status, 'attention');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(chat.state().sessionId, null, 'the agent has not started while the question is open');
  await chat.approve(ask.requestId, { allow: true, always: true });
  await sending;
  await until(() => chat.state().status === 'idle');
  const info = await chat.refreshWorktree();
  assert.equal(await readFile(path.join(info.path, 'setup-env.txt'), 'utf8'), `${info.branch}|${info.path}|${origin}`);
  const order = events.map(event => event.kind === 'shell' ? `shell:${event.phase}` : event.kind === 'worktree' ? `worktree:${event.phase}` : event.kind === 'session' ? 'session' : event.kind === 'message' ? 'message' : '').filter(Boolean);
  const lastSetupEnd = order.lastIndexOf('shell:end'), firstAgent = Math.min(...['session', 'message'].map(kind => order.indexOf(kind)).filter(at => at >= 0));
  assert.ok(lastSetupEnd >= 0 && lastSetupEnd < firstAgent, order.join(' '));
  assert.ok(events.filter(event => event.kind === 'shell' && event.phase === 'start').every(event => event.setup === true));
  assert.equal(info.setup.status, 'done');
  // On screen: the question card settled with the answer, the runs as setup cards.
  const { fromReplay } = await import('../apps/web/src/chat-model.ts');
  const items = fromReplay(chat.replay()).items;
  assert.deepEqual(items.filter(item => item.kind === 'worktree_setup').map(item => item.answer), ['remember']);
  assert.deepEqual(items.filter(item => item.kind === 'shell').map(item => `${item.setup}:${item.status}`), ['true:done', 'true:done']);
  // The setup's output is ADE's: it does not go to the agent with the next message.
  await chat.send('whereami'); await until(() => chat.state().status === 'idle');
  assert.ok(events.filter(event => event.kind === 'user').every(event => !event.shells), 'no console results handed over');

  // Remembered: the next chat of the project runs it without asking.
  const second = await setupChat(t, origin, data, 'wtsetup1-aaaa-bbbb-cccc-dddddddddd02');
  await second.chat.send('whereami'); await until(() => second.chat.state().status === 'idle');
  assert.ok(!second.events.some(event => event.phase === 'setup-ask'));
  assert.equal((await second.chat.refreshWorktree()).setup.status, 'done');
});

test('a changed setup is asked again; skipping, a failure and a bad file never stop the chat', { timeout: 60_000 }, async t => {
  const { origin, data } = await repo(t);
  await mkdir(path.join(origin, '.ade'));
  await approveSetup(data, setupHash(['true']));
  await writeFile(path.join(origin, '.ade', 'worktree.json'), JSON.stringify({ setup: 'exit 3' }));
  const first = await setupChat(t, origin, data, 'wtsetup2-aaaa-bbbb-cccc-dddddddddd01');
  const sending = first.chat.send('whereami');
  await until(() => first.events.some(event => event.phase === 'setup-ask'), 'no setup question');
  const ask = first.events.find(event => event.phase === 'setup-ask');
  assert.equal(ask.changed, true, 'another content was approved before');
  await first.chat.approve(ask.requestId, { allow: true }); // once
  await sending; await until(() => first.chat.state().status === 'idle');
  const failed = await first.chat.refreshWorktree();
  assert.equal(failed.setup.status, 'failed'); assert.equal(failed.setup.exitCode, 3);
  assert.equal(first.chat.state().sessionId !== null, true, 'the agent answered anyway');
  assert.deepEqual(await setupApproval(data, setupHash(['exit 3'])), { approved: false, changed: true }, 'run once is not remembered');

  const second = await setupChat(t, origin, data, 'wtsetup2-aaaa-bbbb-cccc-dddddddddd02');
  const again = second.chat.send('whereami');
  await until(() => second.events.some(event => event.phase === 'setup-ask'), 'asked again');
  await second.chat.approve(second.events.find(event => event.phase === 'setup-ask').requestId, { allow: false });
  await again; await until(() => second.chat.state().status === 'idle');
  assert.equal((await second.chat.refreshWorktree()).setup.status, 'skipped');
  assert.ok(!second.events.some(event => event.kind === 'shell'), 'nothing ran');
  assert.ok(second.events.some(event => event.kind === 'worktree' && event.phase === 'setup' && event.status === 'skipped'));

  await writeFile(path.join(origin, '.ade', 'worktree.json'), '{ broken');
  const third = await setupChat(t, origin, data, 'wtsetup2-aaaa-bbbb-cccc-dddddddddd03');
  await third.chat.send('whereami'); await until(() => third.chat.state().status === 'idle');
  assert.equal((await third.chat.refreshWorktree()).setup.status, 'invalid');
  assert.ok(third.events.some(event => event.phase === 'setup' && event.status === 'invalid' && /JSON/.test(event.error)));
});

test('stopping while the setup asks skips it, and the message still goes to the agent', { timeout: 60_000 }, async t => {
  const { origin, data } = await repo(t);
  await mkdir(path.join(origin, '.ade'));
  await writeFile(path.join(origin, '.ade', 'worktree.json'), JSON.stringify({ setup: 'true' }));
  const { chat, events } = await setupChat(t, origin, data, 'wtsetup3-aaaa-bbbb-cccc-dddddddddd01');
  const sending = chat.send('whereami');
  await until(() => events.some(event => event.phase === 'setup-ask'), 'no setup question');
  await chat.interrupt();
  await sending; await until(() => chat.state().status === 'idle');
  assert.equal(events.find(event => event.phase === 'setup-answer').choice, 'skip');
  assert.equal((await chat.refreshWorktree()).setup.status, 'skipped');
  assert.ok(chat.state().sessionId);
});

// ---- ports ----
import { createPortRegistry, portFree, worktreePorts } from '../apps/local-server/src/worktree-ports.js';
import { detectWorktree, ensureWorktreePorts, removeWorktree, worktreePortEnv, worktreeRoot } from '../apps/local-server/src/chat-worktree.js';

test('port blocks: consecutive blocks, none twice, a busy first port skipped, given back on release, a vanished folder reclaimed', async t => {
  const { root } = await repo(t);
  const busy = new Set([47020]), gone = new Set();
  const registry = createPortRegistry({ file: path.join(root, 'ports.json'), start: 47000, end: 47039, size: 10, isFree: async port => !busy.has(port), exists: async folder => !gone.has(folder) });
  const a = path.join(root, 'a'), b = path.join(root, 'b'), c = path.join(root, 'c'), d = path.join(root, 'd');
  assert.deepEqual(await registry.allocate(a), { port: 47000, count: 10 });
  assert.deepEqual(await registry.allocate(a), { port: 47000, count: 10 }, 'the same owner keeps its block');
  const [second, third] = await Promise.all([registry.allocate(b), registry.allocate(c)]);
  assert.deepEqual([second.port, third.port], [47010, 47030], 'concurrent asks get different blocks; the busy 47020 is skipped');
  assert.equal(await registry.allocate(d), null, 'the range is full');
  assert.equal(await registry.release(b), true);
  assert.deepEqual(await registry.allocate(d), { port: 47010, count: 10 });
  gone.add(path.resolve(c));
  busy.delete(47020);
  assert.deepEqual(await registry.allocate(path.join(root, 'e')), { port: 47020, count: 10 });
  assert.deepEqual(await registry.allocate(path.join(root, 'f')), { port: 47030, count: 10 }, 'the vanished folder\'s block came back');
  assert.equal(await createPortRegistry().allocate(a), null, 'not set up: nothing is handed out');
  // Handed out through a linked path (a data folder under a link), given back by the real one git reports after the folder is gone.
  const linked = createPortRegistry({ file: path.join(root, 'linked.json'), start: 47200, end: 47219, size: 10, isFree: async () => true });
  await mkdir(path.join(root, 'real', 'wt'), { recursive: true }); await symlink(path.join(root, 'real'), path.join(root, 'alias'));
  assert.equal((await linked.allocate(path.join(root, 'alias', 'wt'))).port, 47200);
  await rm(path.join(root, 'real', 'wt'), { recursive: true });
  assert.equal(await linked.release(path.join(root, 'real', 'wt')), true);
  assert.equal(typeof await portFree(0), 'boolean');
});

test('a chat worktree gets its block in the sidecar, keeps it, passes it to its agent and terminals, and gives it back when removed', { timeout: 60_000 }, async t => {
  const { root, origin, data } = await repo(t);
  worktreePorts.configure({ file: path.join(root, 'app-ports.json'), start: 47100, end: 47199, size: 10, isFree: async () => true });
  const made = await createChatWorktree({ directory: data, id: 'pt000001', cwd: origin });
  assert.deepEqual(made.ports, { port: 47100, count: 10 });
  assert.deepEqual((await detectWorktree(made.path)).ports, made.ports);
  assert.deepEqual(await worktreePortEnv(path.join(made.path, 'sub'), worktreeRoot(data)), { ADE_PORT: '47100', ADE_PORT_COUNT: '10' });
  assert.deepEqual(await worktreePortEnv(origin, worktreeRoot(data)), {}, 'the project itself has no block');
  const other = await createChatWorktree({ directory: data, id: 'pt000002', cwd: origin });
  assert.equal(other.ports.port, 47110);
  await removeWorktree({ ...made, origin }, { deleteBranch: true });
  const third = await createChatWorktree({ directory: data, id: 'pt000003', cwd: origin });
  assert.equal(third.ports.port, 47100, 'released with the worktree');

  // A worktree made before ports existed gets one the first time it is used.
  const sidecar = `${other.path}.ade.json`, saved = JSON.parse(await readFile(sidecar, 'utf8'));
  delete saved.ports; await writeFile(sidecar, JSON.stringify(saved));
  await worktreePorts.release(other.path);
  assert.deepEqual(await ensureWorktreePorts(other.path), { port: 47110, count: 10 });
  assert.equal(JSON.parse(await readFile(sidecar, 'utf8')).ports.port, 47110);

  // The agent of a chat started in a worktree, and the setup command, see them.
  await mkdir(path.join(origin, '.ade'));
  await writeFile(path.join(origin, '.ade', 'worktree.json'), JSON.stringify({ setup: 'printf "%s:%s" "$ADE_PORT" "$ADE_PORT_COUNT" > ports.txt' }));
  await approveSetup(data, setupHash(['printf "%s:%s" "$ADE_PORT" "$ADE_PORT_COUNT" > ports.txt']));
  const { chat } = await setupChat(t, origin, data, 'pt000004-aaaa-bbbb-cccc-dddddddddd04');
  await chat.send('whereami'); await until(() => chat.state().status === 'idle');
  const info = await chat.refreshWorktree();
  assert.equal(info.ports.port, 47120);
  assert.equal(await readFile(path.join(info.path, 'ports.txt'), 'utf8'), '47120:10');
  const { fromReplay } = await import('../apps/web/src/chat-model.ts');
  const said = JSON.stringify(fromReplay(chat.replay()).items.filter(item => item.kind === 'assistant').at(-1));
  assert.match(said, /port=47120:10/);
});
