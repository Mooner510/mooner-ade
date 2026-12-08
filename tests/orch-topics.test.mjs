import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTopics, parseBrief, subState, subSummary, ago, markOf } from '../apps/web/src/orchestration/topics.ts';

const T = 1_000_000;
const task = (id, status, more = {}) => ({ id, title: `일 ${id}`, status, steps: [], runnerIds: [], reportIds: [], createdAt: T, updatedAt: T, ...more });
const runner = (id, more = {}) => ({ id, title: `러너 ${id}`, task: '', state: 'live', status: 'idle', agent: 'claude', model: null, effort: null, projectId: 'p', chatId: id, root: '/r', cwd: '/r', turns: 0, costUsd: 1, startedAt: T, ...more });
const board = (tasks, runners = []) => ({ id: 'o', rev: 1, tasks, runners, reports: [], projects: [], claims: [], stops: [], queue: [], decisions: [], totals: { costUsd: 0, turns: 0 } });

test('한 줄 일의 상태: 사용자를 기다리는 것이 먼저, 그다음 문제, 진행, 대기, 끝남', () => {
  assert.equal(subState(task('a', 'active'), [runner('r', { approvals: 1, status: 'working' })]), 'ask');
  assert.equal(subState(task('a', 'active'), [runner('r')], 1), 'ask');
  assert.equal(subState(task('a', 'failed'), []), 'problem');
  assert.equal(subState(task('a', 'active'), [runner('r', { report: { status: 'blocked', summary: '', at: 1 } })]), 'problem');
  assert.equal(subState(task('a', 'active'), [runner('r', { status: 'working' })]), 'work');
  assert.equal(subState(task('a', 'waiting'), []), 'wait');
  assert.equal(subState(task('a', 'active'), [runner('r')]), 'wait');
  assert.equal(subState(task('a', 'done'), [runner('r')]), 'done');
  assert.equal(subState(task('a', 'active'), [runner('r', { report: { status: 'done', summary: '', at: 1 } })]), 'done');
});

test('이유가 있는 대기는 러너가 막힘으로 보고해도 문제가 아니라 대기다', () => {
  const blocked = { report: { status: 'blocked', summary: '', at: 1 } };
  for (const kind of ['user_decision', 'user_action', 'until_time', 'external']) {
    assert.equal(subState(task('a', 'waiting', { blockedOn: { kind, what: 'x', since: T } }), [runner('r', blocked)]), 'wait', kind);
  }
  assert.equal(subState(task('a', 'waiting', { blockedOn: { kind: 'error', what: 'x', since: T } }), [runner('r', blocked)]), 'problem');
  assert.equal(subState(task('a', 'waiting'), [runner('r', blocked)]), 'problem');
  assert.equal(subState(task('a', 'waiting', { blockedOn: { kind: 'external', what: 'x', since: T } }), [runner('r', { report: { status: 'failed', summary: '', at: 1 } })]), 'problem');
});

test('주제 기록이 없으면 일 하나가 대주제 하나이고, 우선순위 순서로 줄 세운다', () => {
  const tasks = [task('done', 'done', { closedAt: T + 5 }), task('work', 'active', { runnerIds: ['rw'] }), task('ask', 'active', { runnerIds: ['ra'] }), task('bad', 'failed'), task('wait', 'waiting')];
  const topics = buildTopics(board(tasks, [runner('rw', { status: 'working' }), runner('ra', { asked: '병합할까요?' })]), [], { base: T + 10 });
  assert.deepEqual(topics.map(topic => topic.title), ['일 ask', '일 bad', '일 work', '일 wait', '일 done']);
  assert.deepEqual(topics.map(topic => topic.rank), [0, 1, 3, 4, 5]);
  assert.ok(topics.every(topic => topic.derived));
  assert.equal(topics.at(-1).closed, true);
});

