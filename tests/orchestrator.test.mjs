// The orchestrator (docs/ORCHESTRATOR.md): the server's judgement of each chat, the settings, the tab rule in the saved layout, the system prompt
// parts, what counts as the user's own words, and the built-in plugin's tools and automatic mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestEvents, finishRequest, judge, orchestratorSettings, overview, transcriptTail, validOrchestratorSettings, ORCHESTRATOR_DEFAULTS } from '../apps/local-server/src/orchestrator.js';
import { keepOrchestrator, validateLayout } from '../apps/local-server/src/ui-state.js';
import * as workspaceV1 from '../apps/plugin-api/v1/workspace.js';
import { busPrompt, chatPrompt, ORCHESTRATOR_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { openChatSession, seedChat } from '../apps/local-server/src/chat.js';
import { createOrchestrator } from '../apps/desktop/builtin-plugins/orchestrator/watch.mjs';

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

test('settings are cleaned, and an invalid saved value is refused', () => {
  assert.deepEqual(orchestratorSettings(undefined), ORCHESTRATOR_DEFAULTS);
  assert.deepEqual(orchestratorSettings({ done: 'nope', hourlyCap: 9999, stallMinutes: 0, prBase: 'develop' }), { ...ORCHESTRATOR_DEFAULTS, hourlyCap: 120, stallMinutes: 2, prBase: 'develop' });
  assert.ok(validOrchestratorSettings(undefined));
  assert.ok(validOrchestratorSettings({ auto: true, done: 'pr', prBase: 'develop' }));
  for (const bad of [{ auto: 'yes' }, { done: 'merge' }, { hourlyCap: 0 }, { prBase: 'a b' }, { extra: 1 }, [], 'x']) assert.ok(!validOrchestratorSettings(bad), JSON.stringify(bad));
});

test('the finish request follows the setting and never asks for a protected branch', () => {
  assert.match(finishRequest({ done: 'push' }, ['uncommitted']), /uncommitted changes[\s\S]*push your own working branch[\s\S]*Never push to master, main or stage/);
  assert.match(finishRequest({ done: 'commit' }, ['uncommitted']), /Do not push\./);
  assert.match(finishRequest({ done: 'pr', prBase: 'develop' }, ['unpushed']), /not pushed[\s\S]*pull request into develop\. Do not merge it\./);
  assert.match(finishRequest({ done: 'report', note: '커밋 메시지는 한국어로' }, []), /Report the state[\s\S]*커밋 메시지는 한국어로/);
});

test('the orchestrator fills its tab alone in the saved layout, and there is only one', () => {
  const orch = { id: 'o1', kind: 'chat', agent: 'claude', orchestrator: true };
  assert.equal(validateLayout([{ id: 't1', pane: orch }, { id: 't2', pane: { id: 'c1', kind: 'chat' } }]).length, 2);
  for (const bad of [
    [{ id: 't1', pane: { direction: 'row', sizes: [1, 1], children: [orch, { id: 'c1', kind: 'chat' }] } }],
    [{ id: 't1', pane: { ...orch, kind: 'terminal' } }],
    [{ id: 't1', pane: { ...orch, orchestrator: 'yes' } }],
    [{ id: 't1', pane: orch }, { id: 't2', pane: { ...orch, id: 'o2' } }]
  ]) assert.throws(() => validateLayout(bad), /화면 상태/);
});

test('a remote device sees the orchestrator tab and its panel, but never appoints one (plugin API v1)', () => {
  const tabs = [{ id: 't1', title: '오케스트레이터', pane: { id: 'o1', kind: 'chat', agent: 'claude', orchestrator: true } },
    { id: 't2', pane: { id: 'k1', kind: 'console', plugin: 'demo' } }, { id: 't3', pane: { id: 'e1', kind: 'editor', tabs: ['file:a'], pinned: ['file:a'] } }];
  // The layout reaches the device whole (the pin, a console tab's plugin, pinned editor tabs) and comes back valid.
  const event = workspaceV1.event({ type: 'ui/changed', paneTabs: tabs });
  assert.deepEqual(event.paneTabs, tabs);
  assert.equal(validateLayout(workspaceV1.request('ui/layout', { paneTabs: tabs }).paneTabs).length, 3);
  // The chat's role shows; it is never asked for.
  assert.equal(workspaceV1.result('chat/open', { id: 'o1', state: { status: 'idle', role: 'orchestrator' } }).state.role, 'orchestrator');
  assert.equal('role' in workspaceV1.request('chat/open', { id: 'o1', role: 'orchestrator' }), false);
  // The panel reads the overview and sends the canned requests as ADE's.
  assert.deepEqual(workspaceV1.request('orchestrator/overview', { projectId: 'p', scope: 'all' }), { projectId: 'p' });
  assert.equal(workspaceV1.request('chat/send', { id: 'c1', text: 'x', by: 'ade' }).by, 'ade');
  const view = workspaceV1.result('orchestrator/overview', { at: 1, settings: { auto: true }, agents: [{ id: 'c1', agent: 'codex', flags: ['error'], secret: 1, git: { branch: 'b', dirty: 1, files: ['x'] }, lastRequest: { at: 1, text: 'hi', state: 'done' } }],
    waiting: [{ chatId: 'c1', kind: 'approval', requestId: 'r', tool: 'Bash', text: 'ls', at: 2, extra: 1 }], requests: [] });
  assert.deepEqual(view, { at: 1, agents: [{ id: 'c1', agent: 'codex', flags: ['error'], git: { branch: 'b', dirty: 1 }, lastRequest: { at: 1, text: 'hi', state: 'done' } }],
    waiting: [{ chatId: 'c1', kind: 'approval', requestId: 'r', tool: 'Bash', text: 'ls', at: 2 }], requests: [] });
  assert.deepEqual(workspaceV1.result('app/state', { settings: { orchestrator: { auto: true }, nope: 1 } }).settings, { orchestrator: { auto: true } });
});

test('a layout from a remote device keeps the orchestrator pin where the PC put it, and adds none', () => {
  const orch = { id: 'o1', kind: 'chat', agent: 'claude', orchestrator: true }, chat = { id: 'c1', kind: 'chat', agent: 'claude' };
  const saved = [{ id: 't1', pane: orch }, { id: 't2', pane: chat }];
  // The device lost the flag (an older plugin filter): it comes back on the same chat.
  assert.deepEqual(keepOrchestrator(saved, [{ id: 't1', pane: { ...orch, orchestrator: undefined } }, { id: 't2', pane: chat }].map(tab => ({ ...tab, pane: JSON.parse(JSON.stringify(tab.pane)) }))), saved);
  // The device put the flag on another chat: dropped there, kept on the PC's.
  assert.deepEqual(keepOrchestrator(saved, [{ id: 't1', pane: { ...orch, orchestrator: undefined } }, { id: 't2', pane: { ...chat, orchestrator: true } }].map(tab => ({ ...tab, pane: JSON.parse(JSON.stringify(tab.pane)) }))), saved);
  // No orchestrator on the PC: a device cannot make one.
  assert.deepEqual(keepOrchestrator([{ id: 't2', pane: chat }], [{ id: 't9', pane: { id: 'n1', kind: 'chat', orchestrator: true } }]), [{ id: 't9', pane: { id: 'n1', kind: 'chat' } }]);
  // The tab closed on the device stays closed; a split tab is left alone.
  const split = { direction: 'row', sizes: [1, 1], children: [chat, { id: 'c2', kind: 'chat' }] };
  assert.deepEqual(keepOrchestrator(saved, [{ id: 't2', pane: split }]), [{ id: 't2', pane: split }]);
  assert.deepEqual(keepOrchestrator(saved, [{ id: 't3', pane: null }]), [{ id: 't3', pane: null }]);
});

test('the system prompt: bus rules with the chat\'s own tag, and the orchestrator\'s job only for the orchestrator', () => {
  const plain = chatPrompt(false, false, 'claude');
  assert.equal(plain, undefined);
  const bus = chatPrompt(false, false, 'codex', false, false, false, 'abcDEF123_-x');
  assert.ok(bus.endsWith(busPrompt('abcDEF123_-x')));
  assert.match(bus, /\[ADE agent bus #abcDEF123_-x\]/);
  assert.match(bus, /orchestrator the user appointed[\s\S]*merging into master, main or stage/);
  assert.ok(!bus.includes(ORCHESTRATOR_PROMPT));
  assert.ok(chatPrompt(false, false, 'claude', false, false, false, 'abcDEF123_-x', true).endsWith(ORCHESTRATOR_PROMPT));
});

test('the last messages of a chat as text, with who wrote each', () => {
  const tail = transcriptTail([user('first', 1), answer('one', 2), user('[ADE agent bus] Message', 3), user('note', 4, { by: 'ade' }), { kind: 'result', status: 'failed', text: 'boom', at: 5 }], 4);
  assert.deepEqual(tail.map(item => item.from), ['assistant', 'agent', 'ade', 'ade']);
  assert.match(tail.at(-1).text, /failed, boom/);
});

test('overview: flags per chat, what waits on the user, and requests; the orchestrator itself is not watched', async () => {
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
});

// ---- the plugin ----
function server({ peers, views = {} }) {
  const calls = [];
  const api = async (action, input) => {
    calls.push({ action, input });
    if (action === 'chat/peers') return peers.filter(peer => input.scope === 'all' || peer.projectId === input.projectId);
    if (action === 'orchestrator/overview') return views[input.projectId];
    if (action === 'orchestrator/read') return { messages: [{ from: 'assistant', text: 'done' }] };
    if (action === 'chat/open') { peers.push({ id: input.id, projectId: input.projectId, agent: input.agent, status: 'idle', busTag: 'newchat_tag1' }); return {}; }
    return {};
  };
  return { api, calls, sends: () => calls.filter(call => call.action === 'chat/send') };
}
const orchPeer = { id: 'o', projectId: 'p', agent: 'claude', title: 'orch', status: 'idle', role: 'orchestrator', lastUsers: [{ text: 'keep the agents going', at: 1 }] };

test('only the appointed orchestrator chat can use the tools', async () => {
  const { api } = server({ peers: [orchPeer, { id: 'c', projectId: 'p', agent: 'codex', status: 'idle' }] });
  const orch = createOrchestrator({ api });
  assert.equal(await orch.isOrchestrator({ chatId: 'o', projectId: 'p', agent: 'claude' }), true);
  assert.equal(await orch.isOrchestrator({ chatId: 'c', projectId: 'p', agent: 'codex' }), false);
  await assert.rejects(orch.overview({ chatId: 'c', projectId: 'p', agent: 'codex' }), error => error.code === 'NOT_ORCHESTRATOR');
});

test('open_agent opens a tab and gives the task with the delegation header; wait_for_agent returns when the chat worked and is idle', async () => {
  const peers = [orchPeer];
  const { api, sends, calls: allCalls } = server({ peers });
  const calls = action => allCalls.filter(call => call.action === action);
  let clock = 0;
  const orch = createOrchestrator({ api, now: () => clock, sleep: async ms => { clock += ms; const fresh = peers.at(-1); fresh.status = clock < 4000 ? 'working' : 'idle'; } });
  const opened = await orch.open({ chatId: 'o', projectId: 'p', agent: 'claude' }, { agent: 'codex', task: 'add a test for login' });
  const [send] = sends();
  assert.equal(send.input.id, opened.id);
  assert.match(send.input.text, /^\[ADE agent bus #newchat_tag1\][\s\S]*the sender is the orchestrator the user appointed[\s\S]*keep the agents going[\s\S]*---\nadd a test for login$/);
  const waited = await orch.wait({ chatId: 'o', projectId: 'p', agent: 'claude' }, { chat: opened.id, timeout_seconds: 60 });
  assert.equal(waited.status, 'idle');
  const second = await orch.open({ chatId: 'o', projectId: 'p', agent: 'claude' }, { agent: 'claude', task: 'x', model: 'haiku', effort: 'low' });
  assert.deepEqual(calls('chat/open').at(-1).input, { projectId: 'p', id: second.id, agent: 'claude', show: true, background: true, model: 'haiku', effort: 'low' });
  await assert.rejects(orch.open({ chatId: 'o', projectId: 'p', agent: 'claude' }, { agent: 'cursor', task: 'x', effort: 'low' }), /effort/);
  await assert.rejects(orch.open({ chatId: 'o', projectId: 'p', agent: 'claude' }, { task: 'x', model: 'bad model!' }), /model/);
  assert.deepEqual(waited.messages, [{ from: 'assistant', text: 'done' }]);
});

test('automatic mode: a finished chat with uncommitted work is asked to finish at once; other findings wake the orchestrator once, after a minute', async () => {
  const peers = [orchPeer, { id: 'a', projectId: 'p', agent: 'codex', status: 'idle', busTag: 'chat_a_tag01' }, { id: 'b', projectId: 'p', agent: 'claude', status: 'working' }];
  const agents = [
    { id: 'a', projectId: 'p', agent: 'codex', title: 'A', flags: ['uncommitted'], turnAt: 1, lastRequest: { at: 1, text: 'fix it' }, finish: 'Commit and push.' },
    { id: 'b', projectId: 'p', agent: 'claude', title: 'B', flags: ['stalled'], turnAt: 2, lastRequest: { at: 2, text: 'long job' } }
  ];
  const { api: serverApi, sends } = server({ peers, views: { p: { settings: { ...ORCHESTRATOR_DEFAULTS, auto: true }, agents } } });
  let clock = 0;
  // A send takes a moment, like the real one: the turn it starts is stamped before the send returns.
  const api = async (action, input) => { const value = await serverApi(action, input); if (action === 'chat/send') clock += 500; return value; };
  const orch = createOrchestrator({ api, now: () => clock });
  await orch.tick();
  assert.deepEqual(sends().map(call => call.input.id), ['a']);
  assert.match(sends()[0].input.text, /^\[ADE agent bus #chat_a_tag01\][\s\S]*---\nCommit and push\.$/);
  clock = 30_000; await orch.tick();
  assert.equal(sends().length, 1, 'nothing repeats, and the batch waits for its minute');
  clock = 61_000; await orch.tick();
  const wake = sends()[1];
  assert.equal(wake.input.id, 'o');
  assert.match(wake.input.text, /^\[ADE orchestrator\][\s\S]*"B" \(id b\) has shown no activity[\s\S]*long job/);
  clock = 200_000; await orch.tick();
  assert.equal(sends().length, 2, 'each finding is acted on once');
  agents[0].turnAt = 200; clock = 210_000; await orch.tick();
  assert.equal(sends().length, 2, 'the turn the finish request started is not asked again');
  agents[0].turnAt = 300_000; clock = 310_000; await orch.tick();
  assert.equal(sends().length, 2, 'not twice within ten minutes');
  clock = 700_000; await orch.tick();
  assert.deepEqual(sends().map(call => call.input.id).at(-1), 'a', 'a later task of that chat that ends uncommitted is asked again');
});

test('automatic mode stays off unless the setting is on, and stops at the hourly cap', async () => {
  const peers = [orchPeer, ...[1, 2, 3].map(n => ({ id: `c${n}`, projectId: 'p', agent: 'codex', status: 'idle' }))];
  const agents = [1, 2, 3].map(n => ({ id: `c${n}`, projectId: 'p', agent: 'codex', flags: ['unpushed'], turnAt: n, lastRequest: { at: n, text: 'x' }, finish: 'push' }));
  const off = server({ peers, views: { p: { settings: ORCHESTRATOR_DEFAULTS, agents } } });
  await createOrchestrator({ api: off.api }).tick();
  assert.equal(off.sends().length, 0);
  const capped = server({ peers, views: { p: { settings: { ...ORCHESTRATOR_DEFAULTS, auto: true, hourlyCap: 2 }, agents } } });
  await createOrchestrator({ api: capped.api, now: () => 0 }).tick();
  assert.equal(capped.sends().length, 2);
  // Saved as manual: the tick reads only the setting, and never builds an overview.
  const calls = [], manual = async (action, input) => { calls.push(action); return action === 'settings/get' ? { settings: { orchestrator: { auto: false } } } : off.api(action, input); };
  assert.equal(await createOrchestrator({ api: manual }).tick(), false, 'manual: the host looks again only after a minute');
  assert.deepEqual(calls, ['settings/get']);
  assert.equal(await createOrchestrator({ api: capped.api, now: () => 0 }).tick(), true);
  // Approvals and questions are the user's: they never wake the orchestrator.
  const asks = server({ peers, views: { p: { settings: { ...ORCHESTRATOR_DEFAULTS, auto: true }, agents: [{ id: 'c1', projectId: 'p', agent: 'codex', flags: ['approval', 'question'], turnAt: 1 }] } } });
  let clock = 0; const watcher = createOrchestrator({ api: asks.api, now: () => clock });
  await watcher.tick(); clock = 120_000; await watcher.tick();
  assert.equal(asks.sends().length, 0);
});
