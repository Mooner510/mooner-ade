import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { normalizeClaude } from '../apps/local-server/src/chat-claude.js';
import { cleanWaits, lostText, scheduleFired, schedulePrompt, scheduleSet, scheduleSoon, scheduleStep, WAIT_LATE_MS, WAIT_OVERDUE_MS } from '../apps/local-server/src/chat-waits.js';

const fixture = fileURLToPath(new URL('./fixtures/fake-claude-waits.mjs', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 8000) { const end = Date.now() + ms; while (!await check()) { if (Date.now() > end) assert.fail(`not in time: ${check}`); await pause(20); } }
async function place(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-waits-')), file = path.join(directory, 'log.jsonl'), open = [];
  t.after(async () => { for (const session of open) await session.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const log = async kind => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry[0] === kind);
  return {
    starts: () => log('start'), said: async () => (await log('say')).map(entry => entry[2]),
    meta: async () => JSON.parse(await readFile(path.join(directory, 'chat', 'waits', 'meta.json'), 'utf8')),
    async up(options = {}) {
      const events = [], session = await openChatSession({ directory, id: 'waits', cwd: directory, executable: process.execPath, executableArgs: [fixture], idleMs: 250, waitCheckMs: 60,
        env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(directory, 'config'), ADE_TEST_WAITS_LOG: file }, onEvent: event => events.push(event), ...options });
      open.push(session);
      return { session, events, idle: () => until(() => session.state().status === 'idle'), async tell(text) { await session.send(text); await until(() => session.state().status === 'idle'); } };
    }
  };
}

test('a background command the CLI lists as running keeps its process, however long it is silent', async t => {
  const at = await place(t), { session, tell } = await at.up();
  await tell('wait');
  await pause(1500); // six idle countdowns; the CLI's own state file says idle and no shell with a known mark runs
  assert.deepEqual(session.state().liveTasks, ['toolu_wait']);
  assert.equal(session.running, true);
  assert.equal((await at.starts()).length, 1);
});

test('a wakeup Claude set keeps its process until it fires there; after that the process may go', async t => {
  const at = await place(t), { session, events, tell } = await at.up();
  await tell('wakeup 1200');
  assert.equal(session.atWork(), true, 'the PC stays awake for it');
  await until(() => events.some(event => event.kind === 'message' && event.blocks.some(block => block.text === 'fired loop_wakeup')));
  assert.equal((await at.starts()).length, 1, 'the process that set it brought it up');
  assert.deepEqual(await at.said(), ['wakeup 1200'], 'and nobody else did');
  await until(() => !session.running);
  assert.equal(session.atWork(), false);
  assert.equal((await at.meta()).waits, undefined);
});

test('a wakeup whose process was replaced is brought up by the chat, once', async t => {
  const at = await place(t), { session, tell } = await at.up();
  await tell('wakeup 900');
  await session.set({ effort: 'high' });
  await until(() => !session.running);
  await until(async () => (await at.said()).length === 2);
  await pause(500);
  assert.deepEqual(await at.said(), ['wakeup 900', 'look at CI again']);
});

test('a repeating job gets its process back after a setting change, and lets it go once it is deleted', async t => {
  const at = await place(t), { session, tell } = await at.up();
  await tell('cron');
  await pause(800);
  assert.equal(session.running, true, 'it is kept past the idle countdown');
  await session.set({ effort: 'high' });
  await until(async () => (await at.starts()).length === 2);
  assert.equal((await at.starts())[1][2], true, 'the same session: the CLI restores the job itself');
  await until(() => session.running);
  await tell('uncron');
  await until(() => !session.running);
  assert.equal((await at.starts()).length, 2);
});

test('background work that a crash cut off is taken up again, but not round and round', async t => {
  const at = await place(t), { session, tell } = await at.up();
  await tell('crash');
  await until(async () => (await at.said()).length === 2);
  assert.match((await at.said())[1], /백그라운드 작업 1개.*중단되었습니다[\s\S]*wait for CI/);
  await until(() => session.state().status === 'idle');
  // A reply that runs into the same end every time: two goes, then it waits for the user.
  await tell('crash'); await until(async () => (await at.said()).length === 4);
  await until(() => session.state().status === 'idle');
  assert.equal((await at.said()).filter(text => text === 'crash').length, 2);
});

test('the app going away keeps what a chat waits for; the user closing the chat ends it', async t => {
  const at = await place(t); let chat = await at.up();
  await chat.tell('wakeup 700');
  await chat.session.close({ waits: true });
  assert.equal((await at.meta()).waits.schedules.length, 1);
  await pause(900); // its time passes while nothing runs
  chat = await at.up();
  await until(async () => (await at.said()).length === 2);
  assert.equal((await at.said())[1], 'look at CI again');
  await chat.idle();
  await chat.tell('wait');
  await chat.session.close({ waits: true });
  chat = await at.up();
  await until(async () => (await at.said()).length === 4);
  assert.match((await at.said())[3], /wait for CI/);
  await chat.idle();
  await chat.tell('wakeup 300');
  await chat.session.close();
  assert.equal((await at.meta()).waits, undefined);
  chat = await at.up(); await pause(600);
  assert.equal((await at.said()).length, 5);
});

test('a new server takes over the CLI with the times it holds: they come up there, once, and a wait goes on', { timeout: 30_000 }, async t => {
  const { newEndpoint } = await import('../apps/desktop/src/pty-host-files.js'), { connectPtyHost } = await import('../apps/local-server/src/pty-client.js');
  const endpoint = newEndpoint(), token = 'a'.repeat(32), connect = async () => { for (let tries = 0; ; tries++) try { return await connectPtyHost({ endpoint, token }); } catch (error) { if (tries > 50) throw error; await pause(100); } };
  const host = spawn(process.execPath, [fileURLToPath(new URL('../apps/local-server/src/pty-host.js', import.meta.url))], { env: { ...process.env, ADE_PTY_ENDPOINT: endpoint, ADE_PTY_TOKEN: token }, stdio: 'ignore' });
  const at = await place(t); let owner = await connect();
  t.after(() => { owner.close(); host.kill(); });
  let chat = await at.up({ procHost: owner });
  await chat.tell('wait');
  await chat.tell('wakeup 1500');
  await chat.session.detach(); owner.close();
  await pause(300);
  owner = await connect(); chat = await at.up({ procHost: owner });
  assert.equal(chat.session.running, true, 'the same process');
  await until(() => chat.events.some(event => event.kind === 'message' && event.blocks.some(block => block.text === 'fired loop_wakeup')));
  await pause(800);
  assert.deepEqual(await at.said(), ['wait', 'wakeup 1500'], 'the chat added nothing of its own');
  assert.equal((await at.starts()).length, 1);
  assert.deepEqual(chat.session.state().liveTasks, ['toolu_wait']);
  assert.equal((await at.meta()).waits.schedules.length, 0);
});

test('a new conversation and a rewind drop the times set in what is gone', async t => {
  const at = await place(t), { session, events, tell } = await at.up();
  await tell('hello');
  const first = events.findLast(event => event.kind === 'message').uuid;
  await tell('once 600000');
  assert.equal((await at.meta()).waits.schedules.length, 1);
  await session.rewind(first);
  assert.equal((await at.meta()).waits, undefined);
  await tell('cron');
  await session.reset();
  assert.equal((await at.meta()).waits, undefined);
});

// ── the rules ──
const now = Date.parse('2027-01-01T12:00:00Z'), minute = 60_000;
test('the list follows what the schedule tools answered', () => {
  let list = scheduleSet([], { scheduledFor: now + 10 * minute }, { prompt: 'a' }, now);
  list = scheduleSet(list, { scheduledFor: now + 20 * minute }, { prompt: 'b' }, now);
  assert.deepEqual(list, [{ kind: 'wakeup', prompt: 'b', set: now, at: now + 20 * minute }], 'a wakeup replaces the one before');
  list = scheduleSet(list, { id: 'c1', humanSchedule: 'Every 2 hours', recurring: true, maxAgeMs: 1000 }, { prompt: 'c' }, now);
  list = scheduleSet(list, { id: 'o1', humanSchedule: 'x', recurring: false, nextFireAt: now + 5 * minute }, { prompt: 'o' }, now);
  assert.deepEqual(list.map(item => item.kind), ['wakeup', 'cron', 'once']);
  assert.deepEqual(scheduleFired(list, 'schedule_wakeup', now + 5 * minute).map(item => item.kind), ['wakeup', 'cron'], 'the one that was due fired');
  assert.deepEqual(scheduleFired(list, 'loop_wakeup', now + minute).map(item => item.kind), ['cron', 'once']);
  assert.deepEqual(scheduleSet(list, { scheduledFor: 0, stopped: true }, {}, now).map(item => item.kind), ['cron', 'once']);
  assert.deepEqual(scheduleSet(list, { id: 'c1' }, {}, now).map(item => item.kind), ['wakeup', 'once']);
  assert.equal(scheduleSet(list, { id: 'someone-else' }, {}, now).length, 3);
  assert.equal(scheduleSoon(list, now), true);
  assert.equal(scheduleSoon(list.filter(item => item.kind === 'cron'), now), false);
});

test('only what no process brings up is due, and not hours too late', () => {
  const wakeup = { kind: 'wakeup', prompt: 'w', set: now, at: now + minute }, once = { kind: 'once', id: 'o', prompt: 'o', set: now, at: now + minute }, cron = { kind: 'cron', id: 'c', prompt: 'c', set: now, until: now + 10 * minute };
  const own = now - minute, later = now + 2 * minute, step = (list, since, at) => { const { due, late, list: left } = scheduleStep(list, since, at); return [due?.kind ?? null, late.length, left.map(item => item.kind)]; };
  assert.deepEqual(step([wakeup, once, cron], own, now + 3 * minute), [null, 0, ['wakeup', 'once', 'cron']], 'the process that set them is there');
  assert.deepEqual(step([wakeup], own, now + minute + WAIT_OVERDUE_MS), [null, 0, []], 'said nothing for long: over');
  assert.deepEqual(step([wakeup, once], null, now), [null, 0, ['wakeup', 'once']], 'not yet');
  assert.deepEqual(step([wakeup, once], null, later), ['wakeup', 0, ['once']], 'one at a time');
  assert.deepEqual(step([wakeup, once], now + 1000, later), ['wakeup', 0, ['once']], 'started again before the time: the CLI has only the one-time job back');
  assert.deepEqual(step([once], later, later + minute), ['once', 0, []], 'started again after it: the CLI does not catch up');
  assert.deepEqual(step([wakeup, cron], null, now + minute + WAIT_LATE_MS), [null, 1, []]);
});

test('a saved record is taken over only in its own shape; the prompt falls back to words the chat can send', () => {
  assert.deepEqual(cleanWaits(undefined), { schedules: [], tasks: [], at: 0, lost: null });
  const good = { kind: 'once', id: 'o', prompt: 'p', set: 1, at: 2 };
  assert.deepEqual(cleanWaits({ schedules: [good, { ...good, at: 'x' }, { kind: 'rm', prompt: '', set: 1 }, null], tasks: ['a', 5], at: 9, lost: { tasks: ['b'], at: 3 } }), { schedules: [good], tasks: ['a'], at: 9, lost: { tasks: ['b'], at: 3 } });
  assert.equal(schedulePrompt({ prompt: '<<autonomous-loop-dynamic>>' }), '/loop');
  assert.ok(schedulePrompt({ prompt: ' ' }));
  assert.match(lostText(Array.from({ length: 7 }, (_, index) => `job ${index}`)), /7개[\s\S]*그 밖에 2개/);
});

test('the CLI rows of a schedule become one event each, and other tools\' answers none', () => {
  const row = answer => normalizeClaude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'x' }] }, tool_use_result: answer }).filter(event => event.kind === 'schedule');
  assert.deepEqual(row({ scheduledFor: 5, clampedDelaySeconds: 60 }), [{ kind: 'schedule', toolUseId: 'toolu_1', result: { scheduledFor: 5, clampedDelaySeconds: 60 } }]);
  assert.equal(row({ id: 'a', humanSchedule: 'x', recurring: true }).length, 1);
  for (const other of [undefined, 'User rejected tool use', { stdout: '', stderr: '' }, { id: 'a', title: 'an issue' }, [{ type: 'text' }]]) assert.deepEqual(row(other), []);
  assert.deepEqual(normalizeClaude({ type: 'command_lifecycle', state: 'started', wakeup_source: 'schedule_wakeup' }), [{ kind: 'schedule', fired: 'schedule_wakeup' }]);
  assert.ok(!normalizeClaude({ type: 'command_lifecycle', state: 'completed' }).some(event => event.kind === 'schedule'));
});
