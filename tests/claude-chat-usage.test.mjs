import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claudeChatUsage } from '../apps/local-server/src/claude-chat-usage.js';
import { openChatSession } from '../apps/local-server/src/chat.js';

const tokens = (input, output = 0, cacheRead = 0, cacheCreate = 0) => ({ input, output, cacheRead, cacheCreate });

test('Claude usage reconciles overlapping model totals, per-turn usage and repeated streamed sidechain messages', () => {
  const usage = claudeChatUsage();
  usage.note({ kind: 'message', id: 'a', usage: tokens(5, 1) });
  usage.note({ kind: 'message', id: 'b', parentToolUseId: 'agent', usage: tokens(8, 1) });
  const side = { kind: 'request_usage', id: 'b', parentToolUseId: 'agent', usage: tokens(8, 3) };
  usage.note(side);
  usage.note(side);
  assert.deepEqual(usage.tokens(), tokens(13, 4));

  usage.note({ kind: 'result', usage: tokens(5, 2), modelTokens: tokens(15, 5), costUsd: 1 });
  assert.deepEqual(usage.tokens(), tokens(15, 5));
  assert.deepEqual(usage.tokens(null, new Map([['b', tokens(8, 3)], ['c', tokens(4, 1)]])), tokens(19, 6));

  usage.note({ kind: 'request_usage', id: 'c', parentToolUseId: 'agent', usage: tokens(4, 2) });
  usage.note({ kind: 'compact', postTokens: 10 });
  usage.note({ kind: 'result', costUsd: 2 });
  assert.deepEqual(usage.tokens(), tokens(19, 7));
  usage.note({ kind: 'rewind' });
  usage.note({ kind: 'result', usage: tokens(8, 2), modelTokens: tokens(10, 4), costUsd: 3, costReset: true });
  assert.deepEqual(usage.tokens(), tokens(29, 11));
});

test('Claude cost is split at /clear: the cleared conversation stands apart until a message is sent, then joins the earlier ones', () => {
  const usage = claudeChatUsage();
  const total = () => usage.previousCost() + usage.segmentCost() + usage.sideCost();
  const split = () => usage.costSessions(total());
  const turn = (costUsd) => { usage.note({ kind: 'user' }); usage.note({ kind: 'result', costUsd }); };
  const clear = (reason = 'clear') => usage.note({ kind: 'divider', reason, previousCostUsd: usage.segmentCost() });

  clear();
  assert.equal(split(), null, 'a /clear before anything was said ends nothing');
  turn(2);
  assert.equal(split(), null);
  clear();
  assert.deepEqual(split(), { previous: 0, session: 2, fresh: true });
  clear();
  assert.deepEqual(split(), { previous: 0, session: 2, fresh: true }, 'a second /clear in a row keeps the parts');
  usage.note({ kind: 'user' });
  assert.deepEqual(split(), { previous: 2, session: 0, fresh: false });
  usage.note({ kind: 'result', costUsd: 3 });
  clear('swap');
  turn(1);
  assert.deepEqual(split(), { previous: 2, session: 4, fresh: false }, 'a swapped session is the same conversation');
  clear();
  assert.deepEqual(split(), { previous: 2, session: 4, fresh: true });
  turn(5);
  assert.deepEqual(split(), { previous: 6, session: 5, fresh: false });
});

test('the split at /clear survives a reopen, before and after the next message', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-claude-cost-split-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = async (id, events) => {
    const root = path.join(directory, 'chat', id);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, 'meta.json'), '{}');
    await writeFile(path.join(root, 'events.jsonl'), events.map((event, i) => JSON.stringify({ seq: i + 1, ...event })).join('\n') + '\n');
    const chat = await openChatSession({ directory, id, cwd: directory, env: { CLAUDE_CONFIG_DIR: directory } });
    t.after(() => chat.close());
    return chat.state();
  };
  const cleared = [{ kind: 'user', text: 'one' }, { kind: 'result', costUsd: 2 }, { kind: 'divider', reason: 'clear', previousCostUsd: 2 }];
  assert.deepEqual((await open('fresh', cleared)).costSessions, { previous: 0, session: 2, fresh: true });
  // The message is on the log but its turn has no result yet.
  assert.deepEqual((await open('sent', [...cleared, { kind: 'user', text: 'two' }])).costSessions, { previous: 2, session: 0, fresh: false });
});

test('reopening a Claude chat restores totals before the replay window and clear, with final sidechain usage from the CLI', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-claude-accounting-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sessionId = '0f0f0f0f-2222-4222-8333-555555555555';
  const configDir = path.join(directory, 'claude');
  const project = path.join(configDir, 'projects', directory.replace(/[^a-zA-Z0-9]/g, '-'));
  const subdir = path.join(project, sessionId, 'subagents');
  const root = path.join(directory, 'chat', 'long');
  await mkdir(subdir, { recursive: true });
  await mkdir(root, { recursive: true });
  const resultAt = Date.now();
  const usage = { input_tokens: 10, output_tokens: 30, cache_read_input_tokens: 40, cache_creation_input_tokens: 6 };
  const sub = { type: 'assistant', timestamp: new Date(resultAt - 1).toISOString(), message: { id: 'sub', usage } };
  const hidden = { ...sub, message: { id: 'hidden', usage: { output_tokens: 7 } } };
  await writeFile(path.join(project, sessionId + '.jsonl'), JSON.stringify({ ...sub, isSidechain: true }) + '\n');
  await writeFile(path.join(subdir, 'agent.jsonl'), [sub, hidden].map(row => JSON.stringify(row)).join('\n') + '\n');
  await writeFile(path.join(root, 'meta.json'), JSON.stringify({ sessionId, configDir, costBase: 3 }));
  const events = [
    { kind: 'result', usage: tokens(1, 1), costUsd: 5 },
    { kind: 'divider', reason: 'clear' },
    { kind: 'message', id: 'sub', parentToolUseId: 'agent', usage: tokens(10, 1, 40, 6) },
    { kind: 'result', sessionId, at: resultAt, costUsd: 3, usage: tokens(2, 3) },
    ...Array.from({ length: 4100 }, () => ({ kind: 'tool_result' })),
  ].map((event, i) => ({ seq: i + 1, ...event }));
  await writeFile(path.join(root, 'events.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const chat = await openChatSession({ directory, id: 'long', cwd: directory });
  t.after(() => chat.close());
  assert.equal(chat.state().costUsd, 8);
  assert.deepEqual(chat.state().costSessions, { previous: 5, session: 3, fresh: false });
  assert.deepEqual(chat.state().tokens, tokens(13, 41, 40, 6));
  assert.equal(chat.stats().tokens.output, 41);
  assert.ok(chat.replay().events.every(event => event.kind === 'tool_result'));
});
