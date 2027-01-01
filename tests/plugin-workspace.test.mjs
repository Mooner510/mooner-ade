// The server side of plugin workspace sessions: what the app relays over IPC for a plugin that declared `workspace`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentsOf, fromReplay, prependPage } from '../apps/web/src/chat-model.ts';

async function boot(t, extraEnv = {}, plugin = 'example') {
  const data = await mkdtemp(join(tmpdir(), 'ade-data-')), folder = await realpath(await mkdtemp(join(tmpdir(), 'ade-project-')));
  const child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, ...extraEnv, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '' }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  const messages = [];
  child.on('message', message => messages.push(message));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM'); await exited;
    }
    const removal = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
    await rm(data, removal); await rm(folder, removal);
  });
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', () => reject(new Error('server exited'))); });
  const send = (op, extra = {}) => child.send({ type: 'plugin/workspace', plugin, ...(plugin === 'phone-link' && { device: true }), apiVersion: 1, generation: 'generation-one', op, ...extra });
  const until = async (predicate, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const index = messages.findIndex(predicate); if (index >= 0) return messages.splice(index, 1)[0]; await new Promise(resolve => setTimeout(resolve, 25)); }
    throw new Error('timeout');
  };
  let ids = 0;
  const api = async (session, action, input = {}) => {
    const id = ++ids;
    send('api', { session, id, action, input });
    const reply = await until(message => message.type === 'plugin/workspace' && message.op === 'api-result' && message.id === id);
    assert.equal(reply.plugin, plugin); assert.equal(reply.session, session);
    return reply;
  };
  const received = (session, predicate) => until(message => message.type === 'plugin/workspace' && message.op === 'message' && message.session === session && predicate(JSON.parse(message.text)));
  const busy = async () => { child.send({ type: 'busy?', id: 1 }); return until(message => message.type === 'busy'); };
  return { child, folder, messages, send, until, api, received, busy };
}

test('a plugin session lists projects, opens a terminal, types into it and reads its output', async t => {
  const { folder, send, until, api, received, busy } = await boot(t);
  assert.equal((await api('s1', 'recent')).error.code, 'NOT_FOUND'); // no session yet
  send('open', { session: 's1' });
  const opened = await api('s1', 'project/open', { path: folder });
  assert.equal(opened.ok, true, JSON.stringify(opened.error));
  const projectId = opened.value.id;
  assert.ok((await api('s1', 'recent')).value.some(item => item.root === folder));
  assert.ok((await api('s1', 'app/state')).ok);
  assert.equal((await api('s1', 'no/such-action', {})).error.code, 'NOT_FOUND');
  assert.equal((await api('s1', 'git/op', { projectId, op: 'future-operation' })).error.code, 'NOT_FOUND');
  send('send', { session: 's1', message: { type: 'subscribe', projectId } });
  await received('s1', message => message.type === 'snapshot' && message.projectId === projectId);
  // The open session counts as work an app restart would cut off.
  assert.ok((await busy()).reasons.some(reason => reason.kind === 'plugin' && reason.terminal === 'example'));

  const readiness = await api('s1', 'readiness', { projectId });
  if (readiness.value?.pty?.installed) {
    const terminal = await api('s1', 'terminal/open', { projectId });
    assert.equal(terminal.ok, true, JSON.stringify(terminal.error));
    send('send', { session: 's1', message: { type: 'terminal/input', projectId, id: terminal.value.id, data: process.platform === 'win32' ? 'echo ade-$(20+22)\r' : 'echo ade-$((20+22))\n' } });
    await received('s1', message => message.type === 'terminal' && message.id === terminal.value.id && message.data.includes('ade-42'));
    await api('s1', 'terminal/close', { projectId, id: terminal.value.id });
  } else t.diagnostic('node-pty unavailable; terminal checks skipped');

  send('close', { session: 's1' });
  await until(message => message.op === 'closed' && message.session === 's1');
  assert.equal((await busy()).reasons.filter(reason => reason.kind === 'plugin').length, 0);
});

test('a quiet session (the plugin\'s own, nobody waits on it) does not hold back an update restart', async t => {
  const { send, api, busy } = await boot(t);
  send('open', { session: 'watch', quiet: true });
  assert.equal((await api('watch', 'app/state')).ok, true);
  assert.equal((await busy()).reasons.filter(reason => reason.kind === 'plugin').length, 0);
  send('open', { session: 'person' });
  assert.equal((await api('person', 'app/state')).ok, true);
  assert.equal((await busy()).reasons.filter(reason => reason.kind === 'plugin').length, 1);
});

