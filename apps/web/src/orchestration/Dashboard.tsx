// The orchestration mode's screen (docs/ORCHESTRATOR.md, "대시보드"): every runner of the orchestrator in front at once, grouped under the task
// it works on, each as a tile with where it stands, what it said last, what it has cost and how full its context is. A task's header carries
// how far its steps are. Picking a tile or a header opens its detail beside the board (OrchestrationView.tsx); the board itself is read only,
// the user changes it by talking to the orchestrator in the floating chat at the bottom.
import { memo, useMemo, useRef } from 'react';
import { basename } from '../api';
import { Icon, IconButton } from '../Icon';
import { can } from '../transport';
import { BlockedLine, ModelTag, NewMark, ReportBadge, money, runnerMark, settled, statusLabel, statusTip, Steps, STATUS_LABEL, STATUS_TIP, tokens, waitMark } from './Board';
import { TaskChanges } from './Changes';
import { useFlip, usePresence } from './motion';
import { QueueList, SpendStops } from './QueueList';
import { isNewlyFinished, reportRows, useReadMap } from './report-read';
import { retryBoard, type Board, type BoardRunner, type OrchTask, type Orchestrator } from './store';

export type DetailOf = { kind: 'runner'; id: string } | { kind: 'task'; id: string; report?: string } | { kind: 'reports' } | { kind: 'project'; root: string };

const OPEN: OrchTask['status'][] = ['active', 'waiting'];
const runnerKey = (runner: BoardRunner) => runner.id;
const groupKey = (group: Group) => group.key;
type Group = { key: string; task?: OrchTask; runners: BoardRunner[] };

// How full a runner's context is against where it is compacted by itself, 0 to 1 (nothing known: no meter).
// How long ago it started, in the largest unit (it is read again whenever the board is).
const since = (at: number) => { const min = Math.max(0, Math.round((Date.now() - at) / 60000)); return min < 1 ? '방금 시작' : min < 60 ? `${min}분째` : min < 1440 ? `${Math.floor(min / 60)}시간째` : `${Math.floor(min / 1440)}일째`; };
const fill = (runner: BoardRunner) => runner.contextTokens && runner.compactAt ? Math.min(1, runner.contextTokens / runner.compactAt) : undefined;

const RunnerTile = memo(function RunnerTile({ runner, selected, leaving, onOpen }: { runner: BoardRunner; selected: boolean; leaving: boolean; onOpen(id: string): void }) {
  const mark = runnerMark(runner), line = runner.asked ?? runner.report?.summary ?? runner.lastLine, meter = fill(runner);
  return <li data-flip={runner.id} data-leaving={leaving || undefined} className="orch-tile-slot">
    <button type="button" className="orch-tile" data-tone={mark.tone} data-agent={runner.agent} data-asked={runner.asked ? '' : undefined} aria-current={selected || undefined} aria-label={`${runner.title} ${mark.label}`} disabled={leaving} onClick={() => onOpen(runner.id)}>
      <span className="orch-tile-head">
        <Icon name={runner.agent} size={13} /><b>{runner.title}</b>
        <span className="orch-runner-state" data-tone={mark.tone} title={mark.tip}>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}{mark.label}</span>
      </span>
      <span className="orch-tile-where"><span title={runner.root}>{basename(runner.root)}</span><ModelTag model={runner.model} effort={runner.effort} /></span>
      {/* The line changes as the runner works: it is keyed by its text so a new one fades in instead of snapping. */}
      <span className="orch-tile-line" key={line ?? ''}>{line || (mark.tone === 'work' ? '작업을 시작했어요' : '')}</span>
      {<span className="orch-tile-tokens" aria-label="토큰 사용량">
        {([['입력', runner.tokens?.input ?? 0, '새로 읽은 입력 토큰'], ['출력', runner.tokens?.output ?? 0, '쓴 출력 토큰'], ['캐시 읽기', runner.tokens?.cacheRead ?? 0, '캐시에서 다시 읽은 토큰. 싸게 처리됩니다'], ['캐시 쓰기', runner.tokens?.cacheCreate ?? 0, '캐시에 새로 기록한 토큰']] as const).map(([label, value, tip]) =>
          <span key={label} title={tip}><small>{label}</small><b>{runner.tokens ? tokens(value) : '—'}</b></span>)}
      </span>}
      <span className="orch-tile-foot">
        {runner.startedAt > 0 && <span title="이 러너를 시작한 뒤 지난 시간">{since(runner.startedAt)}</span>}
        <span title="일을 받아 답한 횟수">{runner.turns}턴</span>
        {/* Only Claude reports what a turn cost: for the others $0 would be a wrong number, so the cost is a dash (their tokens show above). */}
        {runner.agent === 'claude' ? <span title="이 러너가 쓴 비용">{money(runner.costUsd)}</span> : <span title="이 에이전트는 비용을 알려 주지 않아요">비용 —</span>}
        {/* Always there, so the tiles line up: nothing known yet is a dash and an empty track. */}
        <span className="orch-tile-ctx" title={runner.contextTokens ? `컨텍스트로 쓰고 있는 양 ${tokens(runner.contextTokens)}${runner.compactAt ? ` / ${tokens(runner.compactAt)}. 다 차면 자동으로 요약합니다` : '. 자동 요약 기준은 아직 몰라요'}` : '아직 컨텍스트를 쓰지 않았어요'}>
          컨텍스트 {runner.contextTokens ? tokens(runner.contextTokens) : '—'}<i className="orch-meter" aria-hidden="true"><i style={{ transform: `scaleX(${meter ?? 0})` }} /></i>
        </span>
        {runner.compactions !== undefined && runner.compactions > 0 && <span title="대화를 요약해 컨텍스트를 줄인 횟수">요약 {runner.compactions}회</span>}
      </span>
    </button>
  </li>;
});

