import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor, fileInvocation } from '../apps/local-server/src/scheduler/executor.js';
import { clean } from '../apps/local-server/src/scheduler/model.js';

const posix = process.platform !== 'win32';
const until = async (check, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error('timed out'); };

function setup(t, hostOverrides = {}, outputBytes = 4096) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createSchedulerStore({ root, retention: { runs: 5, outputBytes } });
  const events = [], notices = [];
  const host = { home: () => root, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: event => events.push(event), notify: notice => notices.push(notice), ...hostOverrides };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  return { root, store, executor, events, notices };
}

test('a Command is checked whoever saves it, and Bypass is the user\'s alone', () => {
  let n = 0; const newId = () => `id-${String(++n).padStart(8, '0')}`;
  assert.throws(() => clean({ kind: 'shell', name: 'x', shell: { source: 'inline', script: '' } }, { newId }), /스크립트/);
  assert.throws(() => clean({ kind: 'chat', name: 'x', chat: { agent: 'claude', prompt: 'hi', mode: 'auto' } }, { newId }), /채팅 폴더/);
  assert.throws(() => clean({ kind: 'chat', name: 'x', scope: { type: 'global' }, chat: { agent: 'claude', mode: 'ask', prompt: 'hi', folder: '/tmp' } }, { newId }), /Cursor/);
  const bypass = { kind: 'chat', name: 'x', scope: { type: 'global' }, chat: { agent: 'claude', mode: 'bypass', prompt: 'hi', folder: '/tmp' } };
  assert.throws(() => clean(bypass, { by: 'agent', newId }), /사용자가 직접/);
  const saved = clean(bypass, { by: 'user', newId });
  assert.equal(saved.chat.mode, 'bypass'); assert.equal(saved.once.concurrent, false);
  assert.throws(() => clean({ ...bypass, chat: { ...bypass.chat, mode: 'auto' } }, { by: 'agent', previous: saved, newId }), error => error.code === 'FORBIDDEN');
  const service = clean({ kind: 'service', name: 's', service: { source: 'inline', script: 'sleep 1' } }, { newId });
  assert.equal(service.once, undefined); assert.equal(service.service.timeoutSec, 0); assert.equal(service.service.multi, false);
});

test('a script file runs with the interpreter its extension names', () => {
  assert.deepEqual(fileInvocation('/a/b.sh', ['x']).args, ['/a/b.sh', 'x']);
  assert.equal(fileInvocation('C:\\a\\b.ps1', [], { platform: 'win32' }).file, 'powershell.exe');
  assert.ok(fileInvocation('C:\\a\\b.ps1', [], { platform: 'win32' }).args.includes('-File'));
  const bat = fileInvocation('C:\\my dir\\b.bat', ['a b'], { platform: 'win32' });
  assert.equal(bat.args.at(-1), '"\"C:\\my dir\\b.bat\" \"a b\""');
  assert.deepEqual(fileInvocation('/usr/bin/true', []).args, []);
});