test('sessions are limited per plugin and close-all ends every session of that plugin', async t => {
  const { send, until, api, messages } = await boot(t);
  for (let index = 0; index < 17; index++) send('open', { session: `s${index}` });
  await until(message => message.op === 'closed' && message.session === 's16');
  assert.equal((await api('s0', 'app/state')).ok, true);
  // Opening an open session again changes nothing.
  send('open', { session: 's0' });
  assert.equal((await api('s0', 'app/state')).ok, true);
  assert.ok(!messages.some(message => message.op === 'closed' && message.session === 's0'));
  // Malformed requests are dropped.
  send('open', { session: '../x' });
  send('open', { session: 's-bad', plugin: 'Bad Id' });
  send('close-all');
  for (let index = 0; index < 16; index++) await until(message => message.op === 'closed' && message.session === `s${index}`);
  assert.equal((await api('s0', 'app/state')).error.code, 'NOT_FOUND');
});

test('the remote plugin opens terminals up to the PC\'s own limits, not a plugin\'s 8', async t => {
  const { folder, send, api } = await boot(t, {}, 'phone-link');
  send('open', { session: 'main' });
  const { value: project } = await api('main', 'project/open', { path: folder });
  const readiness = await api('main', 'readiness', { projectId: project.id });
  if (!readiness.value?.pty?.installed) { t.skip('node-pty unavailable'); return; }
  const opened = [];
  for (let index = 0; index < 9; index++) {
    const result = await api('main', 'terminal/open', { projectId: project.id });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    opened.push(result.value.id);
  }
  for (const id of opened) await api('main', 'terminal/close', { projectId: project.id, id });
});

test('a plugin can open at most 8 terminals', async t => {
  const { folder, send, api } = await boot(t);
  send('open', { session: 'main' });
  const { value: project } = await api('main', 'project/open', { path: folder });
  const readiness = await api('main', 'readiness', { projectId: project.id });
  if (!readiness.value?.pty?.installed) { t.skip('node-pty unavailable'); return; }
  const opened = [];
  for (let index = 0; index < 8; index++) {
    const result = await api('main', 'terminal/open', { projectId: project.id });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    opened.push(result.value.id);
  }
  assert.equal((await api('main', 'terminal/open', { projectId: project.id })).error.code, 'TERMINAL_LIMIT');
  await api('main', 'terminal/close', { projectId: project.id, id: opened[0] });
  const again = await api('main', 'terminal/open', { projectId: project.id });
  assert.equal(again.ok, true, JSON.stringify(again.error));
  for (const id of [...opened.slice(1), again.value.id]) await api('main', 'terminal/close', { projectId: project.id, id });
});

test('the same session id is isolated between host generations', async t => {
  const { send, until, api } = await boot(t);
  send('open', { session: 'same' });
  send('open', { session: 'same', generation: 'generation-two' });
  send('close-all', { generation: 'generation-two' });
  await until(message => message.op === 'closed' && message.generation === 'generation-two');
  assert.equal((await api('same', 'app/state')).ok, true);
});

