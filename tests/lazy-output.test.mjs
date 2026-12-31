// What a remote session that saves data gets (apps/local-server/src/lazy-output.js), and what the plugin contract lets through of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLazyOutput, head, partialToolInput as serverPartial, summaryInput } from '../apps/local-server/src/lazy-output.js';
import { pageOf } from '../apps/local-server/src/chat-replay.js';
import { hasAgentQuestion, terminalTitle, terminalAsks } from '../apps/local-server/src/terminal-question.js';
import { hasAgentQuestion as pageQuestion } from '../apps/web/src/terminal-agent.ts';
import { partialToolInput as pagePartial } from '../apps/web/src/chat-model.ts';
import * as workspace from '../apps/plugin-api/v1/workspace.js';

const big = 'x\n'.repeat(1000);
const message = (blocks, id = 'm1') => ({ type: 'chat/event', id: 'c1', event: { kind: 'message', role: 'assistant', id, blocks } });
const use = (id, name, input = {}) => message([{ type: 'tool_use', id, name, input }], `m-${id}`);
const result = (id, content, isError = false) => ({ type: 'chat/event', id: 'c1', event: { kind: 'tool_result', toolUseId: id, isError, content } });
// A session with data saving on, chat c1 on screen; `sent` is what reached the device.
function session({ terminalInfo } = {}) {
  const sent = [], lazy = createLazyOutput({ out: value => sent.push(value), terminalInfo });
  lazy.enable(true); lazy.opened('c1', null);
  const last = value => { sent.length = 0; lazy.message(value); return sent.at(-1); };
  return { lazy, sent, last };
}

test('no result text is sent until its card is opened; the few the page reads stay, cut short', () => {
  const { last } = session();
  for (const [id, name] of [['a', 'Bash'], ['b', 'Read'], ['c', 'Artifact'], ['d', 'Agent'], ['e', 'Bash'], ['f', 'mcp__x__create']]) last(use(id, name));
  assert.deepEqual(last(result('a', 'hi')).event.lazy, { size: 2, lines: 1 });
  assert.equal(last(result('a', 'hi')).event.content, '');
  assert.equal(last(result('b', big)).event.content, '');
  assert.equal(last(result('c', 'https://x')).event.content, 'https://x');
  assert.equal(last(result('d', big)).event.content.length, 300);
  const failed = last(result('e', big, true)).event;
  assert.equal(failed.content.length, 300); assert.equal(failed.lazy.size, big.length);
  assert.equal(last(result('f', big)).event.content.length, 2000);
  assert.equal(last(result('unknown', '')).event.lazy, undefined, 'an empty result has nothing to fetch');
});

test('work handed to a role keeps what its card shows: who does it, the pictures, the chat it opens', () => {
  const { lazy, last } = session(), name = 'mcp__ade_roles__role_work', end = '\n\n받은 파일:\nC:\\m\\a.png\n\n[역할: 그림 · 도우미 ID: h-1]';
  last(use('r', name, { role: '그림', task: 't' })); assert.equal(last(result('r', `다 했습니다.${end}`)).event.lazy, undefined, 'a short one is whole');
  for (const failed of [false, true]) { const { content, lazy } = last(result('r', big + end, failed)).event; assert.ok(content.length < 500, String(content.length)); assert.ok(content.startsWith(big.slice(0, 300)) && content.endsWith(end.slice(1)), content.slice(-90)); assert.equal(lazy.size, big.length + end.length); }
  assert.equal(last(result('r', `${big}\n\n[역할: 그림 · 도우미 ID: h-1]`)).event.content.split('\n').at(-1), '[역할: 그림 · 도우미 ID: h-1]');
  assert.deepEqual(lazy.events([{ kind: 'user', text: 'q' }, use('r', name, { role: '그림', task: 't' }).event, { kind: 'result', status: 'success' }])[1].blocks[0].input, { role: '그림', task: 't' }, 'its card is never folded away');
});

