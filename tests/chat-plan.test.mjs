import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { cleanPlanHandoff, handoffMode, handoffPrompt, isPlanRequest, planDigest, planFlowAgent, PLAN_HANDED_OFF, validPlanHandoff } from '../apps/local-server/src/chat-plan.js';
import { chatCapabilities } from '../apps/local-server/src/chat-rpc.js';

const until = async (predicate, message = 'chat did not settle', attempts = 300) => { for (let i = 0; i < attempts; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(message); };
const fake = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));

test('a hand-off target is { agent, model, effort? } or null, nothing else', () => {
  assert.equal(validPlanHandoff(null), true);
  assert.equal(validPlanHandoff({ agent: 'codex', model: 'gpt-5.5' }), true);
  assert.equal(validPlanHandoff({ agent: 'claude', model: 'sonnet', effort: 'low' }), true);
  for (const bad of [undefined, 'x', [], {}, { agent: 'gemini', model: 'x' }, { agent: 'claude' }, { agent: 'claude', model: 'bad model!' }, { agent: 'claude', model: 'sonnet', effort: 'ultra' }, { agent: 'cursor', model: 'gpt-5', effort: 'low' }]) assert.equal(validPlanHandoff(bad), false, JSON.stringify(bad));
  assert.deepEqual(cleanPlanHandoff({ agent: 'claude', model: 'sonnet', evil: 1 }), { agent: 'claude', model: 'sonnet' });
  assert.equal(cleanPlanHandoff({ agent: 'x', model: 'y' }), null);
  assert.deepEqual([handoffMode('claude'), handoffMode('codex')], ['auto', 'auto']);
});

test('Claude and Codex offer plan approval; the request is recognised by tool and text', () => {
  assert.deepEqual(['claude', 'cursor', 'codex', 'grok'].map(planFlowAgent), [true, false, true, false]);
  assert.equal(chatCapabilities('claude').planFlow, true);
  assert.equal(chatCapabilities('codex').planFlow, true);
  const ask = (tool, plan) => ({ kind: 'approval', phase: 'request', requestId: 'r', tool, input: { plan } });
  assert.equal(isPlanRequest(ask('ExitPlanMode', '# x')), true);
  assert.equal(isPlanRequest(ask('계획 승인', '# x')), true);
  assert.equal(isPlanRequest(ask('ExitPlanMode', '  ')), false);
  assert.equal(isPlanRequest(ask('Bash', '# x')), false);
  assert.equal(isPlanRequest({ ...ask('ExitPlanMode', '# x'), phase: 'answer' }), false);
});

