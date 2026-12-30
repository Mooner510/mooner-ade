import test from 'node:test';
import { setAgentMcpServers } from '../apps/local-server/src/terminal-sessions.js';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { agentExitBenign, chatFolder, openChatSession, seedChat, probeAgentModels } from '../apps/local-server/src/chat.js';
import { createAcpModelCache, acpSurface } from '../apps/local-server/src/acp-model-cache.js';
import { createApiSpend } from '../apps/local-server/src/api-spend.js';
import { CODEX_KEY_ENV } from '../apps/local-server/src/agent-accounts.js';
import { listCommands } from '../apps/local-server/src/slash-commands.js';
import { chatCapabilities, codexPermissions, createChatProtocol, keepGeneratedImage, sandboxOf, elicitationContent, elicitationQuestions } from '../apps/local-server/src/chat-rpc.js';
import { chatLaunchFiles } from '../apps/local-server/src/chat-launch-files.js';
import { agentsOf, contextGauge, contextReported, fromReplay, pendingAsyncQuestions, reduce } from '../apps/web/src/chat-model.ts';

test('Claude peer input is shown before its reply from either stream or transcript, once after reopen', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-peer-'));
  const sessionId = 'f0000000-0000-4000-8000-000000000001';
  const configDir = path.join(directory, 'claude'), projectDir = path.join(configDir, 'projects', directory.replace(/[^a-zA-Z0-9]/g, '-'));
  await mkdir(projectDir, { recursive: true });
  const transcript = path.join(projectDir, `${sessionId}.jsonl`);
  let received = 0;
  const ready = Promise.withResolvers();
  const options = { directory, id: 'peer', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], env: { CLAUDE_CONFIG_DIR: configDir, ADE_TEST_CLAUDE_SESSION: sessionId, ADE_TEST_PEER_TRANSCRIPT: transcript }, onEvent: event => { if (event.kind === 'peer_message' && ++received === 2) ready.resolve(); } };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('peer-messages');
  await ready.promise;
  const check = () => {
    const replay = session.replay(), items = fromReplay(replay).items;
    assert.deepEqual(items.map(item => item.kind), ['user', 'peer_message', 'peer_message', 'assistant']);
    assert.deepEqual(items.filter(item => item.kind === 'peer_message').map(item => [item.sender, item.text]), [['wave-3e', '테스트를 재실행했어요.'], ['wave-ac', '남은 검수를 이어서 실행했어요.']]);
    assert.equal(session.lastUserInstruction().text, 'peer-messages');
  };
  check();
  await session.close();
  session = await openChatSession(options);
  check();
  const snapshot = session.branchSnapshot('a0000000-0000-4000-8000-000000000003');
  assert.deepEqual(fromReplay(snapshot).items.map(item => item.kind), ['user', 'peer_message', 'peer_message', 'assistant']);

  // An existing ADE log from before the fix has the answer, but no received messages.
  const legacy = { ...options, id: 'legacy-peer' };
  await seedChat({ directory, id: legacy.id, events: session.replay().events.filter(event => event.kind !== 'peer_message'), meta: { sessionId, configDir } });
  await session.close();
  session = await openChatSession(legacy);
  check();
});

