// 스페이스 보기의 랙 데이터(space-racks.ts): 러너가 다음에 맡을 작업은 그 랙의 "다음"에, 일하는 러너의 줄은 지금 하는 일이 먼저.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRacks, settledRack, stopOver } from '../apps/web/src/orchestration/space-racks.ts';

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

// 실제 장부(2026-12-11): beta27 배포가 닫힌 뒤에도 Hub 노트 러너의 멈춤 보고가 남아 "진행 중인 러너"와 내 차례 "멈춤 … 곧 결정으로"에 머물렀고,
// 같은 작업의 제 몫을 끝낸 러너 네 명이 다른 러너가 이어 가는 작업 때문에 "진행 중인 러너"에 "대기"로 남았다.
test('a stop its task closed after is over: the resting runner is settled; a stop on an open task, or one newer than the close, still stands', () => {
  const report = { status: 'blocked', summary: 'Hub 쓰기 권한 없음', at: 100 };
  const closed = task('배포', { status: 'done', closedAt: 200, runnerIds: ['r1'] });
  assert.equal(stopOver({ report }, closed), true);
  assert.equal(stopOver({ report }, { ...closed, closedAt: 50 }), false, 'reported after the task closed');
  assert.equal(stopOver({ report }, task('배포', { status: 'active' })), false, 'the task is still open');
  assert.equal(stopOver({ report }, { ...closed, following: true }), false, 'the orchestrator is taking up a word about it');
  assert.equal(stopOver({ report: { ...report, status: 'done' } }, closed), false);
  const [rack] = buildRacks(board([closed], [runner('r1', { state: 'parked', taskId: '배포', report })]), []).racks;
  assert.equal(settledRack(rack), true);
  const [still] = buildRacks(board([task('배포', { runnerIds: ['r1'] })], [runner('r1', { state: 'parked', taskId: '배포', report })]), []).racks;
  assert.equal(settledRack(still), false);
});

test('a runner whose part of a shared open task is done is settled while another runner goes on with it; the task is shown by the one still on it', () => {
  const shared = task('수집', { runnerIds: ['a', 'b'] });
  const done = { status: 'done', summary: '내 몫 끝', at: 5 };
  const flow = buildRacks(board([shared], [runner('a', { state: 'parked', taskId: '수집', report: done }), runner('b', { taskId: '수집', startedAt: 2 })]), []);
  const [a, b] = flow.racks;
  assert.equal(a.handedOn, true);
  assert.equal(settledRack(a), true);
  assert.equal(b.current.owner, true, 'the buttons of the task go to the runner still on it');
  assert.equal(a.current.owner, false);
  // Alone on the open task (nobody goes on with it), it is not settled: the open task would leave the running ones with nobody to show it.
  const [alone] = buildRacks(board([task('수집', { runnerIds: ['a'] })], [runner('a', { state: 'parked', taskId: '수집', report: done })]), []).racks;
  assert.equal(alone.handedOn, undefined);
  assert.equal(settledRack(alone), false);
  // The other runner reported too: nobody goes on with it, so neither is handed on.
  const both = buildRacks(board([shared], [runner('a', { state: 'parked', taskId: '수집', report: done }), runner('b', { state: 'parked', taskId: '수집', report: done, startedAt: 2 })]), []).racks;
  assert.deepEqual(both.map(rack => settledRack(rack)), [false, false]);
});

test('러너 없는 끝난 작업은 확인 전에도 대기열이 아니라 끝난 작업에 선다, 확인할 것이 먼저', () => {
  const tasks = [task('옛 끝', { status: 'done', closedAt: 30 }), task('새 결과', { status: 'done', closedAt: 10 }), task('남은 일')];
  const topics = [{ id: 't', title: 't', subs: tasks.map(item => ({ key: item.id, task: item, state: item.status === 'done' ? 'done' : 'wait', runners: [] })), turns: [{ key: 'r:새 결과', t: 'review', task: tasks[1] }], fresh: [tasks[1]] }];
  const flow = buildRacks(board(tasks, []), topics);
  assert.deepEqual(flow.waiting.map(cell => cell.task.id), ['남은 일']);
  assert.deepEqual(flow.ended.map(cell => [cell.task.id, cell.state]), [['새 결과', 'fresh'], ['옛 끝', 'done']]);
});