test('the digest keeps the requests, the files planning looked at and its last remarks, and forgets what came before a /clear', () => {
  const say = text => ({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] });
  const events = [
    { kind: 'user', text: '옛 요청' }, say('옛 메모'),
    { kind: 'divider' },
    { kind: 'user', text: '로그인을 고쳐 줘' }, { kind: 'user', text: '캡처', by: 'ade' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'tool_use', id: '1', name: 'Read', input: { file_path: 'a.js' } }, { type: 'tool_use', id: '2', name: 'Grep', input: { pattern: 'login' } }, { type: 'tool_use', id: '3', name: 'Bash', input: { command: 'ls' } }] },
    { kind: 'message', role: 'assistant', parentToolUseId: 'sub', blocks: [{ type: 'tool_use', id: '4', name: 'Read', input: { file_path: 'sub.js' } }] },
    say('a.js가 원인입니다.'),
  ];
  const digest = planDigest(events);
  assert.deepEqual(digest.requests, ['로그인을 고쳐 줘']);
  assert.deepEqual(digest.files.map(item => item.file), ['a.js', 'login']);
  assert.deepEqual(digest.notes, ['a.js가 원인입니다.']);
  const prompt = handoffPrompt({ plan: '# 계획\n1. 고친다', digest, from: 'Claude opus' });
  assert.match(prompt, /같은 조사를 처음부터 다시 하지 말고/);
  assert.match(prompt, /계획을 세운 곳: Claude opus/);
  assert.match(prompt, /## 사용자 요청\n로그인을 고쳐 줘/);
  assert.match(prompt, /## 계획서\n# 계획\n1\. 고친다/);
  assert.match(prompt, /살펴본 파일: a\.js, login/);
  assert.doesNotMatch(prompt, /옛 요청|sub\.js/);
  assert.equal(planDigest([]).requests.length, 0);
  assert.doesNotMatch(handoffPrompt({ plan: 'p', digest: planDigest([]) }), /## 맥락 요약/);
});

async function open(t, id, extra = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-plan-'));
  const session = await openChatSession({ directory, id, cwd: directory, executable: process.execPath, executableArgs: [fake], env: {}, defaults: { permissionMode: 'plan', ...extra.defaults }, ...extra.options });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  return session;
}

test('자동 계획: the plan is approved the moment it is asked for, the chat leaves Plan mode for Auto, and the plan stays in the thread', { timeout: 20_000 }, async t => {
  const session = await open(t, 'auto-plan', { defaults: { autoPlan: true } });
  assert.equal(session.state().autoPlan, true);
  assert.equal(session.state().permissionMode, 'plan');
  await session.send('planask');
  await until(() => session.replay().events.some(event => event.kind === 'plan_flow'));
  await until(() => session.state().status === 'idle');
  const events = session.replay().events, flow = events.find(event => event.kind === 'plan_flow');
  assert.deepEqual([flow.phase, flow.mode, flow.tool, typeof flow.at], ['auto', 'auto', 'ExitPlanMode', 'number']);
  assert.match(flow.plan, /^# 계획/);
  assert.equal(events.some(event => event.kind === 'approval' && event.phase === 'request'), false, 'no card to decide');
  assert.equal(session.state().pending, 0);
  assert.equal(session.state().permissionMode, 'auto');
  const said = events.filter(event => event.kind === 'message').flatMap(event => event.blocks).map(block => block.text ?? '').join('\n');
  assert.match(said, /plan=allow\|\[\{"type":"setMode","mode":"auto","destination":"session"\}\]\|/);
});

test('the mode an approved plan continues in is reported as the last pick, by hand or by 자동 계획, and a refusal reports nothing', { timeout: 30_000 }, async t => {
  const picked = [];
  const options = { onModePicked: mode => picked.push(mode) };
  const manual = await open(t, 'pick-manual', { options });
  await manual.send('planask');
  await until(() => manual.state().pending === 1);
  const requestId = manual.replay().events.find(event => event.kind === 'approval' && event.phase === 'request').requestId;
  await manual.approve(requestId, { allow: true, mode: 'acceptEdits' });
  assert.deepEqual(picked, ['acceptEdits']);
  const auto = await open(t, 'pick-auto', { defaults: { autoPlan: true }, options });
  await auto.send('planask');
  await until(() => picked.length === 2);
  assert.deepEqual(picked, ['acceptEdits', 'auto']);
  const refused = await open(t, 'pick-refused', { options });
  await refused.send('planask');
  await until(() => refused.state().pending === 1);
  await refused.approve(refused.replay().events.find(event => event.kind === 'approval' && event.phase === 'request').requestId, { allow: false });
  assert.deepEqual(picked, ['acceptEdits', 'auto']);
});

test('without 자동 계획 the plan waits for the user, and turning it on later only affects the next plan', { timeout: 20_000 }, async t => {
  const session = await open(t, 'manual-plan');
  await session.send('planask');
  await until(() => session.state().pending === 1);
  assert.equal(session.state().permissionMode, 'plan');
  await session.setPlanFlow({ autoPlan: true });
  assert.equal(session.state().autoPlan, true);
  assert.equal(session.state().pending, 1, 'the card already shown is left to the user');
  await assert.rejects(session.setPlanFlow({ autoPlan: 'yes' }), { code: 'INVALID_INPUT' });
  await assert.rejects(session.setPlanFlow({ planHandoff: { agent: 'x', model: 'y' } }), { code: 'INVALID_INPUT' });
});

test('계획서 전달: the plan and a digest go to a new chat on the chosen model, and this chat stops without building it', { timeout: 20_000 }, async t => {
  const handed = [];
  const session = await open(t, 'handoff', { options: { onPlanHandoff: async input => { handed.push(input); return { id: 'child-chat', agent: input.target.agent }; } } });
  await session.setPlanFlow({ planHandoff: { agent: 'codex', model: 'gpt-5.5' } });
  assert.deepEqual(session.state().planHandoff, { agent: 'codex', model: 'gpt-5.5' });
  await session.send('로그인을 고쳐 줘');
  await until(() => session.state().status === 'idle');
  await session.send('planask');
  await until(() => session.state().pending === 1);
  const request = session.replay().events.find(event => event.kind === 'approval' && event.phase === 'request');
  await session.handoffPlan(request.requestId);
  assert.equal(handed.length, 1);
  assert.deepEqual(handed[0].target, { agent: 'codex', model: 'gpt-5.5' });
  assert.match(handed[0].text, /## 계획서\n# 계획\n\n## 단계\n1\. 구현/);
  assert.match(handed[0].text, /로그인을 고쳐 줘/);
  assert.match(handed[0].text, /src\/a\.js/);
  await until(() => session.replay().events.some(event => event.kind === 'plan_flow'));
  const flow = session.replay().events.find(event => event.kind === 'plan_flow');
  assert.deepEqual([flow.phase, flow.chatId, flow.target], ['handoff', 'child-chat', { agent: 'codex', model: 'gpt-5.5' }]);
  assert.equal(session.state().pending, 0);
  await until(() => session.replay().events.some(event => event.kind === 'message' && event.blocks?.some(block => String(block.text).startsWith('plan=deny'))));
  const said = session.replay().events.flatMap(event => event.blocks ?? []).map(block => block.text ?? '').join('\n');
  assert.ok(said.includes(PLAN_HANDED_OFF), 'the refusal says it was handed off');
  await assert.rejects(session.handoffPlan(request.requestId), { code: 'NOT_FOUND' });
});

test('계획서 전달 needs a target, and a failed hand-off leaves the plan waiting', { timeout: 20_000 }, async t => {
  const session = await open(t, 'handoff-fail', { options: { onPlanHandoff: async () => { throw new Error('API 키가 없습니다'); } } });
  await session.send('planask');
  await until(() => session.state().pending === 1);
  const request = session.replay().events.find(event => event.kind === 'approval' && event.phase === 'request');
  await assert.rejects(session.handoffPlan(request.requestId), { code: 'INVALID_INPUT' });
  await session.setPlanFlow({ planHandoff: { agent: 'claude', model: 'sonnet' } });
  await assert.rejects(session.handoffPlan(request.requestId), /API 키가 없습니다/);
  assert.equal(session.state().pending, 1);
  assert.equal(session.replay().events.some(event => event.kind === 'plan_flow'), false);
});

test('자동 계획 with a target hands the plan over by itself; a failure shows the plan card with the reason', { timeout: 20_000 }, async t => {
  const handed = [];
  const ok = await open(t, 'auto-handoff', { defaults: { autoPlan: true, planHandoff: { agent: 'codex', model: 'gpt-5.5' } }, options: { onPlanHandoff: async input => { handed.push(input); return { id: 'c1', agent: 'codex' }; } } });
  await ok.send('planask');
  await until(() => ok.replay().events.some(event => event.kind === 'plan_flow'));
  assert.equal(ok.replay().events.find(event => event.kind === 'plan_flow').phase, 'handoff');
  assert.equal(handed.length, 1);
  const bad = await open(t, 'auto-handoff-fail', { defaults: { autoPlan: true, planHandoff: { agent: 'codex', model: 'gpt-5.5' } }, options: { onPlanHandoff: async () => { throw new Error('연결할 수 없습니다'); } } });
  await bad.send('planask');
  await until(() => bad.state().pending === 1);
  const events = bad.replay().events;
  assert.ok(events.some(event => event.kind === 'error' && /연결할 수 없습니다/.test(event.message)));
  assert.ok(events.some(event => event.kind === 'approval' && event.phase === 'request'), 'the user decides after all');
});

test('Codex holds a completed plan for approval, restores it after closing, and implements it once', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-plan-codex-'));
  const fixture = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
  const options = { directory, id: 'codex-plan', cwd: directory, agent: 'codex', executable: process.execPath, executableArgs: [fixture, 'codex'], defaults: { permissionMode: 'plan' } };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('codex-plan');
  await until(() => session.state().status === 'attention');
  const [plan] = session.replay().approvals;
  assert.equal(plan.input.plan, '# 계획\n테스트 파일을 작성합니다.');
  assert.equal(session.state().turns, 1, 'planning has already finished');
  const thread = session.state().sessionId;
  await session.close();
  session = await openChatSession(options);
  assert.equal(session.replay().approvals[0].requestId, plan.requestId);
  const approved = session.approve(plan.requestId, { allow: true, mode: 'auto' });
  await assert.rejects(session.approve(plan.requestId, { allow: true, mode: 'auto' }), { code: 'CHAT_BUSY' });
  await approved;
  await until(() => session.state().turns === 2 && session.state().status === 'idle');
  assert.equal(session.state().sessionId, thread);
  assert.equal(session.state().permissionMode, 'auto');
  await assert.rejects(session.approve(plan.requestId, { allow: true }), { code: 'NOT_FOUND' });
});

test('Codex can automatically hand a completed plan to the selected chat', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-handoff-codex-'));
  const fixture = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
  const target = { agent: 'claude', model: 'sonnet' }, sent = [];
  const session = await openChatSession({ directory, id: 'handoff', cwd: directory, agent: 'codex', executable: process.execPath, executableArgs: [fixture, 'codex'],
    defaults: { permissionMode: 'plan', autoPlan: true, planHandoff: target }, onPlanHandoff: request => { sent.push(request); return { id: 'next-chat' }; } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('codex-plan');
  await until(() => session.replay().events.some(event => event.kind === 'plan_flow' && event.phase === 'handoff'));
  assert.equal(session.state().status, 'idle');
  assert.equal(session.state().turns, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].target, target);
  assert.match(sent[0].text, /테스트 파일을 작성합니다/);
});

test('Codex automatic approval continues the same thread outside native plan mode', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-autoplan-codex-'));
  const fixture = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
  const session = await openChatSession({ directory, id: 'auto', cwd: directory, agent: 'codex', executable: process.execPath, executableArgs: [fixture, 'codex'],
    defaults: { permissionMode: 'plan', autoPlan: true } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('codex-plan');
  const thread = session.state().sessionId;
  await until(() => session.state().turns === 2 && session.state().status === 'idle');
  assert.equal(session.state().sessionId, thread);
  assert.equal(session.state().permissionMode, 'auto');
  assert.ok(session.replay().events.some(event => event.kind === 'plan_flow' && event.phase === 'auto'));
});
