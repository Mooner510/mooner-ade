// A changed model of an orchestrator does not write its whole conversation again (chat.js settleModel, orchestration/runners.js swapForModel): a quiet, big one goes on in a new session
// of ADE's making; a small one, or one ADE declines, tells the running CLI the model. A runner turns the Artifact tools on only when its orchestrator asked, never by the words of its task.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';

delete process.env.CLAUDE_CODE_ARTIFACT; // a chat started from a Claude session would inherit it
const probe = fileURLToPath(new URL('./fixtures/fake-claude-probe.mjs', import.meta.url));
const until = async (predicate, attempts = 400) => { for (let i = 0; i < attempts; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail('did not settle'); };

async function rig(t, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-model-swap-')), log = path.join(directory, 'probe.log'), sessions = [];
  t.after(async () => { for (const session of sessions) await session.close().catch(() => {}); });
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const lines = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const open = async (id, role, extra = {}) => {
    const chat = await openChatSession({ directory, id, cwd: directory, agent: 'claude', executable: process.execPath, executableArgs: [probe], env: { CLAUDE_CONFIG_DIR: path.join(directory, 'claude'), PROBE_LOG: log }, defaults: { model: 'claude-opus-5-5' }, ...options, ...extra, env: { CLAUDE_CONFIG_DIR: path.join(directory, 'claude'), PROBE_LOG: log, ...options.env } });
    sessions.push(chat); if (role) await chat.setRole(role, 'orch-1'); return chat;
  };
  const big = () => writeFile(log + '.tokens', '90000');
  return { open, lines, big };
}

test('an orchestrator whose model changes goes on in a new session when its conversation is big; a small one just takes the model', async t => {
  const swaps = [];
  const { open, lines, big } = await rig(t, { modelSwap: async (orch, chat) => { if (!(chat.state().contextTokens >= 8000)) return false; await chat.reset({ swap: true }); swaps.push(orch); return true; }, primer: async () => '[primer]\n' });
  const boss = await open('boss', 'orchestrator');
  await boss.send('첫 말'); await until(() => boss.state().status === 'idle');
  // Small: the CLI is told.
  await boss.set({ model: 'claude-sonnet-5-5' });
  await until(async () => (await lines()).some(line => line.control === 'set_model'));
  assert.deepEqual(swaps, []);
  assert.equal(boss.modelSwapDue(), false);
  // Big: no set_model; a new session starts on the new model.
  await big(); await boss.send('큰 말'); await until(() => boss.state().status === 'idle');
  assert.ok(boss.state().contextTokens >= 8000, String(boss.state().contextTokens));
  const before = (await lines()).filter(line => line.control === 'set_model').length;
  await boss.set({ model: 'claude-opus-5-5' });
  assert.deepEqual(swaps, ['orch-1']);
  assert.equal(boss.primerDue(), true);
  assert.equal((await lines()).filter(line => line.control === 'set_model').length, before, 'the old conversation is not sent to the new model');
  await boss.send('둘째 말'); await until(() => boss.state().status === 'idle');
  const starts = (await lines()).filter(line => line.start);
  assert.deepEqual([starts.at(-1).model, starts.at(-1).resume], ['claude-opus-5-5', false], 'a fresh session on the new model');
  assert.equal(boss.replay().events.findLast(event => event.kind === 'divider').reason, 'swap');
});

test('a model change in the middle of a turn waits for its end and does not cut the turn', async t => {
  const swaps = [];
  const { open, lines, big } = await rig(t, { env: { PROBE_DELAY: '400' }, modelSwap: async (orch, chat) => { await chat.reset({ swap: true }); swaps.push(orch); return true; }, primer: async () => '' });
  const boss = await open('boss', 'orchestrator');
  await boss.send('첫 말'); await until(() => boss.state().status === 'idle');
  await big(); await boss.send('큰 말'); await until(() => boss.state().status === 'idle');
  const sending = boss.send('이어서'); await until(() => boss.state().status === 'working'); // a turn is open now
  await boss.set({ model: 'claude-sonnet-5-5' });
  assert.equal(boss.modelSwapDue(), true, 'waits');
  assert.deepEqual(swaps, []);
  await sending; await until(() => boss.state().status === 'idle');
  await boss.settleModel();
  assert.deepEqual(swaps, ['orch-1']);
  assert.equal(boss.modelSwapDue(), false);
  assert.equal((await lines()).filter(line => line.control === 'set_model').length, 0);
});

test('a chat that is no orchestrator keeps the plain model change', async t => {
  const swaps = [];
  const { open, lines, big } = await rig(t, { modelSwap: async () => { swaps.push(1); return true; } });
  const chat = await open('plain', null);
  await chat.send('안녕'); await until(() => chat.state().status === 'idle');
  await big(); await chat.send('큰 말'); await until(() => chat.state().status === 'idle');
  await chat.set({ model: 'claude-sonnet-5-5' });
  await until(async () => (await lines()).some(line => line.control === 'set_model'));
  assert.deepEqual(swaps, []);
});

test('Artifact: a runner takes it only when asked; a plain chat still by the word', async t => {
  const { open, lines, big } = await rig(t);
  const word = await open('runner-word', 'runner');
  await word.send('이 결과를 artifact로 만들어줘'); await until(() => word.state().status === 'idle');
  const asked = await open('runner-asked', 'runner');
  await asked.setArtifact(); await asked.send('결과를 정리해줘'); await until(() => asked.state().status === 'idle');
  const plain = await open('plain', null);
  await plain.send('이 결과를 artifact로 만들어줘'); await until(() => plain.state().status === 'idle');
  const flags = (await lines()).filter(line => line.start).map(line => line.artifact);
  assert.deepEqual(flags, [null, '1', '1'], 'runner by the word: off; runner asked: on; plain chat: on');
});
