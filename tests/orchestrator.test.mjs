// The orchestration mode's server side that needs no orchestrator to exist (docs/ORCHESTRATOR.md): the judgement of each chat, the finish policy,
// what became of the older per-project orchestrator's data, the system prompt parts, what counts as the user's own words, a chat's role in its
// record, and the tool registry the built-in plugin carries calls to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestEvents, finishPolicy, finishRequest, judge, overview, stallDelay, stallOf, transcriptTail } from '../apps/local-server/src/orchestrator.js';
import { SETTINGS_LOCKED, validateLayout } from '../apps/local-server/src/ui-state.js';
import * as workspaceV1 from '../apps/plugin-api/v1/workspace.js';
import { busPrompt, chatPrompt, ORCHESTRATOR_PROMPT, RUNNER_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { openChatSession, orchestratorMode, ORCHESTRATOR_MODES, seedChat } from '../apps/local-server/src/chat.js';
import { callTool, defineTool, toolsFor } from '../apps/local-server/src/orchestration/tools.js';

const answer = (text, at) => ({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], at });
const user = (text, at, extra = {}) => ({ kind: 'user', text, at, ...extra });
const result = (at, status = 'success') => ({ kind: 'result', status, at });
const NOW = 10_000_000;

test('a chat\'s events give its requests, last answer and result; only what the user typed is a request', () => {
  const digest = digestEvents([user('fix the login bug', 1), answer('Fixed.', 2), result(3), user('[ADE agent bus] Message from x', 4), user('a plugin note', 5, { by: 'plugin' }), user('/compact', 6), user('also add a test', 7), answer('Working on it', 8)]);
  assert.deepEqual(digest.requests.map(item => [item.text, item.state]), [['fix the login bug', 'done'], ['also add a test', 'working']]);
  assert.equal(digest.lastAnswer.text, 'Working on it');
  assert.equal(digest.lastEventAt, 8);
  // A turn's result ends every request still open in it (a steer added one); a turn the user stopped is not a failure.
  const steered = digestEvents([user('build it', 1), { kind: 'steer', phase: 'queued', text: 'and test it', at: 2 }, result(3), user('deploy', 4), result(5, 'interrupted')]);
  assert.deepEqual(steered.requests.map(item => item.state), ['done', 'done', 'stopped']);
});

test('a chat that waits for a tool is given three times as long, and the digest names the tool', () => {
  const minute = 60_000, use = (id, name, at) => ({ kind: 'message', role: 'assistant', blocks: [{ type: 'tool_use', id, name }], at });
  assert.equal(stallDelay(10, false), 10 * minute);
  assert.equal(stallDelay(10, true), 30 * minute);
  assert.equal(stallDelay(2, true), 7 * minute, 'never less than five minutes more');
  const events = [user('connect', NOW - 40 * minute), use('a', 'Bash', NOW - 35 * minute), use('b', 'server_exec', NOW - 20 * minute)];
  const digest = digestEvents(events);
  assert.deepEqual([digest.toolPending, digest.pendingTool], [true, { name: 'Bash', since: NOW - 35 * minute }], 'the one running longest');
  assert.equal(stallOf(digest, { now: NOW + 10 * minute, stallMinutes: 10 }).tool.name, 'Bash');
  assert.equal(stallOf(digest, { now: NOW + 9 * minute, stallMinutes: 10 }), null, '29 minutes since the last event');
  assert.equal(stallOf(digestEvents([...events, { kind: 'tool_result', toolUseId: 'a', at: NOW - 19 * minute }, { kind: 'tool_result', toolUseId: 'b', at: NOW - 18 * minute }]), { now: NOW, stallMinutes: 10 }).tool, null, 'every tool returned: ordinary silence');
  assert.deepEqual(judge({ status: 'working', digest, git: null }, { now: NOW + 10 * minute, stallMinutes: 10 }), ['stalled']);
  assert.deepEqual(judge({ status: 'working', digest, git: null }, { now: NOW, stallMinutes: 10 }), [], 'same as the notice: 20 minutes is not yet 30');
});

