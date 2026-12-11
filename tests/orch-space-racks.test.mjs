// 스페이스 보기의 랙 데이터(space-racks.ts): 러너가 다음에 맡을 작업은 그 랙의 "다음"에, 일하는 러너의 줄은 지금 하는 일이 먼저.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRacks } from '../apps/web/src/orchestration/space-racks.ts';

const runner = (id, extra = {}) => ({ id, title: id, task: '', state: 'live', status: 'idle', agent: 'claude', model: null, effort: null, projectId: 'p', chatId: id, root: '/r', cwd: '/r', turns: 1, costUsd: 0, startedAt: 1, ...extra });
const task = (id, extra = {}) => ({ id, title: id, status: 'active', steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 1, ...extra });
const board = (tasks, runners, queue = []) => ({ id: 'o', rev: 1, tasks, runners, reports: [], projects: [], claims: [], stops: [], queue, decisions: [], totals: { costUsd: 0, turns: 0 } });

test('a task a runner takes next stands in its rack, not in the queue; a runner_send for the same task is the one line', () => {
  const tasks = [task('분석', { runnerIds: ['r6'] }), task('평가', { status: 'waiting', nextRunner: 'r6' }), task('정리', { nextRunner: 'r6', createdAt: 2 }), task('남은 일'), task('끝', { status: 'done', nextRunner: 'r6' })];
  const job = { id: 'j1', status: 'waiting', dueAt: 5, tool: 'runner_send', target: 'r6', taskId: '정리', note: '정리 보내기' };
  const flow = buildRacks(board(tasks, [runner('r6', { taskId: '분석', status: 'working', liveLine: 'Edit src/a.ts', lastLine: '앞선 답' })], [job]), []);
  const [rack] = flow.racks;
  assert.deepEqual(rack.after.map(item => item.id), ['평가']);
  assert.deepEqual(rack.items.filter(item => item.kind === 'next').map(item => item.job.id), ['j1']);
  assert.deepEqual(flow.waiting.map(cell => cell.task.id), ['남은 일']);
  assert.equal(rack.line, 'Edit src/a.ts');
});

test('a rack line is the last answer when the runner rests, and a retired runner plans nothing', () => {
  const flow = buildRacks(board([task('평가', { status: 'waiting', nextRunner: 'gone' })], [runner('r1', { liveLine: '남은 줄', lastLine: '앞선 답' }), runner('gone', { state: 'archived' })]), []);
  assert.equal(flow.racks[0].line, '앞선 답');
  assert.deepEqual(flow.racks[0].after, []);
  assert.deepEqual(flow.waiting.map(cell => cell.task.id), ['평가']);
});

test('a task the runner finished and then planned to take again stands in the next bay only, not twice in the rack', () => {
  // 분석 was done by r1 and reopened with r1 as its next runner: it is in `past` (r1 wrote it) and planned at once.
  const tasks = [task('지금', { runnerIds: ['r1'] }), task('분석', { status: 'waiting', runnerIds: ['r1'], nextRunner: 'r1', createdAt: 2 })];
  const [rack] = buildRacks(board(tasks, [runner('r1', { taskId: '지금', status: 'working' })]), []).racks;
  assert.deepEqual(rack.after.map(item => item.id), ['분석']);
  assert.deepEqual(rack.items.filter(item => item.kind === 'cell').map(item => item.cell.task.id), [], 'not also a past bay');
});

test('while a runner works its line is what it does now: the last answer of an earlier turn is never shown in its place', () => {
  const flow = buildRacks(board([task('일', { runnerIds: ['r1'] })], [runner('r1', { taskId: '일', status: 'working', lastLine: '앞선 턴의 답' })]), []);
  assert.equal(flow.racks[0].line, undefined, 'no live line yet: nothing, not the previous answer');
});