const fixture = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
const until = async (predicate, message = 'chat did not settle', attempts = 200) => { for (let i = 0; i < attempts; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(message); };

for (const agent of ['claude', 'codex']) test(`${agent}: a chat closed while its CLI is on its way leaves no CLI behind`, { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-closing-')), cli = path.join(directory, 'cli.mjs'), pids = path.join(directory, 'pids');
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } }, started = async () => (await readFile(pids, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number);
  t.after(async () => { for (const pid of await started()) if (alive(pid)) process.kill(pid); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await writeFile(cli, `import fs from 'node:fs'; fs.appendFileSync(process.env.ADE_TEST_PIDS, process.pid + '\\n'); process.stdin.resume(); setInterval(() => {}, 1000);`);
  // Everything the start asks the outside for is a moment the chat can be closed in, the last one right as the process is made.
  let calls = 0, at = Infinity, session = null, closing = null;
  const tick = () => { if (++calls === at) closing = session.close(); };
  const open = id => openChatSession({ directory, id, agent, cwd: directory, executable: process.execPath, executableArgs: [cli], onEvent() {}, prepare: async () => { tick(); return {}; }, env: () => { tick(); return { ADE_TEST_PIDS: pids, CLAUDE_CONFIG_DIR: path.join(directory, 'claude'), CODEX_HOME: path.join(directory, 'codex') }; } });
  for (let stage = 1, reached = true; reached; stage += 1) {
    session = await open(`c${stage}`); calls = 0; at = stage; closing = null;
    const sent = session.send('hello').then(() => null, error => error);
    for (const end = Date.now() + 1500; !closing && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 10));
    reached = Boolean(closing); at = Infinity; await (closing ?? session.close()); await sent;
    await new Promise(resolve => setTimeout(resolve, 150)); // a CLI that was let go would have written its pid by now
    assert.deepEqual((await started()).filter(alive), [], `closed at call ${stage}`); assert.ok(stage > 1 || reached);
  }
});

for (const agent of ['claude', 'codex']) {
  test(agent + ' adds color chip instructions at start and pins them across resume', async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-color-'));
    const executableArgs = agent === 'claude' ? [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))] : [fixture, agent];
    const prepareLaunch = chatLaunchFiles(directory);
    let session, prompt, settings;
    const open = options => openChatSession({ directory, cwd: directory, agent, executable: process.execPath, executableArgs,
      async prepare(root, context) {
        const launch = await prepareLaunch(root, context);
        prompt = launch.promptFile ? await readFile(launch.promptFile, 'utf8') : '';
        settings = JSON.parse(await readFile(launch.settingsFile, 'utf8'));
        return launch;
      }, ...options });
    t.after(async () => { await session?.close(); await rm(directory, { recursive: true, force: true }); });

    const options = { id: 'fresh', env: { EXPECT_COLOR_CHIPS: 'yes', CLAUDE_CONFIG_DIR: path.join(directory, 'claude') } };
    // The worktree guide is the user's choice now (Settings, off by default): it comes with the first message, like the UI setting.
    const plain = await open({ id: 'plain', env: options.env });
    await plain.send('hello');
    await until(() => plain.state().status === 'idle');
    if (agent === 'claude') assert.doesNotMatch(prompt, /# Working next to other chats/, 'off unless the user turned it on');
    await plain.close();
    session = await open(options);
    session.setInteractiveUi(true, true);
    await session.send('hello');
    await until(() => session.state().status === 'idle');
    const id = session.state().sessionId;
    assert.ok(id);
    if (agent === 'claude') assert.match(prompt, /# Color chips/);
    assert.equal(/# Working next to other chats/.test(prompt), agent === 'claude', 'the worktree guide is Claude only');
    const metaFile = path.join(chatFolder(directory, options.id), 'meta.json');
    assert.equal(JSON.parse(await readFile(metaFile, 'utf8')).colorChips, true);
    if (agent === 'claude') { assert.equal(JSON.parse(await readFile(metaFile, 'utf8')).leanContext, true); assert.ok(settings.skillOverrides, 'a new chat lists fewer skills'); }
    assert.equal(JSON.parse(await readFile(metaFile, 'utf8')).worktreeGuide, agent === 'claude' ? true : undefined);
    await session.close();
    session = await open(options);
    await session.send('again');
    await until(() => session.state().status === 'idle');
    assert.equal(session.state().sessionId, id);
    if (agent === 'claude') { assert.match(prompt, /# Color chips/); assert.ok(settings.skillOverrides, 'and keeps it on resume'); }
    assert.equal(/# Working next to other chats/.test(prompt), agent === 'claude', 'a resume keeps the same prompt');
    await session.close();

    const legacy = { id: 'legacy', env: { ...options.env, EXPECT_COLOR_CHIPS: 'no' } };
    await seedChat({ directory, id: legacy.id, events: [], meta: { agent, sessionId: id, mediaBlocks: true } });
    session = await open(legacy);
    await session.send('legacy');
    await until(() => session.state().status === 'idle');
    assert.equal(session.state().sessionId, id);
    if (agent === 'claude') { assert.doesNotMatch(prompt, /# Color chips/); assert.equal(settings.skillOverrides, undefined, 'an older chat keeps the skill list it started with'); }
    if (agent === 'claude') assert.doesNotMatch(prompt, /# Working next to other chats/, 'an older chat never gets it');
  });
}

async function setup(t, agent, extraEnv = () => ({})) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-test-'));
  const events = [], options = { directory, id: 'chat', cwd: directory, agent, executable: process.execPath, executableArgs: [fixture, agent], env: extraEnv(directory), onEvent: event => events.push(event) };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { directory, events, options, get session() { return session; }, async reopen() { await session.close(); session = await openChatSession(options); return session; } };
}
test('Grok sends ADE formatting instructions without adding them to chat messages', async t => {
  const ctx = await setup(t, 'grok', directory => ({ FAKE_CHAT_PROMPT_LOG: path.join(directory, 'wire.txt') }));
  const wire = () => readFile(ctx.options.env.FAKE_CHAT_PROMPT_LOG, 'utf8');
  await ctx.session.warm();
  ctx.session.setInteractiveUi(false);
  await ctx.session.send('스크린샷을 보여줘');
  await until(() => ctx.session.state().status === 'idle');
  const first = await wire();
  for (const heading of ['# File paths', '# Inline media in ADE Chat', '# Color chips']) assert.ok(first.includes(heading));
  assert.doesNotMatch(first, /# UI blocks/);
  assert.ok(first.endsWith('스크린샷을 보여줘'));

  await ctx.reopen();
  ctx.session.setInteractiveUi(true);
  await ctx.session.send('다시 보여줘');
  await until(() => ctx.session.state().status === 'idle');
  assert.match(await wire(), /# UI blocks/);
  assert.deepEqual(ctx.session.replay().events.filter(event => event.kind === 'user').map(event => event.text), ['스크린샷을 보여줘', '다시 보여줘']);

  await ctx.session.send('/native-command args');
  await until(() => ctx.session.state().status === 'idle');
  assert.equal(await wire(), '/native-command args');
});
test('Codex manual compact remains busy until its turn completes', async t => {
  const { session, events } = await setup(t, 'codex');
  await session.send('/compact');
  await until(() => events.some(event => event.kind === 'compact'));
  assert.equal(session.state().status, 'working');
  assert.ok(events.some(event => event.kind === 'delta' && event.phase === 'compacting' && event.active));
  assert.equal(events.filter(event => event.kind === 'result').length, 0);
  await until(() => session.state().status === 'idle');
  assert.equal(events.filter(event => event.kind === 'result').length, 1);
  await session.send('follow-up'); await until(() => session.state().status === 'idle');
  assert.ok(events.some(event => event.kind === 'user' && event.text === 'follow-up'));
});
test('Codex: a line typed as a steer during /compact waits as a steer and goes out as the next turn when the compaction ends', async t => {
  const { session, events } = await setup(t, 'codex');
  await session.send('/compact');
  await until(() => events.some(event => event.kind === 'delta' && event.phase === 'compacting' && event.active));
  assert.deepEqual(await session.send('first', [], { steer: true }), { steered: true, held: true });
  await session.send('second', [], { steer: true });
  const queued = events.filter(event => event.kind === 'steer' && event.phase === 'queued');
  assert.deepEqual(queued.map(event => [event.text, event.held]), [['first', 'compact'], ['second', 'compact']], 'shown as waiting steers');
  assert.equal(events.filter(event => event.kind === 'user').length, 1, 'nothing is sent into the compaction turn');
  await until(() => events.some(event => event.kind === 'user' && event.text === 'first\n\nsecond'));
  await until(() => session.state().status === 'idle');
  assert.deepEqual(events.filter(event => event.kind === 'steer' && event.phase === 'cancelled').map(event => [event.text, event.resent]), [['first', true], ['second', true]], 'the cards give way to the real message, without returning the text to the input');
  assert.ok(events.findIndex(event => event.kind === 'result') < events.findIndex(event => event.kind === 'user' && event.text === 'first\n\nsecond'), 'sent after the compaction ended');
});
test('Codex: ↑ takes a steer held during /compact back, and compaction instructions apply once', async t => {
  const { session, events } = await setup(t, 'codex', () => ({ EXPECT_CODEX_COMPACT_PROMPT: 'keep the API notes' }));
  await session.send('/compact keep the API notes');
  await session.send('mine', [], { steer: true });
  assert.equal(await session.cancelSteer(), true);
  assert.deepEqual(events.filter(event => event.kind === 'steer' && event.phase === 'cancelled').map(event => [event.text, event.resent]), [['mine', undefined]]);
  await until(() => session.state().status === 'idle');
  assert.equal(events.filter(event => event.kind === 'user').length, 1, 'a withdrawn line is not sent');
  assert.ok(events.some(event => event.kind === 'compact'));
  const thread = session.state().sessionId;
  await session.send('continue');
  await until(() => session.state().turns === 2 && session.state().status === 'idle');
  assert.equal(session.state().sessionId, thread);
  assert.equal(session.state().error, null);
});
test('Grok: Enter during a turn folds the line into it (interject) and the steer card becomes a message when Grok takes it in', async t => {
  const { session, events } = await setup(t, 'grok');
  assert.equal(session.state().capabilities.steer, true);
  await session.send('hold');
  await until(() => session.state().status === 'working');
  assert.deepEqual(await session.send('also this', [], { steer: true }), { steered: true });
  const phases = events.filter(event => event.kind === 'steer').map(event => event.phase);
  assert.deepEqual(phases, ['queued', 'applied'], 'queued, then applied when the interjection notification arrives');
  await assert.rejects(session.send('with picture', [{ mime: 'image/png', data: 'AAAA' }], { steer: true }), { code: 'CHAT_UNSUPPORTED' });
  assert.equal(events.filter(event => event.kind === 'user').length, 1, 'the line went into the running turn, not a new one');
});
test('Codex steers wait for a user-message echo in the same turn', async t => {
  const { session, events } = await setup(t, 'codex');
  const steerEvents = () => events.filter(event => event.kind === 'steer');
  await session.send('approval');
  await until(() => session.state().status === 'attention');
  await session.send('guidance', [], { steer: true });
  await session.send('guidance', [], { steer: true });
  assert.deepEqual(steerEvents().map(event => event.phase), ['queued', 'queued']);

  await session.approve(session.replay().approvals[0].requestId, { allow: true });
  await until(() => session.state().status === 'idle');
  const [first, second, appliedFirst, appliedSecond] = steerEvents();
  assert.notEqual(first.uuid, second.uuid);
  assert.deepEqual([appliedFirst, appliedSecond].map(event => [event.phase, event.uuid]), [['applied', first.uuid], ['applied', second.uuid]]);
  assert.equal([appliedFirst, appliedSecond].every(event => event.noRecall === true), true);
  assert.equal(fromReplay(session.replay()).items.filter(item => item.kind === 'user' && item.noRecall).length, 2);
  assert.deepEqual(events.filter(event => event.kind === 'user').map(event => event.text), ['approval']);
  assert.equal(events.filter(event => event.kind === 'result').length, 1);

  await session.send('approval');
  await until(() => session.state().status === 'attention');
  await session.send('interrupted guidance', [], { steer: true });
  await session.interrupt();
  await until(() => session.state().status === 'idle');
  assert.equal(steerEvents().at(-1).phase, 'cancelled');
});
test('Codex submits only the selected native auto-review denial before asking for a retry', async t => {
  const { session, events } = await setup(t, 'codex', () => ({ EXPECT_AUTO_REVIEW: '1' }));
  await session.set({ permissionMode: 'auto' });
  await session.send('auto-denial');
  await until(() => session.state().status === 'idle');
  const view = fromReplay(session.replay());
  assert.deepEqual(view.approvals, []);
  assert.deepEqual(Object.keys(view.blocked), ['review-1', 'review-3']);
  assert.equal(view.blocked['review-1'].reason, '작업 검토에서 차단했습니다.');
  assert.match(session.state().codexReviews['review-3'], /one argument/);
  await session.set({ permissionMode: 'bypassPermissions' });
  await assert.rejects(session.allowBlocked(['review-3']), error => error.code === 'NOT_FOUND');
  await session.set({ permissionMode: 'auto' });
  await assert.rejects(session.allowBlocked(['review-2']), error => error.code === 'NOT_FOUND');
  await assert.rejects(session.allowBlocked(['review-3'], { retry: false }), error => error.code === 'CHAT_UNSUPPORTED');
  await session.allowBlocked(['review-3']);
  await until(() => session.state().status === 'idle');
  assert.equal(events.filter(event => event.kind === 'denial_allow').length, 1);
  assert.deepEqual(events.find(event => event.kind === 'denial_allow').toolUseIds, ['review-3']);
  assert.deepEqual(session.state().codexReviews, {});
  await assert.rejects(session.allowBlocked(['review-3']), error => error.code === 'NOT_FOUND');
  assert.equal(session.lastUserInstruction().text, 'auto-denial');
});

test('Codex steers a retry into an active turn after recording the exact approval', async t => {
  const { session, events } = await setup(t, 'codex', () => ({ EXPECT_AUTO_REVIEW: '1' }));
  await session.set({ permissionMode: 'auto' });
  await session.send('auto-denial-held');
  await until(() => session.state().codexReviews['review-3']);
  assert.equal(session.state().status, 'working');
  await session.allowBlocked(['review-3']);
  await until(() => session.state().status === 'idle');
  const decision = events.findIndex(event => event.kind === 'denial_allow');
  const steer = events.findIndex(event => event.kind === 'steer' && event.phase === 'applied');
  assert.deepEqual(events[decision].toolUseIds, ['review-3']);
  assert.ok(steer > decision);
  assert.equal(events[steer].noRecall, true);
  assert.equal(events.filter(event => event.kind === 'user').length, 1);
  assert.equal(events.filter(event => event.kind === 'result').length, 1);
});

test('Codex shows a saved denial after the CLI has been replaced without re-authorizing it', async t => {
  const ctx = await setup(t, 'codex');
  await ctx.session.set({ permissionMode: 'auto' });
  await ctx.session.send('auto-denial');
  await until(() => ctx.session.state().status === 'idle');
  const restored = await ctx.reopen();
  assert.ok(fromReplay(restored.replay()).blocked['review-3']);
  assert.deepEqual(restored.state().codexReviews, {});
  await assert.rejects(restored.allowBlocked(['review-3']), error => error.code === 'NOT_FOUND');
});

test('Codex async questions keep their choices in chat replay and allow steering while work continues', async t => {
  const ctx = await setup(t, 'codex'), { session, events } = ctx;
  await session.send('async-question');
  await until(() => events.some(event => event.kind === 'message' && event.id === 'async-q1'));
  const replay = session.replay(), view = fromReplay(replay);
  assert.equal(session.state().status, 'working');
  assert.deepEqual(view.approvals, []);
  const question = view.items.find(item => item.kind === 'assistant' && item.id === 'async-q1');
  assert.equal(question.blocks.length, 1);
  assert.deepEqual(question.blocks[0].questions, [{ title: '어느 쪽에서 검증할까요?', options: ['실기기', '에뮬레이터'] }]);
  const [card] = pendingAsyncQuestions(view.items, new Set());
  assert.equal(card.prompt, '어느 쪽에서 검증할까요?');
  assert.deepEqual(card.options.map(option => option.label), ['실기기', '에뮬레이터']);
  assert.deepEqual(pendingAsyncQuestions(view.items, new Set([card.id])), []);
  await session.send('에뮬레이터', [], { steer: true });
  await until(() => events.some(event => event.kind === 'steer' && event.phase === 'applied' && event.text === '에뮬레이터'));
  await session.interrupt();
  await until(() => session.state().status === 'idle');
  const restored = await ctx.reopen();
  assert.deepEqual(restored.replay().events.find(event => event.kind === 'message' && event.id === 'async-q1').blocks[0].questions, question.blocks[0].questions);
  assert.deepEqual(pendingAsyncQuestions(fromReplay(restored.replay()).items, new Set()), []);
});
for (const agent of ['codex', 'grok']) {
  test(`${agent}: streaming, images, restart and exact session restore`, async t => {
    const ctx = await setup(t, agent), { session } = ctx;
    await session.send('hello', [{ mime: 'image/png', data: 'AAAA' }]);
    await until(() => session.state().status === 'idle');
    assert.ok(ctx.events.some(e => e.kind === 'delta' && e.text === '안녕'));
    assert.ok(ctx.events.some(e => e.kind === 'message' && e.blocks.some(b => b.text === '안녕')));
    assert.equal(session.state().costUsd, null);
    const id = session.state().sessionId;
    const restored = await ctx.reopen();
    assert.equal(restored.state().sessionId, id);
    await restored.send('again'); await until(() => restored.state().status === 'idle');
    assert.equal(restored.state().sessionId, id);
    assert.equal(restored.replay().events.filter(e => e.kind === 'user').length, 2);
    assert.equal(JSON.parse(await readFile(path.join(ctx.directory, 'chat/chat/meta.json'))).agent, agent);
    await assert.rejects(openChatSession({ ...ctx.options, agent: agent === 'codex' ? 'grok' : 'codex' }), /에이전트가 다릅니다/);
  });
  test(`${agent}: approval, question validation, interrupt, reset and unsupported controls`, async t => {
    const { session, events } = await setup(t, agent);
    await session.send('approval'); await until(() => session.state().status === 'attention');
    const approval = session.replay().approvals[0];
    await session.approve(approval.requestId, { allow: true, always: true }); await until(() => session.state().status === 'idle');
    await assert.rejects(session.approve(approval.requestId, { allow: true }), /이미 처리/);
    await session.send('question'); await until(() => session.state().status === 'attention');
    const question = session.replay().approvals[0];
    assert.equal(question.questions[0].id, 'q1');
    await assert.rejects(session.approve(question.requestId, { allow: true, answers: { q1: ['wrong'] } }), /답변을 확인/);
    await session.approve(question.requestId, { allow: true, answers: { q1: [agent === 'codex' ? 'A' : 'a'] } });
    await until(() => session.state().status === 'idle');
    await session.send('hold');
    await assert.rejects(session.send('busy'), /이전 응답/);
    await session.send('steer', [], { steer: true }); await until(() => events.some(e => e.kind === 'steer' && e.phase === 'applied'));
    await assert.rejects(session.cancelSteer(), /개별 취소/);
    await session.interrupt(); await until(() => session.state().status === 'idle');
    assert.ok(events.some(e => e.kind === 'result' && e.status === 'interrupted'));
    if (agent === 'grok') { assert.throws(() => session.branchSnapshot('unknown'), /분기 기록/); await assert.rejects(session.set({ addDirs: [] }), /추가 작업 폴더/); }
    if (agent === 'grok') { await session.send('empty'); await until(() => session.state().status === 'idle'); assert.match(session.state().error, /표시할 응답 없이/); }
    await assert.rejects(session.set({ effort: 'made-up' }), /지원하지 않는 Effort/);
    await session.reset();
    assert.equal(session.state().sessionId, null); assert.equal(session.state().pending, 0);
  });
  test(`${agent}: process failure releases busy state and model probes make no turns`, async t => {
    const { session, options } = await setup(t, agent);
    const info = await probeAgentModels(options);
    assert.ok(info.catalog.length);
    await session.send('crash').catch(() => {}); await until(() => session.state().status === 'idle');
    assert.match(session.state().error, /끊겼|종료/);
    assert.equal(session.state().recoverable, true);
    await session.send('recovered'); await until(() => session.state().status === 'idle');
    assert.equal(session.state().error, null);
  });
  test(`${agent}: retry resumes the same session after a child exit`, async t => {
    const { session, events } = await setup(t, agent);
    await session.send('hello'); await until(() => session.state().status === 'idle');
    assert.ok(session.state().sessionId);
    await session.send('retry-once').catch(() => {});
    await until(() => session.state().status === 'idle' && session.state().error);
    assert.equal(session.state().recoverable, true);
    await session.retry();
    await until(() => session.state().status === 'idle');
    assert.equal(session.state().error, null);
    assert.ok(events.some(event => event.kind === 'message' && event.blocks?.some(block => block.text === '안녕')));
  });
}
test('Grok: a session id with no store starts a new session instead of failing Invalid params', async () => {
  const events = [], sent = [];
  let protocol;
  const write = async line => {
    const message = JSON.parse(line); sent.push(message);
    queueMicrotask(() => {
      if (message.method === 'initialize') protocol.handle({ id: message.id, result: { agentCapabilities: { loadSession: true } } });
      else if (message.method === 'session/load') protocol.handle({ id: message.id, error: { code: -32602, message: 'Invalid params', data: { message: 'Session "gone" not found' } } });
      else if (message.method === 'session/new') protocol.handle({ id: message.id, result: { sessionId: 'fresh' } });
      else if (message.id !== undefined) protocol.handle({ id: message.id, result: {} });
    });
  };
  protocol = createChatProtocol('grok', { write, emit: event => events.push(event) });
  await protocol.initialize({ sessionId: 'gone', permissionMode: 'default' }, '/repo');
  assert.equal(events.find(event => event.kind === 'session').sessionId, 'fresh');
  assert.deepEqual(sent.filter(message => message.method === 'session/load' || message.method === 'session/new').map(message => message.method), ['session/load', 'session/new']);
});

test('Grok: the history session/load replays is not streamed onto the chat again', async () => {
  for (const agent of ['grok']) {
    const events = [];
    let protocol;
    const update = (sessionUpdate, extra) => protocol.handle({ method: 'session/update', params: { sessionId: 'old', update: { sessionUpdate, ...extra } } });
    const write = async line => {
      const message = JSON.parse(line);
      queueMicrotask(() => {
        if (message.method === 'initialize') protocol.handle({ id: message.id, result: { agentCapabilities: { loadSession: true } } });
        else if (message.method === 'session/load') {
          update('user_message_chunk', { content: { type: 'text', text: '질문' } });
          update('agent_message_chunk', { content: { type: 'text', text: '지난 답' } });
          update('agent_thought_chunk', { content: { type: 'text', text: '지난 생각' } });
          update('tool_call', { toolCallId: 't1', title: 'Read File', kind: 'read', status: 'completed' });
          update('available_commands_update', { availableCommands: [{ name: 'compact', description: '' }] });
          protocol.handle({ id: message.id, result: { sessionId: 'old' } });
        } else if (message.id !== undefined) protocol.handle({ id: message.id, result: {} });
      });
    };
    protocol = createChatProtocol(agent, { write, emit: event => events.push(event) });
    await protocol.initialize({ sessionId: 'old', permissionMode: 'default' }, '/repo');
    assert.deepEqual(events.filter(event => event.kind === 'delta' || event.kind === 'message' || event.kind === 'tool_result'), [], `${agent}: replayed history is dropped`);
    assert.ok(events.some(event => event.kind === 'session' && event.slashCommands?.includes('compact')), `${agent}: settings sent during the load still count`);
    // Once the load is done the same updates are live again.
    protocol.handle({ method: 'session/update', params: { sessionId: 'old', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '새 답' } } } });
    assert.ok(events.some(event => event.kind === 'delta' && event.text === '새 답'), `${agent}: live text after the load is streamed`);
    protocol.dispose();
  }
});

test('Grok: session/load Invalid params that is not a missing session still fails', async () => {
  let protocol;
  const write = async line => {
    const message = JSON.parse(line);
    queueMicrotask(() => {
      if (message.method === 'initialize') protocol.handle({ id: message.id, result: { agentCapabilities: { loadSession: true } } });
      else if (message.method === 'session/load') protocol.handle({ id: message.id, error: { code: -32602, message: 'Invalid params', data: { message: 'mcpServers.0.env is required' } } });
      else if (message.id !== undefined) protocol.handle({ id: message.id, result: {} });
    });
  };
  protocol = createChatProtocol('grok', { write, emit: () => {} });
  await assert.rejects(protocol.initialize({ sessionId: 'gone', permissionMode: 'default' }, '/repo'), error => error.code === 'AGENT_PROTOCOL' && /mcpServers\.0\.env is required/.test(error.message));
});

test('agent exit 143 is treated like SIGTERM', () => {
  assert.equal(agentExitBenign(143, null), true);
  assert.equal(agentExitBenign(0, null), true);
  assert.equal(agentExitBenign(2, null), false);
  assert.equal(agentExitBenign(null, 'SIGTERM'), true);
});
test('a chat stored with the retired Cursor agent opens read-only, and a new Cursor chat cannot be made', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-retired-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const events = [{ seq: 1, kind: 'user', text: '옛 질문' }, { seq: 2, kind: 'message', id: 'old-answer', blocks: [{ type: 'text', text: '옛 답' }] }];
  await seedChat({ directory, id: 'old', events, meta: { agent: 'cursor', sessionId: 'a0000000-0000-4000-8000-000000000009', model: 'composer-test' } });
  const session = await openChatSession({ directory, id: 'old', cwd: directory, agent: 'cursor', executable: process.execPath, executableArgs: [fixture, 'grok'], onEvent() {} });
  t.after(() => session.close());
  assert.equal(session.state().capabilities.retired, true);
  assert.equal(session.state().agent, 'cursor');
  const replay = session.replay();
  assert.deepEqual(replay.events.filter(event => event.kind === 'user').map(event => event.text), ['옛 질문']);
  assert.ok(replay.events.some(event => event.kind === 'message' && event.blocks?.[0]?.text === '옛 답'), 'the stored answer is still shown');
  await assert.rejects(session.send('다시'), { code: 'CHAT_RETIRED' });
  assert.equal(session.state().status, 'idle');
  assert.equal(session.state().error ?? null, null);
});
test('a new chat cannot be made with the retired Cursor agent', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-retired-new-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // No stored chat means nothing to read: opening it must be refused, not hand out a chat that can only fail on its first message.
  const opened = await openChatSession({ directory, id: 'fresh', cwd: directory, agent: 'cursor', executable: process.execPath, executableArgs: [fixture, 'grok'] }).then(session => session, error => error);
  if (typeof opened.close === 'function') await opened.close();
  assert.equal(opened.code, 'INVALID_INPUT');
  assert.equal(existsSync(path.join(chatFolder(directory, 'fresh'), 'meta.json')), false, 'a refused chat leaves nothing behind');
});
test('Codex Branch and Rewind fork from the selected native turn and preserve the agent', async t => {
  const { session, directory, options } = await setup(t, 'codex');
  await session.send('first'); await until(() => session.state().status === 'idle');
  const first = session.replay().events.find(e => e.kind === 'message' && e.uuid);
  await session.send('second'); await until(() => session.state().status === 'idle');
  const snapshot = session.branchSnapshot(first.uuid);
  assert.equal(snapshot.meta.resumeAt, first.turnId);
  await seedChat({ directory, id: 'branch', ...snapshot });
  const branch = await openChatSession({ ...options, id: 'branch' });
  await branch.send('branch'); await until(() => branch.state().status === 'idle');
  assert.notEqual(branch.state().sessionId, session.state().sessionId);
  await branch.close();
  const original = session.state().sessionId;
  await session.rewind(first.uuid);
  await assert.rejects(session.handoff(), /되돌린 직후/);
  await session.send('rewound'); await until(() => session.state().status === 'idle');
  assert.notEqual(session.state().sessionId, original);
  const handoff = await session.handoff(); assert.equal(handoff.agent, 'codex');
});
test('Codex permission modes keep approval and sandbox restrictions separate', () => {
  assert.equal(codexPermissions('default', '/repo').approvalPolicy, 'untrusted');
  assert.equal(codexPermissions('plan', '/repo').sandboxPolicy.type, 'readOnly');
  // A Codex orchestrator's shell only reads, whatever sandbox was picked for it; its runners keep their own.
  assert.equal(codexPermissions('bypassPermissions', '/repo', [], ...sandboxOf({ role: 'orchestrator', sandbox: 'danger-full-access', network: true })).sandboxPolicy.type, 'readOnly');
  assert.deepEqual(sandboxOf({ role: 'runner', sandbox: 'workspace-write', network: true }), ['workspace-write', true]);
  assert.deepEqual(codexPermissions('acceptEdits', '/repo', ['/extra']).sandboxPolicy.writableRoots, ['/repo', '/extra']);
  assert.equal(codexPermissions('bypassPermissions', '/repo').sandboxPolicy.type, 'dangerFullAccess');
});
test('Codex auto uses the auto_review reviewer, and the sandbox is its own choice (plan stays read-only)', () => {
  assert.equal(codexPermissions('auto', '/repo').approvalsReviewer, 'auto_review');
  for (const mode of ['default', 'acceptEdits', 'plan', 'bypassPermissions']) assert.equal(codexPermissions(mode, '/repo').approvalsReviewer, 'user');
  assert.equal(codexPermissions('default', '/repo', [], 'read-only').sandboxPolicy.type, 'readOnly');
  assert.equal(codexPermissions('bypassPermissions', '/repo', [], 'workspace-write').sandboxPolicy.type, 'workspaceWrite', 'an explicit sandbox beats the mode default');
  assert.equal(codexPermissions('default', '/repo', [], 'danger-full-access').sandboxPolicy.type, 'dangerFullAccess');
  assert.equal(codexPermissions('plan', '/repo', [], 'danger-full-access').sandboxPolicy.type, 'readOnly');
  assert.equal(codexPermissions('acceptEdits', '/repo', [], null, true).sandboxPolicy.networkAccess, true);
  assert.equal(codexPermissions('acceptEdits', '/repo').sandboxPolicy.networkAccess, false);
  assert.deepEqual(chatCapabilities('codex').sandboxes, ['read-only', 'workspace-write', 'danger-full-access']);
  assert.deepEqual(chatCapabilities('claude').sandboxes, []);
});
test('Codex: cache writes survive cumulative usage updates and replay without counting them twice as input', async t => {
  const ctx = await setup(t, 'codex');
  for (let turn = 1; turn <= 2; turn++) {
    await ctx.session.send('hello');
    await until(() => ctx.session.state().status === 'idle');
    assert.deepEqual(ctx.session.state().tokens, { input: turn * 6, output: turn * 2, cacheRead: turn, cacheCreate: turn * 3 });
  }
  const restored = await ctx.reopen();
  assert.deepEqual(restored.state().tokens, { input: 12, output: 4, cacheRead: 2, cacheCreate: 6 });
});

// The choices codex-cli 0.180.0 names for a command. A refusal is not among them, but it takes "decline" and the turn goes on (checked with the real CLI).
test('Codex: a command can be refused though the request names no such choice; an approval it does not name is still an error', async t => {
  const ctx = await setup(t, 'codex', () => ({ EXPECT_REJECT: '1', FAKE_CODEX_CHOICES: JSON.stringify(['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['pwd'] } }, 'cancel']) }));
  await ctx.session.send('approval'); await until(() => ctx.session.state().status === 'attention');
  const [{ requestId, suggestions }] = ctx.session.replay().approvals; assert.deepEqual(suggestions, [], '"이 세션에서 허용" is not offered');
  await assert.rejects(ctx.session.approve(requestId, { allow: true, always: true }), /승인 선택지/);
  await ctx.session.approve(requestId, { allow: false }); await until(() => ctx.session.state().status === 'idle'); assert.equal(ctx.session.state().error, null);
});

test('Codex subagent updates and replies stay on the same tracker card, and stop targets its turn', async t => {
  const sent = [], events = [];
  const answers = { initialize: {}, 'model/list': { data: [] }, 'skills/list': { data: [] }, 'thread/start': { thread: { id: 'parent' }, model: 'm' }, 'turn/interrupt': {} };
  const protocol = createChatProtocol('codex', { write: async line => {
    const message = JSON.parse(line); sent.push(message);
    if (message.id !== undefined) queueMicrotask(() => protocol.handle({ id: message.id, result: answers[message.method] }));
  }, emit: event => events.push({ ...event, seq: events.length + 1 }) });
  t.after(() => protocol.dispose());
  await protocol.initialize({ addDirs: [], permissionMode: 'default' }, '/repo');
  const notify = (method, params) => protocol.handle({ method, params });
  notify('item/completed', { threadId: 'parent', turnId: 'main', item: { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['worker'], agentsStates: { worker: { status: 'running' } }, prompt: '검증', model: 'm' } });
  notify('turn/started', { threadId: 'worker', turn: { id: 'child-turn' } });
  await protocol.stopCodexAgent('worker');
  assert.deepEqual(sent.at(-1).params, { threadId: 'worker', turnId: 'child-turn' });
  notify('item/completed', { threadId: 'worker', turnId: 'child-turn', item: { id: 'child-reply', type: 'agentMessage', text: '검증 완료' } });
  notify('item/completed', { threadId: 'parent', turnId: 'main', item: { id: 'wait', type: 'collabAgentToolCall', tool: 'wait', receiverThreadIds: ['worker'], agentsStates: { worker: { status: 'completed', message: '통과' } } } });
  const view = fromReplay({ events });
  const [worker] = agentsOf(view.items, view.results, view.tasks, false);
  assert.equal(worker.status, 'done');
  assert.equal(worker.report, '통과');
  assert.equal(worker.items[0].blocks[0].text, '검증 완료');
});

test('Codex: approving a tool with auto mode changes the reviewer for the next turn and persists the mode', async t => {
  const ctx = await setup(t, 'codex', () => ({ EXPECT_AUTO_REVIEW: '1' }));
  const { session } = ctx;
  await session.send('approval');
  await until(() => session.state().status === 'attention');
  const [{ requestId }] = session.replay().approvals;
  await session.approve(requestId, { allow: true, mode: 'auto' });
  await until(() => session.state().status === 'idle');
  assert.equal(session.state().permissionMode, 'auto');
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.equal(ctx.events.filter(event => event.kind === 'result').at(-1)?.status, 'success');
  assert.equal((await ctx.reopen()).state().permissionMode, 'auto');
});

test('Codex: older usage without cache writes still works and input cannot go negative', () => {
  const events = [], protocol = createChatProtocol('codex', { write: async () => {}, emit: event => events.push(event) });
  for (const total of [{ inputTokens: 10, cachedInputTokens: 4, outputTokens: 2 }, { inputTokens: 10, cachedInputTokens: 4, cacheWriteInputTokens: 8, outputTokens: 2 }]) {
    protocol.handle({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total, last: { totalTokens: 12 }, modelContextWindow: 1000 } } });
  }
  assert.deepEqual(events.map(event => event.tokens), [
    { input: 6, output: 2, cacheRead: 4, cacheCreate: 0 },
    { input: 0, output: 2, cacheRead: 4, cacheCreate: 8 }
  ]);
});

test('Codex account rate-limit notifications go to the account meter outside the chat history', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-plan-usage-'));
  const readings = [], turns = [], configDir = path.join(directory, 'codex');
  const session = await openChatSession({
    directory, id: 'usage', cwd: directory, agent: 'codex', executable: process.execPath, executableArgs: [fixture, 'codex'],
    env: { FAKE_CODEX_LIMITS: '1', CODEX_HOME: configDir, [CODEX_KEY_ENV]: undefined },
    onWindows: (report, _account, dir) => readings.push({ report, dir }),
    onTurnUsage: (account, dir) => turns.push({ account, dir })
  });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.deepEqual(readings, [{ report: { limitId: 'codex', primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1796580000 } }, dir: configDir }]);
  assert.deepEqual(turns, [], 'headers already moved the meter, so the turn does not ask for another read');
  assert.equal(session.replay().events.some(event => event.kind === 'windows'), false);
});

test('a finished turn with no plan headers asks once for this chat\'s usage folder', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-turn-usage-'));
  const turns = [], configDir = path.join(directory, 'codex');
  const session = await openChatSession({
    directory, id: 'turn-usage', cwd: directory, agent: 'codex', executable: process.execPath, executableArgs: [fixture, 'codex'],
    env: { CODEX_HOME: configDir, [CODEX_KEY_ENV]: undefined },
    onTurnUsage: (account, dir) => turns.push({ account, dir })
  });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.deepEqual(turns, [{ account: undefined, dir: session.usageDir() }]);
  assert.equal(session.usageDir(), configDir);
  await session.send('hello');
  await until(() => turns.length === 2 && session.state().status === 'idle');
  assert.equal(turns.length, 2, 'the next turn asks again; the previous header flag does not stick');
});

test('Codex: switching to Bypass accepts the requests already waiting and the ones that follow, but never answers a question', async () => {
  const events = [], sent = [];
  let protocol;
  const answers = { initialize: {}, 'model/list': { data: [] }, 'skills/list': { data: [] }, 'thread/start': { thread: { id: 't1' }, model: 'm' } };
  const write = async line => { const message = JSON.parse(line); sent.push(message); if (message.method in answers) queueMicrotask(() => protocol.handle({ id: message.id, result: answers[message.method] })); };
  protocol = createChatProtocol('codex', { write, emit: event => events.push(event) });
  await protocol.initialize({ permissionMode: 'default', addDirs: [] }, '/repo');
  const command = { id: 'c1', method: 'item/commandExecution/requestApproval', params: { threadId: 't1', itemId: 'i1', command: 'ls' } };
  protocol.handle(command);
  protocol.handle({ id: 'q1', method: 'item/tool/requestUserInput', params: { threadId: 't1', questions: [{ id: 'a', question: 'which?' }] } });
  assert.equal(events.filter(event => event.kind === 'approval' && event.phase === 'request').length, 2, 'asked while the mode is default');
  await protocol.setPermissions({ permissionMode: 'bypassPermissions' });
  assert.deepEqual(sent.filter(message => message.id === 'c1').map(message => message.result), [{ decision: 'accept' }]);
  assert.ok(events.some(event => event.phase === 'cancel' && event.requestId === 'c1'), 'the waiting card is withdrawn');
  assert.ok(!sent.some(message => message.id === 'q1'), 'the question still waits for the user');
  protocol.handle({ id: 'c2', method: 'item/fileChange/requestApproval', params: { threadId: 't1', itemId: 'i2' } });
  protocol.handle({ id: 'p1', method: 'item/permissions/requestApproval', params: { threadId: 't1', permissions: { network: { enabled: true } } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.find(message => message.id === 'c2').result, { decision: 'accept' });
  assert.deepEqual(sent.find(message => message.id === 'p1').result, { permissions: { network: { enabled: true } }, scope: 'turn' });
  assert.equal(events.filter(event => event.kind === 'approval' && event.phase === 'request').length, 2, 'later requests never show a card');
  await protocol.setPermissions({ permissionMode: 'default' });
  protocol.handle({ id: 'c3', method: 'item/commandExecution/requestApproval', params: { threadId: 't1', itemId: 'i3', command: 'rm' } });
  assert.ok(!sent.some(message => message.id === 'c3'), 'back to asking once Bypass is off');
});

test('Codex: in Bypass an MCP tool approval (question or elicitation) is allowed once, a server\'s own form still reaches the user', async () => {
  const events = [], sent = [];
  let protocol;
  const answers = { initialize: {}, 'model/list': { data: [] }, 'skills/list': { data: [] }, 'thread/start': { thread: { id: 't1' }, model: 'm' } };
  const write = async line => { const message = JSON.parse(line); sent.push(message); if (message.method in answers) queueMicrotask(() => protocol.handle({ id: message.id, result: answers[message.method] })); };
  protocol = createChatProtocol('codex', { write, emit: event => events.push(event) });
  await protocol.initialize({ permissionMode: 'default', addDirs: [] }, '/repo');
  const question = { id: 'm1', method: 'item/tool/requestUserInput', params: { threadId: 't1', questions: [{ id: 'mcp_tool_call_approval_x', question: 'Allow?', options: [{ label: 'Allow for this session' }, { label: 'Allow' }, { label: 'Cancel' }] }] } };
  const elicitation = { id: 'e1', method: 'mcpServer/elicitation/request', params: { threadId: 't1', mode: 'form', message: 'Allow the tool?', requestedSchema: {}, _meta: { codex_approval_kind: 'mcp_tool_call' } } };
  protocol.handle(question);
  assert.equal(events.filter(event => event.kind === 'approval' && event.phase === 'request').length, 1, 'asked while the mode is default');
  await protocol.setPermissions({ permissionMode: 'bypassPermissions' });
  assert.deepEqual(sent.find(message => message.id === 'm1').result, { answers: { mcp_tool_call_approval_x: { answers: ['Allow'] } } });
  protocol.handle({ ...elicitation });
  protocol.handle({ id: 'f1', method: 'mcpServer/elicitation/request', params: { threadId: 't1', mode: 'form', message: 'Your name?', requestedSchema: {} } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.find(message => message.id === 'e1').result, { action: 'accept', content: null });
  assert.ok(!sent.some(message => message.id === 'f1' && message.result), 'a form the server asks is not an approval');
});

test('Codex reports the effective Effort on start, resume and fork without overriding the CLI default', async t => {
  for (const method of ['thread/start', 'thread/resume', 'thread/fork']) {
    for (const [effort, reported] of [[undefined, 'high'], ['low', 'low'], [undefined, undefined]]) {
      await t.test(`${method}: chosen=${effort}, reported=${reported}`, async () => {
        const events = [], sent = [];
        let protocol;
        const answers = { initialize: {}, 'model/list': { data: [] }, 'skills/list': { data: [] }, 'config/read': { config: {} },
          [method]: { thread: { id: 't1' }, reasoningEffort: reported }, 'turn/start': { turn: { id: 'turn1' } } };
        protocol = createChatProtocol('codex', {
          write: async line => {
            const message = JSON.parse(line); sent.push(message);
            if (message.method in answers) queueMicrotask(() => protocol.handle({ id: message.id, result: answers[message.method] }));
          }, emit: event => events.push(event)
        });
        try {
          await protocol.initialize({ permissionMode: 'default', addDirs: [], effort,
            ...(method !== 'thread/start' && { sessionId: 'old' }), ...(method === 'thread/fork' && { resumeAt: 'old-turn' }) }, '/repo');
          assert.deepEqual(events.filter(event => event.kind === 'settings'), reported === undefined ? [] : [{ kind: 'settings', effort: reported }]);
          assert.equal(sent.find(message => message.method === method).params.config.model_reasoning_effort, effort);
          await protocol.send('hello', []);
          assert.equal(sent.find(message => message.method === 'turn/start').params.effort, effort);
        } finally { protocol.dispose(); }
      });
    }
  }
});
test('Codex gets a chat\'s own Auto Compact limit on start, resume and fork, and nothing when the chat has none', async t => {
  for (const method of ['thread/start', 'thread/resume', 'thread/fork']) {
    for (const [compactWindow, expected] of [[388_000, 388_000], [undefined, undefined], [0, undefined]]) {
      await t.test(`${method}: window=${compactWindow}`, async () => {
        const sent = [];
        let protocol;
        const answers = { initialize: {}, 'model/list': { data: [] }, 'skills/list': { data: [] }, 'config/read': { config: {} }, [method]: { thread: { id: 't1' } } };
        protocol = createChatProtocol('codex', {
          write: async line => {
            const message = JSON.parse(line); sent.push(message);
            if (message.method in answers) queueMicrotask(() => protocol.handle({ id: message.id, result: answers[message.method] }));
          }, emit: () => {}
        });
        try {
          await protocol.initialize({ permissionMode: 'default', addDirs: [], compactWindow,
            ...(method !== 'thread/start' && { sessionId: 'old' }), ...(method === 'thread/fork' && { resumeAt: 'old-turn' }) }, '/repo');
          const config = sent.find(message => message.method === method).params.config;
          assert.equal(config.model_auto_compact_token_limit, expected);
          assert.equal('model_auto_compact_token_limit' in config, expected !== undefined);
        } finally { protocol.dispose(); }
      });
    }
  }
});
test('Codex shows the inherited Effort, and a later explicit pick wins over it when reopened', async t => {
  const ctx = await setup(t, 'codex');
  ctx.options.env = { FAKE_CODEX_EFFORT: 'high' };
  let session = await ctx.reopen();
  await session.send('hello'); await until(() => session.state().status === 'idle');
  assert.equal(session.state().effort, 'high');
  await session.set({ effort: 'low' });
  session = await ctx.reopen();
  assert.equal(session.state().effort, 'low');
  await session.send('again'); await until(() => session.state().status === 'idle');
  assert.equal(session.state().effort, 'low');
});
test('RPC requests time out and pending requests reject on disconnection', async () => {
  const protocol = createChatProtocol('codex', { write: async () => {}, emit() {} });
  await assert.rejects(protocol.request('no-response', {}, 5), /응답 시간이 초과/);
  const pending = protocol.request('disconnected');
  protocol.dispose();
  await assert.rejects(pending, /연결이 종료/);
});

test('Claude permission modes apply immediately on a live child', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-claude-mode-'));
  const options = { directory, id: 'modes', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))] };
  const session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  assert.deepEqual(session.state().capabilities.permissionModes, ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
  for (const permissionMode of ['acceptEdits', 'auto', 'bypassPermissions', 'plan', 'default']) {
    await session.set({ permissionMode });
    assert.equal(session.state().permissionMode, permissionMode);
  }
});

test('Claude streaming usage updates live tokens once and commits on result', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-usage-'));
  const tokenSnapshots = [];
  const options = {
    directory, id: 'usage', cwd: directory, executable: process.execPath,
    executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-usage-stream.mjs', import.meta.url))],
    onState: state => tokenSnapshots.push({ ...state.tokens, costUsd: state.costUsd }),
  };
  const session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.ok(tokenSnapshots.some(tokens => tokens.output === 80 && tokens.input === 0), 'thinking estimate shows as provisional output');
  assert.ok(tokenSnapshots.some(tokens => tokens.input === 120 && tokens.output === 0), 'message_start usage');
  assert.ok(tokenSnapshots.some(tokens => tokens.input === 120 && tokens.output === 20), 'streamed text counts as output before message_delta reports it');
  assert.ok(tokenSnapshots.some(tokens => tokens.input === 120 && tokens.output === 35), 'message_delta output');
  assert.deepEqual(session.state().tokens, { input: 120, output: 35, cacheRead: 0, cacheCreate: 0 });
  assert.equal(session.state().costUsd, 0.03);
  const committedOutputs = tokenSnapshots.filter((tokens, index) => index === tokenSnapshots.length - 1 || tokenSnapshots[index + 1]?.output !== tokens.output).map(tokens => tokens.output);
  assert.ok(committedOutputs.includes(35));
});

test('Claude: a streaming turn uses its model price while the previous reported total stays confirmed', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-livecost-'));
  const costs = [];
  const session = await openChatSession({ directory, id: 'livecost', cwd: directory, env: { CLAUDE_CONFIG_DIR: directory, ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-usage-stream.mjs', import.meta.url))], onState: state => costs.push([state.costUsd, state.liveCostUsd]) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  await session.send('one');
  await until(() => session.state().status === 'idle', 'first Claude turn did not settle', 1000);
  assert.equal(session.state().costUsd, 0.03);
  costs.length = 0;
  await session.send('two');
  await until(() => session.state().turns === 2 && session.state().status === 'idle', 'second Claude turn did not settle', 1000);
  assert.ok(costs.length > 0);
  assert.ok(costs.every(([confirmed]) => confirmed === 0.03), 'the CLI total stays confirmed');
  assert.ok(costs.some(([, live]) => Math.abs(live - 0.00096) < 1e-9), '120 input tokens at the Fable rate');
  assert.ok(costs.some(([, live]) => Math.abs(live - 0.00236) < 1e-9), '35 reported output tokens at the Fable rate');
  assert.equal(session.state().liveCostUsd, 0);
  assert.equal(session.state().costUsd, 0.03);
});

test('a chat publishes the keys that changed (nothing when nothing did), and the patches put together give its whole state', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-patch-'));
  const published = [];
  const session = await openChatSession({ directory, id: 'patch', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-usage-stream.mjs', import.meta.url))], onState: (state, patch) => published.push({ state: structuredClone(state), patch: structuredClone(patch) }) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  await session.send('one');
  await until(() => session.state().status === 'idle');
  await session.send('two');
  await until(() => session.state().turns === 2 && session.state().status === 'idle');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.ok(published.length > 3);
  let merged = {};
  for (const { state, patch } of published) {
    assert.ok(patch && Object.keys(patch).length, 'an unchanged state is not published');
    merged = { ...merged, ...patch };
    assert.deepEqual(JSON.parse(JSON.stringify(merged)), JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(state).map(([key, value]) => [key, value ?? null])))));
  }
  assert.ok(published.slice(1).some(({ patch }) => !('capabilities' in patch) && !('slashCommands' in patch)), 'the unchanged static keys stay out of later patches');
});

test('Claude: a turn with several API calls only ever adds to the shown tokens, and ends on the result total', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-multi-'));
  const seen = [];
  const session = await openChatSession({ directory, id: 'multi', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-multi-call-stream.mjs', import.meta.url))], onState: state => seen.push(state.tokens) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  for (let i = 1; i < seen.length; i++) for (const key of ['input', 'output']) assert.ok(seen[i][key] >= seen[i - 1][key], `${key} went back: ${JSON.stringify(seen[i - 1])} -> ${JSON.stringify(seen[i])}`);
  assert.deepEqual(session.state().tokens, { input: 250, output: 50, cacheRead: 0, cacheCreate: 0 });
});

test('Claude: a setting change that replaces the child does not count the session cost twice (the resumed CLI reports the session total)', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-cost-'));
  const session = await openChatSession({ directory, id: 'cost', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-usage-stream.mjs', import.meta.url))] });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  await session.send('one');
  await until(() => session.state().status === 'idle');
  assert.equal(session.state().costUsd, 0.03);
  await session.set({ effort: 'low' }); // a startup flag: the child is replaced
  await session.send('two');
  await until(() => session.state().turns === 2 && session.state().status === 'idle');
  assert.ok(Math.abs(session.state().costUsd - 0.06) < 1e-9, String(session.state().costUsd));
});

for (const [label, usage, expected] of [
  ['with usage', { input: 1_000, cacheRead: 35_000, cacheCreate: 5_000, output: 1_000 }, 42_000],
  ['without usage', null, null],
]) {
  test(`Claude Rewind restores context ${label} immediately and after reopening`, async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-rewind-'));
    const uuid = '5d92c231-1326-4fcd-8927-09a07cd18c78';
    const events = [
      { kind: 'message', usage: { input: 90_000, cacheRead: 0, cacheCreate: 0, output: 0 } },
      { kind: 'divider' },
      { kind: 'message', parentToolUseId: 'subagent', usage: { input: 80_000, cacheRead: 0, cacheCreate: 0, output: 0 } },
      { kind: 'message', role: 'assistant', uuid, usage },
      { kind: 'message', usage: { input: 100_000, cacheRead: 0, cacheCreate: 0, output: 0 } },
      { kind: 'result', status: 'success', contextWindow: 1_000_000 },
    ].map((event, index) => ({ ...event, seq: index + 1 }));
    const states = [], options = { directory, id: 'rewind', cwd: directory, onState: state => states.push(state),
      executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-usage-stream.mjs', import.meta.url))] };
    await seedChat({ ...options, events, meta: { sessionId: 'usage-session', configDir: directory } });
    let session = await openChatSession(options);
    t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
    assert.equal(session.state().contextTokens, 100_000);
    await session.rewind(uuid);
    assert.equal(states.at(-1).contextTokens, expected);
    assert.equal(contextReported(states.at(-1)), expected !== null);
    const gauge = contextGauge(states.at(-1));
    await session.close();
    session = await openChatSession(options);
    assert.equal(session.replay().state.contextTokens, expected);
    assert.deepEqual(contextGauge(session.replay().state), gauge);
    await session.send('continue');
    await until(() => session.state().status === 'idle');
    assert.equal(session.state().contextTokens, 155);
  });
}

test('Claude: an error note after a reply (synthetic, all-zero usage) does not reset the context reading, also after reopening', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-error-context-'));
  const events = [
    { kind: 'message', role: 'assistant', model: 'claude-opus-5-5', usage: { input: 1_000, cacheRead: 35_000, cacheCreate: 5_000, output: 1_000 } },
    { kind: 'message', role: 'assistant', model: '<synthetic>', usage: { input: 0, cacheRead: 0, cacheCreate: 0, output: 0 } },
    { kind: 'error', message: 'API Error: 400' },
  ].map((event, index) => ({ ...event, seq: index + 1 }));
  const options = { directory, id: 'error-context', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-usage-stream.mjs', import.meta.url))] };
  await seedChat({ ...options, events, meta: { sessionId: 'usage-session', configDir: directory } });
  const session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  assert.equal(session.state().contextTokens, 42_000);
  assert.equal(session.replay().state.contextTokens, 42_000);
});

test('Claude: a chat with its own Auto Compact window gets it in its settings file, shows it, and restarts to change it', async t => {
  const saved = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, DISABLE_AUTO_COMPACT: process.env.DISABLE_AUTO_COMPACT };
  delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; delete process.env.DISABLE_AUTO_COMPACT;
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-own-window-')), configDir = path.join(directory, 'claude-config'), folder = chatFolder(directory, 'own');
  await mkdir(configDir, { recursive: true }); await mkdir(folder, { recursive: true });
  // The user's own settings say something else: the chat's file is read after them.
  await writeFile(path.join(configDir, 'settings.json'), JSON.stringify({ autoCompactWindow: 120000 }));
  await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ configDir, model: 'claude-sonnet-5-5[1m]' }));
  const launches = [];
  const session = await openChatSession({ directory, id: 'own', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))],
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '', DISABLE_AUTO_COMPACT: '' }, prepare: async (root, context) => { launches.push(context.compactSettings); return {}; }, spawnProcess: (command, args, options) => spawn(command, args, options) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  assert.equal(session.compactWindow(), null);
  await assert.rejects(session.setCompactWindow(1234), { code: 'INVALID_INPUT' });
  await assert.rejects(session.setCompactWindow('150k'), { code: 'INVALID_INPUT' });
  assert.deepEqual(await session.setCompactWindow(150_000).then(answer => [answer.compactWindow, answer.autoCompact?.window, answer.autoCompact?.source]), [150_000, 150_000, 'chat']);
  await session.send('hello'); await until(() => session.state().status === 'idle');
  assert.deepEqual(launches, [{ autoCompactEnabled: true, autoCompactWindow: 150_000 }], 'handed over when the agent starts');
  assert.equal(session.state().autoCompact?.window, 150_000);
  assert.equal(JSON.parse(await readFile(path.join(folder, 'meta.json'), 'utf8')).compactWindow, 150_000, 'kept with the chat');

  // Off for one large task: the running agent is replaced, the conversation stays.
  const before = session.state().sessionId;
  assert.equal((await session.setCompactWindow(0)).autoCompact, null);
  await session.send('again'); await until(() => session.state().status === 'idle' && launches.length === 2);
  assert.deepEqual(launches[1], { autoCompactEnabled: false });
  assert.equal(session.state().sessionId, before);
  // Back to the user's own settings.
  assert.equal((await session.setCompactWindow(null)).autoCompact?.window, 120000);
  await session.send('third'); await until(() => session.state().status === 'idle' && launches.length === 3);
  assert.deepEqual(launches[2], {});
  assert.equal('compactWindow' in JSON.parse(await readFile(path.join(folder, 'meta.json'), 'utf8')), false);
});