// A session opened with `lazyOutput` (the remote plugin on a phone): a `!` command's long output is left out of the events and fetched by the card;
// a running command's output reaches it only while it watches. A session without the flag gets the events whole.
test('a lazyOutput session gets long `!` output on request, and live output only while watching', async t => {
  const { folder, send, api, received } = await boot(t);
  send('open', { session: 'phone', lazyOutput: true });
  send('open', { session: 'window' });
  assert.deepEqual((await api('phone', 'session/lazy', { on: true })).value, { on: true });
  const projectId = (await api('phone', 'project/open', { path: folder })).value.id;
  assert.equal((await api('window', 'project/open', { path: folder })).value.id, projectId);
  for (const session of ['phone', 'window']) send('send', { session, message: { type: 'subscribe', projectId } });
  const chat = 'c1';
  assert.equal((await api('phone', 'chat/open', { projectId, id: chat, agent: 'claude' })).ok, true);
  const node = JSON.stringify(process.execPath);
  const run = async command => {
    const started = await api('phone', 'chat/shell', { projectId, id: chat, command });
    assert.equal(started.ok, true, JSON.stringify(started.error));
    return started.value.id;
  };
  const seen = async (session, predicate) => JSON.parse((await received(session, predicate)).text);
  const ended = (session, id) => seen(session, message => message.type === 'chat/event' && message.event.kind === 'shell' && message.event.phase === 'end' && message.event.id === id);

  // 1) a long output ends lazily on the phone and whole in the window
  const long = await run(`${node} -e "process.stdout.write('line\\n'.repeat(600))"`);
  const lazy = (await ended('phone', long)).event, whole = (await ended('window', long)).event;
  assert.equal(lazy.stdout, ''); assert.equal(lazy.lazy.stdout, 3000);
  assert.equal(whole.stdout.length, 3000);
  const head = await api('phone', 'chat/tool-output', { projectId, id: chat, ref: long, limit: 1000 });
  assert.equal(head.value.stdout.length, 1000); assert.equal(head.value.stdoutSize, 3000);
  assert.equal((await api('phone', 'chat/tool-output', { projectId, id: chat, ref: long })).value.stdout.length, 3000);
  assert.equal((await api('phone', 'chat/tool-output', { projectId, id: chat, ref: 'nope' })).error.code, 'NOT_FOUND');
  assert.equal((await api('window', 'chat/tool-output', { projectId, id: chat, ref: long })).ok, true, 'any session may ask');

  // 2) a running command: nothing live until watched; watching returns what it printed so far, then the rest as events
  const slow = await run(`${node} -e "process.stdout.write('first\\n'); setTimeout(() => process.stdout.write('second\\n'), 1500)"`);
  await seen('window', message => message.type === 'chat/event' && message.event.kind === 'shell' && message.event.phase === 'output' && message.event.text.includes('first'));
  const watching = await api('phone', 'chat/shell-watch', { projectId, id: chat, runId: slow, on: true });
  assert.equal(watching.ok, true, JSON.stringify(watching.error));
  assert.match(watching.value.stdout, /first/);
  const live = await seen('phone', message => message.type === 'chat/event' && message.event.kind === 'shell' && message.event.phase === 'output' && message.event.id === slow);
  assert.match(live.event.text, /second/);
  assert.equal((await ended('phone', slow)).event.stdout.includes('second'), true, 'watched to its end: the end event is whole');
  assert.equal((await api('window', 'chat/shell-watch', { projectId, id: chat, runId: slow, on: true })).error.code, 'NOT_FOUND', 'a session that did not opt in cannot watch');
});

