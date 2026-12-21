// What the orchestration screen sends a plugin's stage (apps/web/src/orchestration/stage-bridge.ts): runners in the canvas's own states, what waits on the user
// that no runner holds, the answer's fading, motion between two boards, and only well-formed messages back from the frame.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGE_BRIDGE as FRAME_BRIDGE } from '../apps/local-server/src/orch-stage-frame.js';

// stage-bridge.ts reads the model families from chat-model.ts, which pulls in more of the web app: bundled once, as orch-hud.test.mjs does.
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
const directory = await mkdtemp(join(tmpdir(), 'ade-stage-bridge-'));
process.on('exit', () => rmSync(directory, { recursive: true, force: true }));
const outfile = join(directory, 'bridge.cjs');
await build({ stdin: { contents: `export * from './orchestration/stage-bridge'; export { hudView, HUD_HOLD_MS, HUD_FADE_MS } from './orchestration/hud'; export { buildTopics, buildTurns, withTurns } from './orchestration/topics';`, loader: 'ts', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error' });
const { parseStageMessage, stageBoard, stageEvents, stageStream, STAGE_BRIDGE, hudView, HUD_HOLD_MS, HUD_FADE_MS, buildTopics, buildTurns, withTurns } = require(outfile);

const runner = (id, startedAt, taskId, more = {}) => ({ id, title: `${id} 채팅`, task: '', state: 'live', status: 'idle', agent: 'claude', model: 'claude-opus-5-5', effort: null, projectId: 'p', chatId: id, root: `/w/${id}`, cwd: '/w', turns: 1, costUsd: 0.5, startedAt, ...(taskId && { taskId }), ...more });
const task = (id, status, runnerIds, more = {}) => ({ id, title: `작업 ${id}`, status, steps: [{ text: '하나', state: 'done' }, { text: '둘', state: status === 'done' ? 'done' : 'doing' }], runnerIds, reportIds: [], createdAt: 1, updatedAt: 2, ...(status === 'done' && { closedAt: 3, summary: '끝' }), ...more });
const board = (change = {}) => ({ id: 'o', rev: 1, projects: [], claims: [], stops: [], decisions: [], totals: { costUsd: 1.5, turns: 3 }, unread: { reports: [], tasks: [] }, reports: [],
  runners: [runner('r1', 1, 't1', { liveLine: '파일 읽는 중', status: 'working' }), runner('r2', 2, 't2', { model: 'gpt-5-sol' })],
  tasks: [task('t1', 'active', ['r1']), task('t2', 'active', ['r2'])], queue: [{ id: 'q', status: 'waiting', dueAt: 1, tool: 'runner_start', target: 'x', note: '' }],
  asks: [{ id: 'k1', state: 'open', question: '어느 쪽으로 갈까요?', at: 1 }, { id: 'k2', state: 'open', question: '배포해도 될까요?', at: 1 }], ...change });
const orch = { id: 'o', title: '메인', agent: 'claude', model: 'claude-fable-5-2', status: 'working' };
function view(shown, asks = []) {
  const base = buildTopics(shown, [], { asks: new Map(asks.filter(ask => ask.runnerId).map(ask => [ask.runnerId, 1])) }), turns = buildTurns(base, asks, []);
  return { topics: withTurns(base, turns), turns };
}

test('runners carry the canvas states, their task, steps, line, model family; asks without a runner go to the orchestrator', () => {
  const shown = board(), asks = [{ id: 'k1', runnerId: 'r2', taskId: 't2', at: 1 }, { id: 'k2', runnerId: null, at: 1 }], { topics, turns } = view(shown, asks);
  const out = stageBoard(orch, shown, topics, turns, 4);
  assert.deepEqual(out.orchestrator, { id: 'o', name: '메인', agent: 'claude', family: 'fable', model: 'claude-fable-5-2', status: 'working', label: 'Fable 5.2', effort: null });
  const [r1, r2] = out.runners;
  assert.equal(r1.family, 'opus'); assert.equal(r2.family, 'sol');
  assert.deepEqual(r1.task, { id: 't1', title: '작업 t1' });
  assert.deepEqual(r1.steps, { done: 1, total: 2 });
  assert.equal(r1.line, '파일 읽는 중');
  // What a desk shows besides: the model as people read it, since when, its project (a folder name, never the path).
  assert.equal(r1.label, 'Opus 5.5'); assert.equal(r1.since, 1); assert.equal(r1.project, 'r1'); assert.equal(r1.subagents, 0);
  // The board on the wall: the open tasks, the one waiting for the user marked, and what happened lately.
  assert.deepEqual(out.tasks.map(t => [t.id, t.state]).sort(), [['t1', 'active'], ['t2', 'need']]);
  assert.equal(out.counts.done, 0);
  assert.deepEqual(out.log, []);
  assert.equal(r2.state, 'need');
  assert.equal(r2.ask, '어느 쪽으로 갈까요?');
  assert.deepEqual(out.asks.map(ask => ask.text), ['배포해도 될까요?']);
  assert.equal(out.counts.need, 2);
  assert.equal(out.counts.queued, 1);
  assert.equal(out.counts.max, 4);
  assert.equal(out.cost, 1.5);
  // Nothing the stage could use against the server: no folders, chats or accounts.
  assert.ok(!/\/w\/|chatId|projectId/.test(JSON.stringify(out)));
});

test('motion between two boards: a new piece of work, a result back, a runner gone; nothing for the first board', () => {
  const first = board(), a = view(first), before = stageBoard(orch, first, a.topics, a.turns, 4);
  assert.deepEqual(stageEvents(null, before), []);
  const next = board({ runners: [runner('r1', 1, 't3'), runner('r3', 3, 't2')], tasks: [task('t1', 'done', []), task('t2', 'active', ['r3']), task('t3', 'active', ['r1'])] });
  const b = view(next), after = stageBoard(orch, next, b.topics, b.turns, 4);
  assert.deepEqual(stageEvents(before, after), [
    { kind: 'assign', runner: 'r1', task: 't3', title: '작업 t3' },
    { kind: 'assign', runner: 'r3', task: 't2', title: '작업 t2' },
    { kind: 'leave', runner: 'r2' }
  ]);
  assert.deepEqual(stageEvents(after, after), []);
});

test('the answer goes to the stage with its phase and opacity, and not at all once gone', () => {
  const item = { key: 'm', mine: '해 줘', answer: '맡겼어요', done: true, seenAt: 1_000, heldAt: null };
  assert.deepEqual(stageStream(item, hudView(item, 2_000), '작업 A'), { key: 'm', mine: '해 줘', answer: '맡겼어요', done: true, phase: 'hold', opacity: 1, where: '작업 A' });
  const midFade = 1_000 + HUD_HOLD_MS + HUD_FADE_MS / 2; // halfway through the fade after the hold
  assert.equal(stageStream(item, hudView(item, midFade), '').phase, 'fade');
  assert.equal(stageStream(item, hudView(item, midFade), '').opacity, 0.5);
  assert.equal(stageStream(item, hudView(item, 60_000), ''), null);
  assert.equal(stageStream(null, hudView(null, 0), ''), null);
});

test('only the bridge messages come back from the frame', () => {
  assert.equal(STAGE_BRIDGE, FRAME_BRIDGE, 'the page and the window speak one version');
  assert.deepEqual(parseStageMessage({ ade: 1, stage: 1, type: 'ready', bridge: 1 }), { type: 'ready', bridge: 1 });
  assert.deepEqual(parseStageMessage({ ade: 1, stage: 1, type: 'focus', kind: 'runner', id: 'r1' }), { type: 'focus', kind: 'runner', id: 'r1' });
  assert.deepEqual(parseStageMessage({ ade: 1, stage: 1, type: 'open', kind: 'conversation' }), { type: 'open', kind: 'conversation' });
  assert.deepEqual(parseStageMessage({ ade: 1, stage: 1, type: 'activity' }), { type: 'activity' });
  for (const bad of [null, 'x', { ade: 1, type: 'ready', bridge: 1 }, { ade: 1, stage: 1, type: 'send', text: 'rm -rf' }, { ade: 1, stage: 1, type: 'focus', kind: 'file', id: '/etc' },
    { ade: 1, stage: 1, type: 'focus', kind: 'runner', id: 7 }, { ade: 1, stage: 1, type: 'focus', kind: 'runner', id: 'x'.repeat(200) }, { ade: 1, stage: 1, type: 'ready' }])
    assert.equal(parseStageMessage(bad), null, JSON.stringify(bad));
});

test('a burst of results cannot displace an older decision, open work or a runner past the twelfth seat', () => {
  const now = 100_000_000;
  const runners = Array.from({ length: 16 }, (_, i) => runner('r' + i, i, 'a' + i));
  const shown = board({ runners, asks: [{ id: 'a', state: 'open', taskId: 'old', at: 2 }],
    tasks: [task('old', 'waiting', []), task('expired', 'done', []), ...runners.map((r, i) => task('a' + i, 'active', [r.id])),
      ...Array.from({ length: 120 }, (_, i) => task('d' + i, 'done', [], { closedAt: now - i }))] });
  const { topics, turns } = view(shown);
  const out = stageBoard(orch, shown, topics, turns, 16, now);
  assert.equal(out.runners.length, 16);
  assert.equal(out.tasks.length, 137);
  assert.equal(out.tasks[0].id, 'd0');
  assert.equal(out.tasks.find(t => t.id === 'old')?.state, 'need');
  assert.equal(out.tasks.find(t => t.id === 'a15')?.runner, 'r15');
  assert.equal(out.tasks.some(t => t.id === 'expired'), false);
});