// Seen with the real CLI: before the first reply ADE only guesses a model's window (200k for an alias), and a runner on a 1M model started without its 388k.
test('Claude: a chat\'s own window goes to the CLI on the first start too, when the model\'s window is not known yet', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-first-window-')), folder = chatFolder(directory, 'first');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ model: 'haiku', compactWindow: 388_000 }));
  const launches = [];
  const session = await openChatSession({ directory, id: 'first', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))],
    prepare: async (root, context) => { launches.push(context.compactSettings); return {}; }, spawnProcess: (command, args, options) => spawn(command, args, options) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  assert.deepEqual(launches, [{ autoCompactEnabled: true, autoCompactWindow: 388_000 }]);
});

test('Claude: ADE never hands an Auto Compact window to the CLI; "auto" shows no window and a window the user set is shown as is', async t => {
  // A test run from inside an ADE chat inherits the window ADE handed to that chat's CLI, which would read as one the user set.
  const saved = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, DISABLE_AUTO_COMPACT: process.env.DISABLE_AUTO_COMPACT };
  delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; delete process.env.DISABLE_AUTO_COMPACT;
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  for (const [settings, shown] of [[{}, null], [{ autoCompactWindow: 'auto' }, null], [{ autoCompactWindow: 150000 }, 150000], [{ autoCompactEnabled: false }, null]]) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-window-')), configDir = path.join(directory, 'claude-config'), folder = chatFolder(directory, 'window');
    await mkdir(configDir, { recursive: true }); await mkdir(folder, { recursive: true });
    await writeFile(path.join(configDir, 'settings.json'), JSON.stringify(settings));
    await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ configDir, model: 'claude-sonnet-5-5[1m]' }));
    const windows = [];
    const session = await openChatSession({ directory, id: 'window', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))],
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '', DISABLE_AUTO_COMPACT: '' }, spawnProcess: (command, args, options) => { windows.push(options.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW); return spawn(command, args, options); } });
    t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
    await session.send('hello'); await until(() => session.state().status === 'idle');
    assert.equal(windows[0] || undefined, undefined, JSON.stringify(settings));
    assert.equal(session.state().autoCompact?.window ?? null, shown, JSON.stringify(settings));
  }
});

