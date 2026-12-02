// A runner's auto compact window (docs/ORCHESTRATOR.md, "압축"): the setting's window at its start (a safety net), the orchestrator's own choice
// for one runner, compacting between tasks, and the record of each compaction the next decision is made from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPACT_WINDOW, LIMITS } from '../apps/local-server/src/orchestration/settings.js';
import { toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { ORCHESTRATOR_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { orchRig } from './orchestration-helpers.mjs';

const chatOf = (r, id) => r.projectAt(r.allowed).chats.get(id);
const runnerOf = async (r, id) => (await r.store.ledger(r.entry.id)).runners.find(item => item.id === id);
const turn = async (r, id, costUsd = 0.2) => { r.runners.onChatEvent(r.projectAt(r.allowed).id, id, { kind: 'result', status: 'success', costUsd }); await r.until(async () => (await runnerOf(r, id)).lastTurnAt === r.now()); };

test('a runner starts with the setting\'s window, or the one its orchestrator names', async t => {
  const r = await orchRig(t);
  assert.ok(toolsFor('orchestrator').some(tool => tool.name === 'runner_compact'));
  assert.match(ORCHESTRATOR_PROMPT, /runner_compact/);
  const plain = await r.call('runner_start', { project: r.allowed, task: '보통 일' });
  assert.equal(plain.compact_window, COMPACT_WINDOW);
  assert.deepEqual([chatOf(r, plain.runner).compactWindow, chatOf(r, plain.runner).idleCompact], [COMPACT_WINDOW, true], 'handed to the chat before its first message, with idle compacting as the setting says');
  assert.deepEqual([(await runnerOf(r, plain.runner)).compactWindow, (await runnerOf(r, plain.runner)).idleCompact], [COMPACT_WINDOW, true]);

  const big = await r.call('runner_start', { project: r.allowed, task: '큰 일', compact_window: 0 });
  assert.equal(big.compact_window, 'off');
  assert.equal(chatOf(r, big.runner).compactWindow, 0);
  const own = await r.call('runner_start', { project: r.allowed, task: '넓게', compact_window: 800_000 });
  assert.equal(own.compact_window, 800_000);
  for (const wrong of [1000, 3_000_000, 388.5, '388k', -1]) await assert.rejects(r.call('runner_start', { project: r.allowed, task: '틀림', compact_window: wrong }), { code: 'INVALID_INPUT' }, String(wrong));
  assert.deepEqual([LIMITS.compactMin, LIMITS.compactMax], [50_000, 2_000_000]);

  // Each agent as far as it can be set: codex takes a window but cannot turn compacting off, cursor has nothing to set.
  const codex = await r.call('runner_start', { project: r.allowed, task: '코덱스', agent: 'codex' });
  assert.deepEqual([codex.compact_window, chatOf(r, codex.runner).compactWindow, chatOf(r, codex.runner).idleCompact], [COMPACT_WINDOW, COMPACT_WINDOW, undefined]);
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: '코덱스 끔', agent: 'codex', compact_window: 0 }), error => error.code === 'INVALID_INPUT' && /cannot turn auto compact off/.test(error.message));
  const second = await r.orchestrator('둘째');
  const cursor = await second.call('runner_start', { project: r.allowed, task: '커서', agent: 'cursor', compact_window: 500_000 });
  assert.equal(cursor.compact_window, 'not adjustable for this agent');
  assert.equal(chatOf(r, cursor.runner).compactWindow, undefined);

  // The user's setting: no window at all, and no idle compacting. A codex runner then starts with its agent's own.
  r.settings.compact = { window: 0, idle: false };
  const third = await r.orchestrator('셋째');
  const off = await third.call('runner_start', { project: r.allowed, task: '설정대로' });
  assert.deepEqual([off.compact_window, chatOf(r, off.runner).compactWindow, chatOf(r, off.runner).idleCompact], ['off', 0, false]);
  const loose = await third.call('runner_start', { project: r.allowed, task: '코덱스 설정대로', agent: 'codex' });
  assert.deepEqual([loose.compact_window, chatOf(r, loose.runner).compactWindow], ['not adjustable for this agent', undefined]);
});

