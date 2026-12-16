import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTopics, buildTurns, withTurns, isTidy, finishedTopics, NEW_TOPIC_MS, placeOf, parseBrief, subState, subSummary, ago, markOf, stepAt, stepWords, outcomeOf, resultCounts, currentReport, routineGap, proofCheck, checkOf, gapsOf, taskName, stepsOf, roundOf, workAt, resultsOf, seatOf, resultLine, doneLines, asksOf } from '../apps/web/src/orchestration/topics.ts';

const T = 1_000_000;
const task = (id, status, more = {}) => ({ id, title: `일 ${id}`, status, steps: [], runnerIds: [], reportIds: [], createdAt: T, updatedAt: T, ...more });
const runner = (id, more = {}) => ({ id, title: `러너 ${id}`, task: '', state: 'live', status: 'idle', agent: 'claude', model: null, effort: null, projectId: 'p', chatId: id, root: '/r', cwd: '/r', turns: 0, costUsd: 1, startedAt: T, ...more });
const board = (tasks, runners = []) => ({ id: 'o', rev: 1, tasks, runners, reports: [], projects: [], claims: [], stops: [], queue: [], decisions: [], totals: { costUsd: 0, turns: 0 } });

test('한 줄 일의 상태: 사용자를 기다리는 것이 먼저, 그다음 진행, 대기, 끝남(문제라는 상태는 없다)', () => {
  assert.equal(subState(task('a', 'active'), [runner('r', { approvals: 1, status: 'working' })]), 'ask');
  assert.equal(subState(task('a', 'active'), [runner('r')], 1), 'ask');
  // a task that failed is closed (a result that says it failed); a runner that reported a stop is still in progress until its orchestrator or ADE's stuck check moves it
  assert.equal(subState(task('a', 'failed'), []), 'done');
  assert.equal(subState(task('a', 'active'), [runner('r', { report: { status: 'blocked', summary: '', at: 1 } })]), 'work');
  assert.equal(subState(task('a', 'active'), [runner('r', { status: 'working' })]), 'work');
  assert.equal(subState(task('a', 'waiting'), []), 'wait');
  assert.equal(subState(task('a', 'active'), [runner('r')]), 'wait');
  assert.equal(subState(task('a', 'done'), [runner('r')]), 'done');
  assert.equal(subState(task('a', 'active'), [runner('r', { report: { status: 'done', summary: '', at: 1 } })]), 'done');
  // a task that waits for the user's decision or action is the user's turn, like a question; other waits are only waiting
  assert.equal(subState(task('a', 'waiting', { blockedOn: { kind: 'user_decision', what: '어느 쪽?', since: T } }), []), 'ask');
  assert.equal(subState(task('a', 'waiting', { blockedOn: { kind: 'user_action', what: '로그인', since: T } }), []), 'ask');
  assert.equal(subState(task('a', 'waiting', { blockedOn: { kind: 'until_time', what: '내일', since: T } }), []), 'wait');
  assert.equal(subState(task('a', 'done', { blockedOn: { kind: 'user_decision', what: '어느 쪽?', since: T } }), []), 'done');
});

test('이유가 있는 대기는 러너가 막힘으로 보고해도 대기다. 이유 없는 멈춤은 진행 중이다', () => {
  const blocked = { report: { status: 'blocked', summary: '', at: 1 } };
  // waiting for the user is the user's turn ('ask'); the other stated reasons are plain waits. Neither is trouble.
  for (const [kind, state] of [['user_decision', 'ask'], ['user_action', 'ask'], ['until_time', 'wait'], ['external', 'wait']]) {
    assert.equal(subState(task('a', 'waiting', { blockedOn: { kind, what: 'x', since: T } }), [runner('r', blocked)]), state, kind);
  }
  assert.equal(subState(task('a', 'waiting', { blockedOn: { kind: 'error', what: 'x', since: T } }), [runner('r', blocked)]), 'work');
  assert.equal(subState(task('a', 'waiting'), [runner('r', blocked)]), 'work');
  assert.equal(subState(task('a', 'waiting', { blockedOn: { kind: 'external', what: 'x', since: T } }), [runner('r', { report: { status: 'failed', summary: '', at: 1 } })]), 'work');
});