test('a run once keeps its output and status, and its rules hold', { skip: !posix }, async t => {
  const { store, executor, events } = setup(t);
  const ok = await store.upsert({ kind: 'shell', name: 'echo', shell: { source: 'inline', script: 'echo hello; echo world' }, once: { cooldownSec: 60 } });
  const run = await executor.start(ok.id);
  assert.equal(run.status, 'running');
  const done = await until(async () => (await store.run(ok.id, run.id))?.status === 'done' && store.run(ok.id, run.id));
  assert.equal(done.exitCode, 0); assert.equal(done.lastLine, 'world');
  assert.match(await store.readOutput(ok.id, run.id), /hello\nworld/);
  // The cooldown counts from the start: a person is told, a schedule records a skip.
  await assert.rejects(executor.start(ok.id), error => error.code === 'SCHED_BLOCKED' && /쿨다운/.test(error.message));
  const skipped = await executor.start(ok.id, { trigger: 'schedule' });
  assert.equal(skipped.status, 'skipped'); assert.match(skipped.reason, /쿨다운/);
  assert.ok(events.some(event => event.run?.status === 'done'));

  const failing = await store.upsert({ kind: 'shell', name: 'fail', shell: { source: 'inline', script: 'echo nope; echo broken >&2; exit 3' }, notify: { failure: true } });
  const bad = await executor.start(failing.id);
  const ended = await until(async () => (await store.run(failing.id, bad.id))?.status === 'failed' && store.run(failing.id, bad.id));
  assert.equal(ended.exitCode, 3);
  // stderr is marked red in the log; the last line is read without the mark.
  assert.match(await store.readOutput(failing.id, bad.id), /\x1b\[31mbroken\n\x1b\[0m/);
  assert.equal(ended.lastLine, 'broken');

  const slow = await store.upsert({ kind: 'shell', name: 'slow', shell: { source: 'inline', script: 'sleep 5', timeoutSec: 1 } });
  const timed = await executor.start(slow.id);
  await assert.rejects(executor.start(slow.id), /끝나지 않았습니다/);
  assert.equal((await until(async () => { const item = await store.run(slow.id, timed.id); return item?.status !== 'running' && item; })).status, 'timeout');
  // A run that was stopped starts no cooldown.
  const cooled = await store.upsert({ kind: 'shell', name: 'cool', shell: { source: 'inline', script: 'sleep 5' }, once: { cooldownSec: 60 } });
  const first = await executor.start(cooled.id);
  await executor.stop(cooled.id);
  await until(async () => (await store.run(cooled.id, first.id))?.status === 'stopped');
  const again = await executor.start(cooled.id);
  assert.equal(again.status, 'running');
  await executor.stop(cooled.id);
});

test('output past the limit keeps its start and its end', { skip: !posix }, async t => {
  const { store, executor } = setup(t, {}, 64);
  const loud = await store.upsert({ kind: 'shell', name: 'loud', shell: { source: 'inline', script: 'echo HEAD; i=0; while [ $i -lt 40 ]; do echo line$i; i=$((i+1)); done; echo TAIL' } });
  const run = await executor.start(loud.id);
  await until(async () => (await store.run(loud.id, run.id))?.status === 'done');
  const text = await store.readOutput(loud.id, run.id);
  assert.match(text, /^HEAD/); assert.match(text, /TAIL\n$/); assert.match(text, /생략/);
});

test('a terminal run is titled after its Command, ends with its script, and leaves the tab open to read', { skip: !posix }, async t => {
  const opened = [];
  // A terminal without a pty: the program runs as given, its stdout is the tab's output, and the tab stays until it is closed.
  const terminal = ({ file, args, cwd, env, front }) => {
    const proc = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }), tab = { proc, text: '', front };
    opened.push(tab);
    return { projectId: 'p', id: `term-${opened.length}`, pid: proc.pid, onData: callback => proc.stdout.on('data', chunk => { tab.text += chunk; callback(String(chunk)); }), onExit: callback => proc.on('exit', code => callback({ exitCode: code })), close: () => proc.kill() };
  };
  const { store, executor } = setup(t, { terminal });
  const command = await store.upsert({ kind: 'shell', name: '인사', shell: { source: 'inline', script: 'echo 반가워요; exit 3', terminal: true } });
  const run = await executor.start(command.id);
  const ended = await until(async () => { const item = await store.run(command.id, run.id); return item?.status !== 'running' && item; });
  assert.equal(ended.status, 'failed'); assert.equal(ended.exitCode, 3);
  const tab = opened[0];
  assert.match(tab.text, /\x1b\]0;인사\x07/, 'the tab is titled after the Command');
  assert.match(tab.text, /끝났습니다\(종료 코드 3\)/);
  assert.equal(tab.proc.exitCode, null, 'the tab is still open');
  assert.equal(tab.front, true, 'the user pressed the button: the tab comes to the front');
  const log = await store.readOutput(command.id, run.id);
  assert.match(log, /반가워요/); assert.doesNotMatch(log, /633;ade-end/);
  tab.proc.stdin.end('\n');
  await until(() => tab.proc.exitCode !== null);
  // A scheduled run never takes the user's focus: its tab is added behind.
  const timed = await executor.start(command.id, { trigger: 'schedule' });
  await until(async () => (await store.run(command.id, timed.id))?.status !== 'running');
  assert.equal(opened[1].front, false);
  opened[1].proc.stdin.end('\n');
  await until(() => opened[1].proc.exitCode !== null);
});

test('only the last runs are kept, with their outputs', { skip: !posix }, async t => {
  const { store, executor } = setup(t);
  const quick = await store.upsert({ kind: 'shell', name: 'q', shell: { source: 'inline', script: 'true' }, once: { concurrent: true } });
  for (let i = 0; i < 7; i++) { const run = await executor.start(quick.id); await until(async () => (await store.run(quick.id, run.id))?.status === 'done'); }
  assert.equal((await store.runs(quick.id)).length, 5);
  // The limit is read on each write (the app settings change it in place).
  store.retention.runs = 3;
  const run = await executor.start(quick.id); await until(async () => (await store.run(quick.id, run.id))?.status === 'done');
  assert.equal((await store.runs(quick.id)).length, 3);
});