// Seen with the real CLI 2.1.335: its "auto" window is 1M (the model's) until the first reply and 400k after it, while settings.json says nothing or "auto".
// The gauge used to stay on the model's whole window (and the ring never showed Auto Compact); it follows what the running CLI says instead.
test('Claude: an "auto" window is taken from the running CLI, at its start and again after each reply, and kept across a restart', async t => {
  const saved = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, DISABLE_AUTO_COMPACT: process.env.DISABLE_AUTO_COMPACT };
  delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; delete process.env.DISABLE_AUTO_COMPACT;
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-cli-window-')), configDir = path.join(directory, 'claude-config'), folder = chatFolder(directory, 'cli');
  await mkdir(configDir, { recursive: true }); await mkdir(folder, { recursive: true });
  await writeFile(path.join(configDir, 'settings.json'), JSON.stringify({ autoCompactWindow: 'auto' }));
  await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ configDir, model: 'claude-sonnet-5-5[1m]' }));
  const usage = (maxTokens, autocompactSource) => JSON.stringify({ maxTokens, rawMaxTokens: maxTokens, autocompactSource, isAutoCompactEnabled: true, autoCompactThreshold: maxTokens - 33_000 });
  const env = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '', DISABLE_AUTO_COMPACT: '', FAKE_MODEL: 'claude-sonnet-5-5[1m]', FAKE_CONTEXT_USAGE: usage(1_000_000, 'model-default'), FAKE_CONTEXT_USAGE_AFTER: usage(400_000, 'experiment') };
  const session = await openChatSession({ directory, id: 'cli', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))],
    env, spawnProcess: (command, args, options) => spawn(command, args, options) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  assert.equal(session.state().autoCompact, null, 'before any process: the settings say "auto", nothing to show');
  await session.send('hello'); await until(() => session.state().status === 'idle');
  await until(() => session.state().autoCompact?.window === 400_000);
  assert.deepEqual(session.state().autoCompact, { window: 400_000, maxWindow: 1_000_000, auto: true, source: 'experiment' });
  assert.deepEqual(contextGauge({ ...session.state(), contextTokens: 100_000, contextWindow: 1_000_000 }), { percent: 25, used: 100_000, basis: 400_000, max: 1_000_000, autoCompact: true });
  // Reopened later (an app restart): the ring is right before any process starts, not on the model's whole window until the first reply.
  await session.close();
  const again = await openChatSession({ directory, id: 'cli', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], env, spawnProcess: (command, args, options) => spawn(command, args, options) });
  await until(() => again.state().autoCompact?.window === 400_000);
  // The user's own choice replaces what was remembered: the file is shown at once, and the running process is replaced to take it.
  await again.setAutoCompact('250k');
  assert.equal(again.state().autoCompact?.window, 250_000);
  await again.close();
});

test('Claude: the MCP startup wait is capped so a slow MCP server cannot hold the first message for ~30s; the user\'s own value wins', async t => {
  for (const [env, expected] of [[{ CLAUDE_CODE_MCP_STARTUP_WAIT_MS: undefined }, '3000'], [{ CLAUDE_CODE_MCP_STARTUP_WAIT_MS: '9000' }, '9000']]) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-mcpwait-'));
    const waits = [];
    const session = await openChatSession({ directory, id: 'mcpwait', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))],
      env, spawnProcess: (command, args, options) => { waits.push(options.env.CLAUDE_CODE_MCP_STARTUP_WAIT_MS); return spawn(command, args, options); } });
    t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
    await session.send('hello'); await until(() => session.state().status === 'idle');
    assert.equal(waits[0], expected);
  }
});

test('legacy Claude chats still resume, and clear stays cleared after reopening', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-claude-'));
  const options = { directory, id: 'legacy', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))] };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  assert.equal(session.state().sessionId, 'fake-session');
  await session.reset(); await session.close();
  session = await openChatSession(options);
  assert.equal(session.state().sessionId, null);
  assert.equal(session.agent, 'claude');
});

test('Claude model catalog refresh keeps Effort choices', async t => {
  const { session } = await setup(t, 'claude');
  assert.deepEqual(session.state().capabilities.efforts, chatCapabilities('claude').efforts);
  session.loadCatalog([{ id: 'claude-sonnet-4-5', name: 'Sonnet 4.5', family: 'sonnet', window: 200_000, main: true }], 'claude-sonnet-4-5');
  assert.deepEqual(session.state().capabilities.efforts, chatCapabilities('claude').efforts);
});

test('Claude: sub-agent output after a turn result leaves the main chat idle until the hand-back turn', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-bg-'));
  const statuses = [], events = [];
  let subagentState, beforeHandback;
  const session = await openChatSession({ directory, id: 'bg', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))],
    onEvent: event => {
      events.push(event);
      // Read the state when the subagent event arrives, before the hand-back can finish.
      if (event.kind === 'tool_result' && event.parentToolUseId === 'toolu_agent') {
        subagentState = session.state();
        beforeHandback = statuses.length;
      }
    }, onState: state => { if (statuses.at(-1) !== state.status) statuses.push(state.status); } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('background');
  await until(() => events.some(event => event.kind === 'result'), 'Claude did not report the main result', 1000);
  // The sub-agent is still producing output, including a tool result. That is not this conversation's turn.
  await until(() => subagentState !== undefined, 'Claude did not report the background tool result', 1000);
  assert.equal(subagentState.status, 'idle');
  assert.deepEqual(subagentState.tokens, { input: 2, output: 18, cacheRead: 0, cacheCreate: 0 });
  assert.equal(subagentState.costUsd, 0.01);
  await until(() => events.filter(event => event.kind === 'result').length === 2);
  await until(() => session.state().status === 'idle');
  assert.deepEqual(session.state().tokens, { input: 3, output: 19, cacheRead: 0, cacheCreate: 0 });
  assert.equal(session.state().costUsd, 0.02);
  assert.ok(statuses.slice(beforeHandback).includes('working'), 'the hand-back is the main agent answering');
});

test('Claude: a running subagent does not take a new message as a steer', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-subrun-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'subrun', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('subrun');
  await until(() => events.some(event => event.parentToolUseId === 'toolu_agent' && event.kind === 'tool_result') && session.state().status === 'idle');
  assert.equal(session.state().status, 'idle');
  // The client would ask to steer because it thought the chat was working. The main turn is not open, so this is an ordinary send.
  await session.send('while-sub', [], { steer: true });
  await until(() => events.some(event => event.kind === 'user' && event.text === 'while-sub') && session.state().status === 'idle');
  assert.equal(events.some(event => event.kind === 'steer'), false);
});

test('Claude: an empty result that answered nothing resends the message once instead of leaving the chat silent', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-swallow-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'swallow', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('swallow');
  await until(() => events.some(event => event.kind === 'message'));
  await until(() => session.state().status === 'idle');
  assert.equal(events.filter(event => event.kind === 'user').length, 1); // the resend is not a second user bubble
  assert.equal(events.filter(event => event.kind === 'message').length, 1);
});

test('Claude: Esc with a waiting steering message stops the turn and sends that message right away', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-steer-esc-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'steeresc', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('slow'); await until(() => session.state().status === 'working');
  await session.send('나중에 할 말', [], { steer: true });
  assert.ok(events.some(event => event.kind === 'steer' && event.phase === 'queued'));
  await session.interrupt({ sendSteers: true });
  await until(() => events.some(event => event.kind === 'message') && session.state().status === 'idle');
  const cancelled = events.find(event => event.kind === 'steer' && event.phase === 'cancelled');
  assert.equal(cancelled.resent, true); // the screen must not hand the text back to the input box
  assert.deepEqual(events.filter(event => event.kind === 'user').map(event => event.text), ['slow', '나중에 할 말']);
});

test('Claude: a running background subagent blocks /clear and handoff unless forced; stop_task ends it, and a forced end leaves no stale task', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-bg-'));
  const session = await openChatSession({ directory, id: 'bgtask', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], onEvent: () => {} });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const running = async () => { await session.send('bgtask'); await until(() => session.state().status === 'idle' && session.state().liveTasks.length === 1); };
  await running();
  await assert.rejects(session.reset(), /백그라운드 작업이 실행 중/);
  await assert.rejects(session.handoff(), /백그라운드 작업이 실행 중/);
  await session.stopTask('toolu_bg'); await until(() => session.state().liveTasks.length === 0);
  await session.send('bgmissing'); await until(() => session.state().status === 'idle' && session.state().liveTasks.includes('toolu_missing'));
  await session.stopTask('toolu_missing'); assert.deepEqual(session.state().liveTasks, []);
  await session.send('bgsnapshot'); await until(() => session.state().status === 'idle' && session.state().liveTasks.includes('toolu_watch'));
  assert.deepEqual(session.state().liveTasks, ['toolu_watch', 'toolu_foreground'], 'the CLI snapshot removes the missing background job and keeps foreground calls');
  await session.handoff({ force: true });
  // The killed child's close handler skips a child already dropped: without clearing there, the task stayed "running" (no idle kill, chip kept spinning).
  await running(); await session.handoff({ force: true }); assert.deepEqual(session.state().liveTasks, []);
  await running(); await session.reset({ force: true }); assert.deepEqual(session.state().liveTasks, []);
});

test('Claude: background tasks never keep an idle child forever (notice-only end, no id, CLI says idle)', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-bgleak-')), config = path.join(directory, 'config');
  const fixture = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));
  const session = await openChatSession({ directory, id: 'bgleak', cwd: directory, executable: process.execPath, executableArgs: [fixture], idleMs: 300, env: { ...process.env, CLAUDE_CONFIG_DIR: config }, onEvent: () => {} });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('bgnotice');
  await until(() => session.state().status === 'idle' && session.state().liveTasks.length === 0);
  await session.send('bgidonly');
  await until(() => session.state().liveTasks.includes('toolu_io'));
  await until(() => session.state().liveTasks.length === 0, 5000);
  await session.send('bgnoid');
  await until(() => session.state().status === 'idle');
  assert.deepEqual(session.state().liveTasks, [], 'a task without a call id is never tracked');
  await session.send('bgstale');
  await until(() => session.state().status === 'idle' && session.state().liveTasks.length === 1);
  // The CLI's state file says idle: the task is dropped after one idle wait, and the child goes after the next.
  await until(() => session.state().liveTasks.length === 0, 5000);
});

test('Claude: a turn that ends with its own text but without the echo of our message resends it once', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-swallowtext-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'swallowtext', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('hello'); await until(() => session.state().status === 'idle'); // an echo has been seen: a missing one now means something
  await session.send('swallowtext');
  await until(() => events.filter(event => event.kind === 'message').length >= 3 && session.state().status === 'idle');
  const said = events.filter(event => event.kind === 'message').map(event => event.blocks.map(block => block.text ?? '').join(''));
  assert.deepEqual(said, ['ok', 'old task notice', 'ok']);
  assert.equal(events.filter(event => event.kind === 'user').length, 2);
});

