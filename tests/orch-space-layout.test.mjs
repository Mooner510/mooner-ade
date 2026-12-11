import test from 'node:test';
import assert from 'node:assert/strict';
import { arrange, bayHeight, coreGrow, titleHeight, displayHeight, lightsHeight, columnFor, listHeight, nominalHeight, perColumn, plan, rackHeight, roundPath, settle, wires, BUS, CORE_H, CORE_ID, CORE_W, GUTTER, LINE, OVER, PORT_Y, REACH, ROW_GAP, ROWS, SLIM_GAP, SLIM_H, TRUNK, UNIT_W } from '../apps/web/src/orchestration/space-layout.ts';
import { buildRacks, runnerNumbers, settledRack } from '../apps/web/src/orchestration/space-racks.ts';
import { fitTitle, wrapLines } from '../apps/web/src/orchestration/space-text.ts';
import { buildTopics, buildTurns, withTurns } from '../apps/web/src/orchestration/topics.ts';

const slot = (id, side, h = 120, slim = false, group = 'a') => ({ id, side, h, group, ...(slim && { slim }) });
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const points = d => [...d.matchAll(/(?:M|L|Q[-\d.]+,[-\d.]+ )([-\d.]+),([-\d.]+)/g)].map(match => ({ x: Number(match[1]), y: Number(match[2]) }));

// 러너 r1~r3(r3은 맡은 일 없음)과 작업들: t0은 r1이 끝낸 일(보관된 결과에만 r1이 남음), t4는 r2가 보고서를 쓴 일, t3은 아무도 맡지 않은 일.
const runner = (id, startedAt, taskId, more = {}) => ({ id, title: `${id} 채팅`, task: '', state: 'live', status: 'idle', agent: 'claude', model: null, effort: null, projectId: 'p', chatId: id, root: `/w/${id}-repo`, cwd: '/w', turns: 1, costUsd: 0, startedAt, ...(taskId && { taskId }), ...more });
const task = (id, status, runnerIds, more = {}) => ({ id, title: `작업 ${id}`, status, steps: [{ text: '하기', state: status === 'done' ? 'done' : 'doing' }], runnerIds, reportIds: [], createdAt: Number(id.slice(1)), updatedAt: 100 + Number(id.slice(1)), ...(status === 'done' && { closedAt: 200 + Number(id.slice(1)), summary: '끝냈어요' }), ...more });
const board = (change = {}) => ({ id: 'o', rev: 1, projects: [], claims: [], stops: [], decisions: [], totals: { costUsd: 0, turns: 0 }, unread: { reports: [], tasks: [] },
  runners: [runner('r1', 1, 't1'), runner('r2', 2, 't2'), runner('r3', 3)],
  tasks: [task('t0', 'done', [], { results: [{ at: 1, status: 'done', runnerIds: ['r1'] }] }), task('t1', 'active', ['r1']), task('t2', 'active', ['r2']), task('t3', 'waiting', []), task('t4', 'done', [])],
  reports: [{ id: 'p4', taskId: 't4', title: '보고', by: { kind: 'runner', id: 'r2', title: 'r2' }, createdAt: 1, updatedAt: 1, blocks: 1 }],
  queue: [{ id: 'q1', status: 'waiting', dueAt: 5, tool: 'runner_send', target: 'r1', taskId: 't1', note: '테스트도 돌려 줘' }], ...change });
// 화면과 같은 순서: 주제 → 카드 → 랙 → 높이 → 좌우 → 줄 세우기 → 좌표.
function layout(shown, { asks = [], crowded = false } = {}) {
  const unread = new Set(shown.unread.tasks), base = buildTopics(shown, [], { unread, asks: new Map(asks.map(ask => [ask.runnerId, 1])) }), topics = withTurns(base, buildTurns(base, asks, []));
  const flow = buildRacks(shown, topics), sized = flow.racks.map(rack => ({ id: rack.id, born: rack.born, h: rackHeight({ crowded, work: Boolean(rack.current), steps: Boolean(rack.current?.task.steps.length), keys: Boolean(rack.current?.turn), lines: Math.min(rack.items.length, crowded ? 1 : 3) }), ...(settledRack(rack) && { settled: true }) })), queued = flow.jobs.length + flow.waiting.length;
  const slots = plan(sized, crowded, { ...(queued && { queue: listHeight(Math.min(6, queued)) }), ...(flow.ended.length && { done: listHeight(Math.min(3, flow.ended.length)) }), ...(flow.retired.length && { retired: listHeight(0) }) });
  return { ...flow, slots, at: arrange(slots, CORE_H, columnFor(slots, CORE_H, { w: 1800, h: 1000 })) };
}