test('a service stays on until turned off, restarts when it ends by itself, and instances stop one by one', { skip: !posix }, async t => {
  const { store, executor, notices } = setup(t);
  const service = await store.upsert({ kind: 'service', name: 'svc', service: { source: 'inline', script: 'echo up; sleep 30', multi: true, off: { notify: true, notifyText: '껐어요' } } });
  const first = await executor.start(service.id), second = await executor.start(service.id);
  assert.ok(first.pid && second.pid && first.pid !== second.pid);
  assert.equal(executor.instances(service.id).length, 2);
  await executor.stop(service.id, first.id);
  await until(async () => (await store.run(service.id, first.id))?.status === 'stopped');
  assert.equal(executor.instances(service.id).length, 1);
  assert.ok(notices.some(notice => notice.body === '껐어요'));
  await executor.stop(service.id);
  await until(async () => (await store.run(service.id, second.id))?.status === 'stopped');

  const single = await store.upsert({ kind: 'service', name: 'one', service: { source: 'inline', script: 'sleep 30' } });
  await executor.start(single.id);
  await assert.rejects(executor.start(single.id), /이미 켜져/);
  await executor.stop(single.id);

  const flaky = await store.upsert({ kind: 'service', name: 'flaky', service: { source: 'inline', script: 'echo boom; exit 1', restart: { on: true, delaySec: 1, max: 1 } } });
  const run = await executor.start(flaky.id);
  const ended = await until(async () => { const item = await store.run(flaky.id, run.id); return item?.status === 'failed' && item; }, 8000);
  assert.equal(ended.restarts, 1);
  assert.match(await store.readOutput(flaky.id, run.id), /다시 시작합니다/);
});

test('ade steps call the tools in order and stop at a failure unless told to go on', async t => {
  const calls = [];
  const { store, executor } = setup(t, { callTool: async ({ server, tool, args, caller }) => {
    calls.push({ server, tool, args, caller });
    if (tool === 'boom') return { isError: true, content: [{ type: 'text', text: 'broken' }] };
    return { content: [{ type: 'text', text: `${tool} ok` }] };
  } });
  const command = await store.upsert({ kind: 'ade', name: 'layout', ade: { steps: [
    { server: 'ade_control', tool: 'ade_command', args: { command: 'newclaude' } },
    { server: 'ade_control', tool: 'boom', onFail: 'continue' },
    { server: 'agent_bus', tool: 'send_message', args: { to: 'all', message: 'hi' } },
    { server: 'ade_control', tool: 'boom' },
    { server: 'ade_control', tool: 'never' }
  ] } });
  const run = await executor.start(command.id);
  const ended = await until(async () => { const item = await store.run(command.id, run.id); return item?.status !== 'running' && item; });
  assert.equal(ended.status, 'failed');
  assert.deepEqual(calls.map(call => call.tool), ['ade_command', 'boom', 'send_message', 'boom']);
  assert.ok(calls.every(call => call.caller === `sched-${run.id}`));
  assert.equal(executor.caller(`sched-${run.id}`), null); // the caller id is good only while the run runs
  assert.match(await store.readOutput(command.id, run.id), /ade_command ok/);
  // Only steps that go on past a failure: the run is done and says how many failed.
  const lenient = await store.upsert({ kind: 'ade', name: 'lenient', ade: { steps: [{ server: 'ade_control', tool: 'boom', onFail: 'continue' }, { server: 'ade_control', tool: 'ade_notify' }] } });
  const second = await executor.start(lenient.id);
  const passed = await until(async () => { const item = await store.run(lenient.id, second.id); return item?.status !== 'running' && item; });
  assert.equal(passed.status, 'done'); assert.match(passed.note, /1개 단계가 실패했지만 계속했습니다/);
});