test('Claude: a question is answered through the tool input; skipping it is not the generic refusal', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-ask-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'ask', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const said = () => events.filter(event => event.kind === 'message').map(event => event.blocks.map(block => block.text ?? '').join('')).join('|');
  await session.send('ask'); await until(() => session.state().status === 'attention');
  const approval = session.replay().approvals[0];
  assert.equal(approval.questions.length, 1);
  await assert.rejects(session.approve(approval.requestId, { allow: true, answers: {} }), /질문/);
  await session.approve(approval.requestId, { allow: true, answers: { q0: ['직접 쓴 답'] } }); // free text is allowed (the question has an Other row)
  await until(() => session.state().status === 'idle');
  assert.match(said(), /answers=\{"고르세요":"직접 쓴 답"\}/);
  await session.send('ask'); await until(() => session.state().status === 'attention');
  await session.approve(session.replay().approvals[0].requestId, { allow: false }); await until(() => session.state().status === 'idle');
  assert.match(said(), /chose not to answer/);
});

test('Claude: a silent reopened turn falls back to idle, and the next output reopens it', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-quiet-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'quiet', cwd: directory, quietMs: 60, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('reopen');
  await until(() => events.some(event => event.kind === 'message' && event.id === 'later1'));
  assert.equal(session.state().status, 'working'); // the main agent's hand-back, not a subagent
  await until(() => session.state().status === 'idle'); // no output for quietMs (the next main-thread line is 300 ms away)
  await until(() => events.some(event => event.kind === 'message' && event.id === 'later2'));
  assert.equal(session.state().status, 'working');
  await until(() => events.filter(event => event.kind === 'result').length === 2 && session.state().status === 'idle');
});

test('Claude: a reopened turn stays open while the CLI compacts, however long it is silent', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-quiet-compact-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'quiet-compact', cwd: directory, quietMs: 60, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('reopen-compact');
  await until(() => events.some(event => event.kind === 'delta' && event.phase === 'compacting' && event.active === true));
  await new Promise(resolve => setTimeout(resolve, 200)); // 3x quietMs of silence inside the compaction
  assert.equal(session.state().status, 'working');
  await until(() => events.some(event => event.kind === 'message' && event.id === 'after'));
  await until(() => events.filter(event => event.kind === 'result').length === 2 && session.state().status === 'idle');
});

test('Claude: a reopened turn stays open while a foreground tool runs silently, then ends with its own result', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-quiet-tool-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'quiet-tool', cwd: directory, quietMs: 60, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('reopen-tool');
  await until(() => events.some(event => event.kind === 'task' && event.phase === 'start' && event.toolUseId === 'toolu_slow'));
  await new Promise(resolve => setTimeout(resolve, 240)); // 4x quietMs of silence while the tool runs
  assert.equal(session.state().status, 'working');
  await until(() => events.some(event => event.kind === 'message' && event.id === 'after-tool'));
  await until(() => events.filter(event => event.kind === 'result').length === 2 && session.state().status === 'idle');
});

test('Claude: a reopened turn still falls back to idle while only a backgrounded tool runs', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-quiet-bgtool-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'quiet-bgtool', cwd: directory, quietMs: 60, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('reopen-bg-tool');
  await until(() => events.some(event => event.kind === 'task' && event.phase === 'start' && event.toolUseId === 'toolu_slow'));
  await until(() => session.state().status === 'idle'); // the turn does not wait for a background task
  assert.deepEqual(session.state().liveTasks, ['toolu_slow']);
});

test('worktree cwd survives restart and is retained when the chat is forgotten', async t => {
  const { session, directory, reopen } = await setup(t, 'codex');
  const git = (...args) => promisify(execFile)('git', args, { cwd: directory });
  await git('init', '-q', '-b', 'main');
  await git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init');
  await session.set({ worktree: true });
  await session.send('first'); await until(() => session.state().status === 'idle');
  assert.notEqual(session.cwd, directory);
  // git prints forward slashes on Windows too.
  const slashes = text => text.replaceAll('\\', '/').toLowerCase();
  const listed = async folder => slashes((await git('worktree', 'list', '--porcelain')).stdout).includes(slashes(folder));
  assert.ok(await listed(session.cwd));
  const cwd = session.cwd, restored = await reopen();
  assert.equal(restored.cwd, cwd);
  await restored.send('restored'); await until(() => restored.state().status === 'idle');
  await restored.close({ forget: true });
  assert.ok(await listed(cwd));
});


test('Grok advertised options apply without a turn, persist, restore and refresh on model changes', async t => {
  const ctx = await setup(t, 'grok');
  const session = ctx.session;
  await session.warm(); // starts Grok's process without a turn: it publishes its model options
  assert.deepEqual(session.state().capabilities.efforts, ['low', 'high', 'max']);
  assert.equal(session.state().effort, 'high');
  assert.equal(session.state().capabilities.configOptions.find(option => option.id === 'max_mode').currentValue, 'false');
  for (const [configId, value] of [['fast', 'true'], ['context', '1m'], ['effort', 'max'], ['thinking', 'false'], ['max_mode', 'true'], ['future_option', 'b']]) {
    await session.set({ configOption: { configId, value } });
    assert.equal(session.state().capabilities.configOptions.find(option => option.id === configId).currentValue, value);
  }
  assert.equal(session.state().turns, 0);
  assert.equal(session.state().effort, 'max');
  await assert.rejects(session.set({ configOption: { configId: 'fast', value: 'invalid' } }), /지원하지 않는 모델 옵션/);
  await assert.rejects(session.set({ configOption: { configId: 'unknown', value: 'true' } }), /지원하지 않는 모델 옵션/);
  await assert.rejects(session.set({ configOption: { configId: 'model', value: 'acp-test[effort=high,fast=false]' } }), /지원하지 않는 모델 옵션/);
  const restored = await ctx.reopen();
  await restored.send('restored'); await until(() => restored.state().status === 'idle');
  for (const [id, value] of [['fast', 'true'], ['context', '1m'], ['effort', 'max'], ['thinking', 'false'], ['max_mode', 'true'], ['future_option', 'b']]) assert.equal(restored.state().capabilities.configOptions.find(option => option.id === id).currentValue, value);
  await restored.send('hold');
  // Settings are applied through the ACP session even while a turn runs.
  await restored.set({ configOption: { configId: 'fast', value: 'false' } });
  assert.equal(restored.state().status, 'working');
  assert.equal(restored.state().capabilities.configOptions.find(option => option.id === 'fast').currentValue, 'false');
  await restored.interrupt(); await until(() => restored.state().status === 'idle');
  const sessionId = restored.state().sessionId;
  await restored.set({ model: 'composer-test' });
  assert.equal(restored.state().sessionId, sessionId);
  assert.equal(restored.state().model, 'composer-test');
  assert.deepEqual(restored.state().capabilities.configOptions.map(option => option.id), ['model', 'fast']);
  assert.deepEqual(restored.state().capabilities.efforts, []);
  assert.equal(restored.state().effort, null);
  assert.deepEqual(JSON.parse(await readFile(path.join(ctx.directory, 'chat/chat/meta.json'))).configValues, {});
});

test('Grok: the picked model shows before the CLI answers, and the next message is not held behind that answer', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-grok-model-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'chat', cwd: directory, agent: 'grok', executable: process.execPath, executableArgs: [fixture, 'grok'], env: { HOLD_CONFIG: '1' }, onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  const hold = path.join(directory, '.hold-config'), go = path.join(directory, '.hold-config-go');
  const switching = session.set({ model: 'composer-test' });
  await until(() => existsSync(hold) && session.state().model === 'composer-test');
  const sent = session.send('next');
  await until(() => events.some(event => event.kind === 'user' && event.text === 'next'));
  assert.equal(existsSync(go), false);
  assert.equal(session.state().status, 'working');
  assert.equal(session.state().model, 'composer-test');
  await writeFile(go, '1');
  await switching;
  await sent; await until(() => session.state().status === 'idle');
  assert.equal(session.state().model, 'composer-test');
  assert.deepEqual(session.state().capabilities.configOptions.map(option => option.id), ['model', 'fast']);
});

test('an idle Grok chat ends its process after the wait, with what it started, and the next message starts it again', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-grok-idle-'));
  const spawned = [];
  const session = await openChatSession({ directory, id: 'chat', cwd: directory, agent: 'grok', executable: process.execPath, executableArgs: [fixture, 'grok'], idleMs: 200, onEvent() {},
    spawnProcess: (file, args, options) => { const proc = spawn(file, args, options); spawned.push(proc); return proc; } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  assert.equal(spawned.length, 1);
  await new Promise(resolve => spawned[0].once('close', resolve)); await new Promise(resolve => setImmediate(resolve));
  await session.send('again'); await until(() => spawned.length === 2 && session.state().status === 'idle');
  assert.equal(session.state().error ?? null, null, 'the chat came back without an error');
});

test('the idle stop is not shown as an error when the CLI ends with exit code 1 (taskkill on Windows)', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-idle-exit-'));
  const events = [], spawned = [];
  const session = await openChatSession({ directory, id: 'chat', cwd: directory, agent: 'grok', executable: process.execPath, executableArgs: [fixture, 'grok'], idleMs: 200, onEvent: event => events.push(event),
    spawnProcess: (file, args, options) => {
      const proc = spawn(file, args, options), emit = proc.emit.bind(proc);
      proc.emit = (name, code, signal, ...rest) => name === 'close' ? emit(name, 1, null, ...rest) : emit(name, code, signal, ...rest); // what taskkill /F leaves behind
      spawned.push(proc); return proc;
    } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  await new Promise(resolve => spawned[0].once('close', resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(session.state().error ?? null, null);
  assert.equal(events.some(event => event.kind === 'error'), false);
});

const acpModelId = 'acp-test[effort=high,fast=false]'; // the fixture's catalog entry
const acpModelEntry = {
  at: 1,
  model: acpModelId,
  catalog: [{ id: acpModelId, name: 'ACP test', family: '', window: 0, main: true }, { id: 'composer-test', name: 'Composer test', family: '', window: 0, main: true }],
  configOptions: [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: acpModelId, options: [{ value: acpModelId, name: 'ACP test' }, { value: 'composer-test', name: 'Composer test' }] },
    { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'max', name: 'Max' }] },
  ],
  byModel: {
    [acpModelId]: { at: 1, configOptions: null },
    'composer-test': { at: 2, configOptions: [
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'composer-test', options: [{ value: 'composer-test', name: 'Composer test' }] },
      { id: 'fast', name: 'Fast', category: 'model_config', type: 'select', currentValue: 'false', options: [{ value: 'false', name: 'Off' }, { value: 'true', name: 'Fast' }] },
    ] },
  },
};
acpModelEntry.byModel[acpModelId].configOptions = acpModelEntry.configOptions;

test('Grok: a stored catalog fills the bar before the process starts, and a saved effort stays', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-grok-cache-'));
  const root = path.join(directory, 'chat', 'chat');
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'meta.json'), JSON.stringify({ agent: 'grok', model: acpModelId, effort: 'low', permissionMode: 'plan' }));
  const session = await openChatSession({ directory, id: 'chat', cwd: directory, agent: 'grok', acpModels: () => ({ get: () => acpModelEntry, note() {} }) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  assert.equal(session.state().model, acpModelId);
  assert.equal(session.state().effort, 'low');
  assert.equal(session.state().permissionMode, 'plan');
  assert.deepEqual(session.state().capabilities.catalog.map(item => item.id), [acpModelId, 'composer-test']);
  assert.deepEqual(session.state().capabilities.efforts, ['low', 'high', 'max']);
});

test('Grok: a model seen before shows its options before the CLI answers', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-grok-switch-'));
  const session = await openChatSession({ directory, id: 'chat', cwd: directory, agent: 'grok', executable: process.execPath, executableArgs: [fixture, 'grok'], env: { HOLD_CONFIG: '1' }, acpModels: () => ({ get: () => acpModelEntry, note() {} }) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  const hold = path.join(directory, '.hold-config'), go = path.join(directory, '.hold-config-go');
  const switching = session.set({ model: 'composer-test' });
  assert.equal(session.state().model, 'composer-test');
  assert.deepEqual(session.state().capabilities.configOptions.map(option => option.id), ['model', 'fast']);
  assert.deepEqual(session.state().capabilities.efforts, []);
  await until(() => existsSync(hold));
  assert.equal(existsSync(go), false);
  await writeFile(go, '1');
  await switching;
  assert.deepEqual(session.state().capabilities.configOptions.map(option => option.id), ['model', 'fast']);
});

test('ACP model cache reloads per-model options from disk', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-acp-disk-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'acp-models.json');
  const cache = createAcpModelCache({ file }), key = cache.key('/tmp/grok', 'login');
  cache.note(key, { model: 'a', catalog: [{ id: 'a', name: 'A' }], configOptions: [{ id: 'effort', type: 'select', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] }] });
  cache.note(key, { model: 'b', catalog: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], configOptions: [{ id: 'fast', type: 'select', currentValue: 'false', options: [{ value: 'false' }, { value: 'true' }] }] });
  assert.deepEqual(acpSurface(cache.get(key), 'a').efforts, ['low', 'high']);
  assert.deepEqual(acpSurface(cache.get(key), 'b').configOptions.map(option => option.id), ['fast']);
  assert.equal(acpSurface(cache.get(key), 'unseen').configOptions.length, 0);
  assert.equal(acpSurface(cache.get(key), 'unseen').catalog.length, 2);
  await cache.flush();
  const again = createAcpModelCache({ file });
  await again.load();
  assert.equal(again.get(key).model, 'b');
  assert.deepEqual(acpSurface(again.get(key), 'a').efforts, ['low', 'high']);
  assert.equal(again.fresh({ at: Date.now() - 3_600_001 }), false);
  assert.deepEqual(again.payload(again.get(key)).catalog.map(item => item.id), ['a', 'b']);
});

test('Grok advertises default/ask/plan and switches between them', async t => {
  const ctx = await setup(t, 'grok'), session = ctx.session;
  const info = await probeAgentModels(ctx.options);
  session.loadCatalog(info.catalog, info.models[''], info.configOptions);
  assert.deepEqual(session.state().capabilities.permissionModes, ['default', 'ask', 'plan']);
  for (const permissionMode of ['plan', 'ask', 'default']) { await session.set({ permissionMode }); assert.equal(session.state().permissionMode, permissionMode); }
});

test('Grok starts implementation in the same session only after the user approves the plan', async t => {
  const { session, directory, events, reopen } = await setup(t, 'grok');
  const built = path.join(directory, 'built.txt');
  await session.set({ permissionMode: 'plan' });
  const { sessionId } = session.state();

  for (const allow of [false, true]) {
    await session.send('plan');
    await until(() => session.state().status === 'attention');
    const [approval] = session.replay().approvals;
    assert.equal(approval.tool, '계획 승인');
    assert.equal(existsSync(built), false);
    await session.approve(approval.requestId, { allow });
    await until(() => session.state().status === 'idle');
    assert.equal(session.state().sessionId, sessionId);
    assert.equal(session.state().permissionMode, allow ? 'default' : 'plan');
    assert.equal(existsSync(built), allow);
  }
  assert.deepEqual(events.filter(event => event.kind === 'result').map(event => event.status), ['success', 'success']);
  assert.equal((await reopen()).state().permissionMode, 'default');
});

test('Grok Run Everything applies at once (permission requests are accepted by the app) and there is no sandbox', async t => {
  const ctx = await setup(t, 'grok'), session = ctx.session, replies = () => ctx.events.filter(e => e.kind === 'message').flatMap(e => e.blocks.map(b => b.text));
  const turn = async text => { await session.send(text); await until(() => session.state().status === 'idle'); return replies().at(-1); };
  assert.equal(session.state().capabilities.runEverything, true);
  assert.deepEqual(session.state().capabilities.sandboxes, []);
  assert.equal(await turn('one'), '안녕');
  await session.set({ runEverything: true });
  assert.equal(session.state().runEverything, true);
  assert.equal(await turn('two'), '안녕', 'no --force: the app answers the requests');
  await session.send('approval'); await until(() => session.state().status === 'idle');
  assert.equal(session.state().pending, 0, 'the permission request was accepted without asking');
  await session.set({ runEverything: false });
  await session.send('approval'); await until(() => session.state().status === 'attention');
  assert.equal(session.state().pending, 1, 'turned off again: asks');
  await session.set({ runEverything: true });
  await until(() => session.state().pending === 0, 'a request already waiting is accepted when it is switched on');
  await until(() => session.state().status === 'idle');
  await session.set({ runEverything: false });
  assert.equal(await turn('three'), '안녕');
  const meta = JSON.parse(await readFile(path.join(ctx.directory, 'chat/chat/meta.json')));
  assert.ok(!meta.runEverything); assert.equal(meta.sandbox ?? null, null);
  await assert.rejects(session.set({ sandbox: 'read-only' }), /Codex/, 'Grok has no sandbox setting');
  await assert.rejects(session.set({ runEverything: 'yes' }), /Run Everything/);
});

test('Run Everything is for Grok Build only', async t => {
  const ctx = await setup(t, 'codex');
  await assert.rejects(ctx.session.set({ runEverything: true }), /Grok Build에서만/);
});

test('Claude: a permission mode picked after the first message survives /clear and reopening', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-mode-'));
  const options = { directory, id: 'mode', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))] };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  await session.set({ permissionMode: 'auto' });
  await session.close();
  session = await openChatSession(options);
  assert.equal(session.state().permissionMode, 'auto');
});

