import type { Board, BoardJob, BoardRunner, OrchTask } from './store';
import type { Topic, Turn } from './topics';
import type { UnitState } from './space-layout';

// 여러 랙에 나오는 작업의 버튼은 `owner` 랙에만 둔다: 같은 동작이 두 번 눌리지 않게.
export type Cell = { task: OrchTask; topic?: Topic; state: UnitState; why: string; owner: boolean; shared: boolean; turn?: Turn };
export type Item = { kind: 'cell'; cell: Cell } | { kind: 'next'; job: BoardJob; task?: OrchTask };
// `after`: 지금 일이 끝나면 이 러너가 맡을 작업(task.nextRunner), 같은 작업의 runner_send 예약이 items에 있으면 뺀다. `line`: 러너의 마지막 출력 한 줄(일하는 중에는 지금 하는 일).
// `handedOn`: the runner reported its part of the open task it is on done, and another runner is still on that task: the task is that runner's to show.
export type RackModel = { id: string; runner: BoardRunner; born: number; current?: Cell; items: Item[]; after: OrchTask[]; line?: string; mark?: 'need' | 'fresh' | 'stop'; handedOn?: boolean };
// What has no runner yet (jobs that start one, open work nobody holds), the work that ended with no runner found, and the runners that cannot come back.
export type Flow = { racks: RackModel[]; jobs: BoardJob[]; waiting: Cell[]; ended: Cell[]; retired: BoardRunner[] };

const OPEN: OrchTask['status'][] = ['active', 'waiting'];
const USER_WAITS = ['user_decision', 'user_action'];
const recent = (task: OrchTask) => task.closedAt ?? task.updatedAt;
// A runner's stop (a blocked or failed report) that its task closed after: the orchestrator dealt with it (it closed the task, often because the user said to
// drop what the runner waited for), so it is over. Left as a stop, the runner stood among the running ones with "멈춤 … 곧 결정으로" for days, and no decision
// ever came (blocked.js asks only about open tasks). Seen: beta27 배포, its Hub note runner's blocked report, task closed seven minutes later.
export const stopOver = (runner: Pick<BoardRunner, 'report'>, task: OrchTask | undefined) => {
  const report = runner.report;
  return Boolean(report && (report.status === 'blocked' || report.status === 'failed') && task && !OPEN.includes(task.status) && !task.following && (task.closedAt ?? task.updatedAt) >= report.at);
};
// 보관됐거나 사용자가 가져간 러너는 돌아오지 않는다: 랙 대신 아래 한 줄에 접는다.
export const retiredRunner = (runner: BoardRunner) => runner.state === 'archived' || Boolean(runner.detached);