test('주제 기록이 없으면 일 하나가 대주제 하나이고, 우선순위 순서로 줄 세운다', () => {
  const tasks = [task('done', 'done', { closedAt: T + 5 }), task('work', 'active', { runnerIds: ['rw'] }), task('ask', 'active', { runnerIds: ['ra'] }), task('bad', 'failed'), task('wait', 'waiting')];
  const topics = buildTopics(board(tasks, [runner('rw', { status: 'working' }), runner('ra', { asked: '병합할까요?' })]), [], { base: T + 10 });
  assert.deepEqual(topics.map(topic => topic.title), ['일 ask', '일 work', '일 wait', '일 done', '일 bad']); // a failed task is closed work: 끝남, not a state of its own
  assert.deepEqual(topics.map(topic => topic.rank), [0, 3, 4, 5, 5]);
  // every piece of work is the same kind of topic: nothing marks the ones not grouped yet, and a finished one stays a card like the rest
  assert.ok(topics.every(topic => !('derived' in topic) && !('closed' in topic)));
});

test('주제 기록이 있으면 그 일들이 한 대주제로 묶이고, 새 결과는 마지막으로 본 때 뒤에 끝난 것이다', () => {
  const records = [{ id: 'k1', title: 'UI 재설계', version: 3, understanding: '', taskIds: ['a', 'b'] }];
  const tasks = [task('a', 'done', { closedAt: T + 50 }), task('b', 'active', { runnerIds: ['r1'] }), task('c', 'waiting')];
  const open = buildTopics(board(tasks, [runner('r1', { status: 'working', costUsd: 2 })]), records, { seen: { k1: T + 10 }, base: T });
  assert.equal(open.length, 2);
  const topic = open.find(item => item.id === 'k1');
  assert.equal(topic.title, 'UI 재설계');
  assert.deepEqual(topic.subs.map(sub => sub.key), ['b', 'a']);
  assert.equal(topic.cost, 2);
  assert.deepEqual(topic.fresh.map(item => item.id), ['a']);
  assert.equal(topic.rank, 2);
  // looked at after it ended: nothing is new
  assert.equal(buildTopics(board(tasks, [runner('r1')]), records, { seen: { k1: T + 60 } }).find(item => item.id === 'k1').fresh.length, 0);
});