test('a lazyOutput session gets a long Bash result of the agent on request (replay and live), and a short one too', async t => {
  const fakes = await mkdtemp(join(tmpdir(), 'ade-fake-'));
  t.after(() => rm(fakes, { recursive: true, force: true }));
  const { folder, send, api, received } = await boot(t, { PATH: `${join(process.cwd(), 'scripts/verify/bin')}:${process.env.PATH}`, FAKE_LOG: join(fakes, 'log'), FAKE_CTL: join(fakes, 'ctl') });
  send('open', { session: 'phone', lazyOutput: true });
  send('open', { session: 'window' });
  assert.deepEqual((await api('phone', 'session/lazy', { on: true })).value, { on: true });
  const projectId = (await api('phone', 'project/open', { path: folder })).value.id;
  await api('window', 'project/open', { path: folder });
  for (const session of ['phone', 'window']) send('send', { session, message: { type: 'subscribe', projectId } });
  const chat = 'c2', seen = async (session, predicate) => JSON.parse((await received(session, predicate)).text);
  assert.equal((await api('phone', 'chat/open', { projectId, id: chat, agent: 'claude' })).ok, true);
  const resultOf = (session, id) => seen(session, message => message.type === 'chat/event' && message.event.kind === 'tool_result' && message.event.toolUseId === id);
  assert.equal((await api('phone', 'chat/send', { projectId, id: chat, text: 'bigbash' })).ok, true);
  const big = (await resultOf('phone', 'toolu_big')).event, small = (await resultOf('phone', 'toolu_small')).event, whole = (await resultOf('window', 'toolu_big')).event;
  assert.equal(big.content, ''); assert.deepEqual(big.lazy, { size: whole.content.length, lines: 500 });
  assert.equal(small.content, ''); assert.deepEqual(small.lazy, { size: 2, lines: 1 }, 'no result is sent until its card is opened');
  const head = (await api('phone', 'chat/tool-output', { projectId, id: chat, ref: 'toolu_big', limit: 1000 })).value;
  assert.equal(head.content, whole.content.slice(0, 1000)); assert.equal(head.contentSize, whole.content.length);
  assert.equal((await api('phone', 'chat/tool-output', { projectId, id: chat, ref: 'toolu_big' })).value.content, whole.content);
  // opening the chat again replays it the same way
  const replay = (await api('phone', 'chat/open', { projectId, id: chat, agent: 'claude' })).value.events;
  assert.equal(replay.find(event => event.kind === 'tool_result' && event.toolUseId === 'toolu_big').content, '');
  // a finished turn's tools keep only their names until their process is opened (`chat/blocks`), and a card asks for its whole input
  const used = replay.find(event => event.kind === 'message' && event.blocks.some(block => block.id === 'toolu_big'));
  assert.deepEqual(used.blocks.find(block => block.id === 'toolu_big'), { type: 'tool_use', id: 'toolu_big', name: 'Bash', input: {}, lazyInput: 'stub' });
  const filled = (await api('phone', 'chat/blocks', { projectId, id: chat, messages: [used.id] })).value.events;
  assert.deepEqual(filled[0].blocks.find(block => block.id === 'toolu_big').input, { command: 'seq 1 500' });
  assert.deepEqual((await api('phone', 'chat/tool-output', { projectId, id: chat, ref: 'toolu_big', max: 100 })).value, { skipped: true }, 'too big to fetch before it is opened');
  assert.equal((await api('phone', 'chat/tool-output', { projectId, id: chat, ref: 'toolu_big', limit: 50, max: 100 })).value.content.length, 50);
  const card = (await api('phone', 'chat/tool-output', { projectId, id: chat, ref: 'toolu_big', input: true, limit: 0 })).value;
  assert.deepEqual(card, { content: '', contentSize: whole.content.length, input: { command: 'seq 1 500' } });
  // the newest turns only (`outline`), and nothing older here
  const outline = (await api('phone', 'chat/open', { projectId, id: chat, agent: 'claude', outline: true })).value;
  assert.equal(outline.more, false); assert.equal(outline.events[0].kind, 'user');
  assert.deepEqual((await api('phone', 'chat/history', { projectId, id: chat, before: outline.before })).value, { events: [], before: null, more: false });
  const windowReplay = (await api('window', 'chat/open', { projectId, id: chat, agent: 'claude' })).value.events;
  assert.equal(windowReplay.find(event => event.kind === 'tool_result' && event.toolUseId === 'toolu_big').content, whole.content);
  assert.equal(windowReplay.find(event => event.kind === 'message' && event.blocks.some(block => block.id === 'toolu_big')).blocks[0].input.command, 'seq 1 500', 'a window that does not save data gets it all');
});