function GroupHead({ group, board, selected, onTask }: { group: Group; board: Board | null; selected: boolean; onTask(id: string): void }) {
  const task = group.task;
  if (!task) return <header className="orch-group-head" data-loose=""><span className="orch-group-title" title="지금 맡은 작업이 없는 러너예요. 누르면 대화를 볼 수 있어요">작업 없는 러너</span></header>;
  const done = task.steps.filter(settled).length, doing = task.steps.find(step => step.state === 'doing');
  const cost = group.runners.reduce((sum, runner) => sum + runner.costUsd, 0);
  return <header className="orch-group-head">
    <button type="button" className="orch-group-open" aria-current={selected || undefined} title="작업 상세 보기" onClick={() => onTask(task.id)}>
      <span className="orch-group-title">{task.title}</span>
      <em data-status={task.status} data-wait={waitMark(task)?.tone} title={statusTip(task)}>{statusLabel(task)}</em>
      {task.steps.length > 0 && <small className="orch-group-steps" title={`단계 ${task.steps.length}개 중 ${done}개 끝남`}>{done}/{task.steps.length}</small>}
      <ReportBadge board={board} task={task} />
      <small title="이 작업의 러너가 쓴 비용">{money(cost)}</small>
      <Icon name="chevronRight" size={13} />
    </button>
    {task.steps.length > 0 && <i className="orch-progress" aria-hidden="true"><i style={{ transform: `scaleX(${done / task.steps.length})` }} /></i>}
    <BlockedLine task={task} />
    {doing && <p className="orch-group-now" key={doing.text}>{doing.text}</p>}
  </header>;
}

const TaskGroup = memo(function TaskGroup({ group, board, leaving, detail, onRunner, onTask }: { group: Group; board: Board | null; leaving: boolean; detail: DetailOf | null; onRunner(id: string): void; onTask(id: string): void }) {
  const tiles = usePresence(group.runners, runnerKey), list = useRef<HTMLUListElement>(null);
  useFlip(list, ':scope > [data-flip]');
  return <section className="orch-group" data-flip={`g:${group.key}`} data-leaving={leaving || undefined} aria-label={group.task?.title ?? '작업 없는 러너'}>
    <GroupHead group={group} board={board} selected={detail?.kind === 'task' && detail.id === group.task?.id} onTask={onTask} />
    <div className="orch-group-body" data-steps={group.task?.steps.length ? '' : undefined}>
    {group.task && group.task.steps.length > 0 && <div className="orch-group-steps-box" aria-label="할 일"><Steps steps={group.task.steps} /></div>}
    {tiles.length > 0 ? <ul ref={list} className="orch-tiles">{tiles.map(({ item, key, leaving: going }) => <RunnerTile key={key} runner={item} leaving={going} selected={detail?.kind === 'runner' && detail.id === item.id} onOpen={onRunner} />)}</ul>
      : <p className="orch-group-empty">러너를 기다리는 중</p>}
    </div>
  </section>;
});

// A closed task: one quiet row; its runners are in its detail.
function ClosedRow({ task, board, selected, onTask }: { task: OrchTask; board: Board; selected: boolean; onTask(id: string): void }) {
  const runners = task.runnerIds.map(id => board.runners.find(runner => runner.id === id)).filter((runner): runner is BoardRunner => Boolean(runner));
  const cost = runners.reduce((sum, runner) => sum + runner.costUsd, 0);
  const fresh = isNewlyFinished(useReadMap(), board.id, task);
  return <li data-flip={`c:${task.id}`}><button type="button" className="orch-closed" data-status={task.status} data-new={fresh || undefined} aria-current={selected || undefined} onClick={() => onTask(task.id)}>
    <Icon name={task.status === 'done' ? 'check' : task.status === 'failed' ? 'error' : 'x'} size={12} />
    <span>{task.title}</span>{fresh && <span className="orch-fresh">새로</span>}<em data-status={task.status}>{STATUS_LABEL[task.status]}</em><ReportBadge board={board} task={task} />
    {task.summary && <small className="orch-closed-summary">{task.summary}</small>}
    {cost > 0 && <small>{money(cost)}</small>}
  </button></li>;
}