// A host whose chats answer `reply()` a moment after each prompt.
function chatSetup(t, reply = () => 'all good') {
  const chats = new Map(), closed = [], opened = [];
  let executor;
  const fakeChat = (projectId, id, agent) => {
    const chat = { agent, status: 'idle', sets: [], sent: [], events: [] };
    chat.state = () => ({ status: chat.status });
    chat.set = async change => { chat.sets.push(change); };
    chat.rename = async () => {};
    chat.accountId = () => 'cli';
    chat.storedEvents = () => chat.events;
    chat.interrupt = async () => { chat.status = 'idle'; };
    chat.send = async (text, files, options) => {
      chat.sent.push({ text, by: options?.by }); chat.status = 'working';
      setTimeout(() => {
        chat.events.push({ kind: 'message', role: 'assistant', at: 1, blocks: [{ type: 'text', text: reply(chat) }] });
        chat.status = 'idle';
        executor.onChatEvent(projectId, id, { kind: 'result', status: 'success' });
      }, 30);
    };
    chats.set(`${projectId}\0${id}`, chat);
    return chat;
  };
  const made = setup(t, {
    chatProject: async root => ({ id: 'p1', root }),
    account: async () => ({ account: 'cli', auth: 'login' }),
    chat: (projectId, chatId) => chats.get(`${projectId}\0${chatId}`),
    openChat: async (project, chatId, options) => { const chat = fakeChat(project.id, chatId, options.agent); opened.push(chat); return chat; },
    closeChat: async (project, chatId) => { closed.push(chatId); chats.delete(`${project.id}\0${chatId}`); }
  });
  executor = made.executor;
  return { ...made, opened, closed };
}