test('a remote reconnect keeps the active turn and older background tasks on their original clocks', async t => {
  const fakes = await mkdtemp(join(tmpdir(), 'ade-fake-'));
  t.after(() => rm(fakes, { recursive: true, force: true }));
  const { folder, send, api, received } = await boot(t, { PATH: `${join(process.cwd(), 'scripts/verify/bin')}:${process.env.PATH}`, FAKE_LOG: join(fakes, 'log'), FAKE_CTL: join(fakes, 'ctl') });
  send('open', { session: 'window' });
  const { id: projectId } = (await api('window', 'project/open', { path: folder })).value;
  const chat = { projectId, id: 'clock' };
  send('send', { session: 'window', message: { type: 'subscribe', projectId } });
  assert.equal((await api('window', 'chat/open', chat)).ok, true);
  assert.equal((await api('window', 'chat/send', { ...chat, text: 'bgtask' })).ok, true);
  await received('window', message => message.type === 'chat/state' && message.id === chat.id && message.state.status === 'idle' && message.state.liveTasks.length === 2);

  const sentAt = Date.now();
  assert.equal((await api('window', 'chat/send', { ...chat, text: `ask ${'a'.repeat(1000)}` })).ok, true);
  const beforeReconnect = JSON.parse((await received('window', message => message.type === 'chat/state' && message.id === chat.id && message.state.status === 'attention')).text).state;
  assert.ok(beforeReconnect.turnStartedAt >= sentAt && beforeReconnect.turnStartedAt <= Date.now());

  send('open', { session: 'phone', lazyOutput: true });
  assert.equal((await api('phone', 'session/lazy', { on: true })).ok, true);
  send('send', { session: 'phone', message: { type: 'subscribe', projectId } });
  const first = (await api('phone', 'chat/open', { ...chat, outline: true })).value;
  const full = (await api('window', 'chat/open', chat)).value;
  const reconnected = (await api('phone', 'chat/open', { ...chat, since: first.seq, slim: true })).value;
  assert.equal(first.state.status, 'attention');
  assert.equal(first.state.turnStartedAt, beforeReconnect.turnStartedAt);
  assert.equal(reconnected.state.turnStartedAt, beforeReconnect.turnStartedAt);
  assert.deepEqual(reconnected.events, []);
  assert.equal(first.more, true);
  assert.equal(first.events.some(event => event.kind === 'task' && event.phase === 'start'), false);

  const view = fromReplay(first);
  const tracked = view => agentsOf(view.items, view.results, view.tasks, true, view.state.liveTasks, null, view.activeTaskCalls)
    .map(({ id, job, status, startedAt }) => ({ id, job, status, startedAt }));
  const expected = full.events.filter(event => event.kind === 'task' && event.phase === 'start')
    .map(event => ({ id: event.toolUseId, job: event.toolUseId.startsWith('toolu_sh') ? true : undefined, status: 'running', startedAt: event.at }));
  assert.equal(expected.length, 2);
  assert.deepEqual(tracked(view), expected);
  const older = (await api('phone', 'chat/history', { ...chat, before: first.before })).value;
  assert.deepEqual(tracked(prependPage(view, older)), expected, 'loading the original calls does not duplicate the tracker rows');
  assert.equal((await api('window', 'chat/interrupt', chat)).ok, true);
  const idle = JSON.parse((await received('phone', message => message.type === 'chat/state' && message.state.status === 'idle')).text).state;
  assert.equal(idle.turnStartedAt, null);
});

// A remote device keeps rarely changing answers and asks again with their hash (transport.ts cachedCall); a plain ask is answered as before.
test('a plugin session asked with the hash of what it holds gets only `unchanged`', async t => {
  const { send, api } = await boot(t);
  send('open', { session: 'phone' });
  const plain = (await api('phone', 'agent/installed')).value;
  assert.ok(Array.isArray(plain.missing));
  const first = (await api('phone', 'agent/installed', { cache: '' })).value;
  assert.deepEqual(first.value, plain); assert.equal(typeof first.cache, 'string');
  assert.deepEqual((await api('phone', 'agent/installed', { cache: first.cache })).value, { cache: first.cache, unchanged: true });
  assert.deepEqual((await api('phone', 'agent/installed', { cache: 'stale' })).value, first);
});