test('랙 높이는 담은 것에 맞춘다: 각인 머리줄·이름판·표시창(단계 점·출력 줄은 있을 때만)·버튼 줄·베이 수', () => {
  const base = 2 + 34 + 20 + 16 + 6, frame = 14 + 18 + 16;
  assert.equal(rackHeight({ crowded: false, work: false, lines: 0 }), base + frame + 18);
  assert.equal(rackHeight({ crowded: false, work: true, lines: 0 }), base + frame + 22 + 18);
  assert.equal(rackHeight({ crowded: false, work: true, steps: true, out: true, keys: true, lines: 2 }), base + frame + 22 + 18 + 12 + 18 + 34 + 2 * LINE);
  assert.equal(rackHeight({ crowded: true, work: true, keys: true, lines: 1 }), base + frame + 22 + LINE);
  assert.equal(rackHeight({ crowded: true, work: true, out: true, lines: 0 }), base + frame + 22 + 18);
  assert.equal(displayHeight({ crowded: false, work: false, out: true, lines: 0 }), frame + 18 + 18);
  assert.equal(listHeight(3), 2 + 34 + 3 * LINE + 6);
  assert.equal(SLIM_H, 30);
  assert.equal(CORE_H, 2 + 30 + 20 + 132 + 28);
  assert.equal(lightsHeight(12), 2 + 34 + 30 + 8);
  assert.equal(lightsHeight(13), 2 + 34 + 2 * 30 + 8);
});

// 글자 하나가 10px인 가짜 자(공백도 10px): 화면 없이 줄 수를 센다.
const ruler = text => text.length * 10;
test('긴 제목은 띄어쓰기에서 두 줄까지 접고, 띄어쓰기 없는 긴 낱말만 글자 단위로 끊는다', () => {
  assert.equal(wrapLines('짧은 제목', 100, 'f', ruler), 1);
  assert.equal(wrapLines('로그인 오류 고치기 그리고 테스트', 100, 'f', ruler), 2);
  assert.equal(wrapLines('하나 둘 셋 넷 다섯 여섯 일곱 여덟 아홉 열 열하나 열둘', 50, 'f', ruler), 2, '두 줄을 넘으면 두 줄(나머지는 말줄임)');
  assert.equal(wrapLines('apps/web/src/auth', 100, 'f', ruler), 2, '17글자 낱말은 10글자에서 끊긴다');
  assert.equal(wrapLines('고치기 apps/web/src', 100, 'f', ruler), 2, '안 들어가는 낱말은 먼저 다음 줄로 간다');
});

test('제목과 상태 묶음이 한 줄에 들어가면 그대로, 아니면 제목을 접고 묶음은 아래 줄로', () => {
  assert.deepEqual(fitTitle('짧은 제목', 200, 50, 'f', ruler), {});
  assert.deepEqual(fitTitle('조금 더 긴 작업 제목', 150, 50, 'f', ruler), { wrap: 1, under: true });
  assert.deepEqual(fitTitle('아주 긴 작업 제목이라서 한 줄에 다 안 들어감', 150, 50, 'f', ruler), { wrap: 2, under: true });
  assert.deepEqual(fitTitle('아주 긴 작업 제목이라서 한 줄에 다 안 들어감', 150, 0, 'f', ruler), { wrap: 2 });
});

test('접은 제목만큼 베이·표시창·오케스트레이터가 늘어나고, 한 줄이면 그대로다', () => {
  assert.equal(bayHeight(), 26);
  assert.equal(bayHeight({ wrap: 2, under: true }), 2 + 6 + 2 * 18 + 22);
  assert.equal(bayHeight({ wrap: 1, under: true }), 2 + 6 + 18 + 22);
  assert.equal(titleHeight({}), 0);
  assert.equal(titleHeight({ wrap: 2 }), 2 * 20 + 2 - 22);
  const shape = { crowded: false, work: true, lines: 2 };
  assert.equal(rackHeight({ ...shape, title: 20, extra: 40 }), rackHeight(shape) + 60);
  assert.equal(displayHeight({ ...shape, title: 20 }), displayHeight(shape) + 20);
  assert.equal(listHeight(2, 30), listHeight(2) + 30);
  assert.equal(coreGrow([1, 1, 1]), 0);
  assert.equal(coreGrow([2, 1]), 0, '세 줄 자리에 들어간다');
  assert.equal(coreGrow([2, 2, 1]), 28);
});

