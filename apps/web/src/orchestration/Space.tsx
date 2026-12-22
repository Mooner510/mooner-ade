// The orchestration mode's screen as a canvas ("스페이스"), laid out so that a place means something: on the left what has not started yet (the queue), in the
// middle the orchestrator, on the right a rack for each runner (its head the runner, its big cell the work it holds now, thin lines what is next and what it
// did before), above a bar of what waits on the user, most urgent first. Right-angled wires join them; a short light runs out along a wire while the runner's
// work goes on, and back in the colour of what waits on the user. The states and words are the list's own (Board.tsx, TopicParts.tsx, topics.ts); what each
// rack holds is space-racks.ts, the geometry space-layout.ts. A piece of work pressed opens beside the canvas (OrchestrationView.tsx).
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Background, BackgroundVariant, ControlButton, Controls, ReactFlow, ReactFlowProvider, ViewportPortal, useNodesInitialized, useNodesState, useReactFlow, type Viewport } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { basename } from '../api';
import { Icon } from '../Icon';
import { money, restMark, runnerMark, stepState, tokens, WAIT_KIND } from './Board';
import { MOTION, reducedMotion } from './motion';
import { clock, queueAct, SpendStops, WINDOW } from './QueueList';
import { waitWords } from './TopicParts';
import { ActsContext, Unit, type Acts, type CellView, type CoreRow, type QueueLine, type RackView, type SpaceNode, type View } from './SpaceUnit';
import { runnerCounts } from './status-model';
import { retryBoard, type Board, type BoardJob, type BoardRunner, type OrchTask, type Orchestrator } from './store';
import type { useSeen } from './topics-data';
import { ago, roundOf, stepAt, stepWords, stepsOf, workAt, type Topic, type Turn } from './topics';
import { buildRacks, retiredRunner, runnerNumbers, settledRack, type Cell, type Item } from './space-racks';
import { arrange, bayHeight, SECTION_HEAD, SECTION_PAD, type Slot, coreGrow, displayHeight, columnFor, listHeight, perColumn, plan, rackHeight, rowsOf, settle, titleHeight, wires, BAY, CORE_H, CORE_SCREEN, CORE_ID, CORE_W, CROWD, DONE_ID, LIGHTS_ID, ROWS, lightsHeight, LINES_PAD, QUEUE_ID, RETIRED_ID, UNIT_W, type Point, type Rack, type UnitState } from './space-layout';
import { canvasMeasure, fitTitle, titleLines, type Measure } from './space-text';
import { can } from '../transport';
import './space.css';

const TONE: Record<string, UnitState | undefined> = { ask: 'need', work: 'run', fail: 'stop', done: 'done' };
const WORD: Record<UnitState, string> = { need: '결정', fresh: '새 결과', stop: '멈춤', run: '진행 중', wait: '대기', done: '끝남' };
// 웹이 받지 않는 서버의 기준값: 오류로 멈춘 작업이 내 결정으로 올라오는 시간(blocked.js STUCK.minutes), 응답 대기를 다시 확인하는 횟수(ledger.js BLOCKED.rechecks).
const STUCK_MIN = 30, RECHECKS = 6;
const NODE_TYPES = { unit: Unit };
// 오케스트레이터와 그 아래 표시등 판은 같은 폭, 나머지는 랙 폭.
const widthOf = (id: string) => id === CORE_ID || id === LIGHTS_ID ? CORE_W : UNIT_W;