// A first request, for someone who does not know what to ask: a click puts it in the composer to be finished there, never sends it.
const EXAMPLES = ['이 프로젝트가 어떻게 돌아가는지 설명해 줘', '버그를 찾아서 고쳐 줘: ', '테스트가 부족한 곳에 테스트를 추가해 줘', 'README를 처음 보는 사람도 알 수 있게 정리해 줘'];
const prefill = (chatId: string, text: string) => window.dispatchEvent(new CustomEvent('ade:ui-prefill', { detail: { chatId, text, replace: true } }));

// The last finished task while nothing else is open: what it did and what it changed in front, instead of one line at the end of an empty screen.
function LatestResult({ task, board, onTask, ask }: { task: OrchTask; board: Board; onTask(id: string): void; ask?(text: string): void }) {
  const cost = task.runnerIds.reduce((sum, id) => sum + (board.runners.find(runner => runner.id === id)?.costUsd ?? 0), 0);
  return <section className="orch-latest" data-flip={`l:${task.id}`} data-status={task.status} data-new={isNewlyFinished(useReadMap(), board.id, task) || undefined} aria-label="방금 끝난 일">
    <header><Icon name={task.status === 'done' ? 'check' : task.status === 'failed' ? 'error' : 'x'} size={14} /><small>방금 끝난 일</small><strong>{task.title}</strong><NewMark board={board} task={task} />
      <em data-status={task.status} title={STATUS_TIP[task.status]}>{STATUS_LABEL[task.status]}</em><ReportBadge board={board} task={task} />{cost > 0 && <small title="이 작업의 러너가 쓴 비용">{money(cost)}</small>}</header>
    {task.summary && <p className="orch-latest-summary">{task.summary}</p>}
    <TaskChanges orchId={board.id} task={task} ask={ask} compact />
    <footer><button type="button" onClick={() => onTask(task.id)}>자세히 보기<Icon name="chevronRight" size={13} /></button><small>이어서 할 일은 아래 입력창에 적으세요</small></footer>
  </section>;
}