test('오케스트레이터가 늘어나도 랙은 그대로이고 표시등 판만 내려간다', () => {
  const racks = [{ id: 'a', born: 1, h: 200 }], slots = plan(racks, false, { lights: lightsHeight(5) }), before = arrange(slots), after = arrange(slots, CORE_H, undefined, Infinity, undefined, 28);
  assert.deepEqual(after.a, before.a);
  assert.deepEqual(after[CORE_ID], before[CORE_ID]);
  assert.equal(after.lights.y, before.lights.y + 28);
});

test('러너 표시등 판은 열에 끼지 않고 오케스트레이터 바로 아래에 붙는다', () => {
  const racks = [{ id: 'a', born: 1, h: 200 }, { id: 'b', born: 2, h: 200 }], slots = plan(racks, false, { lights: lightsHeight(5) }), at = arrange(slots);
  assert.deepEqual(at.lights, { x: -CORE_W / 2, y: CORE_H / 2 + ROW_GAP });
  assert.equal(at.a.x, at.b.x);
  assert.ok(at.a.x > 0);
});

test('러너 번호: 만든 순서로 1부터, 종료되거나 쉬어도 번호가 그대로이고 당겨지지 않는다', () => {
  const all = [runner('r2', 20), runner('r1', 10), runner('r10', 20), runner('r3', 30, undefined, { state: 'archived' })];
  assert.deepEqual([...runnerNumbers(all)], [['r1', 1], ['r2', 2], ['r10', 3], ['r3', 4]]);
  const later = [...all.map(item => item.id === 'r2' ? { ...item, state: 'parked' } : item), runner('r4', 40)];
  assert.deepEqual([...runnerNumbers(later)].slice(0, 4), [['r1', 1], ['r2', 2], ['r10', 3], ['r3', 4]]);
  assert.equal(runnerNumbers(later).get('r4'), 5);
});

test('랙: 러너마다 지금 작업, 다음 지시, 화면에서 찾을 수 있는 지난 작업. 아무도 맡지 않은 일은 대기열로 모인다', () => {
  const { racks, waiting, ended } = layout(board());
  const by = Object.fromEntries(racks.map(rack => [rack.id, rack]));
  assert.deepEqual(racks.map(rack => rack.id), ['r1', 'r2', 'r3']);
  assert.equal(by.r1.current.task.id, 't1');
  assert.deepEqual(by.r1.items.map(item => item.kind === 'next' ? `next:${item.job.id}` : item.cell.task.id), ['next:q1', 't0']);
  assert.deepEqual(by.r2.items.map(item => item.cell.task.id), ['t4']);
  assert.equal(by.r3.current, undefined);
  assert.deepEqual(waiting.map(cell => cell.task.id), ['t3']);
  assert.deepEqual(ended.map(cell => cell.task.id), []);
});

test('자리 고정: 칸이 바뀌지 않는 상태 변화(진행 중·결정·새 결과)에서는 랙의 열과 순서가 그대로다', () => {
  const columnOf = at => Object.fromEntries(['r1', 'r2', 'r3'].map(id => [id, at[id].x])), orderOf = at => ['r1', 'r2', 'r3'].sort((a, b) => at[a].x - at[b].x || at[a].y - at[b].y);
  const before = layout(board()).at;
  const asked = layout(board(), { asks: [{ id: 'a1', runnerId: 'r1', taskId: 't1', at: 9 }] });
  assert.equal(asked.racks[0].current.state, 'need');
  assert.equal(asked.racks[0].mark, 'need');
  assert.deepEqual(columnOf(asked.at), columnOf(before)); assert.deepEqual(orderOf(asked.at), orderOf(before));
  const fresh = board(); fresh.tasks = fresh.tasks.map(item => item.id === 't1' ? { ...item, status: 'done', closedAt: 300, summary: '끝냈어요' } : item); fresh.unread = { reports: [], tasks: ['t1'] };
  const result = layout(fresh);
  assert.equal(result.racks[0].current.state, 'fresh');
  assert.equal(result.racks[0].current.turn?.t, 'review');
  assert.deepEqual(columnOf(result.at), columnOf(before)); assert.deepEqual(orderOf(result.at), orderOf(before));
  const working = board(); working.runners = working.runners.map(item => item.id === 'r1' ? { ...item, status: 'working' } : item);
  assert.equal(layout(working).racks[0].current.state, 'run');
});

// r1이 t1을 끝내고 쉬는 중: 결과를 확인하기 전과 후.
const rested = (read) => { const shown = board(); shown.runners = shown.runners.map(item => item.id === 'r1' ? { ...item, state: 'parked' } : item);
  shown.tasks = shown.tasks.map(item => item.id === 't1' ? { ...item, status: 'done', closedAt: 300, summary: '끝냈어요' } : item); shown.queue = []; shown.unread = { reports: [], tasks: read ? [] : ['t1'] }; return shown; };