test('a chat that only the orchestrator or another agent drives is judged too', () => {
  const driven = digestEvents([user('[ADE agent bus] Message from orchestrator', 10, { by: 'plugin' }), answer('Created notes.txt.', 11), result(12)]);
  assert.equal(driven.requests.length, 0, 'not a request of the user');
  assert.deepEqual(judge({ status: 'idle', digest: driven, git: { dirty: 1, unpushed: 0 } }, { now: NOW }), ['uncommitted']);
});

test('the flags: stalled, waiting, done but not committed or pushed', () => {
  const finished = digestEvents([user('do it', NOW - 5000), answer('Done. Should I also update the docs?', NOW - 4000), result(NOW - 3000)]);
  assert.deepEqual(judge({ status: 'idle', digest: finished, git: { dirty: 2, unpushed: 1 } }, { now: NOW }), ['question', 'uncommitted', 'unpushed']);
  assert.deepEqual(judge({ status: 'idle', digest: finished, git: null }, { now: NOW }), ['question'], 'no git: nothing about commits');
  const quiet = digestEvents([user('long job', NOW - 30 * 60_000), answer('starting', NOW - 20 * 60_000)]);
  assert.deepEqual(judge({ status: 'working', digest: quiet, git: { dirty: 3, unpushed: 0 } }, { now: NOW, stallMinutes: 10 }), ['stalled'], 'a working chat is never told to commit');
  assert.deepEqual(judge({ status: 'working', digest: quiet, git: null }, { now: NOW, stallMinutes: 30 }), []);
  assert.deepEqual(judge({ status: 'attention', digest: quiet, git: null, approvals: 1 }, { now: NOW }), ['approval']);
  const failed = digestEvents([user('x', 1), result(2, 'failed')]);
  assert.deepEqual(judge({ status: 'idle', digest: failed, git: null }, { now: NOW }), ['error']);
  const limited = digestEvents([user('x', 1), { kind: 'limit_stop', rule: '$5', at: 2 }, result(3, 'failed')]);
  assert.deepEqual(judge({ status: 'idle', digest: limited, git: null }, { now: NOW }), ['limit']);
});

test('the finish policy is cleaned; the request follows it and never asks for a protected branch', () => {
  assert.deepEqual(finishPolicy(undefined), { policy: 'push', prBase: '', note: '' });
  assert.deepEqual(finishPolicy({ policy: 'merge', prBase: 'a b', note: 7 }), { policy: 'push', prBase: '', note: '' });
  assert.deepEqual(finishPolicy({ policy: 'pr', prBase: 'develop', note: 'x' }), { policy: 'pr', prBase: 'develop', note: 'x' });
  assert.match(finishRequest({ policy: 'push' }, ['uncommitted']), /uncommitted changes[\s\S]*push your own working branch[\s\S]*Never push to master, main or stage/);
  assert.match(finishRequest({ policy: 'commit' }, ['uncommitted']), /Do not push\./);
  assert.match(finishRequest({ policy: 'pr', prBase: 'develop' }, ['unpushed']), /not pushed[\s\S]*pull request into develop\. Do not merge it\./);
  assert.match(finishRequest({ policy: 'report', note: '커밋 메시지는 한국어로' }, []), /Report the state[\s\S]*커밋 메시지는 한국어로/);
});

test('a layout saved with the older orchestrator tab is still accepted: the tab becomes an ordinary chat tab', () => {
  const old = { id: 'o1', kind: 'chat', agent: 'claude', orchestrator: true };
  assert.deepEqual(validateLayout([{ id: 't1', title: '오케스트레이터', pane: old }, { id: 't2', pane: { id: 'c1', kind: 'chat' } }]),
    [{ id: 't1', title: '오케스트레이터', pane: { id: 'o1', kind: 'chat', agent: 'claude' } }, { id: 't2', pane: { id: 'c1', kind: 'chat' } }]);
  assert.ok(SETTINGS_LOCKED.has('orchestration'), 'an agent cannot change what an orchestrator and its runners may do');
  assert.ok(!SETTINGS_LOCKED.has('orchestrator'));
});