// `items`: the pieces of work of a unit in the order the arrow keys go through them (the topic each opens, or the runner whose conversation it opens).
type Built = { id: string; view: View; state: UnitState; h: number; title: string; wired?: boolean; mark?: UnitState; items: { topicId?: string; taskId?: string; runnerId?: string; state?: UnitState; owner?: boolean }[] };
// What waits on the user, most urgent first (`kind`): a decision, something to do, a result to check, a runner or a piece of work that stopped.
export type Chip = { key: string; kind: 'need' | 'action' | 'fresh' | 'stop'; text: string; tip?: string; topicId?: string; taskId?: string; tab?: string; runnerId?: string; list?: boolean; spend?: boolean };
// 걸린 시간: 1분 단위, 한 시간이 넘으면 시간과 분, 하루가 넘으면 날.
function span(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000)), hours = Math.floor(minutes / 60);
  return minutes < 60 ? `${minutes}분` : hours < 24 ? `${hours}시간${minutes % 60 ? ` ${minutes % 60}분` : ''}` : `${Math.floor(hours / 24)}일`;
}
const until = (ms: number) => ms <= 0 ? '곧' : `${span(ms)} 뒤`;
// 딱지에는 한 시간이 넘으면 시간까지만: 줄 제목이 가려지지 않게.
const soon = (ms: number) => ms <= 0 ? '곧' : ms < 3_600_000 ? `${span(ms)} 뒤` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)}시간 뒤` : `${Math.round(ms / 86_400_000)}일 뒤`;
// 작업을 만든 때부터 잰다: 원장에는 러너가 그 작업을 시작한 때가 따로 없다.
function timeOf(task: OrchTask, state: UnitState, now: number) {
  if (task.closedAt && (state === 'done' || state === 'fresh')) return { time: `${span(task.closedAt - task.createdAt)} 걸림`, timeTip: `${ago(task.closedAt, now)} 끝남` };
  return { time: `${span(now - task.createdAt)}째`, timeTip: `${ago(task.createdAt, now)} 만듦` };
}
// Why a piece of work waits and what happens next and when (blocked.js): whose turn it is is in the colour.
function reasonOf(task: OrchTask, now: number): CellView['reason'] | undefined {
  const wait = task.blockedOn;
  if (!wait || (task.status !== 'waiting' && task.status !== 'active')) return undefined;
  const mark = WAIT_KIND[wait.kind], tip = [mark.tip, [wait.who, wait.what].filter(Boolean).join(': ')].filter(Boolean).join('\n');
  if (wait.kind === 'user_decision' || wait.kind === 'user_action') return { text: `${mark.label}: ${wait.what}`, short: mark.label, tone: 'need', tip };
  if (wait.kind === 'until_time') return { text: `${mark.label}: ${wait.recheckAt ? `${clock(wait.recheckAt, now)}에 다시 시작, ${until(wait.recheckAt - now)}` : wait.what}`, short: `${mark.label}${wait.recheckAt ? ` (${until(wait.recheckAt - now)})` : ''}`, tip };
  if (wait.kind === 'external') return { text: `${mark.label}: 확인 ${wait.checks ?? 0}/${RECHECKS}${wait.recheckAt ? `, 다음 확인 ${until(wait.recheckAt - now)}` : ''}`, short: `${mark.label}: 확인 ${wait.checks ?? 0}/${RECHECKS}`, tip };
  const left = until(wait.since + STUCK_MIN * 60_000 - now);
  return { text: `오류 처리 중, ${left} 내 결정으로`, short: `오류 처리 중 (${left})`, tone: 'stop', tip };
}
// Where a piece of work stands in a few words: the step it is on, else how it ended or what its runner last said.
function lineOf(task: OrchTask, state: UnitState, said?: string) {
  const step = stepAt(task), text = task.blockedOn && state !== 'done' && state !== 'fresh' ? waitWords(task.blockedOn) : step && state !== 'done' && state !== 'fresh' ? stepWords(step) : task.summary ?? said;
  return text?.split('\n')[0]?.trim() || undefined;
}
function cellView(cell: Cell, now: number, said?: string): CellView {
  const steps = cell.task.steps.length > 0 && cell.task.steps.length <= 24 ? cell.task.steps.map(step => stepState(step, cell.task.status)).map(state => state === 'doing' ? 'now' as const : state === 'done' || state === 'skipped' ? 'on' as const : '' as const) : [];
  const line = lineOf(cell.task, cell.state, said), reason = reasonOf(cell.task, now);
  return { key: cell.task.id, taskId: cell.task.id, ...(cell.topic && { topicId: cell.topic.id }), title: cell.task.title, state: cell.state, word: WORD[cell.state], ...(line && { line }), ...(reason && { reason }), steps, ...(cell.turn && { turn: cell.turn }), shared: cell.shared, owner: cell.owner, ...timeOf(cell.task, cell.state, now) };
}
const itemView = (item: Item, now: number): CellView => item.kind === 'cell' ? cellView(item.cell, now)
  : { key: `q:${item.job.id}`, ...(item.task && { taskId: item.task.id }), title: item.job.note || item.task?.title || '다음 지시', state: 'wait', word: '', steps: [], shared: false, next: true, time: clock(item.job.dueAt, now), timeTip: `${until(item.job.dueAt - now)} 보냄` };
// A unit's lines: the first few, the last of them saying how many more there are (`open`: every one of them).
function linesOf<T extends { more?: number }>(items: T[], rows: number, open: boolean): { lines: T[]; more: number } {
  const shown = open || items.length <= rows ? items : items.slice(0, rows), lines = [...shown], more = items.length - shown.length;
  if (more) lines[lines.length - 1] = { ...lines[lines.length - 1]!, more };
  return { lines, more };
}
// The runner's last output while it works, else why it stopped or what it asks (in the cell, where the buttons go when there are none).
// `line`: 러너의 출력 한 줄(일하는 중에는 지금 하는 일, space-racks.ts rack.line).
function outOf(runner: BoardRunner, tone: string, now: number, line?: string): CellView['out'] | undefined {
  const first = (text?: string) => text?.split('\n').find(line => line.trim())?.trim();
  if (tone === 'fail') return { text: `${first(runner.report?.summary) ?? '멈춤'}${runner.report ? `, ${until(runner.report.at + STUCK_MIN * 60_000 - now)} 내 결정으로` : ''}`, tone: 'stop' };
  if (runner.asked) return { text: first(runner.asked)!, tone: 'need' };
  if (runner.approvals) return { text: `승인 ${runner.approvals}건 기다림`, tone: 'need' };
  if (runner.loginRequired) return { text: '계정 로그인 필요', tone: 'need' };
  if (runner.status === 'working' && line) return { text: `› ${first(line)}`, mono: true };
  if (runner.state === 'live' && tone === 'rest') return { text: `지시 기다림 ${span(now - (runner.lastTurnAt ?? runner.startedAt))}째` };
  return undefined;
}
const QUEUE_ROWS = 6, DONE_ROWS = 3, NEXT_ROWS = 3;
const MEASURE = canvasMeasure();
// 에이전트 이름은 첫 글자만 대문자로(claude는 Claude).
const agentName = (agent: string) => agent.charAt(0).toUpperCase() + agent.slice(1);
// 제목을 재는 글꼴은 화면의 것을 그대로 읽는다(space-unit.css의 크기·굵기와 같게).
type Text = { measure: Measure; body: string; mono: string };
const textOf = (): Text => ({ measure: MEASURE, body: getComputedStyle(document.body).fontFamily, mono: getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace' });
// 랙·베이 안쪽 폭(300px 랙에서 테두리와 안 여백을 뺀 것)과 오케스트레이터 표시창 안쪽 폭.
const ROOM = 256, CORE_ROOM = 248;
// 줄 하나를 어떻게 접을지: 앞 표식(번호·등·'다음')과 '함께' 딱지를 뺀 폭에 제목이 들어가는지, 뒤 묶음(상태·시간·버튼·+N)까지 같은 줄에 들어가는지.
function fitter({ measure, body, mono }: Text) {
  // letter-spacing은 캔버스가 모르니 글자 수만큼 더한다.
  const wide = (text: string, font: string, spacing = 0) => measure(text, font) + spacing * [...text].length;
  const LINE = `500 12.5px ${body}`, DISP = `620 14.5px ${body}`, ROW = `11px ${body}`;
  const lineMeasure: Measure = (text, font) => wide(text, font, -0.125), dispMeasure: Measure = (text, font) => wide(text, font, -0.145);
  const sum = (parts: number[], gap: number) => { const some = parts.filter(Boolean); return some.reduce((a, b) => a + b, 0) + Math.max(0, some.length - 1) * gap; };
  const button = (turn?: Turn) => turn ? wide(turn.t === 'review' ? '확인함' : '결정 보기', `11px ${body}`) + 16 : 0;
  const fold = (label?: string) => label ? wide(label, `10.5px ${mono}`) + 14 : 0;
  const withW = (shared: boolean) => shared ? wide('함께', `10.5px ${body}`) + 12 + 8 : 0;
  const time = (text?: string) => text ? wide(text, `10.5px ${mono}`) : 0;
  return {
    bay: (cell: CellView, foldLabel?: string) => {
      const before = (cell.slot ? wide(cell.slot, `600 9.5px ${mono}`, 0.38) - 2 + 8 : 0) + 6 + 8 + (cell.next ? wide('다음', `600 9.5px ${mono}`, 0.95) + 8 : 0);
      const cluster = sum([cell.turn ? button(cell.turn) : !cell.next ? wide(cell.word, `12px ${body}`) : 0, time(cell.time), fold(foldLabel)], 7);
      return fitTitle(cell.title, ROOM - before - withW(cell.shared), cluster, LINE, lineMeasure);
    },
    queue: (line: QueueLine, actions: boolean, foldLabel?: string) => fitTitle(line.title, ROOM - 6 - 8, sum([Math.min(160, wide(line.badge, `11px ${body}`) + 14), actions ? 20 : 0, actions ? 20 : 0, fold(foldLabel)], 7), LINE, lineMeasure),
    display: (cell: CellView, crowded: boolean) => fitTitle(cell.title, ROOM - withW(cell.shared) - (!crowded && cell.topicId ? 18 + 8 : 0),
      crowded ? sum([cell.turn ? button(cell.turn) : wide(cell.reason ? cell.reason.short : cell.word, `11.5px ${body}`), time(cell.time)], 8) : 0, DISP, dispMeasure),
    row: (row: CoreRow) => titleLines(row.title, CORE_ROOM - 10 - (row.total * 5 + (row.total - 1) * 3 + 8 + wide(`${row.at}/${row.total}`, `10px ${mono}`)), ROW, measure),
  };
}
// 접는 단추에 들어갈 글자(SpaceUnit.tsx foldAt과 같은 규칙).
const foldLabel = (line: { more?: number }, last: boolean, open: boolean, more: number) => line.more ? `+${line.more}` : open && more > 0 && last ? '접기' : undefined;
const grown = (lines: { fit?: { wrap?: number; under?: boolean } }[]) => lines.reduce((sum, line) => sum + bayHeight(line.fit) - BAY, 0);
// The units of the screen in the order they stand (space-layout.ts plan), and what waits on the user (`chips`).
function build(orch: Orchestrator, board: Board, topics: Topic[], turns: Turn[], need: number, max: number, open: readonly string[], keepDays: number, text: Text, placed: readonly string[] | null) {
  const fit = fitter(text);
  const now = Date.now(), { racks, jobs, waiting, ended, retired } = buildRacks(board, topics), counts = runnerCounts(board, max), rows: CoreRow[] = [];
  for (const topic of topics) {
    const at = workAt(roundOf(stepsOf(topic))).now;
    // The display's lines are the list's own numbers: the step a piece of work is on (TopicParts.tsx Now).
    if (topic.counts.work > 0 && at) rows.push({ key: topic.id, title: topic.title, at: at.at, total: at.total });
  }
  const nameOf = (runner: BoardRunner) => runner.project || (runner.root && basename(runner.root)) || runner.title;
  // 대기열: 실패한 예약, 자리 대기(놓인 순서), 시각·한도 예약(이른 순), 러너가 없는 열린 작업(오래된 순).
  const slotted = board.queue.filter(job => job.slot && job.status === 'waiting'), order = (job: BoardJob) => job.status === 'failed' ? 0 : job.slot ? 1 : 2;
  const jobLine = (job: BoardJob): QueueLine => {
    const title = job.note || (job.tool === 'runner_start' ? basename(job.target) : '러너에게 보낼 일'), base = { key: `j:${job.id}`, title };
    // A failed one can be run again by hand (feedback #69); a failed recheck is the user's card instead.
    if (job.status === 'failed') return { ...base, badge: `실행 실패 ${clock(job.ranAt ?? job.dueAt, now)}`, tone: 'stop', ...(job.error && { tip: job.error }), ...(job.tool !== 'task_recheck' && { job: job.id, failed: true }) };
    if (job.tool === 'runner_send') return { ...base, badge: '러너 없음', tone: 'stop', tip: '보낼 러너가 종료됐어요', job: job.id };
    if (job.slot) return { ...base, badge: `자리 대기 ${slotted.indexOf(job) + 1}번째`, tip: '러너 자리가 나면 바로', job: job.id };
    if (job.cond) return { ...base, badge: `한도 초기화 대기 ${soon(job.dueAt - now)}`, tip: `${WINDOW[job.cond.window] ?? job.cond.window} 한도 초기화 후 ${clock(job.dueAt, now)}`, job: job.id };
    return { ...base, badge: `예약 ${soon(job.dueAt - now)}`, tip: `${clock(job.dueAt, now)}에 실행`, job: job.id };
  };
  const taskLine = (cell: Cell): QueueLine => {
    const reason = reasonOf(cell.task, now), neglected = Boolean(cell.task.neglectedAt);
    return { key: cell.task.id, taskId: cell.task.id, title: cell.task.title, ...(cell.topic && { topicId: cell.topic.id }), badge: reason ? reason.short : `러너 없음, ${span(now - cell.task.createdAt)}째`,
      ...(neglected ? { tone: 'stop' as const } : reason?.tone ? { tone: reason.tone } : cell.state === 'need' || cell.state === 'fresh' ? { tone: cell.state } : {}),
      tip: reason?.tip ?? (neglected ? '맡은 러너가 없어요, 오케스트레이터에게 알렸어요' : '맡은 러너가 없어요') };
  };
  const queued = [...[...jobs].sort((a, b) => order(a) - order(b) || (a.slot && b.slot ? slotted.indexOf(a) - slotted.indexOf(b) : a.dueAt - b.dueAt)).map(jobLine), ...waiting.map(taskLine)];
  const queueOpen = open.includes(QUEUE_ID), doneOpen = open.includes(DONE_ID), queueRaw = linesOf(queued, QUEUE_ROWS, queueOpen), doneRaw = linesOf(ended.map(cell => cellView(cell, now)), DONE_ROWS, doneOpen);
  const queue = { ...queueRaw, lines: queueRaw.lines.map((line, index, all) => ({ ...line, fit: fit.queue(line, Boolean(line.job) && can('orch/queue/run'), foldLabel(line, index === all.length - 1, queueOpen, Math.max(0, queued.length - QUEUE_ROWS))) })) };
  const done = { ...doneRaw, lines: doneRaw.lines.map((line, index, all) => ({ ...line, fit: fit.bay(line, foldLabel(line, index === all.length - 1, doneOpen, Math.max(0, ended.length - DONE_ROWS))) })) };
  const alive = board.runners.filter(runner => !retiredRunner(runner));
  const crowded = racks.length > CROWD, rowCount = rowsOf(crowded), numbers = runnerNumbers(board.runners), tag = (runner: BoardRunner) => `R${numbers.get(runner.id) ?? '?'}`;
  // 랙 높이는 담은 것에 맞춘다: 그래서 먼저 각 랙의 내용을 만들고 그 모양으로 높이를 센다.
  // 베이에는 그 러너의 작업이 모두 꽂힌다: 맨 위가 지금 작업(표시창이 읽어 띄우는 베이), 그 아래 다음(예약된 메시지·이어서 맡을 작업), 맨 아래 지난 작업.
  // 지금을 맨 위에 두는 것은 표시창 바로 아래라 둘이 한 묶음으로 읽히고, 지난 작업만 길어질 수 있어 아래에서 +N으로 접기 때문이다.
  const topicOfTask = (id: string) => topics.find(topic => topic.subs.some(sub => sub.task?.id === id));
  const baysOf = (rack: (typeof racks)[number], expanded: boolean) => {
    const now_ = rack.current ? [{ ...cellView(rack.current, now, rack.runner.status === 'working' ? undefined : rack.line), current: true }] : [];
    const next = [...rack.items.filter(item => item.kind === 'next').map(item => itemView(item, now)),
      ...rack.after.map((task): CellView => ({ key: task.id, taskId: task.id, ...(topicOfTask(task.id) && { topicId: topicOfTask(task.id)!.id }), title: task.title, state: 'wait', word: '', steps: [], shared: false, next: true }))];
    const past = rack.items.filter(item => item.kind === 'cell').map(item => itemView(item, now)), all = [...now_, ...next, ...past];
    // 지금은 늘 보이고, 다음은 NEXT_ROWS개까지, 지난 작업은 ROWS개까지(작게 그릴 때는 지난 작업을 모두 +N으로, 다른 베이가 없으면 하나만) 보인다.
    // 나머지는 마지막 줄의 +N 하나로 접는다: 예약이나 이어 맡을 작업이 한 러너에 쌓여도 랙이 끝없이 커지지 않는다.
    const keep = crowded ? (now_.length + next.length ? 0 : 1) : ROWS, nextShown = expanded ? next : next.slice(0, NEXT_ROWS), pastShown = expanded ? past : past.slice(0, keep);
    const hiddenAll = expanded ? 0 : next.length - nextShown.length + past.length - pastShown.length, picked = [...now_, ...nextShown, ...pastShown];
    const shown = { lines: hiddenAll && picked.length ? picked.map((line, index) => index === picked.length - 1 ? { ...line, more: hiddenAll } : line) : picked, more: hiddenAll };
    // 베이 번호(01…): 표시창 머리의 표식이 지금 읽는 베이를 가리킨다.
    return { lines: shown.lines.map((line, index) => ({ ...line, slot: String(index + 1).padStart(2, '0') })), hidden: all.length - (expanded ? all.length : shown.lines.length) };
  };
  const built = racks.map(rack => {
    // 스페이스 보기에서 쉬는 러너는 '완료'가 아니라 고정·쉬는 중으로 읽힌다(Board.tsx restMark). 끝난 러너는 서버가 종료해 랙이 없다.
    const runner = rack.runner, mark = runner.state === 'parked' ? restMark(runner) : runnerMark(runner, rack.current?.task), bays = baysOf(rack, open.includes(rack.id));
    let lines = bays.lines;
    // 러너 채팅 이름은 작업 이름을 따라 붙어 작업 제목과 같아지기 쉽다: 머리줄에는 러너의 폴더 이름(목록·RunnerDrawer와 같은 값)을 쓴다.
    const rackMore = open.includes(rack.id) ? Math.max(0, baysOf(rack, false).hidden) : bays.hidden;
    lines = lines.map((line, index) => ({ ...line, fit: fit.bay(line, foldLabel(line, index === lines.length - 1, open.includes(rack.id), rackMore)) }));
    const settled = settledRack(rack);
    const name = nameOf(runner), since = runner.lastTurnAt ?? runner.startedAt, out = outOf(runner, mark.tone, now, rack.line);
    // 일하는 동안 마지막 출력 줄은 생겼다 사라지기를 되풀이한다: 그 동안은 자리를 잡아 두어 한 턴 안에서 높이가 들썩이지 않게.
    const holdOut = Boolean(out) || runner.status === 'working';
    const base = rack.current && cellView(rack.current, now, runner.status === 'working' ? undefined : rack.line), current = base && { ...base, ...(out && { out }), ...(holdOut && { hold: true }) };
    const titleFit = current ? fit.display(current, crowded) : {};
    const shape = { crowded, work: Boolean(current), steps: Boolean(current?.steps.length), out: holdOut, keys: Boolean(current?.turn), lines: lines.length, title: titleHeight(titleFit), extra: grown(lines) };
    const spent = runner.costUsd > 0 ? { text: money(runner.costUsd), tip: '이 러너가 쓴 비용' } : runner.tokens ? { text: `${tokens(runner.tokens.input + runner.tokens.output)} 토큰`, tip: '이 러너가 쓴 토큰(입력+출력)' } : undefined;
    // 쉬는 러너가 종료되는 때는 쉬기 시작한 때(closedAt)로 잰다(runners.js sweep). 보드가 그 값을 주지 않으면 남은 날을 쓰지 않는다.
    const rested = runner.state === 'parked' ? runner.closedAt : undefined;
    const claims = board.claims.filter(claim => claim.runnerId === runner.id).length;
    // 바뀌지 않는 것은 이름판에 새기고(에이전트·모델·작업 폴더), 바뀌는 것은 표시창에 띄운다(비용·턴·컨텍스트…).
    const plate = [agentName(runner.agent), ...(runner.worktree ? ['작업 폴더 따로'] : [])], modelTag = runner.model || runner.effort ? { model: runner.model ?? null, effort: runner.effort ?? null } : undefined;
    const facts = [...(spent ? [spent] : []),
      ...(runner.turns > 0 ? [{ text: `${runner.turns}턴`, tip: '일을 받아 답한 횟수' }] : []),
      ...(rested !== undefined ? [{ text: `${until(rested + keepDays * 86_400_000 - now).replace('곧', '곧 종료').replace(/ 뒤$/, ' 뒤 종료')}`, tip: `쉬는 러너는 ${keepDays}일 동안 다시 쓰이지 않으면 종료돼요` }] : []),
      ...(runner.subagents ? [{ text: `하위 에이전트 ${runner.subagents}`, tip: '지금 돌고 있는 하위 에이전트' }] : []), ...(runner.approvals ? [{ text: `승인 ${runner.approvals}건`, tip: '승인을 기다리는 도구 실행' }] : []),
      ...(claims ? [{ text: `잡은 파일 ${claims}`, tip: '이 러너가 잡아 둔 파일과 폴더' }] : []), ...(runner.contextTokens ? [{ text: `컨텍스트 ${tokens(runner.contextTokens)}`, tip: '컨텍스트로 쓰고 있는 양(토큰)' }] : [])];
    const view: RackView = { kind: 'rack', runnerId: runner.id, number: tag(runner), agent: runner.agent, name, chat: runner.title, label: mark.label, tip: mark.tip, ...(TONE[mark.tone] && { led: TONE[mark.tone], runner: TONE[mark.tone] }), live: runner.status === 'working',
      ...(since && { since: ago(since, now) }), plate, ...(modelTag && { tag: modelTag }), facts, ...(holdOut && { out: out ?? { text: '' } }), ...(current && { current }), lines, more: rackMore, open: open.includes(rack.id), crowded, dispH: displayHeight(shape), ...(titleFit.wrap && { titleFit }), ...(rack.mark && { mark: rack.mark }), ...(settled && { dim: true }) };
    // 선은 러너가 멈췄으면 멈춤, 아니면 그 러너의 지금 작업 상태를 따른다. 맡은 일이 없거나 끝난 채면 기다림이다.
    const state: UnitState = mark.tone === 'fail' ? 'stop' : !settled && rack.current && rack.current.state !== 'done' ? rack.current.state : 'wait';
    return { rack, settled, view, state, name: `${tag(runner)} ${name}`, h: rackHeight(shape), items: lines as Partial<CellView>[] };
  });
  // 칸을 옮기는 것은 Canvas가 늦춰 준 목록(placed)을 따른다: 확인함을 누른 랙이 그 자리에서 흐려진 다음에 옮겨 간다.
  const settled = built.filter(item => item.settled).map(item => item.rack.id), inDone = new Set(placed ?? settled);
  const sized: Rack[] = built.map(item => ({ id: item.rack.id, born: item.rack.born, h: item.h, ...(inDone.has(item.rack.id) && { settled: true }) }));
  const slots = plan(sized, crowded, { ...(queued.length && { queue: listHeight(queue.lines.length, grown(queue.lines)) }), ...(ended.length && { done: listHeight(done.lines.length, grown(done.lines)) }),
    ...(retired.length && { retired: open.includes(RETIRED_ID) ? listHeight(retired.length) : listHeight(0) - LINES_PAD }), ...(alive.length && { lights: lightsHeight(alive.length) }) });
  const byId = new Map(built.map(item => [item.rack.id, item]));
  const itemsOf = (cells: Partial<CellView & QueueLine>[]) => cells.map(cell => ({ ...(cell.topicId && { topicId: cell.topicId }), ...(cell.taskId && { taskId: cell.taskId }), ...(cell.state && !cell.next && { state: cell.state }), owner: Boolean(cell.owner) }));
  const strongest = (tones: (UnitState | undefined)[]) => (['stop', 'need', 'fresh'] as const).find(tone => tones.includes(tone));
  // 표시등 판은 아래에서 따로 만든다.
  const units: Built[] = slots.filter(slot => slot.id !== LIGHTS_ID).map(slot => {
    if (slot.id === QUEUE_ID) {
      const tone = strongest(queued.map(line => line.tone));
      // 대기열 테두리와 선은 차분하게 둔다: 빨강·주황은 해당 줄에만.
      return { id: QUEUE_ID, view: { kind: 'queue', lines: queue.lines, more: Math.max(0, queued.length - QUEUE_ROWS), open: open.includes(QUEUE_ID), count: queued.length }, state: 'wait', ...(tone && { mark: tone }), title: '대기열', wired: true, h: slot.h,
        items: queue.lines.map(line => ({ ...(line.topicId && { topicId: line.topicId }), ...(line.taskId && { taskId: line.taskId }), ...(line.tone && { state: line.tone }), owner: true })) };
    }
    if (slot.id === DONE_ID) return { id: DONE_ID, view: { kind: 'rack', name: '끝난 작업', label: '', tip: '', lines: done.lines, more: Math.max(0, ended.length - DONE_ROWS), open: open.includes(DONE_ID), crowded, count: ended.length }, state: 'done', ...(ended.some(cell => cell.state === 'fresh') && { mark: 'fresh' as const }), title: '끝난 작업', h: slot.h, items: itemsOf(done.lines) };
    if (slot.id === RETIRED_ID) return { id: RETIRED_ID, view: { kind: 'retired', open: open.includes(RETIRED_ID), runners: retired.map(runner => ({ id: runner.id, number: tag(runner), name: nameOf(runner), chat: runner.title, label: runnerMark(runner).label, ...(runner.worktreeKept && { kept: runner.worktreeKept.why }) })) }, state: 'done', title: '종료된 러너', h: slot.h,
      items: open.includes(RETIRED_ID) ? retired.map(runner => ({ runnerId: runner.id })) : [] };
    const item = byId.get(slot.id)!;
    return { id: slot.id, view: item.view, state: item.state, ...(item.rack.mark && { mark: item.rack.mark }), title: item.name, wired: true, h: slot.h, items: itemsOf(item.items) };
  });
  // 내 차례: 결정 → 직접 할 일 → 새 결과 → 멈춤. 같은 주제는 한 번.
  const chips: Chip[] = [], said = new Set<string>(), push = (chip: Chip, topic?: string) => { if (topic && said.has(topic)) return; if (topic) said.add(topic); chips.push(chip); };
  const topicOf = (id: string | null) => topics.find(topic => topic.id === id);
  for (const turn of turns) if (turn.t === 'ask') {
    const topic = topicOf(turn.topicId);
    if (!topic) { if (!said.has('loose')) { said.add('loose'); chips.push({ key: 'loose', kind: 'need', text: '결정: 오케스트레이터의 질문', list: true }); } continue; }
    push({ key: turn.key, kind: 'need', text: `${turn.approval ? '승인' : '결정'}: ${topic.title}`, topicId: topic.id, ...((turn.task ?? turn.sub?.task) && { taskId: (turn.task ?? turn.sub!.task)!.id }), tab: 'turn' }, topic.id);
  }
  const open_ = (task: OrchTask) => task.status === 'active' || task.status === 'waiting';
  for (const task of board.tasks) if (open_(task) && (task.blockedOn?.kind === 'user_decision' || task.blockedOn?.kind === 'user_action')) {
    const topic = topics.find(item => item.subs.some(sub => sub.task?.id === task.id));
    push({ key: `w:${task.id}`, kind: task.blockedOn.kind === 'user_decision' ? 'need' : 'action', text: `${task.blockedOn.kind === 'user_decision' ? '결정' : '직접 할 일'}: ${task.blockedOn.what}`, tip: task.title, taskId: task.id, ...(topic && { topicId: topic.id, tab: 'turn' }) }, topic?.id);
  }
  for (const rack of racks) if (rack.runner.loginRequired) chips.push({ key: `l:${rack.id}`, kind: 'action', text: `직접 할 일: ${tag(rack.runner)} ${nameOf(rack.runner)} 계정 로그인`, runnerId: rack.id });
  const cells = [...racks.flatMap(rack => [...(rack.current ? [rack.current] : []), ...rack.items.flatMap(item => item.kind === 'cell' ? [item.cell] : [])]), ...waiting, ...ended];
  for (const cell of cells) if (cell.owner && cell.state === 'fresh' && cell.topic) push({ key: `f:${cell.task.id}`, kind: 'fresh', text: `새 결과: ${cell.task.title}`, topicId: cell.topic.id, taskId: cell.task.id, tab: 'turn' }, cell.topic.id);
  for (const rack of racks) if (runnerMark(rack.runner, rack.current?.task).tone === 'fail') chips.push({ key: `s:${rack.id}`, kind: 'stop', text: `멈춤: ${tag(rack.runner)} ${nameOf(rack.runner)}${rack.runner.report ? ` (${until(rack.runner.report.at + STUCK_MIN * 60_000 - now)} 결정으로)` : ''}`, tip: rack.runner.report?.summary, runnerId: rack.id });
  for (const task of board.tasks) if (open_(task) && task.blockedOn?.kind === 'error') {
    const topic = topics.find(item => item.subs.some(sub => sub.task?.id === task.id));
    chips.push({ key: `e:${task.id}`, kind: 'stop', text: `멈춤: ${task.title} (${until(task.blockedOn.since + STUCK_MIN * 60_000 - now)} 결정으로)`, tip: task.blockedOn.what, taskId: task.id, ...(topic && { topicId: topic.id }) });
  }
  // 사용 한도에 닿아 쉬는 범위도 내 차례다(코어의 "내 차례 N"이 센다): 누르면 위의 사용 제한 알림으로 간다.
  for (const stop of board.stops) chips.push({ key: `p:${stop.id}`, kind: 'stop', text: `${stop.label} 도달`, tip: '정한 사용 한도에 닿아 러너가 쉬고 있어요', spend: true });
  // 확인할 것이 새 결과뿐이면 초록, 결정·물음(멈춘 사용 한도 포함)이 하나라도 있으면 주황.
  const fresh = chips.filter(chip => chip.kind === 'fresh').length, ask: UnitState = need > fresh ? 'need' : 'fresh', led: UnitState = need ? ask : counts.working || orch.status === 'working' ? 'run' : 'wait';
  // 불 하나가 러너 하나다: 그 러너가 서 있는 상태(Board.tsx runnerMark)의 색.
  // 러너 표시등 판: 번호 순서로 보드에 있는 러너만(종료된 러너는 아래 '종료된 러너' 칸에 접힌다. 번호는 종료된 러너까지 세어 바뀌지 않는다). 마우스를 올리면 어느 러너인지와 상태.
  const lights = alive.sort((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0)).map(runner => {
    const mark = runner.state === 'parked' ? restMark(runner) : runnerMark(runner, board.tasks.find(task => task.id === runner.taskId));
    return { id: runner.id, n: tag(runner), ...(TONE[mark.tone] && { state: TONE[mark.tone] }), gone: false, tip: `${tag(runner)} ${nameOf(runner)}: ${mark.label}` };
  });
  const running = board.tasks.filter(task => task.status === 'active' && !task.blockedOn && !task.idle).length; // one nothing moves is not in progress (store.ts idle)
  // 진행 줄 제목도 두 줄까지 접고, 늘어난 만큼 오케스트레이터가 아래로 길어진다.
  const coreRows = rows.slice(0, 3).map(row => ({ ...row, lines: fit.row(row) })), grow = coreGrow(coreRows.map(row => row.lines));
  units.push({ id: CORE_ID, state: led, title: orch.title, h: CORE_H + grow, items: [], view: { kind: 'core', title: orch.title, code: agentName(orch.agent), agent: orch.agent, led, working: counts.working, max, need, running, queued: queued.length, tone: ask, rows: coreRows, screenH: CORE_SCREEN + grow } });
  if (lights.length) { const slot = slots.find(item => item.id === LIGHTS_ID); if (slot) units.push({ id: LIGHTS_ID, state: 'wait', title: '러너 표시등', h: slot.h, items: [], view: { kind: 'lights', lights } }); }
  return { units, slots, chips, grow, settled };
}

// What the canvas keeps for an orchestrator: where the user put racks, where they were looking, which units show all their lines.
type Kept = { places: Record<string, Point>; view?: Viewport; open: string[] };
const keptKey = (orchId: string) => `ade.orch.space.${orchId}`, KEPT_V = 2;
function readKept(orchId: string): Kept {
  try {
    const saved = JSON.parse(localStorage.getItem(keptKey(orchId)) ?? '{}') as Partial<Kept> & Record<string, unknown>;
    // 끌어 둔 자리는 그때의 배치 기준이라, 배치 방식이 바뀐 뒤(칸 상자가 생기기 전 판)의 자리는 버린다: 남겨 두면 새 배치와 어긋나 겹친다.
    const places = saved.v === KEPT_V ? (saved.places ?? {}) as Record<string, Point> : {};
    return { places, ...(saved.view && { view: saved.view }), open: Array.isArray(saved.open) ? saved.open.filter(id => typeof id === 'string') : [] };
  } catch { return { places: {}, open: [] }; }
}
const writeKept = (orchId: string, kept: Kept) => { try { if (Object.keys(kept.places).length || kept.view || kept.open.length) localStorage.setItem(keptKey(orchId), JSON.stringify({ v: KEPT_V, ...kept })); else localStorage.removeItem(keptKey(orchId)); } catch { /* 저장이 막혀도 이번 화면에서는 그대로다 */ } };

const WIRE_SAYS: Record<UnitState, string> = { run: '오케스트레이터가 일을 보내고 있어요', need: '결정이나 물음이 왔어요', fresh: '새 결과가 왔어요', stop: '멈췄어요', wait: '차례를 기다려요', done: '' };
const PORT = (point: Point, state: string, key: string) => <rect key={key} className="sp-port" data-state={state} x={point.x - 3} y={point.y - 4.5} width={6} height={9} rx={1.5} />;
const Wires = memo(function Wires({ nodes, kinds, sections }: { nodes: SpaceNode[]; kinds: Map<string, Built>; sections: Section[] }) {
  const core = nodes.find(node => node.id === CORE_ID);
  if (!core) return null;
  const box = (node: SpaceNode) => ({ id: node.id, x: node.position.x, y: node.position.y, w: widthOf(node.id), h: node.measured?.height ?? node.data.h });
  // 맡은 러너 없음 랙에 살아 있는 작업이 없으면 선이 없다: 오가는 것이 없다.
  const others = nodes.filter(node => node.id !== CORE_ID).map(box);
  // 칸 상자의 윗선 위로 돌아가게 위·아래 끝만 알린다: 상자 자체를 피할 것으로 넣으면 안의 랙으로 가는 선이 모두 막힌 것으로 센다.
  const edges = sections.flatMap(section => [{ x: section.x, y: section.y, w: section.w, h: 0 }, { x: section.x, y: section.y + section.h, w: section.w, h: 0 }]);
  const all = wires(box(core), others.filter(unit => kinds.get(unit.id)?.wired), [...others, ...edges]).map(wire => ({ ...wire, state: kinds.get(wire.id)?.state ?? 'wait', title: kinds.get(wire.id)?.title ?? '' }));
  const order = { wait: 0, done: 0, fresh: 1, need: 1, stop: 1, run: 2 }, sides = [...new Map(all.map(wire => [wire.side, wire.from])).entries()];
  return <svg className="sp-wires">
    {[...all].sort((a, b) => order[a.state] - order[b.state]).map(wire => <path key={wire.id} className="sp-wire" data-state={wire.state} d={wire.d} />)}
    {/* 빛 조각은 두 가지뿐이다: 나가는 것(일을 보냄)과 돌아오는 것(새 결과는 초록, 결정·물음은 주황). */}
    {all.map((wire, index) => wire.state === 'run' ? <path key={`o:${wire.id}`} className="sp-pulse" d={wire.d} pathLength={100} style={{ animationDelay: `${-index * 0.9}s` }} />
      : wire.state === 'need' || wire.state === 'fresh' ? <path key={`n:${wire.id}`} className="sp-pulse" data-back={wire.state} d={wire.d} pathLength={100} style={{ animationDelay: `${-1.2 - index * 0.7}s` }} /> : null)}
    {sides.map(([side, point]) => PORT(point, all.some(wire => wire.side === side && wire.state === 'run') ? 'run' : 'wait', side))}
    {all.map(wire => PORT(wire.to, wire.state, wire.id))}
    {/* 화살촉: 일은 오케스트레이터에서 러너 쪽으로 간다. 선 색이 상태(진행 파랑, 결정 주황, 새 결과 초록, 멈춤 빨강)를 따라간다. */}
    {all.map(wire => {
      // 대기열의 일은 오케스트레이터로 들어가므로 화살촉이 오케스트레이터 쪽을, 나머지는 러너 쪽을 가리킨다.
      const dir = wire.side === 'right' ? 1 : -1, into = wire.id === QUEUE_ID, at = into ? wire.from : wire.to, tip = at.x + (into ? dir : -dir) * 5, back = at.x + (into ? dir : -dir) * 12;
      return <path key={`a:${wire.id}`} className="sp-arrow" data-state={wire.state} d={`M${tip},${at.y} L${back},${at.y - 4} L${back},${at.y + 4} Z`} />;
    })}
    {all.map(wire => <path key={`h:${wire.id}`} className="sp-hit" d={wire.d}><title>{`「${wire.title}」 ${WIRE_SAYS[wire.state]}`}</title></path>)}
  </svg>;
});

// 러너 칸: 그 칸의 랙들을 뒤에서 감싸는 옅은 상자, 위 모서리에 이름과 개수. 노드 자리(미끄러지는 중에도)와 잰 높이로 그려서 랙을 따라 늘고 준다.
// 끌어 옮긴 랙도 그 칸에 속하므로 상자가 따라 늘어난다.
const SECTION_NAMES = { live: '진행 중인 러너', done: '끝난 러너' } as const;
type Section = { key: keyof typeof SECTION_NAMES; x: number; y: number; w: number; h: number; count: number };
function sectionsOf(nodes: SpaceNode[], slots: Slot[], retired: number): Section[] {
  const of = new Map(slots.filter(slot => slot.side === 'right').map(slot => [slot.id, slot.section ?? 'live']));
  return (['live', 'done'] as const).flatMap(key => {
    const members = nodes.filter(node => of.get(node.id) === key);
    if (!members.length) return [];
    const x = Math.min(...members.map(node => node.position.x)) - SECTION_PAD, y = Math.min(...members.map(node => node.position.y)) - SECTION_HEAD;
    const right = Math.max(...members.map(node => node.position.x + (node.measured?.width ?? UNIT_W))) + SECTION_PAD, bottom = Math.max(...members.map(node => node.position.y + (node.measured?.height ?? node.data.h))) + SECTION_PAD;
    return [{ key, x, y, w: right - x, h: bottom - y, count: members.filter(node => node.id !== RETIRED_ID).length + (key === 'done' ? retired : 0) }];
  });
}
const Sections = memo(function Sections({ sections }: { sections: Section[] }) {
  return <>{sections.map(section => <div key={section.key} className="sp-section" data-key={section.key} style={{ left: section.x, top: section.y, width: section.w, height: section.h }}><span>{SECTION_NAMES[section.key]}</span><code>{section.count}</code></div>)}</>;
});

const LEGEND_KEY = 'ade.orch.space.legend';
// What the lines, the lights and the LEDs mean, in a corner; folded, it is one small button (kept folded or open for every orchestrator).
function Legend() {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(LEGEND_KEY) === '1'; } catch { return false; } });
  const toggle = () => setOpen(now => { try { localStorage.setItem(LEGEND_KEY, now ? '0' : '1'); } catch { /* 저장이 막히면 다음에 다시 접혀 있다 */ } return !now; });
  return <div className="sp-legend" data-open={open || undefined}>
    <button type="button" aria-expanded={open} onClick={toggle}><Icon name="info" size={12} />범례<Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /></button>
    {open && <ul>
      <li><svg width="28" height="8" aria-hidden="true"><path className="sp-wire" d="M0,4 L28,4" /><path className="sp-pulse" data-still="" d="M8,4 L14,4" /></svg>일을 보냄 (진행 중)</li>
      <li><svg width="28" height="8" aria-hidden="true"><path className="sp-wire" d="M0,4 L28,4" /><path className="sp-pulse" data-back="fresh" data-still="" d="M14,4 L20,4" /></svg>새 결과가 옴</li>
      <li><svg width="28" height="8" aria-hidden="true"><path className="sp-wire" d="M0,4 L28,4" /><path className="sp-pulse" data-back="need" data-still="" d="M14,4 L20,4" /></svg>결정이나 물음이 옴</li>
      <li><svg width="28" height="8" aria-hidden="true"><path className="sp-wire" data-state="stop" d="M0,4 L28,4" /></svg>멈춤</li>
      <li><svg width="28" height="8" aria-hidden="true"><path className="sp-wire" data-state="wait" d="M0,4 L28,4" /></svg>대기</li>
      <li>왼쪽 = 들어올 일, 가운데 = 오케스트레이터, 오른쪽 = 러너</li>
      <li>랙 = 러너, 큰 칸 = 지금 작업, 얇은 줄 = 다음과 지난 작업</li>
      <li>R번호 = 러너를 만든 순서(쉬거나 종료돼도 그대로)</li>
      <li>일을 끝낸 러너는 종료돼 랙이 사라지고 아래 '종료된 러너' 칸에 접힌다(대화는 남음)</li>
      <li>흐린 랙 = 고정해 둔 러너로 확인할 것과 남은 일이 없음</li>
      <li>랙 테두리 = 러너 상태, 작업 칸 테두리 = 작업 상태</li>
      <li><span className="sp-legend-leds"><i className="sp-led" data-s="need" />결정<i className="sp-led" data-s="fresh" />새 결과<i className="sp-led" data-s="stop" />멈춤<i className="sp-led" data-s="run" />진행 중<i className="sp-led" data-s="ok" />끝남<i className="sp-led" />쉼</span></li>
    </ul>}
  </div>;
}

// 캔버스 위에 떠 있는 줄: 불러오기 실패와 사용 한도, 그리고 내 차례(급한 순서의 칩). 칩을 누르면 그 랙으로 가서 고른다. 오른쪽 끝은 위 막대에 없는 요약.
function TurnBar({ board, failure, orchId, chips, onChip, onInset, askCount = 0, asksOpen = false, onAsks }: { board: Board; failure?: string; orchId: string; chips: Chip[]; onChip(chip: Chip): void; onInset(px: number): void; askCount?: number; asksOpen?: boolean; onAsks?(): void }) {
  const box = useRef<HTMLDivElement>(null), row = useRef<HTMLSpanElement>(null), probe = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState(chips.length), [open, setOpen] = useState(false);
  const waiting = board.queue.filter(job => job.status === 'waiting' && job.tool !== 'task_recheck').length;
  const facts = [...(waiting ? [`예약 ${waiting}`] : []), ...(board.stops.length ? [`지출 정지 ${board.stops.length}`] : []), ...(board.totals.turns ? [`${money(board.totals.costUsd)}, ${board.totals.turns}턴`] : [])];
  const shown = Boolean(failure || board.stops.length || chips.length || facts.length), key = chips.map(chip => chip.key + chip.text).join('|');
  // 한 줄에 들어가는 만큼만 보이고 나머지는 +N: 보이지 않는 줄에 모든 칩을 놓아 폭을 잰다(급한 순서라 앞쪽이 남는다).
  useLayoutEffect(() => {
    const room = row.current, all = probe.current;
    if (!room || !all) return;
    const measure = () => {
      const widths = [...all.children].map(chip => (chip as HTMLElement).offsetWidth + 6), more = 52;
      let used = 0, count = 0;
      for (const [index, width] of widths.entries()) { const left = index === widths.length - 1 ? 0 : more; if (used + width + left > room.clientWidth) break; used += width; count++; }
      setFit(count);
    };
    measure();
    const watch = new ResizeObserver(measure); watch.observe(room);
    return () => watch.disconnect();
  }, [key, shown]);
  // 배치가 피하는 높이는 접힌 한 줄 기준: 펼친 칩은 잠깐 캔버스 위에 겹친다.
  useEffect(() => {
    const element = box.current;
    if (!element) { onInset(0); return; }
    const read = () => { if (!open) onInset(element.offsetTop + element.offsetHeight + 8); }, watch = new ResizeObserver(read);
    read(); watch.observe(element);
    return () => watch.disconnect();
  }, [shown, open, onInset]);
  useEffect(() => () => onInset(0), [onInset]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); setOpen(false); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open]);
  if (!shown) return null;
  const visible = open ? chips : chips.slice(0, fit), hidden = chips.length - visible.length;
  const chip = (item: Chip) => <button type="button" key={item.key} className="sp-chip" data-kind={item.kind} title={item.tip ?? item.text} onClick={() => onChip(item)}>{item.text}</button>;
  return <div ref={box} className="sp-notes">
    {failure && <div className="orch-fail" role="alert"><span>최신 보드를 불러오지 못했어요. 지금 보이는 것은 이전 내용이에요.</span><button type="button" className="secondary" onClick={() => retryBoard(orchId)}>다시 시도</button></div>}
    <SpendStops board={board} />
    {(chips.length > 0 || facts.length > 0) && <div className="sp-turns" data-calm={!chips.length || undefined} data-open={open || undefined} role="toolbar" aria-label="내 차례">
      {chips.length > 0 && <b>내 차례</b>}
      {/* 질문 목록: 캔버스 옆에 질문을 목록으로 연다(AskPanel.tsx). 캔버스가 그 자리만큼 비켜 준다. */}
      {onAsks && (askCount > 0 || asksOpen) && <button type="button" className="sp-asks" aria-pressed={asksOpen} title={asksOpen ? '질문 목록 닫기' : '질문을 목록으로 보기'} onClick={onAsks}><Icon name="chat" size={12} />질문{askCount > 0 && <em>{askCount}</em>}</button>}
      <span ref={row} className="sp-chips">{visible.map(chip)}
        {(hidden > 0 || open) && <button type="button" className="sp-chip sp-chip-more" aria-expanded={open} title={open ? '접기 (Esc)' : '모두 보기'} onClick={() => setOpen(now => !now)}>{open ? '접기' : `+${hidden}`}</button>}</span>
      <span ref={probe} className="sp-chips sp-chips-probe" aria-hidden="true">{chips.map(item => <span key={item.key} className="sp-chip" data-kind={item.kind}>{item.text}</span>)}</span>
      {facts.length > 0 && <small>{facts.join(', ')}</small>}
    </div>}
  </div>;
}

type Props = {
  orch: Orchestrator; board: Board; failure?: string; topics: Topic[]; turns: Turn[]; looked: ReturnType<typeof useSeen>; need: number; max: number;
  // The unit open beside the canvas (a topic's id), and opening one (`null`: none). `onMenu`: the small menu of a piece of work.
  // `selectedTask`: 그 주제 안에서 패널이 보여 주는 작업.
  selected?: string; selectedTask?: string; onPick(id: string | null, tab?: string, task?: string): void; onMenu(id: string): void;
  onTask(id: string): void; onRunner(id: string): void; onList(): void; report(cause: unknown): void;
  // 쉬는 러너가 종료되기까지의 날(설정 runners.keepDays).
  keepDays: number;
  // 질문 목록(AskPanel.tsx): 기다리는 질문의 수, 열려 있는지, 여닫기.
  askCount?: number; asksOpen?: boolean; onAsks?(): void;
};
// 화면 맞춤이 글자를 읽기 어려울 만큼 줄이지 않는다: 이보다 작아져야 다 들어오면, 확인할 것과 오케스트레이터 쪽에서 시작한다.
const MIN_FIT = 0.75, PAD = 0.06, GLIDE = 280, SETTLE_DELAY = 700;
const ARIA = { 'controls.ariaLabel': '화면 조절', 'controls.zoomIn.ariaLabel': '확대', 'controls.zoomOut.ariaLabel': '축소', 'controls.fitView.ariaLabel': '화면에 맞춤' };
const ZOOM_KEYS = ['Meta', 'Control'];
function Canvas({ size, focusBox, keys, orch, board, failure, topics, turns, looked, need, max, selected, selectedTask, onPick, onMenu, onTask, onRunner, onList, report, keepDays, askCount, asksOpen, onAsks }: Props & { size: { w: number; h: number }; focusBox(): void; keys: { current: ((event: KeyboardEvent) => void) | null } }) {
  // 캔버스 손잡이는 그릴 때마다 새 것일 수 있다: 그것에 기대면 화면 맞춤이 그릴 때마다 다시 돈다.
  const live = useReactFlow<SpaceNode>(), flowRef = useRef(live), ready = useNodesInitialized();
  flowRef.current = live;
  // 옆 패널이 열리고 닫힐 때 캔버스 폭이 몇 픽셀 흔들린다: 그때마다 화면을 다시 맞추거나 옮기지 않게, 크기는 쓸 때 읽는다.
  const sizeRef = useRef(size); sizeRef.current = size;
  const [kept, setKept] = useState(() => readKept(orch.id));
  const keep = useCallback((change: (now: Kept) => Partial<Kept>) => setKept(now => { const next = { ...now, ...change(now) }; writeKept(orch.id, next); return next; }), [orch.id]);
  // 경과 시간이 보드 변화 없이도 1분마다 바뀌게.
  const [minute, setMinute] = useState(0);
  useEffect(() => { const timer = setInterval(() => setMinute(now => now + 1), 60_000); return () => clearInterval(timer); }, []);
  // 글꼴(한글 글꼴은 처음 쓰는 글자에서)이 늦게 불러와지면 잰 폭이 달라진다: 다 불러온 뒤 다시 재서 다시 그린다.
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    const again = () => { MEASURE.clear(); setFonts(now => now + 1); };
    void document.fonts.ready.then(again);
    document.fonts.addEventListener('loadingdone', again);
    return () => document.fonts.removeEventListener('loadingdone', again);
  }, []);
  const text = useMemo(() => textOf(), [fonts]);
  const [placed, setPlaced] = useState<string[] | null>(null);
  const { units: built, slots, chips, grow, settled } = useMemo(() => build(orch, board, topics, turns, need, max, kept.open, keepDays, text, placed), [orch, board, topics, turns, need, max, kept.open, keepDays, minute, text, placed]);
  // 완료 칸으로 가는 랙은 먼저 제자리에서 흐려지고(CSS 전환) 잠시 뒤 옮긴다. 새 일을 받아 진행 칸으로 돌아오는 것은 바로.
  const settledKey = settled.join('|');
  useEffect(() => {
    const now = settledKey ? settledKey.split('|') : [];
    if (!placed) { setPlaced(now); return; }
    const kept_ = placed.filter(id => now.includes(id));
    if (kept_.length !== placed.length) setPlaced(kept_);
    if (!now.some(id => !placed.includes(id))) return;
    const timer = setTimeout(() => setPlaced(now), reducedMotion() ? 0 : SETTLE_DELAY);
    return () => clearTimeout(timer);
  }, [settledKey, placed]);
  // 위에 떠 있는 알림·예약 상자가 덮는 높이: 열 고르기와 화면 맞춤이 그 아래만 쓴다.
  const [inset, setInset] = useState(0), insetRef = useRef(inset); insetRef.current = inset;
  // 몇 픽셀 흔들림에 열이 다시 골라지지 않게 40px 단위로 본다.
  const roomW = Math.round(size.w * (1 - 2 * PAD) / 40) * 40, roomH = Math.round(Math.max(1, size.h - inset) * (1 - 2 * PAD) / 40) * 40;
  // 두 열 나눔 지점을 기억해 두어 높이가 조금 바뀔 때 랙이 열을 오가지 않게.
  const splits = useRef<Record<string, number>>({});
  const auto = useMemo(() => {
    const sizes = Object.fromEntries(built.map(item => [item.id, { w: widthOf(item.id), h: item.h }]));
    // 오케스트레이터의 질문 줄이 생기고 없어질 때 열 높이가 달라져 랙이 다른 열로 넘어가지 않게, 열 높이는 그 줄 없이 고른다.
    const columnH = columnFor(slots, CORE_H, { w: roomW, h: roomH }, MIN_FIT);
    // 옮긴 노드는 그 자리에 두고, 그 위에 놓일 노드만 아래로 비킨다.
    // 러너 랙은 오른쪽에 두 열까지: 0.75에서 옆으로 잘리지 않는 폭이다. 그 뒤는 둘째 열이 아래로 이어진다.
    return settle(arrange(slots, CORE_H, columnH, 2, perColumn(columnH, slots.some(slot => slot.slim && slot.group === 'rack')), grow, splits.current), sizes, kept.places);
  }, [built, slots, grow, roomW, roomH, kept.places]);
  // 방향키가 선 랙과 그 안의 몇 번째 작업인지(0: 지금 작업 칸).
  const [cursor, setCursor] = useState<{ id: string; at: number }>({ id: '', at: 0 });
  const [nodes, setNodes, onNodesChange] = useNodesState<SpaceNode>([]);
  const nodesRef = useRef(nodes); nodesRef.current = nodes;
  // 다시 만든 노드로 통째로 바꾸면 잰 크기가 사라져 한 박자 숨었다 나타난다: 있던 노드는 내용만 바꾸고, 자리는 아래에서 옮긴다.
  useEffect(() => setNodes(previous => built.map(item => {
    const old = previous.find(node => node.id === item.id), data = { view: item.view, h: item.h, ...(selected && { picked: { topic: selected, ...(selectedTask && { task: selectedTask }) } }), cursor: item.id === cursor.id, at: cursor.at };
    return old ? { ...old, data } : { id: item.id, type: 'unit', position: auto[item.id]!, data };
  })), [built, auto, selected, selectedTask, cursor, setNodes]);
  // 선은 노드 자리로 그려진다: 자리를 몇 프레임에 나눠 옮겨야 노드와 선이 함께 미끄러진다.
  const target = useRef<Record<string, Point>>({}), glide = useRef(0);
  useEffect(() => {
    const was = target.current, ids = Object.keys(auto);
    if (ids.length === Object.keys(was).length && ids.every(id => was[id] && was[id].x === auto[id]!.x && was[id].y === auto[id]!.y)) return;
    const first = !Object.keys(was).length, from = new Map(nodesRef.current.map(node => [node.id, node.position])), time = first || reducedMotion() ? 0 : GLIDE;
    target.current = auto;
    cancelAnimationFrame(glide.current); glide.current = 0;
    const place = (k: number) => setNodes(previous => previous.map(node => {
      const to = auto[node.id], at = from.get(node.id);
      if (!to || node.dragging) return node;
      const position = !at || k >= 1 ? to : { x: at.x + (to.x - at.x) * k, y: at.y + (to.y - at.y) * k };
      return node.position.x === position.x && node.position.y === position.y ? node : { ...node, position };
    }));
    if (!time) { place(1); return; }
    const start = performance.now();
    const step = (now: number) => { const t = Math.min(1, (now - start) / time); place(1 - (1 - t) ** 3); glide.current = t < 1 ? requestAnimationFrame(step) : 0; };
    glide.current = requestAnimationFrame(step);
  }, [auto, setNodes]);
  useEffect(() => () => cancelAnimationFrame(glide.current), []);
  const onDragStop = useCallback((_event: unknown, node: SpaceNode) => keep(now => ({ places: { ...now.places, [node.id]: node.position } })), [keep]);
  const onFold = useCallback((id: string) => keep(now => ({ open: now.open.includes(id) ? now.open.filter(item => item !== id) : [...now.open, id] })), [keep]);
  const kinds = useMemo(() => new Map(built.map(item => [item.id, item])), [built]), kindsRef = useRef(kinds); kindsRef.current = kinds;
  const retiredCount = (() => { const view = kinds.get(RETIRED_ID)?.view; return view?.kind === 'retired' ? view.runners.length : 0; })();
  const sections = useMemo(() => sectionsOf(nodes, slots, retiredCount), [nodes, slots, retiredCount]);
  const enter = useCallback((id: string, at: number) => {
    const unit = kinds.get(id), item = unit?.items[at], view = unit?.view;
    if (item?.topicId) onPick(item.topicId, undefined, item.taskId); else if (item?.runnerId) onRunner(item.runnerId); else if (view?.kind === 'rack' && view.runnerId) onRunner(view.runnerId); else if (view?.kind === 'retired') onFold(id);
  }, [kinds, onPick, onRunner, onFold]);
  // 누른 곳이 랙의 몇 번째 작업인지: 베이는 그 순서(01이 0), 표시창은 베이 01과 같은 0, 머리줄·이름판처럼 작업이 아닌 곳은 -1(랙 자체).
  const atOf = (event: ReactMouseEvent, _node: SpaceNode) => {
    const target = event.target as Element, line = target.closest('.sp-line');
    return line ? [...(line.parentElement?.children ?? [])].indexOf(line) : target.closest('.sp-disp') ? 0 : -1;
  };
  const onNodeClick = useCallback((event: ReactMouseEvent, node: SpaceNode) => {
    // 표시등은 다른 랙으로 커서를 옮긴다: 판 자체로 덮어쓰지 않는다.
    if ((event.target as Element).closest('.sp-light')) return;
    const at = atOf(event, node);
    focusBox(); setCursor({ id: node.id, at });
    const target = event.target as Element, view = node.data.view;
    // 표시창을 누르면 그것이 띄우는 지금 작업(베이 01)을 연다. 맡은 작업이 없으면 아무것도 열지 않는다.
    if (!target.closest('button') && (target.closest('.sp-line') || (target.closest('.sp-disp') && view.kind === 'rack' && view.current))) enter(node.id, at);
  }, [enter, focusBox]);
  const onNodeMenu = useCallback((event: ReactMouseEvent, node: SpaceNode) => {
    const at = atOf(event, node), topic = kinds.get(node.id)?.items[at]?.topicId;
    if (!topic) return;
    event.preventDefault(); setCursor({ id: node.id, at }); onMenu(topic);
  }, [kinds, onMenu]);

  // ---- where the canvas looks ----
  const still = () => reducedMotion() ? 0 : MOTION.move;
  const focusIds = useRef<string[]>([]);
  focusIds.current = [CORE_ID, ...built.filter(item => item.mark).map(item => item.id)];
  const fit = useCallback((everything = false) => {
    const flow = flowRef.current, size = sizeRef.current, top = insetRef.current, all = flow.getNodes(), room = { w: size.w * (1 - 2 * PAD), h: (size.h - top) * (1 - 2 * PAD) };
    // 러너 칸 상자는 노드보다 이름표 자리와 여백만큼 크다: 맞출 때 상자까지 넣는다.
    const bounds = flow.getNodesBounds(all), whole = { ...bounds, y: bounds.y - SECTION_HEAD, height: bounds.height + SECTION_HEAD + SECTION_PAD, width: bounds.width + SECTION_PAD };
    let box = whole, zoom = Math.max(0.15, Math.min(1, room.w / box.width, room.h / box.height));
    // 0.75보다 작아져야 다 들어오면 0.75로 두고 위쪽(오케스트레이터·대기열·첫 랙)부터 보인다. 옆으로도 넘치면 확인할 랙 쪽에서 시작한다.
    if (!everything && zoom < MIN_FIT) { zoom = MIN_FIT; if (whole.width * zoom > room.w) box = flow.getNodesBounds(all.filter(node => focusIds.current.includes(node.id))); }
    const across = whole.width * zoom <= room.w ? whole : box, high = box.height * zoom > room.h, x = size.w / 2 - (across.x + across.width / 2) * zoom;
    const y = high ? top + (size.h - top) * PAD - box.y * zoom : top + (size.h - top) / 2 - (box.y + box.height / 2) * zoom;
    void flow.setViewport({ x, y, zoom }, { duration: still() });
  }, []);
  // 사용자가 직접 움직인 화면은 작업이 늘거나 줄어도 다시 맞추지 않는다. 보던 자리는 오케스트레이터별로 기억한다.
  const moved = useRef(Boolean(kept.view));
  const signature = built.map(item => item.id).join('|');
  useEffect(() => {
    if (!ready || moved.current) return;
    // 노드가 미끄러지는 중이면 다 옮긴 자리에 맞춘다.
    const timer = setTimeout(() => fit(), glide.current ? GLIDE + 20 : 16);
    return () => clearTimeout(timer);
  }, [ready, signature, inset, fit]);
  // 창 크기가 눈에 띄게 바뀌면(열을 다시 고를 만큼) 다시 맞춘다.
  const fitted = useRef(size);
  useEffect(() => {
    if (Math.abs(size.w - fitted.current.w) < 48 && Math.abs(size.h - fitted.current.h) < 48) return;
    fitted.current = size;
    if (!ready || moved.current) return;
    const timer = setTimeout(() => fit(), 120);
    return () => clearTimeout(timer);
  }, [size, ready, fit]);
  // 자동 배치는 옮긴 자리와 함께 좌우 나눔도 처음부터 다시 정한다.
  const tidy = useCallback(() => { splits.current = {}; keep(() => ({ places: {}, view: undefined })); moved.current = false; setTimeout(() => fit(), GLIDE + 40); }, [keep, fit]);
  const fitAll = useCallback(() => { moved.current = false; keep(() => ({ view: undefined })); fit(true); }, [keep, fit]);
  // The panel beside the canvas covers its right part: a unit behind it, or off the screen, is brought into the part that shows.
  const coverRef = useRef(false); coverRef.current = Boolean(selected);
  const reveal = useCallback((id: string) => {
    const flow = flowRef.current, size = sizeRef.current, node = flow.getNode(id), cover = coverRef.current ? Math.min(620, size.w * 0.52 - 8) + 16 : 0;
    if (!node) return;
    const view = flow.getViewport(), w = widthOf(id) * view.zoom, h = (node.measured?.height ?? 60) * view.zoom, left = node.position.x * view.zoom + view.x, top = node.position.y * view.zoom + view.y;
    const right = Math.max(w + 32, size.w - cover - 16);
    const dx = left + w > right ? right - left - w : left < 16 ? 16 - left : 0, above = insetRef.current + 16, dy = top + h > size.h - 16 ? size.h - 16 - top - h : top < above ? above - top : 0;
    if (dx || dy) void flow.setViewport({ x: view.x + dx, y: view.y + dy, zoom: view.zoom }, { duration: still() });
  }, []);
  // 열린 작업이 서 있는 칸(버튼이 있는 랙이 먼저). 작업 id가 있으면 그 작업의 칸, 없으면 그 주제의 첫 칸.
  const homeOf = useCallback((topicId: string, taskId?: string) => {
    const find = (match: (item: Built['items'][number]) => boolean) => {
      for (const owner of [true, false]) for (const unit of built) { const at = unit.items.findIndex(item => match(item) && item.owner === owner); if (at >= 0) return { id: unit.id, at }; }
      return null;
    };
    return (taskId ? find(item => item.taskId === taskId) : null) ?? find(item => item.topicId === topicId);
  }, [built]);
  const homeRef = useRef(homeOf); homeRef.current = homeOf;
  // 패널에서 다른 작업으로 옮기면 캔버스의 커서도 그 칸으로 따라간다(이미 그 작업에 서 있으면 그대로).
  useEffect(() => {
    const home = selected && ready ? homeRef.current(selected, selectedTask) : null;
    if (!home) return;
    setCursor(now => { const item = kindsRef.current.get(now.id)?.items[now.at]; return item && (selectedTask ? item.taskId === selectedTask : item.topicId === selected) ? now : home; });
    const frame = requestAnimationFrame(() => reveal(home.id));
    return () => cancelAnimationFrame(frame);
  }, [selected, selectedTask, ready, reveal]);

  // 내 차례 칩: 그 랙(작업이 있으면 그 칸)으로 가서 고른다. 오케스트레이터의 "확인 N"도 같은 칩을 차례로 돈다.
  const goChip = useCallback((chip: Chip) => {
    if (chip.list) { onList(); return; }
    if (chip.spend) {
      // 노드 클릭이 그 뒤에 캔버스로 포커스를 되돌리므로 한 프레임 뒤에 옮기고, 눈에 띄게 잠깐 테두리로 알린다.
      requestAnimationFrame(() => { const notice = document.querySelector<HTMLElement>('.sp-notes .orch-stops'); if (!notice) return; notice.scrollIntoView({ block: 'nearest' }); notice.focus({ preventScroll: true }); notice.dataset.flash = ''; setTimeout(() => { delete notice.dataset.flash; }, 1400); });
      return;
    }
    const home = chip.topicId ? homeRef.current(chip.topicId, chip.taskId) : chip.runnerId ? { id: chip.runnerId, at: -1 } : null;
    if (home) { setCursor(home); requestAnimationFrame(() => reveal(home.id)); }
    if (chip.topicId) onPick(chip.topicId, chip.tab, chip.taskId); else if (chip.runnerId) onRunner(chip.runnerId);
  }, [onList, onPick, onRunner, reveal]);
  const needAt = useRef(-1);
  const onNeed = useCallback(() => {
    // 칩으로 보여 주지 못하는 확인할 것(주제 없는 질문 등)이 있어도 버튼이 아무 일도 안 하지 않게, 모든 것이 있는 목록으로 보낸다.
    if (!chips.length) { if (need > 0) onList(); return; }
    // 패널을 닫았다 다시 눌러도 다음 것으로 간다.
    needAt.current = (needAt.current + 1) % chips.length;
    goChip(chips[needAt.current]!);
  }, [chips, goChip, need, onList]);
  // 방향키는 그 방향의 가장 가까운 노드로, Enter는 열기, 0은 화면 맞춤. 버튼이나 입력 칸 안에서는 그 칸의 키다.
  const onKey = useCallback((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || (event.target as Element).closest('button, a, input, textarea, select')) return;
    const way = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key];
    if (way) {
      const centre = (node: SpaceNode) => ({ x: node.position.x + (widthOf(node.id)) / 2, y: node.position.y + (node.measured?.height ?? node.data.h) / 2 });
      const from = nodes.find(node => node.id === cursor.id) ?? nodes.find(node => node.id === CORE_ID);
      if (!from) return;
      // 위아래는 먼저 랙 안의 작업 칸 사이로, 끝에 닿으면 옆 랙으로.
      const items = kinds.get(from.id)?.items ?? [], inside = cursor.id === from.id ? cursor.at + way[1] : -1;
      if (way[1] && inside >= 0 && inside < items.length) {
        event.preventDefault();
        setCursor({ id: from.id, at: inside }); reveal(from.id);
        if (selected && items[inside]?.topicId) onPick(items[inside]!.topicId!, undefined, items[inside]!.taskId);
        return;
      }
      const here = centre(from), next = nodes.filter(node => node !== from).map(node => { const at = centre(node), along = (at.x - here.x) * way[0] + (at.y - here.y) * way[1], across = Math.abs((at.x - here.x) * way[1]) + Math.abs((at.y - here.y) * way[0]); return { node, along, score: along + 2 * across }; })
        .filter(item => item.along > 8).sort((a, b) => a.score - b.score)[0];
      event.preventDefault();
      if (!next) return;
      const landed = kinds.get(next.node.id)?.items ?? [], at = !landed.length ? -1 : way[1] < 0 ? landed.length - 1 : 0;
      setCursor({ id: next.node.id, at }); reveal(next.node.id);
      // 옆 패널이 열려 있으면 고른 작업을 따라 바뀐다.
      if (selected && landed[at]?.topicId) onPick(landed[at]!.topicId!, undefined, landed[at]!.taskId);
    } else if (event.key === 'Enter') { if (kinds.has(cursor.id)) { event.preventDefault(); enter(cursor.id, cursor.at); } }
    else if (event.key === '0') { event.preventDefault(); fitAll(); }
  }, [nodes, kinds, cursor, selected, reveal, enter, onPick, fitAll]);

  // 포커스는 캔버스를 감싼 상자에 있다: 키는 그 상자가 받아 여기로 넘긴다.
  keys.current = onKey;
  // 표시등을 누르면 그 러너의 랙으로 가서 고른다(종료된 러너는 종료된 러너 줄로).
  const onLight = useCallback((runnerId: string) => {
    const id = kindsRef.current.has(runnerId) ? runnerId : RETIRED_ID;
    if (!kindsRef.current.has(id)) return;
    // 종료된 러너는 펼쳐 있으면 그 줄에, 아니면 접힌 줄 자체에.
    setCursor({ id, at: id === RETIRED_ID ? kindsRef.current.get(id)!.items.findIndex(item => item.runnerId === runnerId) : -1 }); focusBox(); requestAnimationFrame(() => reveal(id));
  }, [reveal, focusBox]);
  const onJob = useCallback((job: string, action: 'run' | 'cancel') => { void queueAct(board.id, action, job).catch(report); }, [board.id, report]);
  const acts = useMemo<Acts>(() => ({ onPick, onMenu, onTask, onRunner, onList, onNeed, onFold, onJob, onLight, ack: looked.ack }), [onPick, onMenu, onTask, onRunner, onList, onNeed, onFold, onJob, onLight, looked.ack]);
  return <ActsContext.Provider value={acts}>
    <div className="sp-keys">
      <ReactFlow nodes={nodes} nodeTypes={NODE_TYPES} onNodesChange={onNodesChange} onNodeDragStop={onDragStop} onNodeClick={onNodeClick} onNodeContextMenu={onNodeMenu} onPaneClick={() => { focusBox(); onPick(null); }}
        onMoveStart={event => { if (event) moved.current = true; }} onMoveEnd={(event, view) => { if (event) keep(() => ({ view })); }} defaultViewport={kept.view}
        minZoom={0.15} maxZoom={1.5} snapToGrid snapGrid={[8, 8]} panOnScroll zoomOnScroll={false} zoomOnPinch zoomActivationKeyCode={ZOOM_KEYS} zoomOnDoubleClick={false}
        nodesConnectable={false} nodesFocusable={false} elementsSelectable={false} disableKeyboardA11y deleteKeyCode={null} proOptions={{ hideAttribution: true }} ariaLabelConfig={ARIA}>
        <Background variant={BackgroundVariant.Lines} gap={40} lineWidth={1} />
        <ViewportPortal><Sections sections={sections} /><Wires nodes={nodes} kinds={kinds} sections={sections} /></ViewportPortal>
        <Controls showInteractive={false} showFitView={false} position="bottom-right">
          <ControlButton title="화면에 맞춤 (0)" aria-label="화면에 맞춤" onClick={fitAll}><Icon name="maximize" size={14} /></ControlButton>
          <ControlButton title="자동 배치" aria-label="자동 배치" onClick={tidy}><Icon name="reset" size={14} /></ControlButton>
        </Controls>
      </ReactFlow>
    </div>
    <Legend />
    <TurnBar board={board} failure={failure} orchId={orch.id} chips={chips} onChip={goChip} onInset={setInset} askCount={askCount} asksOpen={asksOpen} onAsks={onAsks} />
  </ActsContext.Provider>;
}

export const Space = memo(function Space(props: Props) {
  const box = useRef<HTMLDivElement>(null), [size, setSize] = useState<{ w: number; h: number } | null>(null);
  // 가려진 화면(크기 0)에서 캔버스를 만들면 화면 맞춤이 어긋난다: 크기가 생긴 뒤에 그리고, 창 크기가 바뀌면 열 높이를 다시 고른다.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const read = () => { const w = element.clientWidth, h = element.clientHeight; if (w > 0 && h > 0) setSize(now => now && now.w === w && now.h === h ? now : { w, h }); };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  // 조절 버튼을 누를 때 입력창의 포커스를 가져오지 않는다: 포커스가 빠지면 아래 입력창 높이가 바뀌어 버튼이 손 밑에서 움직이고, 누른 것이 듣지 않는다.
  const keepFocus = useCallback((event: ReactMouseEvent) => { if ((event.target as Element).closest('.react-flow__controls')) event.preventDefault(); }, []);
  const focusBox = useCallback(() => box.current?.focus({ preventScroll: true }), []);
  const keys = useRef<((event: KeyboardEvent) => void) | null>(null);
  return <div ref={box} className="sp" tabIndex={0} aria-label="작업" onMouseDownCapture={keepFocus} onKeyDown={event => keys.current?.(event)}>{size && <ReactFlowProvider><Canvas key={props.orch.id} {...props} size={size} focusBox={focusBox} keys={keys} /></ReactFlowProvider>}</div>;
});

const VIEW_KEY = 'ade.orch.view', STAGE_SEEN = 'ade.orch.stage-seen';
// 'stage': a plugin's view (PluginStage.tsx, plugin API v5); offered only while a plugin provides one, otherwise the canvas stands in for it.
export type BoardViewKind = 'stage' | 'space' | 'list';
const readView = (): BoardViewKind => { try { const saved = localStorage.getItem(VIEW_KEY); return saved === 'list' || saved === 'stage' ? saved : 'space'; } catch { return 'space'; } };
export function useBoardView(stage?: string): [BoardViewKind, (next: BoardViewKind) => void] {
  const [view, setView] = useState<BoardViewKind>(readView);
  const change = useCallback((next: BoardViewKind) => { setView(next); try { localStorage.setItem(VIEW_KEY, next); } catch { /* 저장이 막히면 다음에 기본 보기로 열린다 */ } }, []);
  // The first time a stage is there (a plugin just installed), it opens once; from then on the view last chosen stays (the user decided, 2026-12-14).
  useEffect(() => {
    if (!stage) return;
    try { if (localStorage.getItem(STAGE_SEEN)) return; localStorage.setItem(STAGE_SEEN, '1'); } catch { return; }
    change('stage');
  }, [stage, change]);
  return [view === 'stage' && !stage ? 'space' : view, change];
}
export function BoardViewSwitch({ view, stage, onChange }: { view: BoardViewKind; stage?: string; onChange(next: BoardViewKind): void }) {
  const kinds: [BoardViewKind, string][] = [...(stage ? [['stage', stage] as [BoardViewKind, string]] : []), ['space', '스페이스'], ['list', '목록']];
  return <span className="sp-seg" role="group" aria-label="보기">
    {kinds.map(([kind, label]) => <button type="button" key={kind} aria-pressed={view === kind} onClick={() => onChange(kind)}>{label}</button>)}
  </span>;
}