// Data saving: a terminal the phone does not show sends its status, never its output; shown (`terminal/watch`), its output flows from what the phone holds.
test('a data-saving session gets a terminal\'s output only while it watches it', async t => {
  const { folder, send, api, until, received: wrapped, messages } = await boot(t);
  const received = async (session, predicate) => JSON.parse((await wrapped(session, predicate)).text);
  send('open', { session: 'phone', lazyOutput: true }); send('open', { session: 'window' });
  assert.equal((await api('phone', 'session/lazy', { on: true })).ok, true);
  const projectId = (await api('window', 'project/open', { path: folder })).value.id;
  if (!(await api('window', 'readiness', { projectId })).value?.pty?.installed) { t.skip('node-pty unavailable'); return; }
  const id = (await api('window', 'terminal/open', { projectId })).value.id;
  const type = text => send('send', { session: 'window', message: { type: 'terminal/input', projectId, id, data: process.platform === 'win32' ? `echo ${text}\r` : `echo ${text}\n` } });
  send('send', { session: 'window', message: { type: 'subscribe', projectId } });
  type('ade-first');
  await received('window', message => message.type === 'terminal' && message.id === id && message.data.includes('ade-first'));
  send('send', { session: 'phone', message: { type: 'subscribe', projectId } });
  const replay = await received('phone', message => message.type === 'terminal/replay' && message.id === id);
  assert.equal(replay.data, ''); assert.equal(replay.lazy, true); assert.equal(typeof replay.asking, 'boolean');
  type('ade-second');
  await received('window', message => message.type === 'terminal' && message.id === id && message.data.includes('ade-second'));
  await new Promise(resolve => setTimeout(resolve, 500));
  const phoneSaw = messages.filter(message => message.session === 'phone' && message.op === 'message').map(message => JSON.parse(message.text));
  assert.equal(phoneSaw.some(message => message.type === 'terminal'), false, 'no output of a terminal not shown');
  // the title a program sets still reaches its tab (typed again: a shell still starting drops what was typed ahead; `sleep` holds it
  // while the shell's own prompt hook may set another one afterwards)
  if (process.platform !== 'win32') {
    const titled = message => message.op === 'message' && message.session === 'phone' && ((value => value.type === 'terminal/status' && value.id === id && value.title === 'ade-title')(JSON.parse(message.text)));
    let status = null;
    for (let i = 0; i < 10 && !status; i++) {
      send('send', { session: 'window', message: { type: 'terminal/input', projectId, id, data: "printf '\\033]0;ade-title\\007'; sleep 1\n" } });
      status = await until(titled, 2000).catch(() => null);
    }
    assert.equal(JSON.parse(status.text).asking, false);
  }
  send('send', { session: 'phone', message: { type: 'terminal/watch', projectId, id, on: true } });
  const shown = await received('phone', message => message.type === 'terminal/replay' && message.id === id && !message.lazy);
  assert.match(shown.data, /ade-second/);
  type('ade-third');
  await received('phone', message => message.type === 'terminal' && message.id === id && message.data.includes('ade-third'));
  // shown again later: only what came after the output it holds
  send('send', { session: 'phone', message: { type: 'terminal/watch', projectId, id, on: false } });
  type('ade-fourth');
  await received('window', message => message.type === 'terminal' && message.id === id && message.data.includes('ade-fourth'));
  send('send', { session: 'phone', message: { type: 'terminal/watch', projectId, id, on: true, since: { stream: shown.stream, offset: shown.offset } } });
  const rest = await received('phone', message => message.type === 'terminal/replay' && message.id === id && message.append === true);
  assert.match(rest.data, /ade-fourth/); assert.doesNotMatch(rest.data, /ade-first/);
  await api('window', 'terminal/close', { projectId, id });
});

test('a plugin of API v6 that declared only the scheduler: its DBs, nothing else, and the changes of what it declared', async t => {
  const { child, until } = await boot(t, {}, 'flow');
  child.send({ type: 'plugins/terminal', config: { plugins: [], grants: { flow: { dbs: ['할 일'], workflows: [], workspace: false } } } });
  const send = (op, extra = {}) => child.send({ type: 'plugin/workspace', plugin: 'flow', apiVersion: 6, generation: 'generation-one', op, ...extra });
  let ids = 0;
  const api = async (action, input = {}) => {
    const id = ++ids;
    send('api', { session: 's1', id, action, input });
    return until(message => message.type === 'plugin/workspace' && message.op === 'api-result' && message.id === id);
  };
  send('open', { session: 's1' });
  assert.equal((await api('recent')).error.code, 'FORBIDDEN', 'no workspace beyond the scheduler');
  assert.deepEqual((await api('sched/db/list')).value, { dbs: [] });
  assert.equal((await api('sched/db/create', { db: { template: 'table', name: '다른 표' } })).error.code, 'FORBIDDEN');
  const made = await api('sched/db/create', { db: { template: 'table', name: '할 일', fields: [{ id: 'kind', name: '종류', type: 'select', options: ['메일', 'Jira'] }] } });
  assert.equal(made.ok, true, JSON.stringify(made.error));
  const db = made.value.db.id;
  const saved = await api('sched/issue/save', { db, issue: { title: '회신하기', fields: { kind: '메일' } } });
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  // It hears of a change of its own DB, in v6's shape.
  const changed = await until(message => message.type === 'plugin/workspace' && message.op === 'message' && message.session === 's1' && JSON.parse(message.text).db === db);
  const event = JSON.parse(changed.text);
  assert.equal(event.type, 'sched/changed');
  assert.ok(Object.keys(event).every(key => ['type', 'db', 'issueId', 'commandId', 'removed'].includes(key)), JSON.stringify(event));
  assert.equal((await api('sched/issue/find', { db })).value.issues[0].fields.kind, '메일');
  assert.equal((await api('sched/workflow/upsert', { workflow: { name: 'x' } })).error.code, 'NOT_FOUND');
});