test('an AI chat run sets the Command\'s mode after opening, sends the prompt and ends with the turn', async t => {
  const { store, executor, opened, closed } = chatSetup(t);
  const command = await store.upsert({ kind: 'chat', name: 'daily', scope: { type: 'global' }, chat: { agent: 'codex', mode: 'bypass', model: 'gpt-5', prompt: 'check things', folder: '/tmp' } }, { by: 'user' });
  const run = await executor.start(command.id);
  const ended = await until(async () => { const item = await store.run(command.id, run.id); return item?.status !== 'running' && item; });
  assert.equal(ended.status, 'done');
  const chat = opened[0];
  // The prompt goes as written, with how to report the result after it (result.js).
  assert.equal(chat.sent.length, 1); assert.equal(chat.sent[0].by, 'ade');
  assert.ok(chat.sent[0].text.startsWith('check things\n')); assert.match(chat.sent[0].text, /```ade-result/);
  assert.ok(chat.sets.some(change => change.permissionMode === 'bypassPermissions'));
  assert.ok(chat.sets.some(change => change.sandbox === 'danger-full-access'));
  assert.ok(chat.sets.some(change => change.model === 'gpt-5'));
  assert.equal(closed.length, 1); // a new chat is closed after its run; its history stays
  assert.match(await store.readOutput(command.id, run.id), /all good/);
  // An agent cannot put its own prompt into a person's Bypass Command.
  await assert.rejects(store.upsert({ ...command, chat: { ...command.chat, prompt: 'other' } }, { by: 'agent' }), error => error.code === 'FORBIDDEN');
});

test('a chat run keeps the result its answer reports, and its actions run only when pressed', async t => {
  let answer = '';
  const { store, executor, opened, notices } = chatSetup(t, () => answer);
  const other = await store.upsert({ kind: 'shell', name: 'deploy', scope: { type: 'global' }, shell: { script: 'echo deployed' } }, { by: 'user' });
  const command = await store.upsert({ kind: 'chat', name: 'watch', scope: { type: 'global' }, notify: { success: false, failure: false, attention: true }, chat: { agent: 'claude', mode: 'auto', prompt: 'look', folder: '/tmp' } }, { by: 'user' });
  const ends = async run => until(async () => { const item = await store.run(run.commandId, run.id); return item?.status !== 'running' && item; });
  // A turn that ended well but reports a failure is a failed run.
  answer = 'Mail could not be read.\n\n```ade-result\n{"outcome": "failed", "title": "메일 조회 실패"}\n```';
  let run = await ends(await executor.start(command.id));
  assert.equal(run.status, 'failed'); assert.equal(run.error, '메일 조회 실패'); assert.deepEqual(run.result, { outcome: 'failed', title: '메일 조회 실패' });
  assert.equal((await store.readOutput(command.id, run.id)).trim(), 'Mail could not be read.');
  // Something to look at: done, with the actions that read (an unknown Command is dropped), and its own notice.
  answer = '## 확인 필요\n- a\n```ade-result\n{"outcome": "attention", "title": "확인 필요 1건", "actions": [{"label": "배포", "command": "deploy"}, {"label": "없음", "command": "nope"}, {"label": "목록", "shell": "echo listed"}, {"label": "초안", "prompt": "draft a reply"}]}\n```\n';
  run = await ends(await executor.start(command.id));
  assert.equal(run.status, 'done');
  assert.deepEqual(run.result.actions, [{ label: '배포', commandId: other.id }, { label: '목록', shell: 'echo listed' }, { label: '초안', prompt: 'draft a reply' }]);
  assert.match(opened.at(-1).sent[0].text, /- deploy/); // the Commands it may name are listed
  await until(() => notices.length); assert.deepEqual(notices.map(item => item.status), ['attention']); // success and failure are silent, what needs a look is not
  // Not opened yet: counted for the red marks until the person opens it.
  assert.equal((await executor.summary())[command.id].unseen, 1);
  assert.deepEqual(await executor.seen(command.id, run.id), { seen: 1 });
  assert.equal((await executor.summary())[command.id].unseen, undefined);
  assert.ok((await store.run(command.id, run.id)).seen > 0);
  // Pressing: a Command runs as itself; a script runs once as this Command, kept with its runs and marked as the action.
  const first = await executor.act(command.id, run.id, 0);
  assert.equal(first.commandId, other.id); assert.equal(first.note, '조치: 배포');
  if (posix) {
    const once = await ends(await executor.act(command.id, run.id, 1));
    assert.equal(once.commandId, command.id); assert.equal(once.kind, 'shell'); assert.equal(once.from, run.id); assert.equal(once.status, 'done');
    assert.match(await store.readOutput(command.id, once.id), /listed/);
  }
  const chatAction = await executor.act(command.id, run.id, 2);
  assert.equal(chatAction.kind, 'chat'); await ends(chatAction);
  assert.ok(opened.at(-1).sent[0].text.startsWith('draft a reply\n'));
  const acted = await store.run(command.id, run.id);
  assert.equal(acted.acted[0].runId, first.id); assert.equal(acted.acted[2].runId, chatAction.id);
  await assert.rejects(executor.act(command.id, run.id, 9), error => error.code === 'NOT_FOUND');
  // No block: the run is what the turn was.
  answer = 'plain';
  run = await ends(await executor.start(command.id));
  assert.equal(run.status, 'done'); assert.equal(run.result, undefined);
});

test('cutting long output never splits a character', async t => {
  const { createOutput } = await import('../apps/local-server/src/scheduler/store.js');
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-out-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'a.log'), output = createOutput(target, 61);
  for (let i = 0; i < 20; i++) await output.write(`가나다라마바사 ${i}\n`);
  assert.ok(!output.tail().includes('�'));
  await output.close();
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(target, 'utf8');
  assert.ok(!text.includes('�')); assert.match(text, /^가나다/); assert.match(text, /19\n$/);
});

test('a Command keeps notes for the agents that change it, and the result block reads only when it is whole', async () => {
  const { parseResult } = await import('../apps/local-server/src/scheduler/result.js');
  const saved = clean({ kind: 'shell', name: 'x', notes: '  2026-12-07 made for the handover.\nRead only.  ', shell: { script: 'true' } }, { newId: () => 'id-00000001' });
  assert.equal(saved.notes, '2026-12-07 made for the handover.\nRead only.');
  assert.equal(saved.notify.attention, true);
  assert.throws(() => clean({ kind: 'shell', name: 'x', notes: 'a'.repeat(4001), shell: { script: 'true' } }, { newId: () => 'id-00000001' }), /AI 참고 사항/);
  assert.deepEqual(parseResult('text\n```ade-result\n{not json}\n```'), { text: 'text', result: null });
  assert.deepEqual(parseResult('text\n```ade-result\n{"outcome": "maybe"}\n```'), { text: 'text', result: null });
  // Actions only come with something to look at.
  assert.deepEqual(parseResult('ok\n```ade-result\n{"outcome": "done", "title": "신규 없음", "actions": [{"label": "a", "shell": "ls"}]}\n```').result, { outcome: 'done', title: '신규 없음' });
});

test('waiting for a run includes its output and artifact finalization', { skip: !posix }, async t => {
  const { store, executor } = setup(t);
  const command = await store.upsert({ kind: 'shell', name: 'finish', shell: { source: 'inline', script: 'echo done' } });
  const readOutput = store.readOutput.bind(store);
  let reached, release;
  const startedFinalizing = new Promise(resolve => { reached = resolve; });
  const allowFinish = new Promise(resolve => { release = resolve; });
  store.readOutput = async (...args) => { reached(); await allowFinish; return readOutput(...args); };
  t.after(() => release());
  const run = await executor.start(command.id);
  await startedFinalizing;
  let settled = false;
  const waiting = executor.waitEnd(command.id, run.id).then(result => { settled = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(settled, false, 'a finishing run must not be returned as still running');
  release();
  assert.equal((await waiting).status, 'done');
});