test('tool inputs keep what the card header shows; a finished turn keeps only the names', () => {
  const { lazy, last } = session();
  const patch = { changes: [{ path: 'a.ts', diff: big }, { path: 'b.ts', diff: big }] };
  assert.deepEqual(last(use('p', 'Patch', patch)).event.blocks[0], { type: 'tool_use', id: 'p', name: 'Patch', input: { changes: [{ path: 'a.ts' }, { path: 'b.ts' }] }, lazyInput: true });
  assert.deepEqual(last(use('w', 'Write', { file_path: '/a', content: big })).event.blocks[0].input, { file_path: '/a', content: big.slice(0, 300) });
  assert.equal(last(use('r', 'Read', { file_path: '/a' })).event.blocks[0].lazyInput, undefined, 'nothing left out');
  const replay = lazy.events([
    { kind: 'user', text: 'q' }, use('t1', 'Read', { file_path: '/a' }).event, use('t2', 'Agent', { description: 'd', prompt: 'p' }).event,
    use('t3', 'Bash', { command: 'sleep 9', run_in_background: true }).event, message([{ type: 'thinking', text: 'hmm' }, { type: 'text', text: 'answer' }], 'm9').event,
    { kind: 'result', status: 'success' }, { kind: 'user', text: 'again' }, use('t4', 'Read', { file_path: '/b' }).event]);
  assert.deepEqual(replay[1].blocks[0], { type: 'tool_use', id: 't1', name: 'Read', input: {}, lazyInput: 'stub' });
  assert.equal(replay[2].blocks[0].input.prompt, 'p', 'an Agent card is never folded away');
  assert.equal(replay[3].blocks[0].input.run_in_background, true, 'a background job keeps what tells it is one');
  assert.deepEqual(replay[4].blocks, [{ type: 'thinking', text: 'hmm' }, { type: 'text', text: 'answer' }], 'a thought is never cut, a folded process or not');
  assert.equal(replay[7].blocks[0].input.file_path, '/b', 'the running turn keeps its summaries');
});

test('streamed text and thinking go out in batches, and a tool JSON only as its summary when it changes', async () => {
  const { lazy, sent } = session();
  const delta = event => lazy.message({ type: 'chat/event', id: 'c1', event: { kind: 'delta', messageId: 'm1', index: 0, ...event } });
  delta({ phase: 'text', text: 'Hel' }); delta({ phase: 'text', text: 'lo' }); delta({ phase: 'thinking', text: 'secret' });
  assert.equal(sent.length, 1, 'text goes out before the thinking that follows it');
  delta({ phase: 'thinking', text: ' more' });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(sent.map(item => [item.event.phase, item.event.text]), [['text', 'Hello'], ['thinking', 'secret more']]);
  sent.length = 0;
  delta({ phase: 'text', text: 'a' });
  lazy.message(result('x', 'y'));
  assert.deepEqual(sent.map(item => item.event.kind), ['delta', 'tool_result'], 'a batch goes out before the next event of its chat');
  sent.length = 0;
  delta({ phase: 'tool', index: 1, id: 'w', name: 'Write' });
  for (const text of ['{"file_path":"/a.', 'ts","content":"', 'x'.repeat(500), 'y'.repeat(500)]) delta({ phase: 'toolInput', index: 1, text });
  assert.deepEqual(sent.map(item => item.event.input), [undefined, { file_path: '/a.' }, { file_path: '/a.ts' }], 'the file path as it arrives, never the content');
  assert.equal(sent[1].event.phase, 'tool'); assert.equal(sent[1].event.id, 'w');
});

test('a chat not on screen sends only its status keys; state goes out as what changed', () => {
  const { lazy, sent } = session();
  lazy.message({ type: 'chat/event', id: 'c2', event: { kind: 'user', text: 'hi' } });
  assert.equal(sent.length, 0, 'events of a chat not on screen stay home');
  lazy.message({ type: 'chat/state', id: 'c2', state: { status: 'working', slashCommands: ['a'], tokens: 1 } });
  assert.deepEqual(sent.pop(), { type: 'chat/state', id: 'c2', state: { status: 'working', pending: null, liveTasks: null, chatTitle: null, cache: null, error: null, recoverable: null, handoff: null }, patch: true });
  lazy.message({ type: 'chat/state', id: 'c2', state: { status: 'working', tokens: 2 } });
  assert.equal(sent.length, 0, 'a token tick of a chat not on screen is nothing to it');
  lazy.opened('c2', { status: 'working', tokens: 2 });
  lazy.message({ type: 'chat/state', id: 'c2', state: { status: 'working', tokens: 3 } });
  assert.deepEqual(sent.pop().state, { tokens: 3 });
  lazy.unwatch('c2');
  lazy.message({ type: 'chat/state', id: 'c2', state: { status: 'idle', tokens: 9 } });
  assert.deepEqual(sent.pop().state, { status: 'idle' });
  lazy.message({ type: 'snapshot', snapshot: { chats: [{ id: 'c3', state: { status: 'idle', tools: ['many'] } }] } });
  assert.deepEqual(sent.pop().snapshot.chats, [{ id: 'c3', state: { status: 'idle' } }]);
});