test('a remote device learns a chat\'s role and can ask for none; the older panel\'s request is gone (plugin API v1)', () => {
  assert.equal(workspaceV1.result('chat/open', { id: 'o1', state: { status: 'idle', role: 'runner', orch: 'x' } }).state.role, 'runner');
  assert.equal('role' in workspaceV1.request('chat/open', { id: 'o1', role: 'orchestrator' }), false);
  assert.equal(workspaceV1.request('orchestrator/overview', { projectId: 'p' }), null);
  assert.equal(workspaceV1.request('orch/tool', { self: { projectId: 'p', chatId: 'o1' }, name: 'overview' }), null, 'the tools are for the built-in plugin only');
  assert.equal(workspaceV1.request('chat/send', { id: 'c1', text: 'x', by: 'ade' }).by, 'ade');
  assert.deepEqual(workspaceV1.result('app/state', { settings: { orchestrator: { auto: true }, orchestration: { devFolders: ['/x'] }, theme: 'dark' } }).settings, { theme: 'dark' });
});

test('a remote device reaches the orchestration mode through the contract (plugin API v1)', () => {
  assert.deepEqual(workspaceV1.request('orch/state', { force: true }), { });
  assert.deepEqual(workspaceV1.request('orch/ask/answer', { id: 'o', ask: 'a', answer: ['예'], by: 'ade' }), { id: 'o', ask: 'a', answer: ['예'] });
  assert.deepEqual(workspaceV1.request('orch/settings/set', { settings: { notify: { done: false } }, extra: 1 }), { settings: { notify: { done: false } } });
  assert.deepEqual(workspaceV1.request('orch/media', { id: 'o', report: 'r', asset: 'a.png', fit: 1024, path: '/etc/passwd' }), { id: 'o', report: 'r', asset: 'a.png', fit: 1024 });
  assert.deepEqual(workspaceV1.request('orch/create', { title: 'x', access: 'manual', projects: ['/p'], defaults: { permissionMode: 'auto', role: 'runner' } }).defaults, { permissionMode: 'auto' });
  assert.equal(workspaceV1.request('orch/tools', {}), null);
  // The window's own previews and file views, which the remote plugin already allowed: they were missing here and came back NOT_FOUND.
  assert.deepEqual(workspaceV1.request('chat/media', { projectId: 'p', id: 'c', path: 'a.png', fit: 1, info: true }), { projectId: 'p', id: 'c', path: 'a.png', fit: 1, info: true });
  assert.deepEqual(workspaceV1.request('git/show', { projectId: 'p', path: 'a', staged: true }), { projectId: 'p', path: 'a', staged: true });
  const changed = workspaceV1.event({ type: 'orch/changed', events: [{ kind: 'needs', orchId: 'o', title: 'T', reason: 'question', detail: 'd', secret: 1 }] });
  assert.deepEqual(changed, { type: 'orch/changed', events: [{ kind: 'needs', orchId: 'o', title: 'T', reason: 'question', detail: 'd' }] });
  assert.deepEqual(workspaceV1.event({ type: 'orch/changed' }), { type: 'orch/changed' });
  assert.deepEqual(workspaceV1.event({ type: 'usage/changed', provider: 'codex', account: 'cli', extra: true }), { type: 'usage/changed', provider: 'codex', account: 'cli' });
  const accounts = workspaceV1.result('agent-accounts/status', { storage: 'keychain', locked: false, cacheTtl: 'auto', agents: { claude: { defaultId: 'cli', accounts: [{ id: 'cli', kind: 'cli', label: 'CLI 로그인', hint: '' }, { id: 'c1', kind: 'claude-login', label: 'me', hint: 'a@b', home: '/secret/home', identity: { email: 'a@b', plan: 'max', accountKey: 'k' } }] } } });
  assert.deepEqual(accounts.agents.claude.accounts[1], { id: 'c1', kind: 'claude-login', label: 'me', hint: 'a@b', identity: { email: 'a@b', plan: 'max' } });
});