test('runner_set changes the window and idle compacting; overview shows them', async t => {
  const r = await orchRig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '일' }), chat = chatOf(r, made.runner);
  const changed = await r.call('runner_set', { runner: made.runner, compact_window: 600_000, idle_compact: false });
  assert.deepEqual([changed.compactWindow, changed.idleCompact], [600_000, false]);
  assert.match(changed.note, /restarts its agent once it is quiet/);
  assert.deepEqual([chat.compactWindow, chat.idleCompact], [600_000, false]);
  assert.equal((await r.call('runner_set', { runner: made.runner, compact_window: 0 })).compactWindow, 'off');
  const seen = (await r.call('overview')).runners.find(item => item.id === made.runner);
  assert.deepEqual([seen.compactWindow, seen.idleCompact, seen.compactions], ['off', false, undefined]);
  await assert.rejects(r.call('runner_set', { runner: made.runner, compact_window: 10 }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('runner_set', { runner: made.runner, idle_compact: 'yes' }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('runner_set', { runner: made.runner }), error => error.code === 'INVALID_INPUT' && /compact_window/.test(error.message));
  // The model alone still works as before.
  assert.equal((await r.call('runner_set', { runner: made.runner, model: 'sonnet' })).runner, made.runner);

  const codex = await r.call('runner_start', { project: r.allowed, task: '코덱스', agent: 'codex' });
  await assert.rejects(r.call('runner_set', { runner: codex.runner, idle_compact: true }), error => error.code === 'INVALID_INPUT' && /Only a claude runner/.test(error.message));
  await assert.rejects(r.call('runner_set', { runner: codex.runner, compact_window: 0 }), { code: 'INVALID_INPUT' });
  assert.equal((await r.call('runner_set', { runner: codex.runner, compact_window: 300_000 })).compactWindow, 300_000);
  const cursor = await r.call('runner_start', { project: r.allowed, task: '커서', agent: 'cursor' });
  await assert.rejects(r.call('runner_set', { runner: cursor.runner, compact_window: 300_000 }), error => error.code === 'INVALID_INPUT' && /runner_compact/.test(error.message));
});

test('runner_compact between tasks, and every compaction is written down with its size before and after', async t => {
  const r = await orchRig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '일' }), chat = chatOf(r, made.runner), projectId = r.projectAt(r.allowed).id;
  await assert.rejects(r.call('runner_compact', { runner: made.runner }), error => error.code === 'INVALID_INPUT' && /nothing to compact/.test(error.message));
  await turn(r, made.runner);
  chat.work();
  await assert.rejects(r.call('runner_compact', { runner: made.runner }), { code: 'CHAT_BUSY' });
  chat.rest(); chat.contextTokens = 240_000;
  const asked = await r.call('runner_compact', { runner: made.runner });
  assert.deepEqual([asked.compacting, asked.contextTokens], [true, 240_000]);
  assert.deepEqual(chat.sent.at(-1), { text: '/compact', by: 'ade' }, 'ADE\'s own command, not a letter from the orchestrator');

  // The agent reports the compaction: kept with the runner and in the journal.
  r.tick(5000);
  r.runners.onChatEvent(projectId, made.runner, { kind: 'compact', trigger: 'manual', preTokens: 240_000, postTokens: 31_000 });
  await r.until(async () => (await runnerOf(r, made.runner)).compactions?.length === 1);
  assert.deepEqual((await runnerOf(r, made.runner)).compactions, [{ at: r.now(), trigger: 'manual', pre: 240_000, post: 31_000 }]);
  const seen = (await r.call('overview')).runners.find(item => item.id === made.runner);
  assert.deepEqual([seen.compactions, seen.lastCompact], [1, { at: r.now(), trigger: 'manual', pre: 240_000, post: 31_000 }]);
  await r.until(async () => (await r.store.readJournal(r.entry.id)).some(item => item.kind === 'compact'));
  assert.deepEqual((await r.store.readJournal(r.entry.id)).filter(item => item.kind === 'compact').map(item => [item.runner, item.trigger, item.pre, item.post]), [[made.runner, 'manual', 240_000, 31_000]]);
  const board = (await r.route('orch/board', { id: r.entry.id })).runners.find(item => item.id === made.runner);
  assert.deepEqual([board.compactWindow, board.compactions, board.lastCompact.post], [388_000, 1, 31_000]);

  // An automatic one without numbers, and only the last ones are kept.
  for (let count = 0; count < 25; count++) r.runners.onChatEvent(projectId, made.runner, { kind: 'compact' });
  await r.until(async () => (await runnerOf(r, made.runner)).compactions?.length === 20 && (await runnerOf(r, made.runner)).compactions[0].trigger === 'auto');
  assert.deepEqual((await runnerOf(r, made.runner)).compactions.at(-1), { at: r.now(), trigger: 'auto', pre: null, post: null });
  // Another chat's compaction is nobody's record.
  r.runners.onChatEvent(projectId, 'someone-else', { kind: 'compact', preTokens: 1, postTokens: 1 });

  // A parked runner is opened again to be compacted; a retired one is gone. A spending rule holds for a compact too.
  await r.call('runner_close', { runner: made.runner });
  assert.equal((await r.call('runner_compact', { runner: made.runner })).compacting, true);
  assert.equal((await runnerOf(r, made.runner)).state, 'live');
  r.usage.set('claude:cli', { windows: [{ key: 'session', label: '5시간', percent: 100, resetsAt: r.now() + 3_600_000 }] });
  await assert.rejects(r.call('runner_compact', { runner: made.runner }), { code: 'SPEND_LIMIT' });
  r.usage.delete('claude:cli');
  await r.call('runner_close', { runner: made.runner, archive: true });
  await assert.rejects(r.call('runner_compact', { runner: made.runner }), { code: 'NOT_FOUND' });
});