// `failure`: what the last read of the board said when it failed (empty when it worked): the board is not drawn as an empty one then.
type Props = { orch: Orchestrator; board: Board | null; failure?: string; detail: DetailOf | null; onRunner(id: string): void; onTask(id: string): void; onSettings?(): void; onReports?(): void; report(cause: unknown): void; ask?(text: string): void };
export const Dashboard = memo(function Dashboard({ orch, board, failure = '', detail, onRunner, onTask, onSettings, onReports, report, ask }: Props) {
  const read = useReadMap();
  const groups = useMemo<Group[]>(() => {
    if (!board) return [];
    const byId = new Map(board.runners.map(runner => [runner.id, runner]));
    const open = board.tasks.filter(task => OPEN.includes(task.status)).map(task => ({ key: task.id, task, runners: task.runnerIds.map(id => byId.get(id)).filter((runner): runner is BoardRunner => Boolean(runner) && runner!.state !== 'archived') }));
    // Runners on no task (or on a closed one) that are still around still do work the user may want to look at.
    const placed = new Set(open.flatMap(group => group.runners.map(runner => runner.id)));
    const closedIds = new Set(board.tasks.filter(task => !OPEN.includes(task.status)).flatMap(task => task.runnerIds));
    const loose = board.runners.filter(runner => runner.state !== 'archived' && !placed.has(runner.id) && (!closedIds.has(runner.id) || runner.status === 'working' || runner.asked || runner.approvals));
    return loose.length ? [...open, { key: '~loose', runners: loose }] : open;
  }, [board]);
  const closed = useMemo(() => board ? board.tasks.filter(task => !OPEN.includes(task.status)).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)) : [], [board]);
  const shown = usePresence(groups, groupKey);
  const box = useRef<HTMLDivElement>(null);
  useFlip(box, ':scope > [data-flip]');

  const unread = board ? reportRows(board, read, true).length : 0;
  const live = board?.runners.filter(runner => runner.state !== 'archived') ?? [];
  const working = live.filter(runner => runner.status === 'working').length, asking = orch.needs; // what waits in 확인 필요 above the composer, the orchestrator's own questions too
  const empty = Boolean(board) && !groups.length && !closed.length && !board!.queue.length && !board!.stops.length;
  // Nothing open: the last finished task leads the screen; the others stay one row each below it.
  const latest = !groups.length && closed.length ? closed[0] : undefined, earlier = latest ? closed.slice(1) : closed;

  return <div ref={box} className="orch-dash" aria-label="대시보드">
    <header className="orch-dash-head">
      <span className="orch-dash-title" data-agent={orch.agent}><Icon name={orch.agent} size={15} /><strong>{orch.title}</strong>{orch.model && <ModelTag model={orch.model} effort={orch.effort} title="모델과 Effort. 입력창 아래에서 바꿉니다" />}</span>
      {board && <span className="orch-dash-stats" role="list" aria-label="요약">
        <span role="listitem" data-tone={working ? 'work' : undefined} title="지금 일하고 있는 러너"><i className="orch-dot" aria-hidden="true" /><b>{working}</b>일하는 중</span>
        <span role="listitem" data-tone={asking ? 'ask' : undefined} title="승인이나 답을 기다리는 러너. 입력창 위에서 답할 수 있어요"><b>{asking}</b>확인 필요</span>
        <span role="listitem" title="러너는 작업을 맡아 프로젝트에서 일하는 AI 채팅이에요"><b>{live.length}</b>러너</span>
        {board.totals.costUsd > 0 && <span role="listitem" title="이 오케스트레이터와 러너가 쓴 비용"><b>{money(board.totals.costUsd)}</b></span>}
      </span>}
      {board && onReports && <button type="button" className="orch-reports-open" aria-current={detail?.kind === 'reports' || undefined} data-unread={unread > 0 || undefined} onClick={onReports}
        title={unread ? `읽지 않은 보고서 ${unread}개. 전체 ${board.reports.length}개를 모아 봅니다` : board.reports.length ? `보고서 ${board.reports.length}개를 모아 봅니다` : '아직 보고서가 없어요'}><Icon name="file" size={13} />보고서{unread > 0 ? <em aria-label={`읽지 않음 ${unread}`}>{unread}</em> : board.reports.length > 0 && <small>{board.reports.length}</small>}</button>}
      {onSettings && can('orch/update') && <IconButton icon="settings" label="이 오케스트레이터 설정" onClick={onSettings} />}
    </header>
    {!board && !failure && <p className="orch-dash-loading" role="status">보드를 불러오는 중이에요</p>}
    {failure && <div className="orch-fail" role="alert"><span>{board ? '최신 보드를 불러오지 못했어요. 지금 보이는 것은 이전 내용이에요.' : '보드를 불러오지 못했어요.'}</span><button type="button" className="secondary" onClick={() => retryBoard(orch.id)}>다시 시도</button></div>}
    {board && (board.stops.length > 0 || board.queue.length > 0) && <div className="orch-dash-notes"><SpendStops board={board} /><QueueList board={board} report={report} /></div>}
    {empty && <div className="orch-dash-empty" role="status"><Icon name="layers" size={22} /><strong>아직 맡긴 일이 없어요</strong>
      <ol>
        <li><Icon name="chat" size={14} /><span>아래 입력창에 할 일을 적으면 오케스트레이터가 작업으로 나눠요</span></li>
        <li><Icon name="hub" size={14} /><span>러너(작업을 맡은 AI 채팅)가 프로젝트에서 일하고, 러너마다 진행 상황이 여기에 보여요</span></li>
        <li><Icon name="bell" size={14} /><span>승인이나 답이 필요하면 입력창 바로 위 확인 필요에 모여요</span></li>
      </ol>
      {can('chat/send') && <div className="orch-examples" aria-label="이렇게 시작해 보세요"><small>이렇게 시작해 보세요</small>{EXAMPLES.map(text => <button type="button" key={text} onClick={() => prefill(orch.chatId, text)}>{text.replace(/: $/, '')}</button>)}</div>}
    </div>}
    {shown.map(({ item, key, leaving }) => <TaskGroup key={key} group={item} board={board} leaving={leaving} detail={detail} onRunner={onRunner} onTask={onTask} />)}
    {latest && <LatestResult task={latest} board={board!} onTask={onTask} ask={ask} />}
    {earlier.length > 0 && <section className="orch-group orch-done" data-flip="g:~closed" aria-label="끝난 작업">
      <header className="orch-group-head" data-loose=""><span className="orch-group-title">{latest ? '이전에 끝난 작업' : '끝난 작업'}</span><small>{earlier.length}</small></header>
      <ul className="orch-closed-list">{earlier.map(task => <ClosedRow key={task.id} task={task} board={board!} selected={detail?.kind === 'task' && detail.id === task.id} onTask={onTask} />)}</ul>
    </section>}
  </div>;
});
