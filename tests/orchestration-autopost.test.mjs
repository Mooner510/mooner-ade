// An answer in words only goes on the board as a finished task with one report; a runner's last words become its report when it made none.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createLedger } from '../apps/local-server/src/orchestration/ledger.js';
import { createReports } from '../apps/local-server/src/orchestration/reports.js';
import { createAutopost, lastTurn, ANSWER } from '../apps/local-server/src/orchestration/autopost.js';
import { orchConfig } from '../apps/local-server/src/orchestration/settings.js';

const LONG = '원인은 두 가지였습니다. '.repeat(20);
const user = (text, extra = {}) => ({ kind: 'user', text, at: 10, seq: 1, ...extra });
const said = (text, tools = []) => ({ kind: 'message', role: 'assistant', at: 20, blocks: [...tools.map(name => ({ type: 'tool_use', name })), { type: 'text', text }] });

async function rig(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-auto-')));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  let clock = 1000, ids = 0;
  const store = createOrchStore({ root: path.join(root, 'data'), now: () => clock });
  const entry = await store.create({ title: '오케', agent: 'claude', config: orchConfig({ access: 'manual', projects: [] }) });
  const ledger = createLedger({ store, host: { runners: async () => [], changed: () => {} } });
  const reports = createReports({ store, now: () => ++clock, newId: () => `report-${++ids}`, host: { chat: () => undefined, media: () => {}, file: () => {}, git: () => null, reserved: () => [], changed: () => {} } });
  let events = [];
  const post = createAutopost({ host: { chat: () => ({ storedEvents: () => events }), member: () => ({ role: 'orchestrator', orchId: entry.id }), createTask: (orchId, args, options) => ledger.upsert(orchId, args, options), reports } });
  const end = async list => { events = list; post.onChatEvent('home', entry.chatId, { kind: 'result', status: 'success' }); await new Promise(resolve => setTimeout(resolve, 80)); return store.ledger(entry.id); };
  return { store, entry, reports, end };
}

test('a long answer in words only becomes a finished task with one report', async t => {
  const r = await rig(t);
  const ledger = await r.end([user('대기 작업의 원인을 알아봐 달라'), said(LONG, ['mcp__orchestrator__overview'])]);
  assert.equal(ledger.tasks.length, 1);
  assert.equal(ledger.tasks[0].status, 'done');
  assert.equal(ledger.tasks[0].title, '대기 작업의 원인을 알아봐 달라');
  assert.equal(ledger.reports.length, 1);
  const report = await r.reports.read(r.entry.id, ledger.reports[0].id);
  assert.equal(report.taskId, ledger.tasks[0].id);
  assert.equal(report.blocks[0].type, 'text');
  assert.match(report.blocks[0].text, /^> 대기 작업의 원인을 알아봐 달라\n\n원인은/);
});

test('a short answer, a notice turn and a turn that made something are not put on the board', async t => {
  const r = await rig(t);
  assert.equal((await r.end([user('올렸어?'), said('네 올렸습니다.')])).tasks.length, 0, `under ${ANSWER.min} characters`);
  assert.equal((await r.end([user('[ADE orchestration #x] ADE wrote this notice, not the user.'), said(LONG)])).tasks.length, 0, 'a notice');
  assert.equal((await r.end([user('해줘', { by: 'ade' }), said(LONG)])).tasks.length, 0, 'ADE as the sender');
  assert.equal((await r.end([user('해줘'), said(LONG, ['mcp__orchestrator__runner_start'])])).tasks.length, 0, 'a runner was started');
  assert.equal((await r.end([user('해줘'), said(LONG, ['mcp__orchestrator__task_upsert'])])).tasks.length, 0, 'a task was made');
  assert.equal((await r.end([user('해줘'), said(LONG, ['mcp__orchestrator__ask_user'])])).tasks.length, 0, 'a question was asked');
  assert.equal(lastTurn([said('x')]), null);
});

test('the same turn is put on the board once', async t => {
  const r = await rig(t);
  const turn = [user('왜 그래?'), said(LONG)];
  await r.end(turn);
  const ledger = await r.end(turn);
  assert.equal(ledger.tasks.length, 1);
});

test('reports.auto with a runner makes the report only when the task has none', async t => {
  const r = await rig(t);
  await r.store.mutate(r.entry.id, ledger => {
    ledger.tasks.push({ id: 'task-1', title: '일', status: 'done', steps: [], runnerIds: ['run-1'], reportIds: [], createdAt: 1, updatedAt: 1 });
    ledger.runners.push({ id: 'run-1', orchId: r.entry.id, chatId: 'run-1', projectId: 'p', root: '/x', cwd: '/x', agent: 'claude', title: '러너', task: '해라', state: 'live', taskId: 'task-1', turns: 0, costUsd: 0 });
  });
  const args = { taskId: 'task-1', title: '러너', by: { kind: 'runner', id: 'run-1', title: '러너' }, text: '마지막 말입니다', runner: 'run-1' };
  assert.ok(await r.reports.auto(r.entry.id, args));
  assert.equal(await r.reports.auto(r.entry.id, args), null, 'a second one is refused');
  const ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.reports.length, 1);
  assert.equal(ledger.runners[0].reportId, ledger.reports[0].id);
  assert.equal(await r.reports.auto(r.entry.id, { ...args, taskId: 'gone' }), null);
});