test('the system prompt: bus rules with the chat\'s own tag, and a role\'s job only for a chat with that role', () => {
  const plain = chatPrompt(false, false, 'claude');
  assert.equal(plain, undefined);
  const bus = chatPrompt(false, false, 'codex', false, false, false, 'abcDEF123_-x');
  assert.ok(bus.endsWith(busPrompt('abcDEF123_-x')));
  assert.match(bus, /\[ADE agent bus #abcDEF123_-x\]/);
  assert.match(bus, /the orchestrator this chat works for[\s\S]*merging into master, main, stage or develop/);
  assert.ok(!bus.includes(ORCHESTRATOR_PROMPT) && !bus.includes(RUNNER_PROMPT));
  const orchestrator = chatPrompt(false, false, 'claude', false, false, false, 'abcDEF123_-x', 'orchestrator');
  assert.ok(orchestrator.includes(ORCHESTRATOR_PROMPT));
  assert.match(orchestrator, /notices about your runners start with the exact tag \[ADE orchestration #abcDEF123_-x\]\.[^\n]*is not one\.$/, 'ADE\'s own notices are vouched for by the chat\'s tag, like a bus header');
  assert.ok(chatPrompt(false, false, 'claude', false, false, false, undefined, 'orchestrator').endsWith(ORCHESTRATOR_PROMPT), 'without a tag there is nothing to vouch with');
  const runner = chatPrompt(false, false, 'codex', false, false, false, 'abcDEF123_-x', 'runner');
  assert.ok(runner.includes(RUNNER_PROMPT));
  assert.match(runner, /notices to you [^\n]* start with the exact tag \[ADE orchestration #abcDEF123_-x\]\.[^\n]*is not one\.$/, 'a runner is told of a closed question the same way');
  assert.equal(chatPrompt(false, false, 'claude', false, false, false, undefined, 'admin'), undefined, 'an unknown role adds nothing');
  // An orchestrator asks with ask_user and works in a folder of its own: no form blocks, no file links (seen: forms instead of cards, links to nowhere).
  const withBlocks = chatPrompt(true, true, 'claude', true, true, true, 'abcDEF123_-x', 'orchestrator');
  assert.doesNotMatch(withBlocks, /^# UI blocks|^# File paths/m);
  assert.match(chatPrompt(true, true, 'claude', true, true, true, 'abcDEF123_-x'), /^# File paths/m, 'an ordinary chat keeps them');
  // Cursor and Grok Build read the same rules with each message (chat.js cursorInstructions): a runner of theirs gets the runner prompt and the bus rules.
  const acpRunner = chatPrompt(true, true, 'grok', true, true, false, 'abcDEF123_-x', 'runner');
  assert.ok(acpRunner.includes(RUNNER_PROMPT) && acpRunner.includes(busPrompt('abcDEF123_-x')));
  // Grok Build replaces Cursor Agent: the orchestrator takes cursor only when the user names it, and never writes the effort into a model name.
  assert.match(ORCHESTRATOR_PROMPT, /cursor \(Cursor Agent\) is legacy[^\n]*only when the user names Cursor/);
  assert.match(ORCHESTRATOR_PROMPT, /Effort is the effort level for every agent[^\n]*never part of the model name/);
  // A report is opened, not retold (seen: 15 to 25 lines of bullets for each report).
  assert.match(ORCHESTRATOR_PROMPT, /When a runner reports, answer in one to three lines/);
  // The user reads a board, not the chat: both roles are told to put results where the user sees them.
  assert.match(ORCHESTRATOR_PROMPT, /Start every reply with one sentence that stands on its own/);
  assert.doesNotMatch(ORCHESTRATOR_PROMPT, /opens on demand|shows only that line/, 'every turn is shown in full: the reply is not written for a folded one-line view');
  assert.match(RUNNER_PROMPT, /report_block/);
  // Seen with real agents: a runner tried to answer over the bus, an orchestrator checked the work with its own shell commands (each one asks the user).
  assert.match(RUNNER_PROMPT, /Never answer it over the agent bus/);
  assert.match(ORCHESTRATOR_PROMPT, /Do not look into a project or a runner's work yourself/);
  // An orchestrator did the work itself (read mail, explained code): it answers only from its ledger, and work outside every project goes to a scratch runner.
  assert.match(ORCHESTRATOR_PROMPT, /Answer yourself only from what overview, the ledger, the notes and the reports already say/);
  assert.match(ORCHESTRATOR_PROMPT, /project "scratch"/);
  // A finished runner's monitor that ran out woke its orchestrator four times for nothing.
  assert.match(RUNNER_PROMPT, /After task_done end your turn and leave nothing running behind/);
});

test('the last messages of a chat as text, with who wrote each', () => {
  const tail = transcriptTail([user('first', 1), answer('one', 2), user('[ADE agent bus] Message', 3), user('note', 4, { by: 'ade' }), { kind: 'result', status: 'failed', text: 'boom', at: 5 }], 4);
  assert.deepEqual(tail.map(item => item.from), ['assistant', 'agent', 'ade', 'ade']);
  assert.match(tail.at(-1).text, /failed, boom/);
});

test('overview: flags per chat, what waits on the user, and requests; an orchestrator itself is not judged', async () => {
  const fakeChat = (status, events, extra = {}) => ({ agent: 'claude', cwd: '/w', state: () => ({ status, chatTitle: 't', permissionMode: 'default', startedAt: 0, ...(extra.worktree && { worktreeInfo: { path: extra.worktree } }) }), replay: () => ({ events, approvals: extra.approvals ?? [] }), role: () => extra.role ?? '' });
  const chats = new Map([
    // A chat in the shared folder owns only the uncommitted files its turns changed; one that changed nothing there is not asked to commit.
    ['a', fakeChat('idle', [user('build it', 1), answer('Done.', 2), { kind: 'turn_changes', files: [{ path: 'src/a.js', status: 'M' }] }, result(3)])],
    ['c', fakeChat('idle', [user('just explain it', 1), answer('It works like this.', 2), result(3)])],
    ['w', fakeChat('idle', [user('fix it', 1), answer('Fixed.', 2), result(3)], { worktree: '/wt' })],
    ['b', fakeChat('attention', [user('rm the cache', 4)], { approvals: [{ requestId: 'r1', tool: 'Bash', input: { command: 'rm -rf cache' }, at: 5 }] })],
    ['o', fakeChat('idle', [user('watch them', 6)], { role: 'orchestrator' })]
  ]);
  const gitOf = async folder => folder === '/wt' ? { branch: 'wt', dirty: 0, unpushed: 2, files: [] } : { branch: 'feat', dirty: 2, unpushed: 3, files: ['src/a.js', 'notes.md'] };
  const view = await overview([{ id: 'p', name: 'proj', chats }], { now: 100, gitOf });
  const of = id => view.agents.find(agent => agent.id === id);
  assert.deepEqual(of('a').flags, ['uncommitted']);
  assert.deepEqual([of('a').git.dirty, of('a').git.folderDirty, of('a').git.unpushed], [1, 2, 3]); // shared commits are shown, never flagged
  assert.deepEqual(of('c').flags, []);
  assert.deepEqual(of('w').flags, ['unpushed']);
  assert.equal(of('w').git.own, true);
  assert.deepEqual(view.agents.find(agent => agent.id === 'o').flags, []);
  assert.deepEqual(view.waiting.map(item => [item.chatId, item.kind, item.text]), [['b', 'approval', 'rm -rf cache']]);
  assert.deepEqual(view.requests.filter(item => item.chatId === 'a' || item.chatId === 'b').map(item => [item.chatId, item.state]), [['b', 'working'], ['a', 'unfinished']]);
});

test('only what the user typed is quoted to other agents; the bus tag stays out of the thread', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-orch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await seedChat({ directory, id: 's', events: [user('the user asked this', 1), user('a plugin wrote this', 2, { by: 'plugin' }), user('ADE retried', 3, { by: 'ade' }), { kind: 'steer', phase: 'queued', text: 'typed while busy', at: 4 }].map((event, index) => ({ ...event, seq: index + 1 })), meta: { agent: 'claude', cwd: directory } });
  const session = await openChatSession({ directory, id: 's', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], env: {} });
  t.after(() => session.close());
  assert.deepEqual(session.recentUserInstructions().map(item => item.text), ['typed while busy', 'the user asked this']);
  const tag = session.busTag();
  assert.match(tag, /^[\w-]{16}$/);
  await session.send(`[ADE agent bus #${tag}] Message from codex chat, chat id x.\nhello\n---\nhi`, [], { by: 'plugin' });
  const sent = session.replay().events.filter(event => event.kind === 'user').at(-1);
  assert.ok(sent.text.startsWith('[ADE agent bus] Message from codex chat'), 'the thread shows the plain header');
  assert.equal(sent.by, 'plugin');
  assert.deepEqual(session.recentUserInstructions().map(item => item.text), ['typed while busy', 'the user asked this']);
  // ADE's own notice to an orchestrator (orchestration/wake.js): the same tag, the same plain header in the thread, never the user's words.
  for (let i = 0; i < 100 && session.state().status !== 'idle'; i++) await new Promise(resolve => setTimeout(resolve, 50));
  await session.send(`[ADE orchestration #${tag}] ADE wrote this notice, not the user.\n- runner a ended its turn.`, [], { by: 'ade' });
  const notice = session.replay().events.filter(event => event.kind === 'user').at(-1);
  assert.ok(notice.text.startsWith('[ADE orchestration] ADE wrote this notice'));
  assert.deepEqual(session.recentUserInstructions().map(item => item.text), ['typed while busy', 'the user asked this']);
});

test('a chat\'s role lives in its record with the orchestrator it belongs to; the older per-project role is dropped', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-orch-role-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = id => openChatSession({ directory, id, cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], env: {} });
  // Saved by the older orchestrator (a role with no owner): the conversation stays, the role does not.
  await seedChat({ directory, id: 'old', events: [{ ...user('watch them', 1), seq: 1 }], meta: { agent: 'claude', cwd: directory, role: 'orchestrator' } });
  const old = await open('old');
  t.after(() => old.close());
  assert.deepEqual([old.role(), old.orch(), 'role' in old.state(), old.replay().events.length], ['', '', false, 1]);
  await old.setRole('runner', '');
  assert.equal(old.role(), '', 'no role without an orchestrator');
  await old.setRole('admin', 'o1');
  assert.equal(old.role(), '', 'only the two roles exist');
  await old.setRole('runner', 'o1');
  assert.deepEqual([old.role(), old.orch(), old.state().role, old.state().orch], ['runner', 'o1', 'runner', 'o1']);
  await old.close();
  const again = await open('old');
  t.after(() => again.close());
  assert.deepEqual([again.role(), again.orch()], ['runner', 'o1'], 'kept across a restart');
  await again.setRole('', '');
  assert.deepEqual([again.role(), 'role' in again.state()], ['', false]);
});

test('an orchestrator runs only in the automatic mode or Bypass; runners and plain chats keep every mode', async t => {
  assert.deepEqual([...ORCHESTRATOR_MODES], ['auto', 'bypassPermissions']);
  assert.deepEqual(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', undefined, 'made-up'].map(orchestratorMode), ['auto', 'auto', 'auto', 'auto', 'bypassPermissions', 'auto', 'auto']);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-orch-mode-')), opened = [];
  t.after(async () => { await Promise.all(opened.map(chat => chat.close())); await rm(directory, { recursive: true, force: true }); });
  const open = async (id, defaults) => { const chat = await openChatSession({ directory, id, cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], env: {}, defaults }); opened.push(chat); return chat; };
  // A new orchestrator: Settings' default for plain chats (plan) never reaches it; once it has the role it is in the automatic mode, with only the two modes offered.
  const made = await open('new', { permissionMode: 'plan' });
  assert.equal(made.state().permissionMode, 'plan', 'a plain chat takes the default');
  assert.deepEqual(made.state().capabilities.permissionModes, ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
  await made.setRole('orchestrator', 'o1');
  assert.equal(made.state().permissionMode, 'auto');
  assert.deepEqual(made.state().capabilities.permissionModes, ['auto', 'bypassPermissions']);
  for (const mode of ['default', 'acceptEdits', 'plan']) await assert.rejects(made.set({ permissionMode: mode }), /자동 모드와 Bypass/);
  assert.equal(made.state().permissionMode, 'auto', 'a refused pick changes nothing');
  await made.set({ permissionMode: 'bypassPermissions' });
  assert.equal(made.state().permissionMode, 'bypassPermissions');
  await made.set({ permissionMode: 'auto' });
  assert.equal(made.state().permissionMode, 'auto');
  // An orchestrator saved in another mode (before this rule) is in the automatic mode when it is loaded; one in Bypass stays there.
  await seedChat({ directory, id: 'saved', events: [], meta: { agent: 'claude', cwd: directory, role: 'orchestrator', orch: 'o2', permissionMode: 'acceptEdits' } });
  await seedChat({ directory, id: 'bypass', events: [], meta: { agent: 'claude', cwd: directory, role: 'orchestrator', orch: 'o3', permissionMode: 'bypassPermissions' } });
  const saved = await open('saved'), bypass = await open('bypass');
  assert.deepEqual([saved.state().permissionMode, bypass.state().permissionMode], ['auto', 'bypassPermissions']);
  // A runner and a plain chat choose freely.
  await made.setRole('runner', 'o1');
  assert.deepEqual(made.state().capabilities.permissionModes, ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
  await made.set({ permissionMode: 'acceptEdits' });
  assert.equal(made.state().permissionMode, 'acceptEdits');
});

test('the tools a chat has follow from its role, and a call is checked again', async () => {
  defineTool({ name: 'test_orch_only', roles: ['orchestrator'], description: 'd', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true }, run: async (caller, args) => ({ caller, args }) });
  defineTool({ name: 'test_both', roles: ['orchestrator', 'runner'], description: 'd', inputSchema: { type: 'object' }, run: async () => 'ok' });
  const mine = role => toolsFor(role).map(tool => tool.name).filter(name => name.startsWith('test_'));
  assert.deepEqual(mine('orchestrator'), ['test_orch_only', 'test_both']);
  assert.deepEqual(mine('runner'), ['test_both']);
  assert.deepEqual([toolsFor(''), toolsFor('admin')], [[], []], 'a chat with no role lists nothing at all');
  const listed = toolsFor('orchestrator').find(tool => tool.name === 'test_orch_only');
  assert.deepEqual(Object.keys(listed).sort(), ['annotations', 'description', 'inputSchema', 'name'], 'what an agent reads, never the code');
  const caller = { projectId: 'p', chatId: 'c', role: 'orchestrator', orch: 'o1' };
  assert.deepEqual(await callTool(caller, 'test_orch_only', { a: 1 }), { value: { caller, args: { a: 1 } } });
  await assert.rejects(callTool({ ...caller, role: 'runner' }, 'test_orch_only', {}), error => error.code === 'FORBIDDEN');
  await assert.rejects(callTool({ ...caller, role: '' }, 'test_both', {}), error => error.code === 'FORBIDDEN');
  await assert.rejects(callTool(caller, 'nope', {}), error => error.code === 'FORBIDDEN');
});