test('다 완료된 러너: 쉬는 중이고 확인할 것·남은 일·열린 작업이 없을 때만', () => {
  const of = (shown, id = 'r1') => settledRack(layout(shown).racks.find(rack => rack.id === id));
  assert.equal(of(rested(true)), true, '쉬고, 결과도 확인함');
  assert.equal(of(rested(false)), false, '쉬지만 새 결과가 남음');
  assert.equal(of(board()), false, '쉬지 않음');
  const open = rested(true); open.tasks = open.tasks.map(item => item.id === 't1' ? { ...item, status: 'active', closedAt: undefined } : item);
  assert.equal(of(open), false, '지금 작업이 열려 있음');
  const next = rested(true); next.queue = [{ id: 'q1', status: 'waiting', dueAt: 5, tool: 'runner_send', target: 'r1', note: '이어서' }];
  assert.equal(of(next), false, '다음 베이(예약 메시지)가 있음');
  const after = rested(true); after.tasks = [...after.tasks, task('t9', 'waiting', [], { nextRunner: 'r1' })];
  assert.equal(of(after), false, '다음 베이(이어서 맡을 작업)가 있음');
  // A failure reported after its task closed still stands; one the task closed after (t1 closed at 300) was dealt with (space-racks.ts stopOver).
  for (const more of [{ approvals: 1 }, { asked: '지워도 될까요' }, { loginRequired: true }, { report: { status: 'failed', at: 301 } }]) {
    const shown = rested(true); shown.runners = shown.runners.map(item => item.id === 'r1' ? { ...item, ...more } : item);
    assert.equal(of(shown), false, JSON.stringify(more));
  }
  const dealt = rested(true); dealt.runners = dealt.runners.map(item => item.id === 'r1' ? { ...item, report: { status: 'failed', at: 1 } } : item);
  assert.equal(of(dealt), true, '실패 보고 뒤에 작업이 닫힘');
});

test('칸: 끝나지 않은 러너가 오케스트레이터 윗선부터, 다 완료된 러너는 그 아래 칸에 번호 순서로', () => {
  const before = layout(rested(false)).at, after = layout(rested(true)).at;
  // 확인 전에는 r1이 진행 칸 맨 위.
  assert.ok(before.r1.y < before.r2.y && before.r2.y < before.r3.y);
  // 확인하면 r1만 아래 완료 칸으로 가고, 진행 칸은 r2·r3 순서 그대로 위로 당겨진다.
  assert.equal(after.r2.y, -CORE_H / 2);
  assert.ok(after.r2.y < after.r3.y && after.r3.y < after.r1.y);
  assert.equal(after.r1.x, after.r2.x);
  // 오케스트레이터에 더 가까운 쪽(윗선에서 시작하는 쪽)이 진행 칸이다.
  const dist = id => Math.abs(after[id].y - after[CORE_ID].y);
  assert.ok(dist('r2') < dist('r1') && dist('r3') < dist('r1'));
});

test('러너 하나가 칸을 옮겨도 다른 칸의 랙 순서는 그대로', () => {
  const racks = Array.from({ length: 6 }, (_, index) => ({ id: `r${index}`, born: index, h: 200, ...(index >= 4 && { settled: true }) }));
  const orderIn = (at, ids) => [...ids].sort((a, b) => at[a].x - at[b].x || at[a].y - at[b].y);
  const before = arrange(plan(racks, false, { retired: 30 }), CORE_H, 2000), moved = arrange(plan(racks.map(rack => rack.id === 'r1' ? { ...rack, settled: true } : rack), false, { retired: 30 }), CORE_H, 2000);
  assert.deepEqual(orderIn(moved, ['r0', 'r2', 'r3']), ['r0', 'r2', 'r3']);
  assert.deepEqual(orderIn(moved, ['r1', 'r4', 'r5']), ['r1', 'r4', 'r5'], '완료 칸 안에서도 번호 순서');
  assert.ok(Math.min(moved.r1.y, moved.r4.y) > moved.r3.y, '완료 칸은 진행 칸 아래');
  assert.ok(moved.retired.y > moved.r5.y, '종료된 러너 줄은 완료 칸 맨 아래');
  assert.ok(before.retired.y > before.r5.y);
});