test('주제 기록이 있으면 그 일들이 한 대주제로 묶이고, 새 결과는 마지막으로 본 때 뒤에 끝난 것이다', () => {
  const records = [{ id: 'k1', title: 'UI 재설계', version: 3, understanding: '', taskIds: ['a', 'b'] }];
  const tasks = [task('a', 'done', { closedAt: T + 50 }), task('b', 'active', { runnerIds: ['r1'] }), task('c', 'waiting')];
  const open = buildTopics(board(tasks, [runner('r1', { status: 'working', costUsd: 2 })]), records, { seen: { k1: T + 10 }, base: T });
  assert.equal(open.length, 2);
  const topic = open.find(item => item.id === 'k1');
  assert.equal(topic.derived, false);
  assert.equal(topic.title, 'UI 재설계');
  assert.deepEqual(topic.subs.map(sub => sub.key), ['b', 'a']);
  assert.equal(topic.cost, 2);
  assert.deepEqual(topic.fresh.map(item => item.id), ['a']);
  assert.equal(topic.rank, 2);
  // looked at after it ended: nothing is new
  assert.equal(buildTopics(board(tasks, [runner('r1')]), records, { seen: { k1: T + 60 } }).find(item => item.id === 'k1').fresh.length, 0);
});

test('물어 둔 것이 있는 러너는 내 결정 줄이 되고, 일 없는 러너는 한 묶음에 모인다', () => {
  const topics = buildTopics(board([task('a', 'active', { runnerIds: ['r1'] })], [runner('r1'), runner('lone', { status: 'working' })]), [], { asks: new Map([['r1', 2]]) });
  assert.equal(topics[0].counts.ask, 1);
  const loose = topics.find(item => item.id === '~loose');
  assert.equal(loose.subs[0].state, 'work');
  assert.equal(subSummary(topics[0].counts), '내 결정 1');
});

test('이해 글에서 한 줄 정의, 왜, 정한 것(누가), 영역, 열린 것을 읽는다', () => {
  const text = [
    '# UI 재설계', '', '오케스트레이션 화면을 처음부터 다시 짜는 일이에요.', '', '지금 화면은 정보가 길게 쌓여 있어요.', '',
    '## Decided', '- 대주제는 주제별 묶음으로 둔다 (the user said so)', '- 폰은 최소로 둔다 (assumed)', '- 비용은 달러로 보인다', '',
    '## Learned', '- 카드 안에서 결정에 답한다 (evidence: 시안 3차)', '', '## Open', '- 영상 길이 한도', '', '## Touched', '- apps/web/src/orchestration'
  ].join('\n');
  const brief = parseBrief(text);
  assert.equal(brief.def, '오케스트레이션 화면을 처음부터 다시 짜는 일이에요.');
  assert.deepEqual(brief.why, ['지금 화면은 정보가 길게 쌓여 있어요.']);
  assert.deepEqual(brief.decided, [{ text: '대주제는 주제별 묶음으로 둔다', by: 'me' }, { text: '폰은 최소로 둔다', by: 'assumed' }, { text: '비용은 달러로 보인다', by: null }]);
  assert.deepEqual(brief.open, ['영상 길이 한도']);
  assert.deepEqual(brief.map, ['apps/web/src/orchestration']);
  assert.equal(brief.learned.length, 1);
  assert.equal(brief.empty, false);
});

test('Why·Look·Map 절이 있으면 그것을 쓰고, 빈 글은 비었다고 알린다', () => {
  const brief = parseBrief('# 제목\n\n한 줄.\n\n## Why\n문제가 있어요.\n\n두 번째 문단.\n\n## Look\n- 지금은 시안 단계\n\n## Map\n- 화면\n- 서버');
  assert.deepEqual(brief.why, ['문제가 있어요.', '두 번째 문단.']);
  assert.deepEqual(brief.look, ['지금은 시안 단계']);
  assert.deepEqual(brief.map, ['화면', '서버']);
  assert.equal(parseBrief('').empty, true);
  assert.equal(parseBrief('# 제목\n').empty, true);
});

test('작은 말들', () => {
  assert.equal(ago(T, T + 30_000), '방금');
  assert.equal(ago(T, T + 5 * 60_000), '5분 전');
  assert.equal(ago(T, T + 3 * 3_600_000), '3시간 전');
  assert.equal(markOf('아카이브 구축'), '아');
  assert.equal(markOf('moonerADE'), 'M');
});

test('끝난 대주제라도 아직 보지 않은 새 결과가 있으면 조용한 목록에 넣지 않는다', () => {
  const tasks = [task('a', 'done', { closedAt: T + 50 })];
  assert.equal(buildTopics(board(tasks), [], { base: T }).at(0).closed, false);
  assert.equal(buildTopics(board(tasks), [], { base: T + 60 }).at(0).closed, true);
});