test('the pages and panels of plugins, and the news about them, reach a device through the remote plugin and no other plugin', async t => {
  const { child, folder, until, received, api } = await boot(t, {}, 'phone-link');
  const say = (plugin, op, extra = {}) => child.send({ type: 'plugin/workspace', plugin, ...(plugin === 'phone-link' && { device: true }), apiVersion: 1, generation: 'generation-one', op, ...extra });
  say('phone-link', 'open', { session: 'phone' }); say('example', 'open', { session: 'other' });
  await mkdir(join(folder, 'ui')); await writeFile(join(folder, 'ui', 'a.js'), 'export {}');
  const panel = { id: 'desk', panel: 'a', dir: folder, entry: 'ui/a.js', name: '작업판', hash: 'h1' };
  child.send({ type: 'plugins/terminal', config: { plugins: [], panels: [panel], grants: { desk: { dbs: [], workflows: [], read: ['projects'], apiVersion: 7 } } } });
  await received('phone', message => message.type === 'plugins/panels-changed');
  const project = (await api('phone', 'project/open', { path: folder })).value.id, at = { id: 'desk', panel: 'a', projectId: project };
  assert.deepEqual((await api('phone', 'plugins/panels')).value.panels.map(item => [item.id, item.panel, item.name]), [['desk', 'a', '작업판']]);
  assert.equal((await api('phone', 'plugins/panel-files', at)).value.files[0].text, 'export {}');
  assert.equal((await api('phone', 'plugins/panel-state', { ...at, state: { open: 1 } })).ok, true);
  assert.deepEqual((await api('phone', 'plugins/panel-state', at)).value, { state: { open: 1 } });
  assert.equal((await api('phone', 'plugins/panel-read', { ...at, kind: 'projects' })).ok, true);
  assert.equal((await api('phone', 'plugins/panel-read', { ...at, kind: 'chats' })).error.code, 'FORBIDDEN');
  // What the panel sends goes to its plugin; what the plugin sends its panel, and that the plugins page changed, comes to the device.
  assert.equal((await api('phone', 'plugins/page-post', { ...at, data: { hi: 1 } })).ok, true);
  const posted = await until(message => message.type === 'plugin/page');
  assert.deepEqual([posted.data, posted.device], [{ hi: 1 }, 'phone'], 'with the device, for what the plugin asks next');
  child.send({ type: 'plugin/page', plugin: 'desk', panel: 'a', data: { yo: 2 } });
  assert.deepEqual((await received('phone', message => message.type === 'plugin/page')).op, 'message');
  child.send({ type: 'plugins/changed' });
  await received('phone', message => message.type === 'plugins/changed');
  // Another plugin of the same API gets none of it.
  let id = 1000;
  for (const action of ['plugins/panels', 'plugins/page-api', 'plugins/panel-state', 'plugins/page-post']) {
    say('example', 'api', { session: 'other', id: ++id, action, input: at });
    const mine = id;
    assert.equal((await until(message => message.op === 'api-result' && message.id === mine)).error.code, 'FORBIDDEN', action);
  }
  await assert.rejects(until(message => message.plugin === 'example' && message.op === 'message' && /plugin/.test(JSON.parse(message.text).type), 300));
});

test('what a device is sent does not follow the API version of the plugin that carries it', async t => {
  const { child, folder, until } = await boot(t);
  let id = 0;
  const session = (name, apiVersion, device) => {
    const say = (op, extra = {}) => child.send({ type: 'plugin/workspace', plugin: 'phone-link', apiVersion, generation: 'generation-one', session: name, op, ...(device && { device: true }), ...extra });
    say('open');
    return async (action, input = {}) => { const mine = ++id; say('api', { id: mine, action, input }); const { ok, value, error } = await until(message => message.op === 'api-result' && message.session === name && message.id === mine); return ok ? { value } : { code: error.code }; };
  };
  const old = session('old', 1, true), now = session('now', 8, true), plain = session('plain', 8, false);
  assert.ok((await now('project/open', { path: folder })).value, 'a device needs no grant list of its own');
  for (const [action, input] of [['app/state'], ['recent'], ['sched/home'], ['sched/list'], ['sched/db/list'], ['sched/db/get', { id: 'none' }], ['task/list'], ['agent-settings/status'], ['plugins/panels'], ['github/accounts']])
    assert.deepEqual(await now(action, input), await old(action, input), action);
  for (const action of ['task/list', 'plugins/panels', 'agent-settings/status']) assert.ok((await plain(action)).code, `${action}: not for a plugin that is no device`);
});