test('위 랙의 높이가 바뀌면 같은 열의 아래 랙만 그만큼 밀리고 다른 열과 오케스트레이터는 그대로', () => {
  const room = { w: 1100, h: 650 }, rack = (id, born, h) => ({ id, born, h });
  const place = first => { const racks = Array.from({ length: 12 }, (_, index) => rack(`r${index}`, index, index === 0 ? first : 140)); const slots = plan(racks, true); const columnH = columnFor(slots, CORE_H, room); return arrange(slots, CORE_H, columnH, 2, perColumn(columnH, true)); };
  const a = place(140), b = place(200), first = a.r0.x;
  for (let index = 0; index < 12; index++) {
    const id = `r${index}`;
    assert.equal(b[id].x, a[id].x, `${id} stays in its column`);
    assert.equal(b[id].y - a[id].y, index > 0 && a[id].x === first ? 60 : 0, `${id} moves only when it is under r0`);
  }
  assert.deepEqual(b[CORE_ID], a[CORE_ID]);
  assert.ok(new Set(Object.keys(a).filter(id => id.startsWith('r')).map(id => a[id].x)).size === 2);
});

test('러너가 새 작업으로 옮기면 그 랙 안만 바뀌고(새 작업이 위, 이전 작업이 지난 줄) 다른 랙 좌표는 그대로다', () => {
  const before = layout(board());
  const moved = board(); moved.runners = moved.runners.map(item => item.id === 'r1' ? { ...item, taskId: 't5' } : item);
  moved.tasks = [...moved.tasks.map(item => item.id === 't1' ? { ...item, status: 'done', runnerIds: [], closedAt: 400, results: [{ at: 400, status: 'done', runnerIds: ['r1'] }] } : item), task('t5', 'active', ['r1'])];
  const after = layout(moved);
  assert.equal(after.racks[0].current.task.id, 't5');
  assert.deepEqual(after.racks[0].items.filter(item => item.kind === 'cell').map(item => item.cell.task.id), ['t1', 't0']);
  for (const id of ['r1', 'r2', 'r3']) assert.equal(after.at[id].x, before.at[id].x);
});

test('작업 하나를 러너 둘이 맡으면 두 랙에 다 나오고, 버튼은 처음 랙에만, 두 번째 랙에는 함께 표시', () => {
  const shared = board(); shared.runners = shared.runners.map(item => item.id === 'r3' ? { ...item, taskId: 't2' } : item);
  shared.tasks = shared.tasks.map(item => item.id === 't2' ? { ...item, runnerIds: ['r2', 'r3'], status: 'done', closedAt: 300 } : item); shared.unread = { reports: [], tasks: ['t2'] };
  const { racks } = layout(shared), [, r2, r3] = racks;
  assert.equal(r2.current.task.id, 't2'); assert.equal(r3.current.task.id, 't2');
  assert.equal(r2.current.owner, true); assert.equal(r2.current.shared, false); assert.ok(r2.current.turn);
  assert.equal(r3.current.owner, false); assert.equal(r3.current.shared, true); assert.equal(r3.current.turn, undefined);
  assert.equal(r3.mark, undefined);
});

test('위치가 뜻이다: 대기열과 끝난 작업은 왼쪽, 러너 랙은 모두 오른쪽에 만든 순서로, 종료된 러너는 랙 아래 한 줄', () => {
  const shown = board(); shown.runners = [...shown.runners, runner('r9', 9, undefined, { state: 'archived' }), runner('r8', 8, undefined, { detached: true })];
  shown.queue = [...shown.queue, { id: 'q2', status: 'waiting', dueAt: 9, tool: 'runner_start', target: '/w/app', note: '새 러너', slot: true }, { id: 'q3', status: 'failed', dueAt: 9, tool: 'runner_start', target: '/w/app', note: '실패' }];
  const { racks, jobs, retired, slots, at } = layout(shown);
  assert.deepEqual(racks.map(rack => rack.id), ['r1', 'r2', 'r3']);
  assert.deepEqual(retired.map(item => item.id).sort(), ['r8', 'r9']);
  assert.deepEqual(jobs.map(job => job.id), ['q2', 'q3']);
  for (const rack of racks) assert.ok(at[rack.id].x > 0, `${rack.id} on the right`);
  assert.ok(at.queue.x + UNIT_W < at[CORE_ID].x, 'the queue on the left');
  assert.equal(at.retired.x, at.r1.x);
  assert.ok(at.retired.y > at.r1.y);
  assert.ok(slots.find(slot => slot.id === 'queue').pile);
});