test('물어 둔 것이 있는 러너는 내 결정 줄이 되고, 일 없는 러너는 저마다 대주제 카드 하나가 된다', () => {
  const topics = buildTopics(board([task('a', 'active', { runnerIds: ['r1'] })], [runner('r1'), runner('lone', { status: 'working' })]), [], { asks: new Map([['r1', 2]]) });
  assert.equal(topics[0].counts.ask, 1);
  const loose = topics.find(item => item.id === 'r:lone');
  assert.equal(loose.title, '러너 lone');
  assert.equal(loose.subs[0].state, 'work');
  assert.ok(!topics.some(item => item.id === '~loose'));
  assert.equal(subSummary(topics[0].counts), '결정 1');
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

test('Next 절은 오케스트레이터가 적은 순서 그대로 읽고(번호 줄도), 없으면 비워 둔다', () => {
  assert.deepEqual(parseBrief('# 제목\n\n한 줄.\n\n## Next\n1. 병합 순서 정하기\n2. 아트 분야 채우기\n3) 찾기 낱말 보강').next, ['병합 순서 정하기', '아트 분야 채우기', '찾기 낱말 보강']);
  assert.deepEqual(parseBrief('# 제목\n\n## Next\n- 시험 통과 확인').next, ['시험 통과 확인']);
  const none = parseBrief('# 제목\n\n한 줄.\n\n## Open\n- 영상 길이');
  assert.deepEqual(none.next, []);
  assert.equal(none.def, '한 줄.', 'a numbered line is a list item, not a free line');
});

test('Done 절은 날짜와 글로 읽고 정의를 가리지 않으며, 내용 탭은 아직 안 합친 것부터 최근 순으로 보여 준다', () => {
  const text = '# 베타\n\n베타를 내보내는 일.\n\n## Done\n- 2026-12-08 beta20 노트 보완\n- 2026-12-10 beta27 배포됨\n- 날짜 없는 줄\n\n## Open\n- Hub 노트';
  const brief = parseBrief(text);
  assert.equal(brief.def, '베타를 내보내는 일.', 'the Done section is no free line');
  assert.deepEqual(brief.done, [{ at: '2026-12-08', text: 'beta20 노트 보완' }, { at: '2026-12-10', text: 'beta27 배포됨' }, { text: '날짜 없는 줄' }]);
  assert.equal(brief.empty, false);
  const at = new Date(2026, 11, 11, 9).getTime();
  const topic = { subs: [], record: { done: [{ at, text: 'PR #578 병합' }, { at, text: 'beta27 배포됨' }] } };
  assert.deepEqual(doneLines(topic, brief, { reports: [] }, false).map(line => `${line.at ?? ''} ${line.text}`), ['2026-12-11 beta27 배포됨', '2026-12-11 PR #578 병합', ' 날짜 없는 줄', '2026-12-08 beta20 노트 보완'], 'a line said again counts once, at its newest');
  // Narrowed to one task, or no Done yet: the task's own results (the conclusion of each finished one).
  const task = { id: 't1', title: '일', status: 'done', steps: [], runnerIds: [], reportIds: [], summary: '탭을 둘로 줄였습니다. 시험도 했습니다.', createdAt: at, updatedAt: at, closedAt: at };
  assert.deepEqual(doneLines({ subs: [{ task }], record: undefined }, parseBrief(''), { reports: [] }, false), [{ at: '2026-12-11', text: '탭을 둘로 줄였습니다.' }]);
  assert.deepEqual(doneLines({ subs: [{ task }], record: topic.record }, brief, { reports: [] }, true).map(line => line.text), ['탭을 둘로 줄였습니다.']);
});

test('작은 말들', () => {
  assert.equal(ago(T, T + 30_000), '방금');
  assert.equal(ago(T, T + 5 * 60_000), '5분 전');
  assert.equal(ago(T, T + 3 * 3_600_000), '3시간 전');
  assert.equal(markOf('아카이브 구축'), '아');
  assert.equal(markOf('moonerADE'), 'M');
});

test('끝난 일은 본 뒤에 끝났거나 하나씩 확인했다고 하면 새 결과가 아니다', () => {
  const tasks = [task('a', 'done', { closedAt: T + 50 })];
  assert.equal(buildTopics(board(tasks), [], { base: T }).at(0).fresh.length, 1);
  assert.equal(buildTopics(board(tasks), [], { base: T + 60 }).at(0).fresh.length, 0);
  assert.equal(buildTopics(board(tasks), [], { base: T, acked: new Set(['a']) }).at(0).fresh.length, 0);
  // A checked result can be opened again: it is new once more, until it is checked again; and a result answered about, asked for again, comes back the same way.
  assert.equal(buildTopics(board(tasks), [], { base: T + 60, reopened: new Set(['a']) }).at(0).fresh.length, 1);
  assert.equal(buildTopics(board(tasks), [], { base: T, acked: new Set(['a']), reopened: new Set(['a']) }).at(0).fresh.length, 0, 'acked wins until unack removes it');
});

test('내 차례는 서버가 알려 준 대주제, 없으면 그 일, 그 러너의 대주제 카드 안에 놓이고, 어디에도 없으면 카드 위에 놓인다', () => {
  const records = [{ id: 'k1', title: 'UI 재설계', version: 1, understanding: '', taskIds: ['a'] }];
  const topics = buildTopics(board([task('a', 'active', { runnerIds: ['r1'] }), task('b', 'waiting')], [runner('r1')]), records);
  assert.equal(placeOf(topics, { topicId: 'k1' }), 'k1');
  assert.equal(placeOf(topics, { topicId: 'gone', taskId: 'b' }), 't:b');
  assert.equal(placeOf(topics, { runnerId: 'r1' }), 'k1');
  assert.equal(placeOf(topics, { runnerId: null }), null);
  const turns = buildTurns(topics, [
    { id: 'q1', runnerId: 'r1', at: T + 5 }, { id: 'q2', runnerId: null, taskId: 'b', at: T + 1 }, { id: 'q3', runnerId: null, at: T }, { id: 'n1', kind: 'notice', runnerId: 'r1', at: T } // an old ledger's notice: not a turn
  ], [{ id: 'v1', runnerId: 'r1' }]);
  assert.deepEqual(turns.map(turn => [turn.key, turn.t, turn.topicId]), [
    ['a:q3', 'ask', null], ['a:q2', 'ask', 't:b'], ['a:q1', 'ask', 'k1'], ['v:v1', 'ask', 'k1']
  ]);
});

test('카드의 숫자와 순서는 그 안의 내 차례에서 온다: 나중으로 미룬 것은 아래로 가고 순서를 정하지 않는다', () => {
  const tasks = [task('a', 'active', { runnerIds: ['r1'] }), task('b', 'failed', { updatedAt: T + 3 }), task('c', 'done', { closedAt: T + 9 }), task('d', 'active', { runnerIds: ['r2'] })];
  const topics = buildTopics(board(tasks, [runner('r1'), runner('r2', { status: 'working' })]), [], { base: T, asks: new Map([['r1', 1]]) });
  const asks = [{ id: 'q1', runnerId: 'r1', at: T + 2 }];
  const now = withTurns(topics, buildTurns(topics, asks, []));
  assert.deepEqual(now.map(topic => topic.id), ['t:a', 't:b', 't:c', 't:d']);
  assert.deepEqual(now.map(topic => [topic.asks, topic.turns.length]), [[1, 1], [0, 1], [0, 1], [0, 0]]);
  // a task that did not get done is a result like any other: unchecked, a card (nothing marks it as a failure; its summary says what is missing)
  assert.deepEqual(now.find(topic => topic.id === 't:b').turns.map(turn => [turn.t, turn.key, turn.task.status]), [['review', 'r:b', 'failed']]);
  // a finished task the user has not checked is a card of 내 차례 that opens in place, after the decisions and notices, until it is checked
  assert.equal(now.find(topic => topic.id === 't:c').fresh.length, 1);
  assert.deepEqual(now.find(topic => topic.id === 't:c').turns.map(turn => [turn.t, turn.key]), [['review', 'r:c']]);
  const later = buildTurns(topics, asks, [], new Set(['a:q1']));
  assert.equal(later.at(-1).key, 'a:q1');
  assert.equal(later.at(-1).later, true);
  const put = withTurns(topics, later);
  // the decision put off for later still counts on its card, but the card no longer leads
  assert.equal(put.find(topic => topic.id === 't:a').asks, 1);
  assert.deepEqual(put.map(topic => topic.id).slice(0, 2), ['t:b', 't:c']);
});

test('모두 끝난 대주제는 목록에서 접힌 곳으로 가고, 새 결과·일·대기·질문이 생기면 되돌아온다', () => {
  const rows = (tasks, opts = {}) => withTurns(buildTopics(board(tasks), [], { base: T + 100, ...opts }), []);
  // done before the user last looked: tidy from the start, nothing to click
  assert.equal(isTidy(rows([task('a', 'done', { closedAt: T + 50 })]).at(0)), true);
  // a result closed after the last look stays among the live ones until it is checked
  const fresh = rows([task('a', 'done', { closedAt: T + 150 })], { base: T }), checked = rows([task('a', 'done', { closedAt: T + 150 })], { base: T, acked: new Set(['a']) });
  assert.equal(isTidy(fresh.at(0)), false);
  assert.equal(isTidy(checked.at(0)), true);
  // a checked result opened again is new again, so the topic leaves the folded place
  assert.equal(isTidy(rows([task('a', 'done', { closedAt: T + 50 })], { reopened: new Set(['a']) }).at(0)), false);
  // work still going or waiting keeps it live
  assert.equal(isTidy(rows([task('a', 'done', { closedAt: T + 50 }), task('b', 'waiting')]).at(0)), false);
  assert.equal(isTidy(rows([task('a', 'done', { closedAt: T + 50 }), task('b', 'active')], []).at(0)), false);
  // a topic with no work at all is new, not finished
  assert.equal(isTidy({ rank: 5, subs: [], fresh: [] }), false);
});

// Seen on a real board: 29 of 36 cards were topics whose finished tasks had been removed (끝난 작업 모두 지우기, the keep time). Each stood among the
// live cards saying only that it had no work, because a topic with no work was taken for a new one.
test('일이 모두 지워진 대주제는 끝난 작업으로 접히고, 막 만든 빈 대주제만 남는다', () => {
  const now = T + 10 * NEW_TOPIC_MS, record = (id, more = {}) => ({ id, title: `주제 ${id}`, version: 0, understanding: '', taskIds: [], ...more });
  const records = [
    record('folded', { version: 2, createdAt: now - 60_000 }),                 // its sessions were folded into the understanding
    record('closed', { pending: 1, createdAt: now - 60_000 }),                 // a session ended and waits for a fold
    record('old', { createdAt: now - NEW_TOPIC_MS }),                          // no session kept, made long ago
    record('new', { createdAt: now - 60_000 }),                                // made a minute ago for work to come
    record('unknown')                                                          // an older server that sends no createdAt: kept, as before
  ];
  const topics = withTurns(buildTopics(board([]), records, { now, unread: new Set() }), []);
  const tidy = id => isTidy(topics.find(topic => topic.id === id));
  assert.deepEqual(['folded', 'closed', 'old', 'new', 'unknown'].map(tidy), [true, true, true, false, false]);
  // nothing is left of them: they are not rows of 끝난 작업 either (the keep time would otherwise leave their names there for ever)
  assert.deepEqual(finishedTopics(topics).map(topic => topic.id), []);
  // while a finished task is still kept its topic is a row there; once it is removed the row goes
  const kept = withTurns(buildTopics(board([task('a', 'done', { topicId: 'old', closedAt: T })]), records, { now, unread: new Set() }), []);
  assert.deepEqual(finishedTopics(kept).map(topic => topic.id), ['old']);
  // work that comes back to an emptied topic brings it back among the live cards
  const again = withTurns(buildTopics(board([task('a', 'active', { topicId: 'old' })]), records, { now, unread: new Set() }), []);
  assert.equal(isTidy(again.find(topic => topic.id === 'old')), false);
});

test('행이 열지 않고 말하는 것: 지금 단계, 결과 한 줄, 확인할 것과 못 한 것의 개수', () => {
  const steps = (...states) => states.map((state, index) => ({ text: `단계${index + 1}`, state }));
  assert.deepEqual(stepAt({ steps: steps('done', 'doing', 'todo') }), { at: 2, total: 3, text: '단계2' });
  assert.deepEqual(stepAt({ steps: steps('done', 'skipped', 'todo') }), { at: 3, total: 3, text: '단계3' }, 'nothing marked doing: the first still to do');
  assert.equal(stepAt({ steps: steps('done', 'done') }), null);
  assert.equal(stepAt({ steps: [] }), null);
  assert.equal(stepWords({ at: 2, total: 6, text: '판단 기준' }), '단계 2/6, 판단 기준');
  const reports = [{ id: 'r1', taskId: 'a', title: '', verdict: '옛 결론', by: { kind: 'orchestrator' }, createdAt: 1, updatedAt: 1, blocks: 1 }, { id: 'r2', taskId: 'a', title: '', verdict: 'PR 올림, 병합 안 함', by: { kind: 'orchestrator' }, createdAt: 2, updatedAt: 2, blocks: 3 }];
  assert.equal(outcomeOf({ reports }, { id: 'a', summary: '길게' }), 'PR 올림, 병합 안 함', 'the newest report\'s verdict first');
  assert.equal(outcomeOf({ reports: [] }, { id: 'b', summary: 'PR #523을 병합했어요(커밋 41724f68). 검사 6건 통과. 0.4달러.' }), 'PR #523을 병합했어요(커밋 41724f68).');
  assert.equal(outcomeOf({ reports: [] }, { id: 'b', summary: '마침표 없는 한 줄' }), '마침표 없는 한 줄');
  assert.deepEqual(resultCounts({ check: ['a', 'b'], unverified: ['c'] }), ['확인할 것 2', '못 한 것 1']);
  assert.deepEqual(resultCounts({ check: [] }), ['확인할 것 없음']);
  assert.deepEqual(resultCounts({}), [], 'written before: nobody said, so nothing is claimed');
});

test('새 결과 카드는 지금 회차의 것과 사용자가 할 일만 보인다', () => {
  // 실제 장부의 사례: 다시 열린 작업(병합 회차)의 카드에 앞 회차 보고서 결론이 남았다("pre 빌드는 시작하지 못했습니다" 위에 "pre 빌드 성공" 요약).
  const head = (id, verdict, at) => ({ id, taskId: 'a', title: '', verdict, by: { kind: 'runner' }, createdAt: at, updatedAt: at, blocks: 1 });
  const reports = [head('old', 'pre 빌드는 시작하지 못했습니다.', 10)];
  const reopened = { id: 'a', summary: 'pre 빌드 성공: pre.47.', results: [{ at: 9, status: 'done', report: 'old' }] };
  assert.equal(currentReport({ reports }, reopened), undefined, 'an earlier round\'s report is not this result\'s');
  assert.equal(outcomeOf({ reports }, reopened), 'pre 빌드 성공: pre.47.', 'so the line falls back to the newer summary');
  assert.equal(currentReport({ reports: [...reports, head('new', '빌드 성공', 20)] }, reopened)?.id, 'new');
  assert.equal(outcomeOf({ reports }, { id: 'a', summary: '요약' }), 'pre 빌드는 시작하지 못했습니다.', 'a task that never reopened still reads its report');
  assert.equal(outcomeOf({ reports }, { ...reopened, outcome: '설정에 되돌아가기 버튼이 있음' }), '설정에 되돌아가기 버튼이 있음', 'what is in place comes first');
  // 실제 문구: 시킨 대로 하지 않은 일은 빠지고, 못 한 일은 남는다.
  for (const line of ['배포·릴리스는 하지 않았습니다(요청대로)', '지시대로 원격 브랜치·워크트리는 지우지 않음', '병합 뒤 master에서 시험을 다시 돌리지 않음', 'pre 빌드 워크플로는 실행하지 않았습니다', '원격 브랜치는 삭제됨, 로컬 워크트리 브랜치는 정리하지 않음']) assert.equal(routineGap(line), true, line);
  for (const line of ['새 베타를 배포하지 않아 폰에서 0.17.0 업데이트가 되는지는 아직 확인하지 못했다', 'pre 빌드를 실제로 받아 설치·되돌아가기 동작은 확인하지 않음(앱 재시작은 시키지 않음)', '실제 폰 화면은 보지 못했다', '③ 화면 브랜치 feat/orch-work-tabs는 이번 병합을 아직 받지 않았고 PR도 열지 않음', '#570은 master에 없습니다: 병합하지 않았고 노트에도 없습니다']) assert.equal(routineGap(line), false, line);
  for (const line of ['PR #575 상태가 MERGED인지', 'git log master: 병합 커밋 80446c5e', 'GitHub PR #576: Merged 상태, 병합 커밋 ca65e076', "master 최신 커밋이 0fdbb170 'Merge pull request #559'인지"]) assert.equal(proofCheck(line), true, line);
  for (const line of ['설정 > 정보에서 pre-beta 받기를 눌러 pre.47이 깔리는지', '폰에서 원격 접속 플러그인을 0.17.0으로 올린 뒤 토글이 보이는지']) assert.equal(proofCheck(line), false, line);
  const merged = { check: ['PR #575 상태가 MERGED인지'], unverified: ['배포·릴리스는 하지 않았습니다(요청대로)', '실제 폰 화면은 보지 못했다'] };
  assert.deepEqual(checkOf(merged), []);
  assert.deepEqual(gapsOf(merged), ['실제 폰 화면은 보지 못했다']);
  assert.deepEqual(resultCounts(merged), ['확인할 것 없음', '못 한 것 1'], 'the counts are what the card shows');
  assert.equal(taskName('「러너가 GH_TOKEN을 모르는 원인」 결과(작업 5383d74c)에 대해 묻습니다: 토큰은?'), '「러너가 GH_TOKEN을 모르는 원인」 결과에 대해 묻습니다: 토큰은?');
  assert.equal(taskName('베타 배포'), '베타 배포');
});

test('닫힌 일은 그 러너가 다음 일을 하거나 물어도 닫힌 그대로다: 끝남은 끝남, 실패도 끝남', () => {
  // A runner moved to another task can stay listed on the old one: its new work and question belong to the new line.
  assert.equal(subState(task('a', 'done'), [runner('r', { status: 'working' })]), 'done');
  assert.equal(subState(task('a', 'done'), [runner('r', { approvals: 1 })], 1), 'done');
  assert.equal(subState(task('a', 'cancelled'), [runner('r', { status: 'working' })]), 'done');
  assert.equal(subState(task('a', 'failed'), [runner('r', { status: 'working' })]), 'done');
  // Open, nobody on it: a wait (the row says 맡은 러너가 없어요), never 진행 중.
  assert.equal(subState(task('a', 'active'), []), 'wait');
});

test('one piece of work: its tasks read as one list of steps (added ones say when) and one record of results, newest first; the seat is the runner that worked last', () => {
  const task = (id, over) => ({ id, title: id, status: 'active', steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 1, ...over });
  const runner = (id, at, over) => ({ id, title: id, task: '', state: 'live', status: 'idle', agent: 'claude', model: 'm', effort: 'low', projectId: 'p', chatId: id, root: '/r', cwd: '/r', turns: 1, costUsd: 0, startedAt: at, lastTurnAt: at, ...over });
  const first = task('a', { createdAt: 1, status: 'done', summary: '두 번째 결과', closedAt: 300, steps: [{ text: '시안', state: 'done' }, { text: '구현', state: 'done' }, { text: '알림', state: 'done', at: 200 }, { text: '시험', state: 'done', at: 200 }],
    results: [{ at: 100, status: 'done', summary: '첫 결과', asked: '처음 맡긴 말', runnerIds: ['r1'] }] });
  const later = task('b', { createdAt: 2, steps: [{ text: '배포', state: 'doing' }, { text: '정리', state: 'todo' }] });
  const topic = { subs: [{ task: later, runners: [runner('r2', 50, { swaps: 2 })] }, { task: first, runners: [runner('r1', 10)] }] };
  const steps = stepsOf(topic);
  assert.deepEqual(steps.map(step => step.text), ['시안', '구현', '알림', '시험', '배포', '정리'], 'older task first, in its own order');
  assert.deepEqual(steps.map(step => step.added ?? null), [null, null, 200, null, null, null], 'only the first step of a batch added later says when');
  assert.deepEqual(workAt(steps), { now: { at: 5, total: 6, text: '배포' }, done: 4, total: 6 });
  const results = resultsOf(topic);
  assert.deepEqual(results.map(result => [result.key, result.past, result.task.summary]), [['a', false, '두 번째 결과'], ['a:0', true, '첫 결과']]);
  assert.equal(results[1].asked, '처음 맡긴 말');
  assert.equal(results[1].task.results, undefined, 'an earlier result does not carry the list again');
  assert.equal(seatOf(topic).id, 'r2');
});

test('a piece of work counts the cost of a runner once, however many of its tasks the runner did', () => {
  const runner = { id: 'r1', title: 'r1', task: '', state: 'live', status: 'idle', agent: 'claude', model: 'm', effort: 'low', projectId: 'p', chatId: 'r1', root: '/r', cwd: '/r', turns: 1, costUsd: 10, startedAt: 1 };
  const task = (id, status) => ({ id, title: id, status, steps: [], runnerIds: ['r1'], reportIds: [], createdAt: 1, updatedAt: 1, topicId: 't1' });
  const board = { id: 'o', rev: 1, tasks: [task('a', 'done'), task('b', 'active')], runners: [runner], reports: [], decisions: [], projects: [], claims: [], stops: [], queue: [] };
  const [topic] = buildTopics(board, [{ id: 't1', title: '일', version: 1, understanding: '' }]);
  assert.equal(topic.subs.length, 2);
  assert.equal(topic.cost, 10);
});


test('a checked result reads as one sentence: the report it named, else the first sentence of its summary', () => {
  const task = { id: 'a', title: '일', status: 'done', steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 1, summary: '결정 카드가 근거를 담아요. 숫자와 그림을 카드 안에 그렸고 시험도 통과했어요.' };
  const board = { reports: [{ id: 'old', taskId: 'a', verdict: '예전 결론 한 줄', updatedAt: 1 }, { id: 'new', taskId: 'a', verdict: '', updatedAt: 2 }] };
  assert.equal(resultLine(board, { key: 'a', task, at: 1, past: false }), '결정 카드가 근거를 담아요.', 'the newest report says nothing: the first sentence');
  assert.equal(resultLine(board, { key: 'a:0', task, at: 1, past: true, report: 'old' }), '예전 결론 한 줄', 'an earlier result reads the report it named then');
  assert.equal(resultLine({ reports: [] }, { key: 'a', task: { ...task, summary: '가'.repeat(300) }, at: 1, past: false }).length, 160);
});
test('답이나 글을 받은 오케스트레이터가 아직 처리 중이면 끝난 일도 진행 중이고, 새 결과로 올라오지 않는다', () => {
  // 서버가 following으로 알린 일: 끝난 일(병합 질문에 답한 뒤 병합 중, 결과에 다시 해 달라고 쓴 뒤)도 끝남이 아니다
  assert.equal(subState(task('a', 'done', { following: true }), []), 'work');
  assert.equal(subState(task('a', 'done', { following: true }), [runner('r')]), 'work');
  assert.equal(subState(task('a', 'waiting', { following: true }), []), 'work', '이유 없는 대기로 보이던 일도');
  // 처리가 끝나면(following이 사라지면) 있던 대로: 끝난 일은 끝남
  assert.equal(subState(task('a', 'done', {}), []), 'done');
  // 사용자가 다시 결정할 것이 생기면 그것이 먼저, 실패는 그대로
  assert.equal(subState(task('a', 'done', { following: true }), [], 1), 'ask');
  // 실패로 끝난 일도 이제 결과일 뿐이라, 처리 중이면 진행 중이고 아니면 끝남이다(문제 상태는 없다)
  assert.equal(subState(task('a', 'failed', { following: true }), []), 'work');
  assert.equal(subState(task('a', 'failed', {}), []), 'done');
  const topics = buildTopics(board([task('a', 'done', { closedAt: T + 5, updatedAt: T + 5, following: true }), task('b', 'done', { closedAt: T + 5, updatedAt: T + 5 })]), [], { base: T });
  assert.deepEqual(topics.flatMap(topic => topic.fresh.map(item => item.id)), ['b'], '처리 중인 일은 새 결과가 아니다');
});

test('finished steps are seen at once: out of the counts and the list, kept in the data; only what is left shows', () => {
  const task = (id, over) => ({ id, title: id, status: 'done', steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 1, ...over });
  const old = task('a', { createdAt: 1, steps: Array.from({ length: 50 }, (_, i) => ({ text: `옛 ${i}`, state: i % 7 ? 'done' : 'skipped' })) });
  const unread = task('c', { createdAt: 2, steps: [{ text: '새로 끝남', state: 'done' }] });
  const open = task('b', { createdAt: 3, status: 'active', steps: [{ text: '옛 끝남', state: 'done' }, { text: '지금', state: 'doing' }, { text: '다음', state: 'todo' }] });
  const steps = stepsOf({ subs: [{ task: old }, { task: unread }, { task: open }], fresh: [unread] });
  assert.equal(steps.length, 54, 'nothing is dropped');
  assert.equal(steps.filter(step => step.seen).length, 52, 'every done or skipped step, checked result or not');
  assert.deepEqual(roundOf(steps).map(step => step.text), ['지금', '다음']);
  assert.deepEqual(workAt(roundOf(steps)), { now: { at: 1, total: 2, text: '지금' }, done: 0, total: 2 });
});

// The real case (2026-12-11, task f6f04f60): an open task with two steps to do, its orchestrator's turn over, one resting runner whose "blocked" report was
// answered an hour earlier and one that reported done. The stale report alone made the line 진행 중.
test('서버가 멈췄다고 한 열린 작업은 진행 중이 아니다: 러너의 옛 멈춤 보고가 남아 있어도 대기로 세고 멈춤이라고 말한다', async () => {
  const { stoppedTask, STOPPED } = await import('../apps/web/src/orchestration/topics.ts');
  const steps = [{ text: '저장·표시 검증', state: 'done' }, { text: '내·외부 상세 구조도와 시안 확정', state: 'todo' }, { text: '모두 갖춰진 뒤 시공', state: 'todo' }];
  const a = runner('6d8d2c20', { report: { status: 'blocked', summary: '저장 실패 원인은 못 찾음', at: T - 3_900_000 }, lastTurnAt: T - 3_900_000 }), b = runner('36d5b945', { report: { status: 'done', summary: '3-3 다시 그림', at: T - 60_000 }, lastTurnAt: T - 60_000 });
  const lobby = more => task('f6f04f60', 'active', { steps, runnerIds: [a.id, b.id], updatedAt: T, ...more });
  // What the board said before the server marked it: in progress.
  assert.equal(subState(lobby(), [a, b]), 'work');
  assert.equal(subState(lobby({ idle: true }), [a, b]), 'wait');
  const [topic] = buildTopics(board([lobby({ idle: true })], [a, b]));
  assert.deepEqual([topic.counts.work, topic.counts.wait, topic.rank], [0, 1, 4], '진행 중으로 세지 않는다');
  assert.equal(stoppedTask(topic.subs[0].task), true);
  assert.match(STOPPED.label, /멈춤/);
  // What waits on the user comes first, and a task the orchestrator is taking up or one that is closed is not stopped.
  assert.equal(subState(lobby({ idle: true }), [a, b], 1), 'ask');
  assert.equal(stoppedTask(lobby({ idle: true, following: true })), false);
  assert.equal(stoppedTask(task('x', 'done', { idle: true })), false);
  assert.equal(stoppedTask(lobby()), false);
});

test('질문 목록은 내 차례에서 질문만 고르고 나중으로 미룬 것을 아래에 둔다', () => {
  const topics = buildTopics(board([task('a', 'active', { runnerIds: ['r1'] }), task('c', 'done', { closedAt: T + 9 })], [runner('r1')]), []);
  const turns = buildTurns(topics, [{ id: 'q1', runnerId: 'r1', at: T + 1 }, { id: 'q2', runnerId: null, at: T + 2 }], [{ id: 'v1', runnerId: 'r1', at: T + 3 }], new Set(['a:q1']));
  assert.ok(turns.some(turn => turn.t === 'review'));
  assert.deepEqual(asksOf(turns).map(turn => turn.key), ['a:q2', 'v:v1', 'a:q1']);
  assert.deepEqual(asksOf([]), []);
});