test('a terminal not watched sends its status, title and question instead of its output', async () => {
  const { lazy, sent } = session({ terminalInfo: () => ({ title: 'claude', asking: true }) });
  lazy.message({ type: 'terminal/replay', projectId: 'p', id: 't', data: big, append: true, status: null });
  assert.deepEqual(sent.pop(), { type: 'terminal/replay', projectId: 'p', id: 't', data: '', status: null, lazy: true, title: 'claude', asking: true });
  lazy.message({ type: 'terminal', projectId: 'p', id: 't', data: 'a', status: { state: 'working' } });
  lazy.message({ type: 'terminal', projectId: 'p', id: 't', data: 'b', status: { state: 'working' } });
  assert.equal(sent.length, 0);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.deepEqual(sent.splice(0), [{ type: 'terminal/status', projectId: 'p', id: 't', status: { state: 'working' }, title: 'claude', asking: true }]);
  lazy.message({ type: 'terminal', projectId: 'p', id: 't', data: 'c', status: { state: 'working' } });
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(sent.length, 0, 'nothing changed');
  lazy.watchTerminal('t', true);
  lazy.message({ type: 'terminal', projectId: 'p', id: 't', data: 'd', status: null });
  assert.equal(sent.pop().data, 'd');
});

test('a `!` run: live output only while watched, and the end event is lazy unless it was watched', () => {
  const { lazy, last } = session(), out = text => ({ type: 'chat/event', id: 'c1', event: { kind: 'shell', phase: 'output', id: 'r1', stream: 'stdout', text } });
  const end = id => ({ type: 'chat/event', id: 'c1', event: { kind: 'shell', phase: 'end', id, status: 'done', stdout: big, stderr: '' } });
  assert.equal(last(out('a')), undefined);
  lazy.watch('r1', true);
  assert.equal(last(out('a')).event.text, 'a');
  assert.equal(last(end('r1')).event.stdout, big, 'watched to its end: all of it is already on screen');
  assert.equal(last(out('b')), undefined, 'and no longer watched');
  const ended = last(end('r2')).event;
  assert.equal(ended.stdout, ''); assert.equal(ended.lazy.stdout, big.length); assert.equal(ended.lazy.stdoutLines, 1000);
});

test('with data saving off everything passes whole', () => {
  const sent = [], lazy = createLazyOutput({ out: value => sent.push(value) });
  const value = result('a', big);
  lazy.message(value); lazy.message({ type: 'chat/event', id: 'other', event: { kind: 'user' } });
  assert.equal(sent[0], value); assert.equal(sent.length, 2);
  const list = [use('a', 'Bash').event];
  assert.equal(lazy.events(list), list);
});

test('a page holds whole turns back to the budget, at least one, and stops at a /clear', () => {
  const list = [];
  const add = event => list.push({ seq: list.length + 1, ...event });
  add({ kind: 'title', source: 'ai', text: 'T' });
  for (let turn = 0; turn < 4; turn++) { add({ kind: 'user', text: 'q'.repeat(100) }); add({ kind: 'message', id: `m${turn}`, blocks: [{ type: 'text', text: 'a'.repeat(400) }, { type: 'tool_use', id: `t${turn}`, name: 'Bash', input: { command: 'x'.repeat(5000) } }] }); add({ kind: 'result' }); }
  const first = pageOf(list, { budget: 1000 });
  assert.deepEqual(first.events.map(event => event.seq), [1, 8, 9, 10, 11, 12, 13], 'two turns (tool inputs do not count), and the title from before');
  assert.equal(first.before, 8); assert.equal(first.more, true);
  const older = pageOf(list, { before: first.before, budget: 1000 });
  assert.deepEqual(older.events.map(event => event.seq), [2, 3, 4, 5, 6, 7]); assert.equal(older.more, false, 'only the title is left before it');
  assert.deepEqual(pageOf(list, { budget: 1 }).events.map(event => event.seq), [1, 11, 12, 13], 'at least one turn');
  add({ kind: 'divider' }); add({ kind: 'user', text: 'new' });
  const cleared = pageOf(list, { budget: 1_000_000 });
  assert.deepEqual(cleared.events.map(event => event.kind), ['divider', 'user']); assert.equal(cleared.more, false);
});