test('상태: 결정·직접 할 일은 주황, 오류로 기다리는 작업과 멈춘 러너는 따로(멈춤), 쉬는 러너도 자리를 지킨다', () => {
  const before = layout(board()).at, shown = board();
  shown.tasks = shown.tasks.map(item => item.id === 't1' ? { ...item, status: 'waiting', blockedOn: { kind: 'user_action', what: '로그인', since: 1 } } : item.id === 't2' ? { ...item, status: 'waiting', blockedOn: { kind: 'error', what: '테스트 실패', since: 1 } } : item);
  shown.runners = shown.runners.map(item => item.id === 'r3' ? { ...item, state: 'parked' } : item);
  const after = layout(shown);
  assert.equal(after.racks[0].current.state, 'need');
  assert.equal(after.racks[1].current.state, 'stop');
  assert.equal(after.racks[1].mark, 'stop');
  for (const id of ['r1', 'r2', 'r3']) assert.equal(after.at[id].x, before[id].x);
});

test('배치: 오케스트레이터가 가운데, 양쪽 열이 같은 거리에 서고, 열마다 오케스트레이터 윗선에서 시작한다', () => {
  const slots = [slot('a', 'left'), slot('b', 'left', 90), slot('c', 'right', 160), slot('d', 'right'), slot('e', 'right', 80)], at = arrange(slots);
  assert.deepEqual(at[CORE_ID], { x: -CORE_W / 2, y: -CORE_H / 2 });
  assert.equal(at.c.x, CORE_W / 2 + REACH);
  assert.equal(at.a.x + UNIT_W, -(CORE_W / 2 + REACH));
  assert.equal(at.a.x, at.b.x);
  assert.equal(at.b.y, at.a.y + 120 + ROW_GAP);
  assert.equal(at.d.y, at.c.y + 160 + ROW_GAP);
  assert.equal(at.a.y, -CORE_H / 2);
  assert.equal(at.c.y, -CORE_H / 2);
});

test('작은 노드는 같은 상태끼리만 가까이 쌓이고, 상태가 바뀌는 곳은 띄운다', () => {
  const at = arrange([slot('a', 'right', 30, true, 'run'), slot('b', 'right', 30, true, 'run'), slot('c', 'right', 30, true, 'done'), slot('d', 'right', 30, true, 'done'), slot('e', 'right', 120, false, 'done')]);
  assert.equal(at.b.y - at.a.y, 30 + SLIM_GAP);
  assert.equal(at.c.y - at.b.y, 30 + ROW_GAP);
  assert.equal(at.d.y - at.c.y, 30 + SLIM_GAP);
  assert.equal(at.e.y - at.d.y, 30 + ROW_GAP);
});

test('배치(많을 때): 넘치면 같은 순서로 바깥 열에 이어지고, 모든 열이 같은 윗선에서 시작하고, 겹치지 않는다', () => {
  const slots = Array.from({ length: 40 }, (_, index) => index < 12 ? slot(`n${index}`, index % 2 ? 'left' : 'right', 150) : slot(`n${index}`, index % 2 ? 'left' : 'right', 30, true)), at = arrange(slots);
  const boxes = slots.map(item => ({ id: item.id, ...at[item.id], w: UNIT_W, h: item.h }));
  const xs = [...new Set(boxes.map(box => box.x))];
  assert.ok(xs.length >= 4);
  for (const x of xs) { const column = boxes.filter(box => box.x === x); assert.equal(Math.min(...column.map(box => box.y)), -CORE_H / 2, 'a column starts at the top'); }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(boxes[i], boxes[j]), `${boxes[i].id} and ${boxes[j].id} overlap`);
  assert.equal(at.n0.x, CORE_W / 2 + REACH);
  assert.ok(xs.includes(CORE_W / 2 + REACH + UNIT_W + GUTTER));
  // the order goes down a column, then on to the next one out
  const right = slots.filter(item => item.side === 'right').map(item => at[item.id]);
  for (let index = 1; index < right.length; index++) assert.ok(right[index].x > right[index - 1].x || (right[index].x === right[index - 1].x && right[index].y > right[index - 1].y));
  // no wire runs through a unit: the far columns are reached over the top or under the bottom
  const core = { ...at[CORE_ID], w: CORE_W, h: CORE_H };
  for (const wire of wires(core, boxes)) {
    const path = points(wire.d);
    for (let index = 1; index < path.length; index++) {
      const a = path[index - 1], b = path[index], run = { x: Math.min(a.x, b.x) + 0.5, y: Math.min(a.y, b.y) + 0.5, w: Math.max(0.1, Math.abs(a.x - b.x) - 1), h: Math.max(0.1, Math.abs(a.y - b.y) - 1) };
      for (const box of boxes) assert.ok(!overlap(run, box), `the wire to ${wire.id} crosses ${box.id}`);
    }
  }
});