test('new chat defaults apply only to modes and efforts the agent supports', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-defaults-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = (id, agent, defaults) => openChatSession({ directory, id, cwd: directory, agent, executable: process.execPath, executableArgs: [fixture, agent], defaults, onEvent() {} });
  const codex = await open('codex', 'codex', { permissionMode: 'plan', effort: 'medium' });
  assert.equal(codex.state().permissionMode, 'plan');
  assert.equal(codex.state().effort, 'medium');
  await codex.send('hello'); await until(() => codex.state().status === 'idle');
  assert.equal(codex.state().permissionMode, 'plan');
  assert.equal(codex.state().effort, null);
  const skipped = await open('grok-skip', 'grok', { permissionMode: 'acceptEdits' });
  assert.equal(skipped.state().permissionMode, 'default');
  const grok = await open('grok', 'grok', { permissionMode: 'plan', effort: 'max' });
  assert.equal(grok.state().permissionMode, 'plan');
  await grok.send('hello'); await until(() => grok.state().status === 'idle');
  assert.equal(grok.state().effort, 'max');
  assert.equal(grok.state().permissionMode, 'plan');
  await codex.close();
  await skipped.close();
  await grok.close();
});

test('Grok exposes context capability, window from usage_update, and the context size after a turn', async t => {
  const ctx = await setup(t, 'grok'), session = ctx.session;
  assert.equal(session.state().capabilities.context, true);
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.equal(session.state().contextTokens, 14_000);
  assert.equal(session.state().contextWindow, 300_000);
});

test('Grok reported token totals survive a child restart and a zero USD cost is available', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-grok-tokens-'));
  const options = { directory, id: 'chat', cwd: directory, agent: 'grok', executable: process.execPath, executableArgs: [fixture, 'grok'],
    env: { FAKE_ACP_USAGE: '1' } };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('first'); await until(() => session.state().status === 'idle');
  assert.deepEqual(session.state().tokens, { input: 10, output: 2, cacheRead: 100, cacheCreate: 5 });
  assert.equal(session.state().costUsd, 0); assert.equal(session.state().capabilities.cost, true);
  await session.close(); session = await openChatSession(options);
  await session.send('second'); await until(() => session.state().status === 'idle');
  assert.deepEqual(session.state().tokens, { input: 20, output: 4, cacheRead: 200, cacheCreate: 10 });
  assert.equal(session.stats().tokens.input, 20);
});

test('listCommands reads argument-hint from project slash commands', async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-cmds-'));
  const home = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-cmds-home-'));
  t.after(() => Promise.all([rm(cwd, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  const dir = path.join(cwd, '.claude', 'commands');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'review.md'), `---
description: Review a pull request
argument-hint: [pr-number]
---

Review PR $ARGUMENTS`);
  const list = await listCommands(cwd, home, { probe: false });
  const review = list.find(item => item.name === 'review');
  assert.equal(review?.description, 'Review a pull request');
  assert.equal(review?.hint, '[pr-number]');
});

test('Claude /compact ignores a startup result and drops the context gauge when its own turn finishes', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-compact-'));
  const events = [];
  const session = await openChatSession({
    directory, id: 'compact', cwd: directory, executable: process.execPath,
    executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-compact-stream.mjs', import.meta.url))], onEvent: event => events.push(event),
  });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.equal(session.state().contextTokens, 231097);
  await session.send('/compact');
  await until(() => events.some(event => event.kind === 'compact') && session.state().status === 'idle');
  const compact = events.find(event => event.kind === 'compact');
  const results = events.filter(event => event.kind === 'result' && event.turns === 0);
  assert.equal(results.length, 1, 'the unrelated result must not finish /compact');
  assert.ok(compact.seq < results[0].seq);
  assert.equal(session.state().contextTokens, 14613);
  assert.equal(session.state().tokens.cacheRead, 31000, 'compaction changes the context, not billed tokens');
  assert.ok(Math.abs(session.state().costUsd - 0.03) < 1e-9);
  await session.send('follow-up');
  await until(() => session.state().status === 'idle');
  assert.equal(session.state().tokens.cacheRead, 62000);
  assert.ok(results[0].seq < events.find(event => event.kind === 'user' && event.text === 'follow-up').seq);
  assert.equal(events.filter(event => event.kind === 'compact').length, 1);
  assert.deepEqual([compact.trigger, compact.preTokens, compact.postTokens], ['manual', 231097, 14613]);
  assert.ok(events.some(event => event.kind === 'delta' && event.phase === 'compacting' && event.active === true));
  assert.ok(events.some(event => event.kind === 'delta' && event.phase === 'compacting' && event.active === false));
  assert.ok(!events.some(event => event.kind === 'divider'), 'compacting keeps the history; only /clear starts over');
  assert.deepEqual(events.filter(event => event.kind === 'command_output').map(event => event.text), ['Compacted'], "the CLI's own output is shown once");
});

async function controlSession(t, extra = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-control-'));
  const events = [], session = await openChatSession({ directory, id: 'control', cwd: directory, executable: process.execPath,
    executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], onEvent: event => events.push(event), ...extra });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { session, events };
}

test('Claude Bypass: tool requests (MCP included) are allowed without a card, a question still waits for the user', async t => {
  const { session, events } = await controlSession(t);
  const cards = () => events.filter(event => event.kind === 'approval' && event.phase === 'request').map(event => event.tool);
  await session.send('mcpask'); await until(() => cards().length === 1);
  assert.deepEqual(cards(), ['mcp__srv__tool'], 'asked while the mode is not bypass');
  await session.approve('req-mcp', { allow: false }); await until(() => session.state().status === 'idle');
  await session.send('bypass'); await until(() => session.state().permissionMode === 'bypassPermissions' && session.state().status === 'idle');
  await session.send('mcpask');
  await until(() => events.some(event => event.kind === 'message' && JSON.stringify(event).includes('req-mcp=allow')));
  assert.deepEqual(cards(), ['mcp__srv__tool'], 'no new card in bypass');
  await until(() => session.state().status === 'idle');
  await session.send('plainask'); await until(() => cards().length === 2);
  assert.equal(cards()[1], 'AskUserQuestion', 'a question is never answered for the user');
});

test('an interrupted Claude turn stays open until its own result, so that result cannot end the next turn', async t => {
  const { session, events } = await controlSession(t);
  await session.send('slow');
  await session.interrupt();
  assert.equal(session.state().status, 'working', 'the interrupt answer alone does not close the turn');
  await until(() => session.state().status === 'idle');
  assert.equal(events.filter(event => event.kind === 'result').at(-1).status, 'interrupted');
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.equal(events.filter(event => event.kind === 'result').at(-1).status, 'success');
});

test('Esc interrupts the turn only: the interrupt asks the CLI to spare background tasks', async t => {
  const log = path.join(await mkdtemp(path.join(os.tmpdir(), 'ade-interrupt-log-')), 'interrupts.jsonl');
  t.after(() => rm(path.dirname(log), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const { session } = await controlSession(t, { env: { ADE_TEST_INTERRUPT_LOG: log } });
  await session.send('slow');
  await session.interrupt();
  await until(() => session.state().status === 'idle');
  const requests = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].subtype, 'interrupt');
  assert.equal(requests[0].spare_background_tasks, true);
});

test('an approval left open when the child dies is withdrawn on the screen, and an answered request is not retried', async t => {
  const { session, events } = await controlSession(t);
  await session.send('hello');
  await until(() => session.state().status === 'idle');
  assert.equal(session.state().recoverable, false, 'a request with a successful result is answered');
  await assert.rejects(session.retry(), /다시 시도할 메시지가 없습니다/);
  await session.send('approve');
  await until(() => session.state().status === 'attention');
  await until(() => events.some(event => event.kind === 'approval' && event.phase === 'cancel' && event.requestId === 'req-1'));
  await until(() => session.state().status === 'idle');
  assert.equal(session.state().pending, 0);
  assert.equal(session.state().recoverable, true, 'the crashed request can be sent again');
});

// A Grok protocol that has finished its handshake, so it knows its session id (`parent`) and drops what other sessions say.
async function grokProtocol(options) {
  let protocol;
  const write = async line => {
    const message = JSON.parse(line);
    queueMicrotask(() => { if (message.id !== undefined) protocol.handle({ id: message.id, result: message.method === 'session/new' ? { sessionId: 'parent' } : message.method === 'initialize' ? { agentCapabilities: {} } : {} }); });
    await options.write?.(line);
  };
  protocol = createChatProtocol('grok', { ...options, write });
  await protocol.initialize({ permissionMode: 'default' }, '/repo');
  return protocol;
}

test('Grok: text before a tool keeps the id it streamed with, later text gets a new one, and repeated tool updates are stored only when they change', () => {
  const events = [], protocol = createChatProtocol('grok', { write: async () => {}, emit: event => events.push(event) });
  const update = value => protocol.handle({ jsonrpc: '2.0', method: 'session/update', params: { update: value } });
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Looking' } });
  update({ sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'execute', title: 'ls', rawInput: { command: 'ls' }, status: 'pending' });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress' });
  assert.equal(events.filter(event => event.kind === 'message' && event.id === 'c1').length, 1, 'a status-only update stores nothing');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'a.txt' } }] });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' });
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
  const textIds = [...new Set(events.filter(event => event.kind === 'delta' && event.phase === 'text').map(event => event.messageId))];
  assert.equal(textIds.length, 2);
  assert.deepEqual(events.find(event => event.kind === 'message' && event.id === textIds[0]).blocks, [{ type: 'text', text: 'Looking' }], 'stored under its streaming id');
  assert.ok(!events.some(event => event.kind === 'delta' && event.phase === 'reset'));
  assert.equal(events.filter(event => event.kind === 'tool_result').length, 1);
});

test('Grok: a Task call and its subagent session become one agent with its own steps', async () => {
  const events = [], protocol = await grokProtocol({ emit: event => events.push(event) });
  const update = (sessionId, value) => protocol.handle({ jsonrpc: '2.0', method: 'session/update', params: { ...(sessionId ? { sessionId } : {}), update: value } });
  update(null, { sessionUpdate: 'tool_call', toolCallId: 'task-1', kind: 'other', title: 'Task: 파일 찾기', status: 'in_progress', rawInput: { _toolName: 'task', description: '파일 찾기', prompt: 'src를 봐', subagentType: 'explore' } });
  update(null, { sessionUpdate: 'subagent_spawned', subagentSessionId: 'sub-1', name: 'explore', task: 'src를 봐', _meta: { cursor: { toolCallId: 'task-1' } } });
  update('sub-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '찾는 중' } });
  update('sub-1', { sessionUpdate: 'tool_call', toolCallId: 'grep-1', kind: 'search', title: 'grep src', status: 'completed', rawInput: { pattern: 'src' } });
  update(null, { sessionUpdate: 'subagent_state_update', subagentSessionId: 'sub-1', state: 'completed', _meta: { cursor: { toolCallId: 'task-1' } } });
  const task = events.find(event => event.kind === 'message' && event.blocks?.[0]?.name === 'Task');
  assert.equal(task.blocks[0].input.description, '파일 찾기');
  assert.equal(task.blocks[0].input.subagent_type, 'explore');
  assert.equal(task.blocks[0].input.prompt, 'src를 봐');
  assert.ok(events.some(event => event.kind === 'task' && event.phase === 'start' && event.toolUseId === 'task-1' && event.agentType === 'explore'));
  assert.ok(events.some(event => event.kind === 'delta' && event.parentToolUseId === 'task-1' && event.text === '찾는 중'));
  const step = events.find(event => event.kind === 'message' && event.id === 'grep-1');
  assert.equal(step.parentToolUseId, 'task-1');
  assert.equal(step.blocks[0].name, 'grep src');
  assert.ok(events.some(event => event.kind === 'task' && event.phase === 'end' && event.toolUseId === 'task-1' && event.status === 'completed'));
  update('other-session', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '무시' } });
  assert.ok(!events.some(event => event.text === '무시'));
});

test('Grok: subagent output, a running state, a child permission, and a restarted session stay on that agent', async () => {
  const lines = [], events = [];
  const protocol = await grokProtocol({ write: async line => { lines.push(JSON.parse(line)); }, emit: event => events.push(event) });
  for (const { sessionId, update } of [
    { sessionId: 'sub-1', update: { sessionUpdate: 'subagent_spawned', subagentSessionId: 'sub-1', name: 'explore', task: '찾기', _meta: { cursor: { toolCallId: 'task-1' } } } },
    { sessionId: 'sub-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '기록' } } },
    { sessionId: 'sub-1', update: { sessionUpdate: 'subagent_state_update', subagentSessionId: 'sub-1', state: 'running', _meta: { cursor: { toolCallId: 'task-1' } } } },
  ]) protocol.handle({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
  assert.ok(events.some(event => event.kind === 'task' && event.phase === 'start' && event.toolUseId === 'task-1'));
  assert.ok(events.some(event => event.kind === 'delta' && event.text === '기록' && event.parentToolUseId === 'task-1'));
  assert.equal(events.filter(event => event.kind === 'task' && event.phase === 'end').length, 0);
  protocol.handle({ jsonrpc: '2.0', id: 7, method: 'session/request_permission', params: { sessionId: 'sub-1', toolCall: { title: 'Bash', rawInput: { command: 'ls' } }, options: [{ kind: 'allow_once', optionId: 'once' }] } });
  assert.ok(events.some(event => event.kind === 'approval' && event.phase === 'request' && event.requestId === '7'));
  protocol.handle({ jsonrpc: '2.0', id: 8, method: 'session/request_permission', params: { sessionId: 'other', toolCall: { title: 'Bash' }, options: [] } });
  assert.equal(lines.at(-1).error.code, -32602);
  const later = [];
  const next = createChatProtocol('grok', { write: async () => {}, emit: event => later.push(event) });
  next.restore(protocol.snapshot());
  next.handle({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sub-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '이어짐' } } } });
  assert.ok(later.some(event => event.text === '이어짐' && event.parentToolUseId === 'task-1'));
});


test('Claude: the picked model and Effort survive a reopen, and a chat keeps the model it ran with when the global default changes', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-pin-')), configDir = path.join(directory, 'claude-config'), folder = chatFolder(directory, 'pin'), launches = [];
  await mkdir(configDir, { recursive: true }); await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ configDir })); // an empty settings folder: no default model or Effort to read
  const options = { directory, id: 'pin', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))],
    spawnProcess: (command, args, spawnOptions) => { launches.push(args); return spawn(command, args, spawnOptions); } };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  await session.send('one'); await until(() => session.state().status === 'idle');
  assert.equal(session.state().model, 'fake-model');
  await session.set({ effort: 'low' }); // replaces the child; the next start must carry the model it ran with
  await session.send('two'); await until(() => session.state().turns === 2 && session.state().status === 'idle');
  assert.deepEqual(launches[1].slice(launches[1].indexOf('--model'), launches[1].indexOf('--model') + 2), ['--model', 'fake-model']);
  await session.set({ model: 'opus', effort: 'high' });
  await session.close(); session = await openChatSession(options); // the stored init event still says fake-model
  assert.equal(session.state().model, 'opus');
  assert.equal(session.state().effort, 'high');
});

// Chats in the pty-host: a server that stops (update, dev reload, background) leaves the agent running, and the next server goes on with the
// same turn. These run the real host; the agents are the fakes above.
async function startPtyHost(t) {
  const { newEndpoint } = await import('../apps/desktop/src/pty-host-files.js');
  const { connectPtyHost, helloPtyHost } = await import('../apps/local-server/src/pty-client.js');
  const endpoint = newEndpoint(), token = 'a'.repeat(32);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../apps/local-server/src/pty-host.js', import.meta.url))], { env: { ...process.env, ADE_PTY_ENDPOINT: endpoint, ADE_PTY_TOKEN: token }, stdio: 'ignore' });
  t.after(() => child.kill());
  for (let attempt = 0; ; attempt++) {
    try { const { socket } = await helloPtyHost({ endpoint, token, role: 'control', timeoutMs: 1000 }); socket.destroy(); break; }
    catch (error) { if (attempt > 50) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  return () => connectPtyHost({ endpoint, token });
}
// One "server": a host connection and the chat opened through it. `restart` detaches the chat, drops the connection and opens it again on a new one.
async function hostedChat(t, options) {
  const connect = await startPtyHost(t), directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-hosted-'));
  const events = [];
  let owner = await connect(), session = await openChatSession({ directory, id: 'hosted', cwd: directory, onEvent: event => events.push(event), procHost: owner, ...options });
  t.after(async () => { await session.close(); owner.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return {
    events, directory, get session() { return session; },
    async restart() { await session.detach(); owner.close(); owner = await connect(); session = await openChatSession({ directory, id: 'hosted', cwd: directory, onEvent: event => events.push(event), procHost: owner, ...options }); return session; }
  };
}
const claudeFake = { executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))] };

test('Claude in the pty-host: an approval open while the server is replaced is still there, and answering it reaches the same agent', { timeout: 30_000 }, async t => {
  const ctx = await hostedChat(t, claudeFake);
  await ctx.session.send('ask'); await until(() => ctx.session.state().status === 'attention');
  const pid = ctx.session.state().pending;
  const next = await ctx.restart();
  assert.equal(next.state().status, 'attention');
  const [approval] = next.replay().approvals;
  assert.equal(approval?.tool, 'AskUserQuestion', 'the card is still open');
  assert.equal(pid, 1);
  await next.approve(approval.requestId, { allow: true, answers: { [approval.questions[0].id]: ['A'] } });
  await until(() => next.state().status === 'idle');
  assert.ok(ctx.events.some(event => event.kind === 'message' && event.blocks?.some(block => /answers=/.test(block.text ?? ''))), 'the same agent got the answer');
  assert.equal(ctx.events.filter(event => event.kind === 'approval' && event.phase === 'request').length, 1, 'nothing was read twice');
});

test('Claude in the pty-host: a background subagent keeps running through the replacement and its hand-back turn ends the chat as usual', { timeout: 30_000 }, async t => {
  const ctx = await hostedChat(t, claudeFake);
  await ctx.session.send('background');
  await until(() => ctx.events.some(event => event.kind === 'result'));
  const next = await ctx.restart();
  await until(() => ctx.events.filter(event => event.kind === 'result').length === 2 && next.state().status === 'idle');
  const stored = next.replay().events;
  assert.equal(stored.filter(event => event.kind === 'message' && event.id === 'main2').length, 1);
  assert.equal(stored.filter(event => event.kind === 'message' && event.id === 'sub1').length, 1, 'output made while no server read it arrives once');
  assert.deepEqual(next.state().tokens, { input: 3, output: 19, cacheRead: 0, cacheCreate: 0 });
  assert.equal(next.state().costUsd, 0.02);
});

test('Claude in the pty-host: reopening a chat reconciles its background shells and ignores late frames of the previous run', { timeout: 30_000 }, async t => {
  const fake = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));
  const ctx = await hostedChat(t, { executable: process.execPath, executableArgs: [fake] });
  await ctx.session.send('bgrestart');
  await until(() => ctx.session.state().status === 'idle' && ctx.session.state().liveTasks.length === 2);
  const next = await ctx.restart();
  assert.deepEqual(next.state().liveTasks, ['toolu_gone', 'toolu_watch'], 'the host restored the last live state');
  await next.send('bgrestore');
  await until(() => next.state().status === 'idle');
  assert.deepEqual(next.state().liveTasks, ['toolu_watch'], 'the snapshot removed only the missing shell');
  const jobs = () => {
    const view = fromReplay(next.replay());
    return agentsOf(view.items, view.results, view.tasks, false, next.state().liveTasks).map(job => [job.id, job.status]);
  };
  assert.deepEqual(jobs(), [['toolu_gone', 'stopped'], ['toolu_watch', 'running']]);
  assert.ok(!next.replay().events.some(event => event.kind === 'task' && event.phase === 'end' && event.toolUseId === 'toolu_watch'), 'late frames do not end the new run');
  await next.send('bgfinish');
  await until(() => next.state().status === 'idle');
  assert.deepEqual(next.state().liveTasks, []);
  assert.deepEqual(jobs(), [['toolu_gone', 'stopped'], ['toolu_watch', 'done']]);
});

