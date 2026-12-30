import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { ASK_SKIPPED } from '../apps/local-server/src/chat-claude.js';
import { PLAN_HANDED_OFF } from '../apps/local-server/src/chat-plan.js';
import { autoReviewDenied, createChatProtocol, PLAN_BUILD } from '../apps/local-server/src/chat-rpc.js';
import { digestEvents } from '../apps/local-server/src/orchestrator.js';
import { approvalAgents, askedAnswers, autoDenial, fromReplay, planVerdict } from '../apps/web/src/chat-model.ts';

// Codex's plans and questions work like Claude's: a card holds the chat until the user decides, the decision is kept on the card's record, and no message of the
// user's appears for it.
const fixture = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
const until = async (predicate, message = 'chat did not settle') => { for (let i = 0; i < 500; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(message); };
const settle = () => new Promise(resolve => setTimeout(resolve, 120));

async function open(t, { mode = 'plan', defaults = {}, options = {}, env = {} } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-codex-cards-')), turnLog = path.join(directory, 'turns.log'), answerLog = path.join(directory, 'answers.log');
  const start = () => openChatSession({ directory, id: 'c', cwd: directory, agent: 'codex', executable: process.execPath, executableArgs: [fixture, 'codex'], env: { FAKE_TURN_LOG: turnLog, FAKE_ANSWER_LOG: answerLog, ...env }, defaults: { permissionMode: mode, ...defaults }, ...options });
  const sessions = [];
  t.after(async () => { for (const session of sessions) await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const lines = async file => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const handle = session => { sessions.push(session); return { session, directory, reopen: async () => handle(await start()), turns: () => lines(turnLog), answers: () => lines(answerLog), events: () => session.replay().events, card: () => session.replay().approvals[0],
    results: () => session.replay().events.filter(event => event.kind === 'tool_result'), said: () => session.replay().events.filter(event => event.kind === 'user' || event.kind === 'steer').map(event => event.text),
    ends: () => session.replay().events.filter(event => event.kind === 'result').map(event => event.status),
    waiting: () => until(() => session.state().status === 'attention'), idle: () => until(() => session.state().status === 'idle') }; };
  return handle(await start());
}
async function planned(t, extra) { const chat = await open(t, extra); await chat.session.send('plan'); await chat.waiting(); return chat; }

test('a Plan mode turn ends in the plan card; approving it leaves Plan mode and builds in the same thread, without a message of the user', { timeout: 20_000 }, async t => {
  const chat = await planned(t), card = chat.card();
  assert.equal(card.tool, 'ExitPlanMode');
  assert.match(card.input.plan, /^# 계획 1/);
  assert.equal(chat.events().some(event => event.kind === 'result'), false, 'the turn waits for the user, though Codex ended its own');
  assert.equal(existsSync(path.join(chat.directory, 'built.txt')), false, 'nothing is built before the approval');
  const block = chat.events().filter(event => event.kind === 'message').flatMap(event => event.blocks);
  assert.deepEqual(block.map(item => [item.type, item.name]), [['tool_use', 'ExitPlanMode']], 'the plan is not said a second time as text');
  await chat.session.approve(card.requestId, { allow: true, mode: 'acceptEdits' });
  await until(() => existsSync(path.join(chat.directory, 'built.txt')));
  await chat.idle();
  assert.equal(chat.session.state().permissionMode, 'acceptEdits');
  assert.deepEqual(chat.said(), ['plan']);
  assert.deepEqual(planVerdict(chat.results()[0].content, chat.results()[0].isError), { approved: true });
  const turns = await chat.turns();
  assert.deepEqual(turns.map(turn => [turn.mode, turn.sandbox]), [['plan', 'readOnly'], ['default', 'workspaceWrite']]);
  assert.equal(turns[1].text, PLAN_BUILD);
  assert.equal(chat.ends().length, 1, 'one turn, ended by the work the plan led to');
  assert.deepEqual(turns[0].settings, { model: 'codex-test', reasoning_effort: null, developer_instructions: null });
});

test('an approval that names no mode goes back to the one before Plan mode', { timeout: 20_000 }, async t => {
  const chat = await open(t, { mode: 'auto' });
  await chat.session.set({ permissionMode: 'plan' });
  await chat.session.send('plan'); await chat.waiting();
  await assert.rejects(chat.session.approve(chat.card().requestId, { allow: true, mode: 'plan' }), { code: 'INVALID_INPUT' });
  await chat.session.approve(chat.card().requestId, { allow: true });
  await until(() => existsSync(path.join(chat.directory, 'built.txt'))); await chat.idle();
  assert.equal(chat.session.state().permissionMode, 'auto');
});

test('a revision request brings a new plan and stays in Plan mode; a plain refusal only stops', { timeout: 20_000 }, async t => {
  const chat = await planned(t), first = chat.card().requestId;
  await chat.session.approve(first, { allow: false, message: '테스트도 넣어 줘' });
  await until(() => chat.card() && chat.card().requestId !== first);
  assert.match(chat.card().input.plan, /^# 계획 2/);
  assert.equal(chat.session.state().permissionMode, 'plan');
  assert.deepEqual(planVerdict(chat.results()[0].content, true), { approved: false, feedback: '테스트도 넣어 줘' });
  assert.deepEqual(chat.said(), ['plan'], 'the feedback is on the plan, not a message');
  await chat.session.approve(chat.card().requestId, { allow: false });
  await settle();
  assert.equal(chat.session.state().status, 'idle');
  assert.equal(chat.session.state().permissionMode, 'plan');
  assert.equal((await chat.turns()).length, 2);
  assert.deepEqual(chat.ends(), ['success']);
});

test('a message written while the plan waits is refused like in a running turn; stopping takes the card away and keeps Plan mode', { timeout: 20_000 }, async t => {
  const chat = await planned(t);
  await assert.rejects(chat.session.send('hello'), { code: 'CHAT_BUSY' });
  assert.ok(chat.card());
  await chat.session.interrupt();
  assert.equal(chat.session.state().status, 'idle');
  assert.equal(chat.session.state().permissionMode, 'plan');
  assert.deepEqual(chat.ends(), ['interrupted']);
  assert.deepEqual([chat.session.replay().approvals.length, chat.results()[0].isError], [0, true]);
});

test('the chat is never idle between the approval and the work it leads to', { timeout: 20_000 }, async t => {
  const seen = [], chat = await planned(t, { options: { onState: state => seen.push(state.status) } });
  seen.length = 0;
  await chat.session.approve(chat.card().requestId, { allow: true, mode: 'auto' });
  await until(() => chat.ends().length === 1); await chat.idle();
  assert.equal(seen.slice(0, seen.lastIndexOf('working') + 1).includes('idle'), false, seen.join(' '));
});

test('what is steered in while the plan waits goes out with the decision, into the turn that builds', { timeout: 20_000 }, async t => {
  const chat = await planned(t);
  await chat.session.send('[ADE agent bus] 이것도 봐 줘', [], { steer: true }); await settle();
  assert.equal((await chat.turns()).length, 1); assert.ok(chat.card());
  await chat.session.approve(chat.card().requestId, { allow: true, mode: 'auto' });
  await until(() => existsSync(path.join(chat.directory, 'built.txt'))); await chat.idle();
  assert.deepEqual(chat.events().filter(event => event.kind === 'steer').map(event => event.phase), ['queued', 'applied']);
  const turns = await chat.turns();
  assert.deepEqual([turns.length, turns[1].mode, turns[1].texts], [2, 'default', [PLAN_BUILD, '[ADE agent bus] 이것도 봐 줘']]);
});

for (const [name, decide, ends] of [
  ['approved', chat => chat.session.approve(chat.card().requestId, { allow: true, mode: 'acceptEdits' }), ['success']],
  ['revised', chat => chat.session.approve(chat.card().requestId, { allow: false, message: '더 짧게' }), []],
  ['given up by stopping', chat => chat.session.interrupt(), []],
  ['given up by writing on', chat => chat.session.send('hello'), ['success']]
]) test(`a plan that waited when the chat was closed is asked again when it is opened, and can be ${name}`, { timeout: 20_000 }, async t => {
  const chat = await planned(t);
  await chat.session.close();
  const again = await chat.reopen();
  assert.equal(again.session.state().status, 'attention');
  assert.match(again.card().input.plan, /^# 계획 1/);
  await decide(again);
  if (name === 'revised') { await until(() => again.events().filter(event => event.kind === 'approval' && event.phase === 'request').length === 2); assert.equal(again.session.state().status, 'attention'); }
  else { await again.idle(); if (ends.length) await until(() => again.ends().length === ends.length); }
  assert.deepEqual(again.ends(), ends);
  assert.equal(existsSync(path.join(chat.directory, 'built.txt')), name === 'approved');
  assert.equal(again.session.state().permissionMode, name === 'approved' ? 'acceptEdits' : 'plan');
  assert.equal(again.results().length, 1);
  await again.session.close();
  assert.equal((await chat.reopen()).session.replay().approvals.length, name === 'revised' ? 1 : 0, 'a decided card does not come back');
});

test('a turn that failed after its plan asks for nothing', { timeout: 20_000 }, async t => {
  const chat = await open(t);
  await chat.session.send('plan-fail'); await chat.idle();
  assert.equal(chat.events().some(event => event.kind === 'approval' && event.phase === 'request'), false);
});

test('자동 계획 approves a Codex plan by itself and works on in Auto', { timeout: 20_000 }, async t => {
  const chat = await open(t, { defaults: { autoPlan: true } });
  await chat.session.send('plan');
  await until(() => existsSync(path.join(chat.directory, 'built.txt'))); await chat.idle();
  assert.equal(chat.session.state().permissionMode, 'auto');
  assert.equal(chat.events().find(event => event.kind === 'plan_flow').phase, 'auto');
  assert.equal(chat.events().some(event => event.kind === 'approval' && event.phase === 'request'), false);
  assert.deepEqual((await chat.turns()).map(turn => turn.mode), ['plan', 'default']);
  assert.deepEqual(chat.ends(), ['success']);
});

test('계획서 전달 sends a Codex plan to another model and builds nothing here', { timeout: 20_000 }, async t => {
  const handed = [];
  const chat = await planned(t, { defaults: { planHandoff: { agent: 'claude', model: 'sonnet' } }, options: { onPlanHandoff: async input => { handed.push(input); return { id: 'x', agent: 'claude' }; } } });
  await chat.session.handoffPlan(chat.card().requestId); await settle();
  assert.match(handed[0].text, /계획을 세운 곳: Codex/);
  assert.equal(chat.results()[0].content, PLAN_HANDED_OFF);
  assert.equal((await chat.turns()).length, 1);
  assert.equal(chat.session.state().status, 'idle');
});

test('a setting changed while the plan waits is applied before the plan is built', { timeout: 20_000 }, async t => {
  const chat = await planned(t);
  await chat.session.set({ effort: 'high' });
  assert.ok(chat.card(), 'the card survives the change');
  await chat.session.approve(chat.card().requestId, { allow: true, mode: 'auto' });
  await until(() => existsSync(path.join(chat.directory, 'built.txt'))); await chat.idle();
  assert.equal((await chat.turns())[1].settings.reasoning_effort, 'high');
});

test('a run that ends in a plan has the plan as its answer', { timeout: 20_000 }, async t => {
  const chat = await planned(t);
  assert.match(digestEvents(chat.events()).lastAnswer.text, /^# 계획 1/);
});

test('a question holds the turn until it is answered, and the answer goes on in the same turn as a record, not as a message', { timeout: 20_000 }, async t => {
  const chat = await open(t, { mode: 'default' });
  await chat.session.send('question'); await chat.waiting(); await settle();
  assert.equal(chat.session.state().status, 'attention', 'autoResolutionMs does not answer for the user');
  const card = chat.card();
  assert.equal(card.tool, 'AskUserQuestion');
  assert.equal(card.questions[0].allowOther, true, 'an answer of their own, like Claude');
  assert.equal(chat.events().some(event => event.kind === 'result'), false);
  await chat.session.approve(card.requestId, { allow: true, answers: { q1: ['A'] } }); await chat.idle();
  assert.deepEqual(await chat.answers(), [{ answers: { q1: { answers: ['A'] } } }]);
  assert.equal((await chat.turns()).length, 1);
  assert.deepEqual(chat.said(), ['question']);
  const view = fromReplay(chat.session.replay()), asked = view.items.flatMap(item => item.kind === 'assistant' ? item.blocks : []).find(block => block.name === 'AskUserQuestion');
  assert.deepEqual(askedAnswers(asked.input.questions, view.results[asked.id].content), [{ picked: [0], other: '' }]);
});

test('a skipped question tells Codex what Claude is told', { timeout: 20_000 }, async t => {
  const chat = await open(t, { mode: 'default' });
  await chat.session.send('question'); await chat.waiting();
  await chat.session.approve(chat.card().requestId, { allow: false }); await chat.idle();
  assert.deepEqual(await chat.answers(), [{ answers: { q1: { answers: [ASK_SKIPPED] } } }]);
  assert.deepEqual([chat.results()[0].isError, chat.results()[0].content], [true, ASK_SKIPPED]);
});

test('an async question keeps the chat waiting after its turn; the answer starts the next turn without a message', { timeout: 20_000 }, async t => {
  const chat = await open(t, { mode: 'default' });
  await chat.session.send('async-ask'); await chat.waiting(); await settle();
  assert.deepEqual(chat.ends(), []);
  assert.equal(chat.session.state().status, 'attention');
  assert.equal(chat.card().tool, 'AskUserQuestion');
  await chat.session.approve(chat.card().requestId, { allow: true, answers: { q0: ['B'] } });
  await until(() => chat.ends().length === 1); await chat.idle();
  assert.match((await chat.turns())[1].text, /"첫 질문\?"="B"/);
  assert.deepEqual(chat.said(), ['async-ask']);
});

test('several async questions are told together once the last one is answered, and a repeated one is asked once', { timeout: 20_000 }, async t => {
  const chat = await open(t, { mode: 'default' });
  await chat.session.send('async-two'); await until(() => chat.session.replay().approvals.length === 2); await settle();
  const cards = chat.session.replay().approvals;
  assert.deepEqual(cards.map(card => card.questions[0].prompt), ['첫 질문?', '둘째 질문?']);
  await chat.session.approve(cards[0].requestId, { allow: true, answers: { q0: ['A'] } }); await settle();
  assert.equal((await chat.turns()).length, 1, 'the other one still waits');
  await chat.session.approve(cards[1].requestId, { allow: true, answers: { q0: ['직접 쓴 답'] } });
  await until(() => chat.ends().length === 1);
  const told = (await chat.turns())[1].texts.join('\n');
  assert.match(told, /"첫 질문\?"="A"/); assert.match(told, /"둘째 질문\?"="직접 쓴 답"/);
});

test('an async question asked while Codex works on is answered into the running turn, with no steering card', { timeout: 20_000 }, async t => {
  const chat = await open(t, { mode: 'default' });
  await chat.session.send('async-question'); await chat.waiting();
  await chat.session.approve(chat.card().requestId, { allow: true, answers: { q0: ['에뮬레이터'] } });
  await until(() => chat.session.state().status === 'working');
  let turns = []; for (let i = 0; i < 100 && turns.length < 2; i++) { turns = await chat.turns(); await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.match(turns[1].steer, /"어느 쪽에서 검증할까요\?"="에뮬레이터"/);
  assert.equal(chat.events().some(event => event.kind === 'steer'), false);
  await chat.session.interrupt(); await chat.idle();
});

for (const how of ['refused', 'unread']) test(`an answer given in the moment the turn ends is not lost (${how})`, { timeout: 20_000 }, async t => {
  const chat = await open(t, { mode: 'default' });
  await chat.session.send(`async-${how}`); await chat.waiting();
  await chat.session.approve(chat.card().requestId, { allow: true, answers: { q0: ['에뮬레이터'] } });
  await until(() => chat.ends().length === 1); await chat.idle();
  const turns = await chat.turns();
  assert.equal(turns.length, 2); assert.match(turns[1].text, /="에뮬레이터"/);
  assert.deepEqual(chat.ends(), ['success']);
});

test('a waiting plan and question are carried to the next server, and a secret answer is not written down', async () => {
  const make = () => { const events = [], sent = []; let protocol; const answers = { initialize: {}, 'model/list': { data: [] }, 'skills/list': { data: [] }, 'thread/start': { thread: { id: 't' }, model: 'm' }, 'turn/start': { turn: { id: 'u' } } };
    protocol = createChatProtocol('codex', { emit: event => events.push(event), write: async line => { const message = JSON.parse(line); sent.push(message); if (message.method in answers) queueMicrotask(() => protocol.handle({ id: message.id, result: answers[message.method] })); } });
    return { protocol, events, sent }; };
  const first = make();
  await first.protocol.initialize({ permissionMode: 'plan', addDirs: [] }, '/repo');
  assert.equal(first.sent.find(message => message.method === 'thread/start').params.config['features.default_mode_request_user_input'], true);
  await first.protocol.send('x', []);
  first.protocol.handle({ method: 'item/completed', params: { threadId: 't', turnId: 'u', item: { type: 'plan', id: 'p', text: '# x' } } });
  const mid = make(); mid.protocol.restore(JSON.parse(JSON.stringify(first.protocol.snapshot())));
  mid.protocol.handle({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'u', status: 'completed' } } });
  const card = mid.events.find(event => event.kind === 'approval');
  assert.deepEqual([card.tool, card.input.plan], ['ExitPlanMode', '# x']);
  const next = make(); next.protocol.restore(JSON.parse(JSON.stringify(mid.protocol.snapshot())));
  await next.protocol.approve(card.requestId, { allow: true });
  assert.deepEqual(next.events, [{ kind: 'tool_result', toolUseId: 'p', isError: false, content: 'User has approved your plan. You can now start coding.' }]);
  next.protocol.handle({ id: 7, method: 'item/tool/requestUserInput', params: { threadId: 't', turnId: 'u', itemId: 's', questions: [{ id: 'k', header: '', question: '토큰?', isOther: false, isSecret: true, options: null }] } });
  const last = make(); last.protocol.restore(JSON.parse(JSON.stringify(next.protocol.snapshot())));
  await last.protocol.approve('7', { allow: true, answers: { k: ['hunter2'] } });
  assert.deepEqual(last.sent.at(-1).result, { answers: { k: { answers: ['hunter2'] } } });
  assert.equal(JSON.stringify(last.events).includes('hunter2'), false);
});

test('what the auto review refused can be allowed: Codex gets its own record of it back, and is asked to run it again', { timeout: 20_000 }, async t => {
  const chat = await open(t, { mode: 'auto' });
  await chat.session.send('auto-denial'); await chat.idle();
  assert.equal(fromReplay(chat.session.replay()).blocked['command-1'].once, true);
  await chat.session.allowBlocked(['command-1'], { retry: false }); // 승인만: the reviewer is told, nothing is sent
  assert.equal((await chat.answers()).length, 1); assert.equal((await chat.turns()).length, 1);
  assert.equal(fromReplay(chat.session.replay()).blocked['command-1'].allowed, true);
  await chat.session.allowBlocked(['command-1']);
  await until(() => chat.ends().length === 2); await chat.idle();
  const event = (await chat.answers()).at(-1);
  assert.deepEqual([event.id, event.target_item_id, event.status, event.action.type, event.action.source, event.action.command], ['review-1', 'command-1', 'denied', 'command', 'unified_exec', 'pwd']);
  assert.match((await chat.turns())[1].text, /제가 직접 승인합니다[\s\S]*Bash: `pwd`/);
  assert.deepEqual(fromReplay(chat.session.replay()).blocked, {});
  assert.deepEqual(autoDenial(autoReviewDenied('위험 [높음]')), { reason: '위험 높음' });
});

function wire({ trusted } = {}) {
  const events = [], sent = [], answers = { initialize: {}, 'model/list': { data: [] }, 'skills/list': { data: [] }, 'thread/start': { thread: { id: 't' }, model: 'm' }, 'turn/start': { turn: { id: 'u' } } };
  const protocol = createChatProtocol('codex', { trusted, emit: event => events.push({ ...event, seq: events.length + 1 }), write: async line => { const message = JSON.parse(line); sent.push(message); if (message.method in answers) queueMicrotask(() => protocol.handle({ id: message.id, result: answers[message.method] })); } });
  return { protocol, events, sent, start: async () => { await protocol.initialize({ permissionMode: 'default', addDirs: [] }, '/repo'); await protocol.send('x', []); }, cards: () => events.filter(event => event.kind === 'approval' && event.phase === 'request') };
}
const mcpAsk = (id, extra = {}) => ({ id, method: 'mcpServer/elicitation/request', params: { threadId: 't', turnId: 'u', serverName: 'notes', mode: 'form', message: 'Allow the notes MCP server to run tool "save"?', requestedSchema: { type: 'object', properties: {} },
  _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'], tool_name: 'save', tool_params: { text: 'hi' } }, ...extra } });

test('an MCP tool asks on a card that offers to trust it, and a trusted one does not ask', async () => {
  const chat = wire(); await chat.start();
  chat.protocol.handle({ method: 'item/started', params: { threadId: 't', turnId: 'u', item: { type: 'mcpToolCall', id: 'call', server: 'notes', tool: 'save', arguments: { text: 'hi' }, status: 'inProgress' } } });
  chat.protocol.handle(mcpAsk(1));
  const [card] = chat.cards();
  assert.deepEqual([card.tool, card.input, card.toolUseId, card.mcp, card.suggestions], ['mcp__notes__save', { text: 'hi' }, 'call', { server: 'notes', tool: 'save' }, ['session']]);
  assert.deepEqual(fromReplay({ events: [], approvals: [card] }).approvals[0].mcp, card.mcp, 'a reload keeps the trust choice');
  await chat.protocol.approve('1', { allow: true });
  assert.deepEqual(chat.sent.at(-1).result, { action: 'accept', content: {} });
  chat.protocol.handle(mcpAsk(2)); await chat.protocol.approve('2', { allow: true, always: true });
  assert.deepEqual(chat.sent.at(-1).result, { action: 'accept', content: {}, _meta: { persist: 'session' } });
  chat.protocol.handle(mcpAsk(3)); await chat.protocol.approve('3', { allow: false });
  assert.deepEqual(chat.sent.at(-1).result, { action: 'decline', content: null });
  const trusting = wire({ trusted: () => [{ server: 'notes' }] }); await trusting.start();
  trusting.protocol.handle(mcpAsk(4));
  assert.deepEqual([trusting.sent.at(-1).id, trusting.sent.at(-1).result.action, trusting.cards().length], [4, 'accept', 0]);
});

test('a subagent of Codex asks the user too: its card names it and outlives the main turn', async () => {
  const chat = wire(); await chat.start();
  const ask = (id, threadId) => chat.protocol.handle({ id, method: 'item/commandExecution/requestApproval', params: { threadId, turnId: 'w', itemId: 'cmd', command: 'touch a' } });
  ask(1, 'stranger');
  assert.ok(chat.sent.at(-1).error);
  chat.protocol.handle({ method: 'item/completed', params: { threadId: 't', turnId: 'u', item: { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['w1'], agentsStates: { w1: { status: 'running' } }, prompt: '검증' } } });
  ask(2, 'w1');
  chat.protocol.handle({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'u', status: 'completed' } } });
  assert.equal(chat.events.at(-1).kind, 'result');
  const [card] = chat.cards(), view = fromReplay({ events: chat.events, approvals: [card] });
  assert.equal(approvalAgents(view.items, view.approvals).get('2'), card.asker);
  assert.equal(chat.events.some(event => event.phase === 'cancel'), false);
  await chat.protocol.approve('2', { allow: true });
  assert.deepEqual(chat.sent.at(-1).result, { decision: 'accept' });
  ask(3, 'w1'); chat.protocol.handle({ method: 'serverRequest/resolved', params: { threadId: 'w1', requestId: 3 } });
  assert.deepEqual([chat.events.at(-1).phase, chat.events.at(-1).requestId], ['cancel', '3']);
  await chat.protocol.send('y', []); ask(5, 'w1');
  chat.protocol.handle({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'u', status: 'interrupted' } } });
  assert.deepEqual([chat.sent.at(-1).id, chat.sent.at(-1).result], [5, { decision: 'decline' }], 'stopping refuses it, so the subagent does not wait forever');
});