test('더미는 바깥 열로 넘어가지 않고 첫 열의 작업 아래에 붙는다', () => {
  const live = Array.from({ length: 8 }, (_, index) => slot(`w${index}`, 'left', 150, false, 'live'));
  const at = arrange([...live, { id: 'idle', side: 'left', h: 134, group: 'idle', pile: true }, { id: 'd', side: 'right', h: 30, slim: true, group: 'done', pile: true }]);
  const first = -(CORE_W / 2 + REACH) - UNIT_W;
  assert.ok(new Set(live.map(item => at[item.id].x)).size > 1, 'the work takes two columns');
  assert.equal(at.idle.x, first);
  const lowest = Math.max(...live.filter(item => at[item.id].x === first).map(item => at[item.id].y + 150));
  assert.equal(at.idle.y, lowest + ROW_GAP);
  assert.equal(at.d.x, CORE_W / 2 + REACH);
});

test('열: 한 화면에 들어오면 한 열, 아니면 두 열까지이고 두 열 높이를 고르게(번호 순서대로 앞이 첫 열)', () => {
  const room = { w: 1100, h: 650 }, rackH = nominalHeight(true);
  const layoutOf = count => {
    const racks = Array.from({ length: count }, (_, index) => ({ id: `r${index}`, born: index, h: rackH }));
    const slots = plan(racks, true, { queue: listHeight(6) }), columnH = columnFor(slots, CORE_H, room), at = arrange(slots, CORE_H, columnH, 2, perColumn(columnH, true));
    return { at, racks, columns: [...new Set(racks.map(rack => at[rack.id].x))] };
  };
  for (let count = 1; count <= 30; count++) {
    const { at, racks, columns } = layoutOf(count);
    assert.ok(columns.length <= 2);
    if (columns.length < 2) continue;
    const xs = Object.entries(at).map(([id, point]) => [point.x, point.x + (id === CORE_ID ? CORE_W : UNIT_W)]).flat();
    assert.ok((Math.max(...xs) - Math.min(...xs)) * 0.75 <= room.w, 'two columns are not cut at 0.75');
    const bottom = x => Math.max(...racks.filter(rack => at[rack.id].x === x).map(rack => at[rack.id].y + rack.h));
    assert.ok(Math.abs(bottom(columns[0]) - bottom(columns[1])) <= rackH + SLIM_GAP, `even columns at ${count}`);
    const first = racks.filter(rack => at[rack.id].x === Math.min(...columns)).map(rack => rack.born);
    assert.ok(Math.max(...first) < Math.min(...racks.filter(rack => !first.includes(rack.born)).map(rack => rack.born)), 'the first column holds the first numbers');
  }
  assert.equal(layoutOf(30).columns.length, 2);
});

test('높이가 서로 다른 랙 6대(끝난 러너 칸)도 첫 열 아래가 비지 않게 나누고, 조금 바뀐 높이로는 열을 옮기지 않는다', () => {
  const heights = [420, 180, 260, 200, 240, 300], racks = heights.map((h, index) => ({ id: `r${index}`, born: index, h, settled: true }));
  const splits = {}, at = arrange(plan(racks, false, { retired: 30 }), CORE_H, 900, 2, undefined, 0, splits);
  const xs = [...new Set(racks.map(rack => at[rack.id].x))].sort((a, b) => a - b);
  assert.equal(xs.length, 2);
  const bottom = x => Math.max(...[...racks, { id: 'retired', h: 30 }].filter(item => at[item.id].x === x).map(item => at[item.id].y + item.h));
  assert.ok(Math.abs(bottom(xs[0]) - bottom(xs[1])) <= Math.max(...heights), `${bottom(xs[0])} vs ${bottom(xs[1])}`);
  const column = point => xs.indexOf(point.x), before = racks.map(rack => column(at[rack.id]));
  const nudged = arrange(plan(racks.map(rack => rack.id === 'r1' ? { ...rack, h: rack.h + 30 } : rack), false, { retired: 30 }), CORE_H, 900, 2, undefined, 0, splits);
  assert.deepEqual(racks.map(rack => column(nudged[rack.id])), before, '작은 높이 변화로는 나눔 지점이 그대로');
});