for (const agent of ['codex', 'grok']) {
  test(`${agent} in the pty-host: a running turn survives the replacement and can still be interrupted`, { timeout: 30_000 }, async t => {
    const ctx = await hostedChat(t, { agent, executable: process.execPath, executableArgs: [fixture, agent] });
    await ctx.session.send('hold'); await until(() => ctx.session.state().status === 'working');
    const id = ctx.session.state().sessionId;
    const next = await ctx.restart();
    assert.equal(next.state().status, 'working');
    assert.equal(next.state().sessionId, id);
    await next.interrupt(); await until(() => next.state().status === 'idle');
    assert.ok(ctx.events.some(event => event.kind === 'result' && event.status === 'interrupted'));
    await next.send('again'); await until(() => next.state().status === 'idle');
    assert.equal(next.replay().events.filter(event => event.kind === 'result').length, 2);
  });
}

test('a chat whose agent is gone when the next server opens it says the turn was cut off, as a crash would', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-lost-'));
  let session = null;
  t.after(async () => { await session?.close(); await rm(directory, { recursive: true, force: true }); });
  const options = { directory, id: 'lost', cwd: directory, ...claudeFake };
  await (await openChatSession(options)).close();
  await writeFile(path.join(chatFolder(directory, 'lost'), 'live.json'), JSON.stringify({ v: 1, procKey: 'gone', ack: 0, turnOpen: true, approvals: [] }));
  session = await openChatSession({ ...options, procHost: { attachProc: async () => { throw new Error('pty-host request failed'); } } });
  assert.match(session.state().error, /이어받지 못했습니다/);
  assert.equal(session.state().status, 'idle');
  await assert.rejects(readFile(path.join(chatFolder(directory, 'lost'), 'live.json')), /ENOENT/, 'never taken over twice');
});

test('Claude: a chat switches between the CLI login and an API key; only the turns that ran on the key add to its API cost', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-auth-'));
  const costFile = path.join(directory, 'turns');
  let hasKey = true;
  const options = {
    directory, id: 'auth', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-cost-stream.mjs', import.meta.url))],
    env: auth => ({ FAKE_COST_FILE: costFile, ...(auth === 'key' && { ANTHROPIC_API_KEY: 'sk-ant-test-12345678901234567890' }) }),
    keyAvailable: () => hasKey, defaults: { auth: 'login' }
  };
  const session = await openChatSession(options);
  let reopened;
  t.after(async () => { await reopened?.close(); await session.close(); await rm(directory, { recursive: true, force: true }); });
  const turn = async text => { await session.send(text); await until(() => session.state().status === 'idle'); };
  assert.deepEqual([session.state().auth, session.state().apiKey, session.state().lastAuth, session.state().apiCostUsd], ['login', false, null, 0]);
  await turn('one'); // a plan turn: it is not API money
  assert.deepEqual([session.state().lastAuth, session.state().apiCostUsd, session.state().costUsd], ['login', 0, 0.1]);
  await session.set({ auth: 'key' }); // nothing is asked or sent by switching
  assert.deepEqual([session.state().auth, session.state().apiKey, session.state().lastAuth], ['key', true, 'login']);
  await turn('two'); // on the key: 0.20 - 0.10 of the total is this turn's
  assert.deepEqual([session.state().lastAuth, session.state().costUsd], ['key', 0.2]);
  assert.ok(Math.abs(session.state().apiCostUsd - 0.1) < 1e-9);
  await session.reset(); // /clear keeps the login and the money already spent
  assert.deepEqual([session.state().auth, session.state().apiKey], ['key', true]);
  assert.ok(Math.abs(session.state().apiCostUsd - 0.1) < 1e-9);
  await session.close();
  reopened = await openChatSession({ ...options, defaults: { auth: 'login' } }); // a saved chat keeps its own, not the new default
  assert.deepEqual([reopened.state().auth, reopened.state().lastAuth, Math.round(reopened.state().apiCostUsd * 100)], ['key', 'key', 10]);
  await reopened.set({ auth: 'login' });
  assert.equal(reopened.state().apiKey, false);
  hasKey = false;
  await assert.rejects(reopened.set({ auth: 'key' }), /API 키가 등록되어 있지 않습니다/);
  await assert.rejects(reopened.set({ auth: 'nope' }), /잘못된 로그인 방식/);
  await assert.rejects(reopened.set({ auth: 'login', model: 'haiku' }), /다른 설정과 함께/);
});

test('Claude: the API Usage figure is what the key cost across every chat, and a chat on the key repaints when another one spends', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-keyspend-'));
  const spend = createApiSpend({ file: path.join(directory, 'api-key-spend.json') });
  const sessions = [], seenB = [];
  const open = async (id, key, onState) => {
    const session = await openChatSession({
      directory, id, cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-cost-stream.mjs', import.meta.url))],
      env: () => ({ FAKE_COST_FILE: path.join(directory, `turns-${id}`), ANTHROPIC_API_KEY: key }), keyAvailable: () => true, defaults: { auth: 'key' }, spend, onState
    });
    sessions.push(session); return session;
  };
  t.after(async () => { for (const session of sessions) await session.close(); await rm(directory, { recursive: true, force: true }); });
  const turn = async (session, text) => { await session.send(text); await until(() => session.state().status === 'idle'); };
  const a = await open('a', 'sk-ant-shared-12345678901234567890'), b = await open('b', 'sk-ant-shared-12345678901234567890', state => seenB.push(state.apiCostUsd));
  const other = await open('c', 'sk-ant-other-12345678901234567890');
  await turn(a, 'one');
  assert.ok(Math.abs(a.state().apiCostUsd - 0.1) < 1e-9);
  assert.ok(Math.abs(b.state().apiCostUsd - 0.1) < 1e-9, 'b never ran a turn but shows what the key cost');
  await until(() => seenB.some(value => Math.abs(value - 0.1) < 1e-9)); // b was told, not only able to be asked
  await turn(b, 'two');
  assert.ok(Math.abs(a.state().apiCostUsd - 0.2) < 1e-9);
  assert.ok(Math.abs(b.state().costUsd - 0.1) < 1e-9, 'the own cost of the chat stays its own');
  assert.equal(other.state().apiCostUsd, 0, 'another key keeps its own total');
  await spend.flush();
  const again = createApiSpend({ file: path.join(directory, 'api-key-spend.json') }); await again.load();
  assert.ok(Math.abs(again.total('claude', 'sk-ant-shared-12345678901234567890') - 0.2) < 1e-9, 'the total survives a restart');
});

test('Claude: an action auto mode blocked is recorded with its call, can be allowed for the chat, and retried by message', async t => {
  const { session, events } = await controlSession(t);
  await session.send('blocked'); await until(() => session.state().status === 'idle');
  const denied = events.find(event => event.kind === 'auto_denied');
  assert.deepEqual({ kind: denied.kind, toolUseId: denied.toolUseId, tool: denied.tool, input: denied.input, reason: denied.reason, rules: denied.rules },
    { kind: 'auto_denied', toolUseId: 'toolu_blk', tool: 'Bash', input: { command: 'git push origin main' }, reason: 'Merge Without Review', rules: ['Bash(git push origin main)'] });
  await assert.rejects(session.allowBlocked(['toolu_nope']), /찾을 수 없는 차단 기록/);
  await session.allowBlocked(['toolu_blk'], { retry: true });
  await until(() => session.state().status === 'idle' && events.some(event => event.kind === 'message' && event.blocks.some(block => /^allow=/.test(block.text ?? ''))));
  const said = events.filter(event => event.kind === 'message').flatMap(event => event.blocks.map(block => block.text ?? '')).at(-1);
  assert.equal(said, 'allow=["Bash(git push origin main)"]', 'the CLI got the exact rule before the retry message');
  assert.equal(events.find(event => event.kind === 'denial_allow').retry, true);
  assert.match(events.filter(event => event.kind === 'user').at(-1).text, /직접 승인합니다[\s\S]*Bash: `git push origin main`/);
  await assert.rejects(session.allowBlocked(['toolu_blk']), /찾을 수 없는 차단 기록/, 'a retried refusal is settled');
});

test('Claude: allowing without a retry keeps the refusal open, and a command that cannot be one exact rule is only retried by message', async t => {
  const { session, events } = await controlSession(t);
  await session.send('blocked'); await until(() => session.state().status === 'idle');
  await session.allowBlocked(['toolu_blk'], { retry: false });
  assert.equal(events.filter(event => event.kind === 'user').length, 1, 'no message was sent');
  await session.allowBlocked(['toolu_blk'], { retry: true }); // still open: allowing alone is not an answer
  await until(() => session.state().status === 'idle');
  await session.send('blockedcompound'); await until(() => session.state().status === 'idle');
  assert.deepEqual(events.filter(event => event.kind === 'auto_denied').at(-1).rules, [], 'a substitution has no exact rule');
  await assert.rejects(session.allowBlocked(['toolu_blk'], { retry: false }), /다시 시도"로만/);
});

test('Claude: an MCP tool trusted in the settings is allowed without a card (the tool, or its whole server), any other still asks and names its server', async t => {
  let list = [{ server: 'srv', tool: 'other' }];
  const { session, events } = await controlSession(t, { trusted: () => list }), said = () => events.filter(event => event.kind === 'message').flatMap(event => event.blocks.map(block => block.text ?? '')).at(-1);
  await session.send('askmcp'); await until(() => session.state().status === 'attention');
  const [first] = session.replay().approvals;
  assert.deepEqual(first.mcp, { server: 'srv', tool: 'run' });
  await session.approve(first.requestId, { allow: true });
  await until(() => session.state().status === 'idle');
  for (const trust of [[{ server: 'srv', tool: 'run' }], [{ server: 'srv' }]]) {
    list = trust; const before = events.filter(event => event.kind === 'message').length;
    await session.send('askmcp'); await until(() => events.filter(event => event.kind === 'message').length > before && session.state().status === 'idle');
    assert.equal(said(), 'grants=[]'); assert.equal(session.replay().approvals.length, 0, `no card for ${JSON.stringify(trust)}`);
  }
  list = []; await session.send('askmcp'); await until(() => session.state().status === 'attention'); // removed from the settings: asks again
});

test("Claude: a tool of a server ADE gave the chat with its tools approved is never asked about, in Plan mode either (the CLI asks there whatever its allow rules say)", async t => {
  t.after(() => setAgentMcpServers([]));
  setAgentMcpServers([{ name: 'srv', command: 'node', args: ['x.mjs'], autoApprove: true }]);
  let session;
  for (const permissionMode of ['default', 'plan']) {
    const chat = await controlSession(t, { defaults: { permissionMode } }), messages = () => chat.events.filter(event => event.kind === 'message').length;
    session = chat.session;
    assert.equal(session.state().permissionMode, permissionMode);
    await session.send('askmcp'); await until(() => messages() > 0 && session.state().status === 'idle');
    assert.equal(chat.events.some(event => event.kind === 'approval' && event.phase === 'request'), false, permissionMode);
  }
  // The person turned it off for that plugin: the tool asks again.
  setAgentMcpServers([{ name: 'srv', command: 'node', args: ['x.mjs'] }]);
  await session.send('askmcp'); await until(() => session.state().status === 'attention');
});

test('Claude: "allow this tool always" is a rule for the whole tool that the chat keeps for every later child', async t => {
  const { session, events } = await controlSession(t), said = () => events.filter(event => event.kind === 'message').flatMap(event => event.blocks.map(block => block.text ?? '')).at(-1);
  await session.send('askmcp'); await until(() => session.state().status === 'attention');
  const [first] = session.replay().approvals;
  await session.approve(first.requestId, { allow: true, allowTool: true });
  await until(() => session.state().status === 'idle');
  assert.equal(said(), 'grants=[{"type":"addRules","rules":[{"toolName":"mcp__srv__run"}],"behavior":"allow","destination":"session"}]');
  // The CLI asks again (an `ask` rule in the user's settings beats any allow rule): the chat answers it itself, so no card appears.
  await session.send('askmcp'); await until(() => said() === 'grants=[]');
  await until(() => session.state().status === 'idle');
  assert.equal(session.replay().approvals.length, 0, 'no card for a tool allowed for this chat');
  assert.equal(events.filter(event => event.kind === 'approval' && event.phase === 'request').length, 1, 'only the first request ever became a card');
  await session.send('이걸 다시 실행해 줘'); await until(() => session.state().status === 'idle');
  assert.equal(said(), 'allow=["mcp__srv__run"]', 'the running child got the rule as flag settings too');
  await session.set({ effort: 'high' }); // a launch flag: the child is replaced and has forgotten its own session rules
  await session.send('다시 실행해'); await until(() => session.state().status === 'idle');
  assert.equal(said(), 'allow=["mcp__srv__run"]', 'the new child got the rule again');
});

const said = events => events.filter(event => event.kind === 'message').flatMap(event => event.blocks.map(block => block.text ?? '')).at(-1);
const cardsOf = events => events.filter(event => event.kind === 'approval' && event.phase === 'request').length;

test('Claude: approving a tool with auto mode sends the mode with the approval and updates the chat', async t => {
  const { session, events } = await controlSession(t);
  await session.send('askx:Read stacks rules');
  await until(() => session.state().status === 'attention');
  const [{ requestId }] = session.replay().approvals;
  await session.approve(requestId, { allow: true, mode: 'auto' });
  await until(() => session.state().status === 'idle');
  assert.equal(said(events), 'x=allow grants=[{"type":"setMode","mode":"auto","destination":"session"}]');
  assert.equal(session.state().permissionMode, 'auto');
});

test('Claude: "allow this tool always" covers an MCP tool whose input differs every time, and survives a server restart', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-allow-')), events = [];
  const options = { directory, id: 'allowx', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], onEvent: event => events.push(event) };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('askx:Read stacks rules'); await until(() => session.state().status === 'attention');
  await session.approve(session.replay().approvals[0].requestId, { allow: true, allowTool: true }); await until(() => session.state().status === 'idle');
  await session.send('askx:cli checkout remote'); await until(() => session.state().status === 'idle');
  assert.equal(said(events), 'x=allow grants=[]', 'a different input of the same tool is answered without a card');
  assert.equal(cardsOf(events), 1);
  await session.close(); session = await openChatSession(options); // the server restarted: a new chat object and a new child
  await session.send('askx:git log'); await until(() => session.state().status === 'idle');
  assert.equal(said(events), 'x=allow grants=[]', 'the rule is read back from the chat file');
  assert.equal(cardsOf(events), 1);
});

