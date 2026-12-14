// `board_cards` (orchestration/board-cards.js): what the user's board shows, card by card and why, made by the screen's own functions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { SCREEN_FILES, boardCards } from '../apps/local-server/src/orchestration/board-cards.js';
import { toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { orchRig } from './orchestration-helpers.mjs';

const made = (r, title) => r.call('task_upsert', { title }).then(answer => answer.task);
const card = (list, id) => list.find(item => item.id === id.slice(0, 8));

test('board_cards: each card of both views with its column, state and the condition that put it there; read-only, for orchestrator and runners', async t => {
  const r = await orchRig(t);
  await r.route('orch/board', { id: r.entry.id }); // what was there before this counts as looked at (seen.js since)
  r.tick(1000);
  const open = await made(r, '열린 일'), asks = await made(r, '결정 일'), done = await made(r, '끝난 일');
  await r.call('task_upsert', { task: asks, blocked_on: { kind: 'user_decision', summary: '근거 한 줄', what: '어느 쪽', options: [{ label: '가' }, { label: '나' }] } });
  await r.call('task_upsert', { task: done, status: 'done', summary: '끝' });
  const before = (await r.store.ledger(r.entry.id)).rev;

  const seen = await r.call('board_cards');
  assert.equal((await r.store.ledger(r.entry.id)).rev, before, 'nothing is written');
  assert.equal(seen.rev, before);
  // 내 차례: the decision and the unchecked result.
  assert.deepEqual(seen.turns.map(turn => turn.kind).sort(), ['결정', '새 결과']);
  // list: a card for every task with its reason; the finished one stays while its result is unchecked.
  const listed = card(seen.list.cards, done);
  assert.deepEqual([listed.column, listed.kind, listed.state, listed.why], ['카드', 'task', '내 차례(새 결과)', '확인 안 한 결과 1건']);
  assert.deepEqual(listed.lines.map(line => [line.state, line.why]), [['끝남', '작업이 닫힘(done)']]);
  assert.equal(card(seen.list.cards, asks).lines[0].why, '작업이 사용자를 기다림(blocked_on user_decision)');
  assert.equal(card(seen.list.cards, open).state, '대기');
  assert.deepEqual(seen.list.folded, []);
  // space: no runner holds them, so the open ones stand in 대기열 and the finished one in 끝난 작업, checked or not (space-racks.ts).
  assert.deepEqual([card(seen.space.queue, open).column, card(seen.space.queue, asks).state], ['대기열', 'need']);
  assert.equal(card(seen.space.queue, done), undefined);
  assert.deepEqual([card(seen.space.ended, done).column, card(seen.space.ended, done).state, card(seen.space.ended, done).why], ['끝난 작업', 'fresh', '맡은 러너가 보드에 없음: 결과를 아직 확인하지 않음']);
  assert.deepEqual(seen.space.racks, []);

  // Checked, it is folded in the list view.
  await r.route('orch/seen', { id: r.entry.id, tasks: [done] });
  const after = await r.call('board_cards', { view: 'list' });
  assert.equal(after.space, undefined);
  assert.deepEqual(after.list.folded.map(item => item.title), ['끝난 일']);
  const checked = (await r.call('board_cards', { view: 'space' }));
  assert.equal(checked.list, undefined);
  assert.equal(card(checked.space.ended, done).state, 'done');

  assert.ok(toolsFor('runner').some(tool => tool.name === 'board_cards'));
  assert.ok(toolsFor('orchestrator').some(tool => tool.name === 'board_cards'));
});

test('board_cards: a live runner left on finished work shows where it stands and why; its own orchestrator\'s runners read the same', async t => {
  const r = await orchRig(t);
  const id = await made(r, '러너가 맡은 일');
  const { runner } = await r.call('runner_start', { project: r.allowed, task: '무언가 해 줘', task_id: id });
  const seen = await r.call('board_cards');
  const rack = card(seen.space.racks, runner);
  assert.equal(rack.column, '러너');
  assert.match(rack.why, /러너가 쉬지 않음\(state live\)/);
  assert.equal(rack.tasks[0].place, '지금');
  const mine = await (await r.runnerCall(r, runner))('board_cards');
  assert.deepEqual(mine.space, seen.space);
});

test('boardCards: a new topic with no task is a card of its own in the list, an emptied one is folded; long lists are cut with their count', async () => {
  const tasks = Array.from({ length: 300 }, (_, index) => ({ id: `task-${String(index).padStart(4, '0')}`, title: `아주 긴 작업 제목 ${'가'.repeat(80)} ${index}`, status: 'active', steps: [], runnerIds: [], reportIds: [], createdAt: index, updatedAt: index }));
  const board = { rev: 3, tasks, runners: [], reports: [], queue: [], stops: [], claims: [] };
  const records = [{ id: 'new-topic', title: '새 주제', version: 0, createdAt: Date.now(), understanding: '', taskIds: [] }, { id: 'old-topic', title: '비워진 주제', version: 1, understanding: '', taskIds: [] }];
  const out = await boardCards({ board, records, inbox: { asks: [], approvals: [] } });
  assert.ok(JSON.stringify(out).length <= 30_000);
  assert.ok(out.list.cards.at(-1).more > 0 && out.space.queue.at(-1).more > 0);
  const alone = await boardCards({ board: { ...board, tasks: [] }, records, inbox: { asks: [], approvals: [] } }, 'list');
  assert.deepEqual(alone.list.cards.map(item => [item.title, item.why]), [['새 주제', '작업이 아직 없는 새 주제']]);
  assert.deepEqual(alone.list.folded.map(item => item.title), ['비워진 주제']);
});

test('the screen files the server imports need nothing at run time: the packaged app ships only them', async () => {
  for (const file of SCREEN_FILES) {
    const source = await fs.readFile(new URL(`../apps/web/src/orchestration/${file}`, import.meta.url), 'utf8');
    for (const line of source.split(/\r?\n/).filter(item => /^\s*(import|export)\b.*\bfrom\s+['"]/.test(item))) assert.match(line, /^\s*(import|export) type\b/, `${file}: ${line}`);
    assert.doesNotMatch(source, /\bimport\(\s*['"]/, file);
  }
});