test('옮긴 노드는 그 자리에 두고, 그 위에 놓일 노드만 아래로 비킨다', () => {
  const sizes = { a: { w: 288, h: 100 }, b: { w: 288, h: 100 }, c: { w: 288, h: 100 }, far: { w: 288, h: 100 } };
  const placed = { a: { x: 0, y: 0 }, b: { x: 0, y: 124 }, c: { x: 0, y: 248 }, far: { x: 600, y: 0 } };
  assert.equal(settle(placed, sizes, {}), placed);
  // `c` was dropped on `a`: `a` moves under it, and `b` under `a`
  const out = settle(placed, sizes, { c: { x: 16, y: 40 } });
  assert.deepEqual(out.c, { x: 16, y: 40 });
  assert.deepEqual(out.a, { x: 0, y: 152 });
  assert.deepEqual(out.b, { x: 0, y: 264 });
  assert.deepEqual(out.far, { x: 600, y: 0 });
  const boxes = Object.entries(out).map(([id, at]) => ({ ...at, ...sizes[id] }));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(boxes[i], boxes[j]));
  // a place kept for a unit that is gone moves nothing
  assert.equal(settle(placed, sizes, { gone: { x: 0, y: 0 } }), placed);
});

test('선은 직각으로만 꺾이고 모서리만 둥글다', () => {
  assert.equal(roundPath([{ x: 0, y: 0 }, { x: 50, y: 0 }]), 'M0,0 L50,0');
  const d = roundPath([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 80 }, { x: 120, y: 80 }]);
  assert.equal(d, 'M0,0 L40,0 Q50,0 50,10 L50,70 Q50,80 60,80 L120,80');
  // a short run never gets a corner larger than half of it
  assert.equal(roundPath([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 6 }, { x: 120, y: 6 }]), 'M0,0 L47,0 Q50,0 50,3 L50,3 Q50,6 53,6 L120,6');
  assert.ok(!/[CSAT]/.test(d));
});

test('선: 단자는 오케스트레이터 좌우에 하나씩, 한 줄기로 나가 각 노드의 머리줄 높이에서 갈라진다', () => {
  const core = { x: -148, y: -92, w: 296, h: 184 }, y1 = -92 + PORT_Y;
  const units = [{ id: 'r1', x: 252, y: -300, w: 300, h: 150 }, { id: 'r2', x: 252, y: -92, w: 300, h: 150 }, { id: 'r3', x: 252, y: 200, w: 300, h: 30 }, { id: 'l1', x: -552, y: -40, w: 300, h: 100 }, { id: 'far', x: 600, y: 100, w: 300, h: 30 }];
  const out = wires(core, units), by = Object.fromEntries(out.map(wire => [wire.id, wire]));
  assert.deepEqual(out.map(wire => wire.side), ['right', 'right', 'right', 'left', 'right']);
  for (const wire of out) assert.deepEqual(wire.from, { x: wire.side === 'left' ? -148 : 148, y: y1 });
  assert.deepEqual(by.r1.to, { x: 252, y: -300 + PORT_Y });
  // a unit level with the orchestrator is reached by one straight run
  assert.equal(by.r2.d, `M148,${y1} L252,${y1}`);
  // the first column turns off the trunk a fixed step out; a far column just before itself
  assert.deepEqual(points(by.r1.d)[1], { x: 148 + TRUNK - 10, y: y1 });
  assert.deepEqual(points(by.r3.d)[1], { x: 148 + TRUNK - 10, y: y1 });
  // a far column is reached over the top of every unit of the side, and down just before the column
  const far = points(by.far.d), top = -300 - OVER;
  assert.deepEqual(far[1], { x: 148 + TRUNK - 10, y: y1 });
  assert.ok(far.some(point => point.y === top && point.x > 148 + TRUNK) && far.some(point => point.x === 600 - BUS && point.y > top));
  assert.ok(far.every(point => point.y >= top));
});

test('옮긴 노드가 평소의 길을 막으면 선이 그 노드를 지나지 않는 길로 돌아간다', () => {
  const core = { x: -148, y: -92, w: 296, h: 184 }, target = { id: 'a', x: 252, y: 200, w: 300, h: 100 };
  const usual = points(wires(core, [target])[0].d);
  assert.deepEqual(usual[1], { x: 148 + TRUNK - 10, y: -92 + PORT_Y });
  // a unit dropped on the riser, between the trunk and the target's height
  const moved = { id: 'm', x: -60, y: 100, w: 300, h: 90 }, path = points(wires(core, [target], [target, moved])[0].d);
  for (let index = 1; index < path.length; index++) {
    const a = path[index - 1], b = path[index], run = { x: Math.min(a.x, b.x) + 0.5, y: Math.min(a.y, b.y) + 0.5, w: Math.max(0.1, Math.abs(a.x - b.x) - 1), h: Math.max(0.1, Math.abs(a.y - b.y) - 1) };
    assert.ok(!overlap(run, moved), 'the wire runs through the unit that was moved');
  }
  assert.deepEqual(path.at(-1), { x: 252, y: 200 + PORT_Y });
});