test('Claude: "always allow" (the CLI\'s own rule) on an MCP tool is also tool-wide for this chat, even when the CLI keeps asking', async t => {
  const { session, events } = await controlSession(t);
  await session.send('askx:Read stacks rules'); await until(() => session.state().status === 'attention');
  await session.approve(session.replay().approvals[0].requestId, { allow: true, always: true }); await until(() => session.state().status === 'idle');
  assert.match(said(events), /^x=allow grants=\[\{"type":"addRules","rules":\[\{"toolName":"mcp__mooner_server__server_exec"\}\]/);
  await session.send('askx:cli checkout remote'); await until(() => session.state().status === 'idle');
  assert.equal(cardsOf(events), 1, 'no second card for the same tool with another input');
  assert.equal(said(events), 'x=allow grants=[]');
});

test('Claude: every new reading of a plan limit is stored, a repeat of the same one is not', async t => {
  const { session, events } = await controlSession(t);
  await session.send('limits'); await until(() => session.state().status === 'idle');
  assert.deepEqual(events.filter(event => event.kind === 'limit').map(event => Math.round(event.utilization * 100)), [91, 96]);
});

test('Claude: /clear forgets the tools allowed for the chat, so the next request asks again', async t => {
  const { session, events } = await controlSession(t);
  await session.send('askx:a'); await until(() => session.state().status === 'attention');
  await session.approve(session.replay().approvals[0].requestId, { allow: true, allowTool: true }); await until(() => session.state().status === 'idle');
  await session.reset();
  await session.send('askx:b'); await until(() => session.state().status === 'attention');
  assert.equal(cardsOf(events), 2);
});

test('Claude: denying a request grants nothing, even when the tool button was meant', async t => {
  const { session, events } = await controlSession(t);
  await session.send('askmcp'); await until(() => session.state().status === 'attention');
  const [ask] = session.replay().approvals;
  await session.approve(ask.requestId, { allow: false, allowTool: true });
  await until(() => session.state().status === 'idle');
  assert.equal(events.filter(event => event.kind === 'message').flatMap(event => event.blocks.map(block => block.text ?? '')).at(-1), 'grants=[]');
});

test('Codex elicitation forms become question cards and approval-tagged ones stay unsupported', async () => {
  const events = [], sent = [];
  let protocol;
  const answers = { initialize: {}, 'model/list': { data: [] }, 'skills/list': { data: [] }, 'thread/start': { thread: { id: 't1' }, model: 'm' } };
  protocol = createChatProtocol('codex', { write: async line => { const message = JSON.parse(line); sent.push(message); if (message.method in answers) queueMicrotask(() => protocol.handle({ id: message.id, result: answers[message.method] })); }, emit: event => events.push(event) });
  await protocol.initialize({ permissionMode: 'default', addDirs: [] }, '/repo');
  protocol.handle({ id: 'f1', method: 'mcpServer/elicitation/request', params: { threadId: 't1', message: '이름', requestedSchema: { type: 'object', properties: { name: { type: 'string', title: '이름' }, ok: { type: 'boolean' } }, required: ['name'] } } });
  const card = events.find(event => event.kind === 'approval' && event.phase === 'request');
  assert.equal(card.questions[0].id, 'name');
  assert.equal(card.questions[1].options[0].id, 'true');
  await protocol.approve('f1', { allow: true, answers: { name: ['Ada'], ok: ['true'] } });
  assert.deepEqual(sent.find(message => message.id === 'f1').result, { action: 'accept', content: { name: 'Ada', ok: true } });
  protocol.handle({ id: 'e1', method: 'mcpServer/elicitation/request', params: { threadId: 't1', message: 'Allow?', requestedSchema: {}, _meta: { codex_approval_kind: 'mcp_tool_call' } } });
  assert.equal(sent.find(message => message.id === 'e1').error.code, -32601);
  assert.deepEqual(elicitationQuestions({ message: '하나만' }), [{ id: 'answer', prompt: '하나만', allowOther: true }]);
  assert.deepEqual(elicitationContent({ requestedSchema: { properties: { n: { type: 'integer' } } } }, { n: ['3'] }), { n: 3 });
});

test('Codex image generation is kept as a file in the chat media folder, not as base64 in the log', async t => {
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-image-'));
  t.after(() => rm(mediaDir, { recursive: true, force: true }));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
  const events = [];
  const protocol = createChatProtocol('codex', { write: async () => {}, emit: event => events.push(event), mediaDir });
  protocol.handle({ method: 'item/started', params: { item: { id: 'ig_1', type: 'imageGeneration', status: 'inProgress', revisedPrompt: null, result: '' } } });
  assert.deepEqual(events.find(event => event.kind === 'delta'), { kind: 'delta', phase: 'tool', messageId: 'ig_1', index: 0, id: 'ig_1', name: 'imageGeneration', input: {} });
  protocol.handle({ method: 'item/completed', params: { item: { id: 'ig_1', type: 'imageGeneration', status: 'completed', revisedPrompt: '고양이', result: png.toString('base64') } } });
  const use = events.find(event => event.kind === 'message').blocks[0], done = events.find(event => event.kind === 'tool_result');
  assert.deepEqual(use.input, { prompt: '고양이' });
  assert.equal(done.content, path.join(mediaDir, 'ig_1.png'));
  assert.deepEqual(await readFile(done.content), png);
  protocol.handle({ method: 'item/completed', params: { item: { id: 'ig_2', type: 'imageGeneration', status: 'failed', failure: { type: 'usageLimitExceeded', limitId: 'x' } } } });
  assert.equal(events.filter(event => event.kind === 'tool_result')[1].isError, true);
  protocol.handle({ method: 'item/completed', params: { item: { id: 'ig_4', type: 'imageGeneration', status: 'declined' } } });
  assert.equal(events.filter(event => event.kind === 'tool_result')[2].isError, true, 'a declined generation is not a success');
  assert.equal(keepGeneratedImage({ id: '../x', result: png.toString('base64') }, mediaDir), null, 'an id is never a path');
  assert.equal(keepGeneratedImage({ id: 'ig_3', result: Buffer.from('not a picture').toString('base64') }, mediaDir), null);
  protocol.dispose();
});

test('Codex compaction reports token counts only when the item has them', () => {
  const events = [];
  const protocol = createChatProtocol('codex', { write: async () => {}, emit: event => events.push(event) });
  protocol.handle({ method: 'item/completed', params: { item: { id: 'c1', type: 'contextCompaction' } } });
  protocol.handle({ method: 'item/completed', params: { item: { id: 'c2', type: 'contextCompaction', preTokens: 10, postTokens: 4 } } });
  assert.deepEqual(events.filter(event => event.kind === 'compact').map(event => [event.preTokens, event.postTokens]), [[null, null], [10, 4]]);
  protocol.dispose();
});
test('Grok: a rejected remembered model opens on the CLI default and is forgotten', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-model-'));
  let session;
  t.after(async () => { await session?.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await writeFile(path.join(directory, 'last-picks.json'), JSON.stringify({ grok: { model: 'no-such-model', effort: 'high', permissionMode: 'plan' } }));
  session = await openChatSession({ directory, id: 'fresh', cwd: directory, agent: 'grok', executable: process.execPath, executableArgs: [fixture, 'grok'], defaults: { model: 'no-such-model', effort: 'high', permissionMode: 'plan' } });
  await session.warm();
  assert.equal(session.state().model, 'acp-test[effort=high,fast=false]');
  const meta = JSON.parse(await readFile(path.join(directory, 'chat', 'fresh', 'meta.json'), 'utf8'));
  assert.equal(meta.model, undefined);
  assert.equal(meta.effort, undefined);
  const picks = JSON.parse(await readFile(path.join(directory, 'last-picks.json'), 'utf8'));
  assert.equal(picks.grok.model, undefined);
  assert.equal(picks.grok.effort, undefined);
  assert.equal(picks.grok.permissionMode, 'plan');
});

test('a new chat takes the last sandbox, network and Run Everything, and bypassPermissions only when allowed', async t => {
  for (const [agent, defaults, expected] of [
    ['codex', { permissionMode: 'bypassPermissions', allowBypass: true, sandbox: 'workspace-write', network: true }, ['bypassPermissions', 'workspace-write', true, false]],
    ['codex', { permissionMode: 'bypassPermissions', sandbox: 'nope', network: true }, ['default', null, true, false]],
    ['claude', { permissionMode: 'bypassPermissions', allowBypass: true, sandbox: 'workspace-write', network: true, runEverything: true }, ['bypassPermissions', null, false, false]],
    ['grok', { permissionMode: 'plan', sandbox: 'disabled', network: true, runEverything: true }, ['plan', null, false, true]],
    ['grok', { runEverything: true, sandbox: 'enabled' }, ['default', null, false, true]]]) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-defaults-'));
    const session = await openChatSession({ directory, id: 'fresh', cwd: directory, agent, executable: process.execPath, executableArgs: [fixture, agent], env: {}, defaults });
    t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
    const state = session.state();
    assert.deepEqual([state.permissionMode, state.sandbox, state.network, state.runEverything], expected, `${agent} ${JSON.stringify(defaults)}`);
  }
});

test('Codex and Grok: an open chat switches login and keeps the session', async t => {
  for (const agent of ['codex', 'grok']) {
    const { session } = await setup(t, agent);
    await session.send('hello');
    await until(() => session.state().status === 'idle');
    const id = session.state().sessionId;
    await session.set({ auth: 'key' });
    assert.equal(session.state().auth, 'key');
    await session.send('again');
    await until(() => session.state().status === 'idle');
    assert.equal(session.state().sessionId, id);
  }
});

test('a refusal note leaves Codex or Grok as a later user message', async t => {
  for (const agent of ['codex', 'grok']) {
    const { session, events } = await setup(t, agent);
    await session.send('approval');
    await until(() => session.state().status === 'attention');
    const requestId = session.replay().approvals[0].requestId;
    await session.approve(requestId, { allow: false, message: '다른 방법으로' });
    await until(() => events.some(event => (event.kind === 'user' || event.kind === 'steer') && event.text === '다른 방법으로'));
  }
});

for (const agent of ['claude', 'codex', 'grok']) {
  test(`${agent} chat keeps the name from /rename after the app restarts`, { timeout: 20_000 }, async t => {
    const ctx = await setup(t, agent);
    assert.equal(ctx.session.rename('  내 세션  ').title, '내 세션');
    const restored = await ctx.reopen();
    assert.equal(restored.state().chatTitle, '내 세션');
  });
}

// A chat reads only the newest 4000 events of its log, so a name given early in a long chat was replaced by whatever message was then the oldest one kept.
const longLog = count => Array.from({ length: count }, (_, i) => JSON.stringify({ kind: 'user', text: `중간 메시지 ${i}`, seq: 100 + i, at: 1 }) + '\n').join('');
test('a long chat keeps its name after the app restarts', { timeout: 20_000 }, async t => {
  const ctx = await setup(t, 'claude'), root = path.join(ctx.directory, 'chat', 'chat');
  ctx.session.rename('내 이름'); await ctx.session.close();
  await appendFile(path.join(root, 'events.jsonl'), longLog(4500));
  assert.equal((await ctx.reopen()).state().chatTitle, '내 이름');
  assert.equal(ctx.session.state().segmentTitles.custom, '내 이름', 'the page works its title out from these');
  ctx.session.rename('바꾼 이름');
  assert.equal((await ctx.reopen()).state().chatTitle, '바꾼 이름');
});

test('a long chat saved before names were kept in meta gets its name back from the whole log', { timeout: 20_000 }, async t => {
  for (const named of [true, false]) {
    const ctx = await setup(t, 'claude'), root = path.join(ctx.directory, 'chat', 'chat'), metaFile = path.join(root, 'meta.json');
    await ctx.session.close();
    const { titles, ...old } = JSON.parse(await readFile(metaFile, 'utf8'));
    await writeFile(metaFile, JSON.stringify({ ...old, title: '중간 메시지 500' }));
    await writeFile(path.join(root, 'events.jsonl'), [{ kind: 'user', text: '첫 질문', seq: 1, at: 1 }, ...(named ? [{ kind: 'title', source: 'custom', text: '내 이름', seq: 2, at: 1 }] : [])].map(event => JSON.stringify(event) + '\n').join('') + longLog(4500));
    assert.equal((await ctx.reopen()).state().chatTitle, named ? '내 이름' : '첫 질문');
    // What the user sees while the talk goes on: the page has only the newest events, and names the chat anew at every message.
    const page = reduce(fromReplay(ctx.session.replay()), { kind: 'user', text: '이어서 하는 말', seq: 1e6 });
    assert.equal(page.state.chatTitle, named ? '내 이름' : '첫 질문', 'the page keeps it');
  }
});

test('a name survives a session swap and a rewind to before it, but not /clear', { timeout: 20_000 }, async t => {
  const ctx = await setup(t, 'claude'), root = path.join(ctx.directory, 'chat', 'chat');
  ctx.session.rename('내 이름');
  await ctx.session.reset({ swap: true });
  assert.equal(ctx.session.state().chatTitle, '내 이름');
  assert.equal((await ctx.reopen()).state().chatTitle, '내 이름');
  await ctx.session.close();
  await appendFile(path.join(root, 'events.jsonl'), [{ kind: 'message', role: 'assistant', id: 'm', uuid: 'u1', blocks: [], seq: 500, at: 1 }].map(event => JSON.stringify(event) + '\n').join(''));
  await ctx.reopen(); ctx.session.rename('나중 이름'); await ctx.session.close();
  await appendFile(path.join(root, 'events.jsonl'), JSON.stringify({ kind: 'rewind', uuid: 'u1', seq: 900, at: 1 }) + '\n');
  assert.equal((await ctx.reopen()).state().chatTitle, '나중 이름');
  await ctx.session.reset();
  assert.equal(ctx.session.state().chatTitle, '');
  assert.equal((await ctx.reopen()).state().chatTitle, '');
});

test('/rename also names the Claude transcript, so the CLI lists it', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-name-'));
  const sessionId = 'f0000000-0000-4000-8000-000000000002', configDir = path.join(directory, 'claude'), projectDir = path.join(configDir, 'projects', directory.replace(/[^a-zA-Z0-9]/g, '-'));
  await mkdir(projectDir, { recursive: true });
  const transcript = path.join(projectDir, `${sessionId}.jsonl`);
  await writeFile(transcript, '');
  const options = { directory, id: 'named', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))], env: { CLAUDE_CONFIG_DIR: configDir, ADE_TEST_CLAUDE_SESSION: sessionId } };
  let session = await openChatSession(options);
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send('hello'); await until(() => session.state().sessionId === sessionId);
  session.rename('내 세션');
  for (let i = 0; i < 200 && !(await readFile(transcript, 'utf8')).includes('"customTitle"'); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.match(await readFile(transcript, 'utf8'), /"type":"custom-title","customTitle":"내 세션","sessionId":"f0000000-0000-4000-8000-000000000002"/);
  // After a restart the same name is not appended again.
  await session.close(); session = await openChatSession(options);
  await session.send('again'); await until(() => session.state().status === 'idle'); await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await readFile(transcript, 'utf8')).split('\n').filter(line => line.includes('"customTitle"')).length, 1);
});

test('/rename names the Codex thread', async t => {
  const sent = [];
  const protocol = createChatProtocol('codex', { write: async line => { const message = JSON.parse(line); sent.push(message); queueMicrotask(() => protocol.handle({ id: message.id, result: message.method === 'thread/start' ? { thread: { id: 't1' }, model: 'm' } : message.method === 'model/list' || message.method === 'skills/list' ? { data: [] } : {} })); }, emit: () => {} });
  await protocol.initialize({ permissionMode: 'default', addDirs: [] }, '/repo');
  await protocol.rename('내 세션');
  assert.deepEqual(sent.find(message => message.method === 'thread/name/set').params, { threadId: 't1', name: '내 세션' });

});

test('a tool result carries how long the call took, measured from its tool use', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-ms-'));
  const events = [];
  const session = await openChatSession({ directory, id: 'ms', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))], onEvent: event => events.push(event) });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('background');
  await until(() => events.filter(event => event.kind === 'result').length === 2);
  const used = new Set(events.filter(event => event.kind === 'message').flatMap(event => (event.blocks ?? []).filter(block => block.type === 'tool_use').map(block => block.id)));
  const timed = events.filter(event => event.kind === 'tool_result' && used.has(event.toolUseId));
  assert.ok(timed.length > 0, 'the fake sends a tool use and its result');
  for (const event of timed) assert.ok(Number.isInteger(event.ms) && event.ms >= 0, JSON.stringify(event).slice(0, 200));
});

test('a handoff_wait that runs out and is called again keeps one mark, so it alerts once', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-handoff-again-')), flags = [];
  const session = await openChatSession({ directory, id: 'hr', cwd: directory, agent: 'codex', executable: process.execPath, executableArgs: [fixture, 'codex'],
    onState: state => { if (flags.at(-1) !== Boolean(state.handoff)) flags.push(Boolean(state.handoff)); } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('handoffretry');
  await until(() => flags.includes(true) && session.state().status === 'idle', 'the turn did not end', 6000);
  assert.deepEqual(flags, [false, true, false]);
});

// Every agent, not only Claude: Codex reports a running tool as a delta alone and Grok Build wraps the call, and both chats once waited without a card or an alert.
for (const agent of ['claude', 'codex', 'grok']) test(`${agent}: a running handoff_wait marks the chat as waiting for the user until its result`, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-handoff-'));
  const flags = [], events = [];
  const session = await openChatSession({ directory, id: 'hw', cwd: directory, agent, executable: process.execPath, onEvent: event => events.push(event),
    executableArgs: agent === 'claude' ? [fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url))] : [fixture, agent],
    onState: state => { if (flags.at(-1) !== Boolean(state.handoff)) flags.push(Boolean(state.handoff)); } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await session.send('handoffwait');
  await until(() => session.state().handoff === true, 'the handoff_wait call did not mark the chat', 2000);
  assert.equal(session.state().status, 'working');
  await until(() => session.state().status === 'idle' && !session.state().handoff, 'the result did not clear the mark', 3000);
  assert.deepEqual(flags.filter((flag, index) => index === 0 || flag !== flags[index - 1]).slice(-2), [true, false]);
  const use = events.filter(event => event.kind === 'message').flatMap(event => event.blocks ?? []).find(block => block.type === 'tool_use');
  assert.deepEqual([use.name, use.input], ['mcp__mooner_server__handoff_wait', { name: 'deploy' }], 'one name and one input, whoever calls');
  assert.equal(events.find(event => event.kind === 'tool_result').content, agent === 'claude' ? 'done' : 'deploy: ok');
});

test('Claude in the pty-host: an agent left running by an older server is replaced before its next turn when its instructions or tools changed, and kept when nothing did', { timeout: 30_000 }, async t => {
  let stamp = 'v1';
  const ctx = await hostedChat(t, { ...claudeFake, launchStamp: () => stamp });
  const starts = () => ctx.events.filter(event => event.kind === 'session').length;
  await ctx.session.send('one'); await until(() => ctx.session.state().status === 'idle');
  assert.equal(starts(), 1);
  let next = await ctx.restart(); // same app, same tools: the agent goes on
  await next.send('two'); await until(() => next.state().turns === 2 && next.state().status === 'idle');
  assert.equal(starts(), 1, 'an unchanged agent is not started again');
  stamp = 'v2'; // an update brought other tool definitions
  next = await ctx.restart();
  await next.send('three'); await until(() => next.state().turns === 3 && next.state().status === 'idle');
  assert.equal(starts(), 2, 'the stale agent was replaced before the turn');
  assert.equal(ctx.events.filter(event => event.kind === 'result').length, 3, 'the turn was answered');
  stamp = 'v3'; // a change while the same server runs (a rule, a setting) applies from the next turn too
  await next.send('four'); await until(() => next.state().turns === 4 && next.state().status === 'idle');
  assert.equal(starts(), 3);
});