export function buildRacks(board: Board, topics: readonly Topic[]): Flow {
  const topicOf = new Map<string, Topic>(), subOf = new Map<string, Topic['subs'][number]>();
  for (const topic of topics) for (const sub of topic.subs) if (sub.task) { topicOf.set(sub.task.id, topic); subOf.set(sub.task.id, sub); }
  const holds = new Map(board.runners.map(runner => [runner.id, runner.taskId]));
  // 목록과 같은 기준: 결정·물음은 카드가 있거나 작업이 사용자를 기다릴 때, 새 결과는 아직 확인하지 않은 결과, 멈춤은 오류로 기다리는 작업.
  const stateOf = (task: OrchTask): { state: UnitState; why: string; turn?: Turn } => {
    const topic = topicOf.get(task.id), open = OPEN.includes(task.status) || Boolean(task.following);
    const ask = topic?.turns.find(turn => turn.t === 'ask' && (turn.runnerId ? holds.get(turn.runnerId) === task.id : open));
    if (ask) return { state: 'need', why: '내 차례의 결정·승인이 이 작업에 있음', turn: ask };
    if (open && task.blockedOn && USER_WAITS.includes(task.blockedOn.kind)) return { state: 'need', why: `작업이 사용자를 기다림(blocked_on ${task.blockedOn.kind})` };
    const review = topic?.turns.find(turn => turn.t === 'review' && turn.task?.id === task.id);
    if (review || topic?.fresh.some(item => item.id === task.id)) return { state: 'fresh', why: '결과를 아직 확인하지 않음', ...(review && { turn: review }) };
    if (open && task.blockedOn?.kind === 'error') return { state: 'stop', why: '작업이 오류로 멈춤(blocked_on error)' };
    const sub = subOf.get(task.id), why = sub?.why ?? `작업 ${task.status}`;
    return { state: sub?.state === 'work' ? 'run' : sub?.state === 'done' || (!sub && !open) ? 'done' : 'wait', why };
  };
  const runners = board.runners.filter(runner => !retiredRunner(runner)).sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const tasks = new Map(board.tasks.map(task => [task.id, task]));
  // 서버는 러너가 다른 작업으로 옮기면 지난 작업에서 그 러너를 지운다: 보관된 결과의 러너와 러너가 쓴 보고서로만 찾는다.
  const pastOf = (runner: BoardRunner, now?: string) => {
    const wrote = new Set(board.reports.filter(head => head.by.kind === 'runner' && head.by.id === runner.id).map(head => head.taskId));
    return board.tasks.filter(task => task.id !== now && (task.runnerIds.includes(runner.id) || task.results?.some(result => result.runnerIds?.includes(runner.id)) || wrote.has(task.id))).sort((a, b) => recent(b) - recent(a));
  };
  const plan = runners.map(runner => { const now = runner.taskId ? tasks.get(runner.taskId) : undefined; return { runner, now, past: pastOf(runner, now?.id) }; });
  const holders = new Map<string, string[]>(), seen = new Map<string, string>();
  // Its part is done and another runner (one given work and not yet reported) goes on with the task: it is not running that task any more, and the task's
  // buttons go to a runner still on it.
  const handed = new Set(plan.filter(({ runner, now }) => now && OPEN.includes(now.status) && runner.report?.status === 'done'
    && board.runners.some(other => other.id !== runner.id && other.taskId === now.id && !retiredRunner(other) && !other.report)).map(({ runner }) => runner.id));
  for (const { runner, now } of plan) if (now) holders.set(now.id, [...holders.get(now.id) ?? [], runner.id]);
  for (const [task, ids] of holders) holders.set(task, [...ids.filter(id => !handed.has(id)), ...ids.filter(id => handed.has(id))]);
  for (const [task, ids] of holders) seen.set(task, ids[0]!);
  for (const { runner, past } of plan) for (const task of past) if (!seen.has(task.id)) seen.set(task.id, runner.id);
  const planned = board.tasks.filter(task => task.nextRunner && OPEN.includes(task.status) && plan.some(item => item.runner.id === task.nextRunner));
  for (const task of planned) if (!seen.has(task.id)) seen.set(task.id, task.nextRunner!);
  const cellOf = (task: OrchTask, rack: string, owner = seen.get(task.id) === rack): Cell => {
    const { state, why, turn } = stateOf(task);
    return { task, ...(topicOf.get(task.id) && { topic: topicOf.get(task.id) }), state, why, owner, shared: !owner && (holders.get(task.id)?.includes(rack) ?? false), ...(owner && turn && { turn }) };
  };
  const markOf = (cells: Cell[]) => (['need', 'stop', 'fresh'] as const).find(state => cells.some(cell => cell.owner && cell.state === state));
  const live = new Set(runners.map(runner => runner.id));
  const racks = plan.map(({ runner, now, past }): RackModel => {
    const current = now && cellOf(now, runner.id);
    const next = board.queue.filter(job => job.tool === 'runner_send' && job.target === runner.id && job.status === 'waiting').sort((a, b) => a.dueAt - b.dueAt);
    const after = planned.filter(task => task.nextRunner === runner.id && task.id !== now?.id && !next.some(job => job.taskId === task.id)).sort((a, b) => a.createdAt - b.createdAt);
    // 한 러너가 끝낸 작업이 다시 열려 같은 러너가 이어 맡을 계획이면 "다음" 베이에만 둔다: 지난 베이에도 나오면 같은 작업이 한 랙에 두 번 보이고 키가 겹친다.
    const cells = past.filter(task => !after.some(item => item.id === task.id)).map(task => cellOf(task, runner.id));
    const items: Item[] = [...next.map(job => ({ kind: 'next' as const, job, ...(job.taskId && tasks.get(job.taskId) && { task: tasks.get(job.taskId)! }) })), ...cells.map(cell => ({ kind: 'cell' as const, cell }))];
    const mark = markOf([...(current ? [current] : []), ...cells]), line = runner.status === 'working' ? runner.liveLine : runner.lastLine; // 일하는 동안은 지금 하는 일만: 지난 턴의 답(lastLine)을 지금 하는 일처럼 보이지 않는다
    const handedOn = handed.has(runner.id);
    return { id: runner.id, runner, born: runner.startedAt, ...(current && { current }), items, after, ...(line && { line }), ...(mark && { mark }), ...(handedOn && { handedOn }) };
  });
  // 대기열: 러너를 새로 시작할 예약, 실패한 예약, 있는 러너에게 갈 수 없는 메시지. 러너 확인(task_recheck)은 작업 칸의 남은 시간으로 보인다.
  const jobs = board.queue.filter(job => job.tool === 'runner_start' || (job.tool === 'runner_send' && (job.status === 'failed' || !live.has(job.target))));
  const loose = board.tasks.filter(task => !seen.has(task.id)).map(task => cellOf(task, 'queue', true));
  // A finished task is never work to come, checked or not: it stands in 끝난 작업, the ones still to check first (so the fold does not hide them).
  const over = (cell: Cell) => !OPEN.includes(cell.task.status) && !cell.task.following, unchecked = (cell: Cell) => Number(cell.state === 'fresh');
  return { racks, jobs, waiting: loose.filter(cell => !over(cell)).sort((a, b) => a.task.createdAt - b.task.createdAt),
    ended: loose.filter(over).sort((a, b) => unchecked(b) - unchecked(a) || recent(b.task) - recent(a.task)), retired: board.runners.filter(retiredRunner) };
}
// 다 완료된 러너: 쉬는 중이고, 사용자가 확인할 것(새 결과·결정·직접 할 일·승인·질문·로그인·멈춤)도, 이어서 할 일(다음 베이)도, 열린 지금 작업도 없다.
// 이런 러너만 흐리게 그리고 완료 칸으로 보낸다: 쉬기만 하고 새 결과가 남았으면 아직 볼 것이 있다.
// A stop its task closed after is over (stopOver above), and so is the runner's part of an open task another runner goes on with (`handedOn`): seen, a
// runner whose question the user said to drop, and four runners that had finished their parts of a shared task, all stood among the running ones for hours.
// What keeps a runner's rack among the running ones; null when it is settled (the 완료 side).
export function unsettledWhy(rack: Pick<RackModel, 'runner' | 'current' | 'items' | 'after' | 'mark' | 'handedOn'>): string | null {
  const runner = rack.runner;
  if (runner.state !== 'parked') return `러너가 쉬지 않음(state ${runner.state})`;
  if (runner.status === 'working' || runner.status === 'attention') return `러너 status ${runner.status}`;
  if (runner.asked || runner.approvals) return '러너가 물음·승인을 기다림';
  if (runner.loginRequired) return '러너 계정 로그인이 필요함';
  if ((runner.report?.status === 'blocked' || runner.report?.status === 'failed') && !stopOver(runner, rack.current?.task)) return `러너의 ${runner.report.status} 보고가 처리되지 않음`;
  if (rack.mark) return `확인할 것이 있는 작업이 꽂혀 있음(${rack.mark})`;
  if (rack.after.length || rack.items.some(item => item.kind === 'next')) return '이어서 할 일이 예약돼 있음';
  if (rack.current && (OPEN.includes(rack.current.task.status) || rack.current.task.following) && !rack.handedOn) return `지금 작업이 열려 있음(${rack.current.task.status})`;
  const cells = [...(rack.current ? [rack.current] : []), ...rack.items.flatMap(item => item.kind === 'cell' ? [item.cell] : [])];
  const left = cells.find(cell => cell.owner && (cell.state === 'need' || cell.state === 'fresh' || cell.state === 'stop'));
  return left ? `확인할 것이 있는 작업이 있음(${left.state})` : null;
}
export const settledRack = (rack: Parameters<typeof unsettledWhy>[0]) => unsettledWhy(rack) === null;
// 러너 번호: 만든 순서(같으면 id)로 1부터. 종료된 러너도 세므로, 쉬거나 종료돼도 다른 러너의 번호가 당겨지지 않는다.
export function runnerNumbers(runners: readonly Pick<BoardRunner, 'id' | 'startedAt'>[]): Map<string, number> {
  const sorted = [...runners].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id, undefined, { numeric: true }));
  return new Map(sorted.map((runner, index) => [runner.id, index + 1]));
}