test('the server reads a tool JSON, a terminal question and a title as the page does', () => {
  for (const json of ['{"command":"ls -la","descr', '{"file_path":"/a\\u00', '{"a":1}', '']) assert.deepEqual(serverPartial(json), pagePartial(json));
  const screens = ['Do you want to proceed?\n❯ 1. Yes\n  2. No', 'enter to confirm · esc to cancel', '❯ ', 'just text?', '│ Action required │'];
  for (const screen of screens) assert.equal(hasAgentQuestion(screen, ''), pageQuestion(screen, ''), screen);
  assert.equal(terminalAsks('\x1b[1mDo you want to proceed?\x1b[0m\r\n\x1b[36m❯ 1. Yes\x1b[0m\r\n', ''), true);
  assert.equal(terminalTitle('x\x1b]0;⠋ Claude Code\x07y\x1b]2;✳ codex\x1b\\'), 'codex');
  assert.equal(terminalTitle('plain'), undefined);
});

test('summaryInput and head', () => {
  assert.deepEqual(summaryInput({ a: 'x'.repeat(301), b: [1, 2], c: { d: 'y'.repeat(400) }, e: null }), [{ a: 'x'.repeat(300), b: [1, 2], e: null }, true]);
  assert.deepEqual(summaryInput({ a: 1 }), [{ a: 1 }, false]);
  const todos = Array.from({ length: 20 }, (_, at) => ({ content: `할 일 ${at}`.repeat(5), status: 'pending' }));
  assert.deepEqual(summaryInput({ todos })[0].todos, [todos[0], ...Array(19).fill({})], 'a long list keeps its count and first entry');
  assert.equal(head('ab😀cd', 3), 'ab');
  assert.equal(head('abc', undefined), 'abc');
});

test('the plugin contract carries the new fields and actions', () => {
  const sent = workspace.event({ type: 'chat/event', projectId: 'p', id: 'c1', event: { kind: 'tool_result', toolUseId: 't', isError: false, content: '', lazy: { size: 5, lines: 1 }, secret: 1 } });
  assert.deepEqual(sent.event.lazy, { size: 5, lines: 1 }); assert.equal(sent.event.secret, undefined);
  assert.equal(workspace.event({ type: 'chat/state', id: 'c', state: { status: 'idle' }, patch: true }).patch, true);
  assert.deepEqual(workspace.event({ type: 'terminal/status', id: 't', status: null, title: 'x', asking: false }), { type: 'terminal/status', id: 't', status: null, title: 'x', asking: false });
  assert.equal(workspace.event({ type: 'terminal/replay', id: 't', data: '', lazy: true }).lazy, true);
  assert.deepEqual(workspace.request('chat/tool-output', { projectId: 'p', id: 'c1', ref: 't', limit: 0, input: true, max: 9, extra: 1 }), { projectId: 'p', id: 'c1', ref: 't', limit: 0, input: true, max: 9 });
  assert.deepEqual(workspace.request('chat/history', { projectId: 'p', id: 'c1', before: 9 }), { projectId: 'p', id: 'c1', before: 9 });
  assert.deepEqual(workspace.request('chat/blocks', { projectId: 'p', id: 'c1', messages: ['m'] }), { projectId: 'p', id: 'c1', messages: ['m'] });
  assert.deepEqual(workspace.request('session/lazy', { on: true }), { on: true });
  assert.deepEqual(workspace.request('chat/unwatch', { projectId: 'p', id: 'c1' }), { projectId: 'p', id: 'c1' });
  assert.equal(workspace.request('chat/open', { projectId: 'p', id: 'c', outline: true }).outline, true);
  assert.deepEqual(workspace.clientMessage({ type: 'terminal/watch', projectId: 'p', id: 't', on: true, since: { stream: 's', offset: 3, x: 1 } }), { type: 'terminal/watch', projectId: 'p', id: 't', on: true, since: { stream: 's', offset: 3 } });
  assert.deepEqual(workspace.result('chat/history', { events: [{ kind: 'user', text: 'q', seq: 1, x: 1 }], before: 1, more: true }), { events: [{ kind: 'user', text: 'q', seq: 1 }], before: 1, more: true });
  assert.deepEqual(workspace.result('chat/tool-output', { content: 'ab', contentSize: 9, input: { a: 1 }, other: 1 }), { content: 'ab', contentSize: 9, input: { a: 1 } });
  assert.deepEqual(workspace.result('chat/tool-output', { skipped: true }), { skipped: true });
});
