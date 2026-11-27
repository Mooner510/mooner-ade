// What a remote session gets of tool output (apps/local-server/src/lazy-output.js) and what the plugin contract lets through of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLazyOutput, head, HEAD } from '../apps/local-server/src/lazy-output.js';
import * as workspace from '../apps/plugin-api/v1/workspace.js';

const big = 'x\n'.repeat(HEAD), use = (id, name) => ({ type: 'chat/event', id: 'c1', event: { kind: 'message', role: 'assistant', blocks: [{ type: 'tool_use', id, name, input: {} }] } });
const result = (id, content, isError = false) => ({ type: 'chat/event', id: 'c1', event: { kind: 'tool_result', toolUseId: id, isError, content } });

test('a long result of a text tool leaves the event and its size stays', () => {
  const lazy = createLazyOutput();
  lazy.message(use('t1', 'Bash'));
  const sent = lazy.message(result('t1', big));
  assert.equal(sent.event.content, '');
  assert.deepEqual(sent.event.lazy, { size: big.length, lines: HEAD });
});

test('short results, errors and tools the page parses are sent whole', () => {
  const lazy = createLazyOutput();
  for (const [id, name] of [['a', 'Bash'], ['b', 'Bash'], ['c', 'WebSearch'], ['d', 'mcp__x__create'], ['e', 'Agent']]) lazy.message(use(id, name));
  assert.equal(lazy.message(result('a', 'short')).event.content, 'short');
  assert.equal(lazy.message(result('b', big, true)).event.content, big);
  for (const id of ['c', 'd', 'e']) assert.equal(lazy.message(result(id, big)).event.content, big);
  assert.equal(lazy.message(result('unknown', big)).event.content, big, 'a result whose tool was never seen is not held back');
});

test('a tool named by a live delta, or by the replay, is known', () => {
  const lazy = createLazyOutput();
  lazy.message({ type: 'chat/event', id: 'c1', event: { kind: 'delta', phase: 'tool', id: 'live', name: 'Read' } });
  assert.equal(lazy.message(result('live', big)).event.content, '');
  const [kept, other] = lazy.events([use('r1', 'Grep').event, result('r1', big).event, { kind: 'user', text: 'hi' }]).slice(1);
  assert.equal(kept.content, '');
  assert.equal(other.text, 'hi');
});

test('a `!` run: live output only while watched, and the end event is lazy unless it was watched', () => {
  const lazy = createLazyOutput(), out = text => ({ type: 'chat/event', id: 'c1', event: { kind: 'shell', phase: 'output', id: 'r1', stream: 'stdout', text } });
  const end = id => ({ type: 'chat/event', id: 'c1', event: { kind: 'shell', phase: 'end', id, status: 'done', stdout: big, stderr: '' } });
  assert.equal(lazy.message(out('a')), null);
  lazy.watch('r1', true);
  assert.equal(lazy.message(out('a')).event.text, 'a');
  assert.equal(lazy.message(end('r1')).event.stdout, big, 'watched to its end: all of it is already on screen');
  assert.equal(lazy.message(out('b')), null, 'and no longer watched');
  const ended = lazy.message(end('r2')).event;
  assert.equal(ended.stdout, '');
  assert.equal(ended.lazy.stdout, big.length); assert.equal(ended.lazy.stdoutLines, HEAD);
});

test('other messages pass untouched', () => {
  const lazy = createLazyOutput(), message = { type: 'terminal', id: 't', data: 'x' };
  assert.equal(lazy.message(message), message);
});

test('head does not cut a surrogate pair', () => {
  assert.equal(head('abcdef', 3), 'abc');
  assert.equal(head('ab😀cd', 3), 'ab');
  assert.equal(head('abc', undefined), 'abc');
});

test('the plugin contract carries `lazy` and the two actions', () => {
  const sent = workspace.event({ type: 'chat/event', projectId: 'p', id: 'c1', event: { kind: 'tool_result', toolUseId: 't', isError: false, content: '', lazy: { size: 5, lines: 1 }, secret: 1 } });
  assert.deepEqual(sent.event.lazy, { size: 5, lines: 1 });
  assert.equal(sent.event.secret, undefined);
  assert.deepEqual(workspace.request('chat/tool-output', { projectId: 'p', id: 'c1', ref: 't', limit: 1000, extra: 1 }), { projectId: 'p', id: 'c1', ref: 't', limit: 1000 });
  assert.deepEqual(workspace.request('chat/shell-watch', { projectId: 'p', id: 'c1', runId: 'r', on: true }), { projectId: 'p', id: 'c1', runId: 'r', on: true });
  assert.deepEqual(workspace.result('chat/tool-output', { content: 'ab', contentSize: 9, other: 1 }), { content: 'ab', contentSize: 9 });
});
