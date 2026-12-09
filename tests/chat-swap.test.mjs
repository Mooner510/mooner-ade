// ADE starts an orchestrator's next session itself (chat.js reset({ swap }), orchestration/thin.js): no copy of the old conversation is kept for the history list, the divider
// says `swap` (the web draws a line, not a new start screen), and the first message of the new session carries the text ADE wrote, for the agent only, once, also after a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { setAgentMcpServers } from '../apps/local-server/src/terminal-sessions.js';

const echo = fileURLToPath(new URL('./fixtures/fake-claude-echo.mjs', import.meta.url));
const until = async (predicate, attempts = 300) => { for (let i = 0; i < attempts; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail('chat did not settle'); };

test('a swapped orchestrator session starts from the primer, once; a /clear does not; the thread shows what was typed', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-swap-'));
  setAgentMcpServers([{ name: 'agent_bus', command: 'node', args: ['bus.mjs'], chatOnly: true, autoApprove: true }]);
  const sessions = [], asked = [];
  t.after(async () => { for (const session of sessions) await session.close().catch(() => {}); }); // before the folder goes: hooks run in the order they were made
  t.after(async () => { setAgentMcpServers([]); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const open = (id, options = {}) => openChatSession({ directory, id, cwd: directory, agent: 'claude', executable: process.execPath, executableArgs: [echo], env: { CLAUDE_CONFIG_DIR: path.join(directory, 'claude') },
    primer: async (orch, { tag, runnerChat }) => { asked.push({ orch, tag, ...(runnerChat && { runnerChat }) }); return `[ADE orchestration #${tag}] 새 세션입니다.\n--- 아래가 지금 온 것 ---\n`; }, ...options });
  const events = session => session.replay().events;
  const said = session => events(session).filter(event => event.kind === 'message' && event.role !== 'user').flatMap(event => event.blocks.filter(block => block.type === 'text').map(block => block.text));

  const boss = await open('boss'); sessions.push(boss);
  await boss.setRole('orchestrator', 'orch-1');
  await boss.send('첫 말'); await until(() => boss.state().status === 'idle');
  assert.equal(said(boss)[0], '첫 말', 'a session that was not swapped gets no primer');
  assert.equal(boss.primerDue(), false);
  assert.deepEqual(asked, []);

  await boss.reset({ swap: true });
  assert.equal(boss.primerDue(), true);
  assert.equal(events(boss).findLast(event => event.kind === 'divider').reason, 'swap');
  const kept = (await readdir(path.join(directory, 'chat'))).filter(name => name !== 'boss');
  assert.deepEqual(kept, [], 'no copy of the old conversation for the history list');
  assert.equal(boss.state().contextTokens, 0, 'the new session starts small');

  // A restart in between does not lose it.
  const tag = boss.busTag();
  await boss.close(); sessions.pop();
  const again = await open('boss'); sessions.push(again);
  assert.equal(again.primerDue(), true, 'kept in the chat\'s record');
  assert.equal(again.busTag(), tag);
  await again.send('둘째 말'); await until(() => again.state().status === 'idle');
  assert.deepEqual(asked, [{ orch: 'orch-1', tag }]);
  const last = said(again).at(-1);
  assert.ok(last.startsWith(`[ADE orchestration #${tag}] 새 세션입니다.`), 'the agent reads the primer first, then the message');
  assert.ok(last.endsWith('--- 아래가 지금 온 것 ---\n둘째 말'), last);
  assert.equal(events(again).findLast(event => event.kind === 'user').text, '둘째 말', 'the thread shows what was typed');
  assert.equal(again.primerDue(), false);
  await again.send('셋째 말'); await until(() => said(again).at(-1) === '셋째 말');
  assert.equal(asked.length, 1, 'once');

  // A /clear is the user's: a new conversation with no primer. A chat that is no orchestrator takes none either.
  await again.reset(); assert.equal(again.primerDue(), false);
  const plain = await open('plain'); sessions.push(plain);
  await plain.send('안녕'); await until(() => plain.state().status === 'idle');
  await plain.reset({ swap: true }); assert.equal(plain.primerDue(), false, 'not an orchestrator');
  const without = await open('without', { primer: null }); sessions.push(without);
  await without.setRole('orchestrator', 'orch-2');
  await without.send('안녕'); await until(() => without.state().status === 'idle');
  await without.reset({ swap: true }); assert.equal(without.primerDue(), false, 'nothing writes a primer for it');

  // A runner's swap goes the same way; the orchestration side is told which runner chat asks (orchestration/runners.js runnerPrimer).
  const worker = await open('worker'); sessions.push(worker);
  await worker.setRole('runner', 'orch-1');
  await worker.send('일'); await until(() => worker.state().status === 'idle');
  await worker.reset({ swap: true }); assert.equal(worker.primerDue(), true);
  await worker.send('이어서'); await until(() => worker.state().status === 'idle');
  assert.deepEqual(asked.at(-1), { orch: 'orch-1', tag: worker.busTag(), runnerChat: 'worker' });
});
