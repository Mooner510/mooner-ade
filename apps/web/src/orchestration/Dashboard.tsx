// The orchestration mode's screen (docs/ORCHESTRATOR.md, "대시보드"): every runner of the orchestrator in front at once, grouped under the task
// it works on, each as a tile with where it stands, what it said last, what it has cost and how full its context is. A task's header carries
// how far its steps are. Picking a tile or a header opens its detail beside the board (OrchestrationView.tsx); the board itself is read only,
// the user changes it by talking to the orchestrator in the floating chat at the bottom.
import { memo, useMemo, useRef } from 'react';
import { basename } from '../api';
import { Icon, IconButton } from '../Icon';
import { can } from '../transport';
import { modelText, money, runnerMark, settled, STATUS_LABEL, STATUS_TIP, tokens } from './Board';
import { useFlip, usePresence } from './motion';
import { QueueList, SpendStops } from './QueueList';
import type { Board, BoardRunner, OrchTask, Orchestrator } from './store';

export type DetailOf = { kind: 'runner'; id: string } | { kind: 'task'; id: string } | { kind: 'project'; root: string };

const OPEN: OrchTask['status'][] = ['active', 'waiting'];
const runnerKey = (runner: BoardRunner) => runner.id;
const groupKey = (group: Group) => group.key;
type Group = { key: string; task?: OrchTask; runners: BoardRunner[] };

// How full a runner's context is against where it is compacted by itself, 0 to 1 (nothing known: no meter).
const fill = (runner: BoardRunner) => runner.contextTokens && runner.compactAt ? Math.min(1, runner.contextTokens / runner.compactAt) : undefined;

const RunnerTile = memo(function RunnerTile({ runner, selected, leaving, onOpen }: { runner: BoardRunner; selected: boolean; leaving: boolean; onOpen(id: string): void }) {
  const mark = runnerMark(runner), line = runner.asked ?? runner.report?.summary ?? runner.lastLine, meter = fill(runner);
  return <li data-flip={runner.id} data-leaving={leaving || undefined} className="orch-tile-slot">
    <button type="button" className="orch-tile" data-tone={mark.tone} data-agent={runner.agent} data-asked={runner.asked ? '' : undefined} aria-current={selected || undefined} aria-label={`${runner.title} ${mark.label}`} disabled={leaving} onClick={() => onOpen(runner.id)}>
      <span className="orch-tile-head">
        <Icon name={runner.agent} size={13} /><b>{runner.title}</b>
        <span className="orch-runner-state" data-tone={mark.tone} title={mark.tip}>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}{mark.label}</span>
      </span>
      <span className="orch-tile-where"><span title={runner.root}>{basename(runner.root)}</span>{modelText(runner.model, runner.effort) && <span title="모델과 Effort">{modelText(runner.model, runner.effort)}</span>}</span>
      {/* The line changes as the runner works: it is keyed by its text so a new one fades in instead of snapping. */}
      <span className="orch-tile-line" key={line ?? ''}>{line || (mark.tone === 'work' ? '작업을 시작했어요' : '')}</span>
      <span className="orch-tile-foot">
        {runner.turns > 0 && <span title="일을 받아 답한 횟수">{runner.turns}턴</span>}
        {runner.costUsd > 0 && <span title="이 러너가 쓴 비용">{money(runner.costUsd)}</span>}
        {runner.contextTokens !== undefined && runner.contextTokens > 0 && <span className="orch-tile-ctx" title={`대화 기억에 쓰고 있는 양 ${tokens(runner.contextTokens)}${runner.compactAt ? ` / ${tokens(runner.compactAt)}. 다 차면 자동으로 요약합니다` : ''}`}>
          {tokens(runner.contextTokens)}{meter !== undefined && <i className="orch-meter" aria-hidden="true"><i style={{ transform: `scaleX(${meter})` }} /></i>}
        </span>}
        {runner.compactions !== undefined && runner.compactions > 0 && <span title="대화를 요약해 기억을 줄인 횟수">요약 {runner.compactions}회</span>}
      </span>
    </button>
  </li>;
});

function GroupHead({ group, selected, onTask }: { group: Group; selected: boolean; onTask(id: string): void }) {
  const task = group.task;
  if (!task) return <header className="orch-group-head" data-loose=""><span className="orch-group-title" title="지금 맡은 작업이 없는 러너예요. 누르면 대화를 볼 수 있어요">작업 없는 러너</span></header>;
  const done = task.steps.filter(settled).length, doing = task.steps.find(step => step.state === 'doing');
  const cost = group.runners.reduce((sum, runner) => sum + runner.costUsd, 0);
  return <header className="orch-group-head">
    <button type="button" className="orch-group-open" aria-current={selected || undefined} title="작업 상세 보기" onClick={() => onTask(task.id)}>
      <span className="orch-group-title">{task.title}</span>
      <em data-status={task.status} title={STATUS_TIP[task.status]}>{STATUS_LABEL[task.status]}</em>
      {task.steps.length > 0 && <small className="orch-group-steps" title={`단계 ${task.steps.length}개 중 ${done}개 끝남`}>{done}/{task.steps.length}</small>}
      {cost > 0 && <small title="이 작업의 러너가 쓴 비용">{money(cost)}</small>}
      <Icon name="chevronRight" size={13} />
    </button>
    {task.steps.length > 0 && <i className="orch-progress" aria-hidden="true"><i style={{ transform: `scaleX(${done / task.steps.length})` }} /></i>}
    {doing && <p className="orch-group-now" key={doing.text}>{doing.text}</p>}
  </header>;
}

const TaskGroup = memo(function TaskGroup({ group, leaving, detail, onRunner, onTask }: { group: Group; leaving: boolean; detail: DetailOf | null; onRunner(id: string): void; onTask(id: string): void }) {
  const tiles = usePresence(group.runners, runnerKey), list = useRef<HTMLUListElement>(null);
  useFlip(list, ':scope > [data-flip]');
  return <section className="orch-group" data-flip={`g:${group.key}`} data-leaving={leaving || undefined} aria-label={group.task?.title ?? '작업 없는 러너'}>
    <GroupHead group={group} selected={detail?.kind === 'task' && detail.id === group.task?.id} onTask={onTask} />
    {tiles.length > 0 ? <ul ref={list} className="orch-tiles">{tiles.map(({ item, key, leaving: going }) => <RunnerTile key={key} runner={item} leaving={going} selected={detail?.kind === 'runner' && detail.id === item.id} onOpen={onRunner} />)}</ul>
      : <p className="orch-group-empty">러너를 기다리는 중</p>}
  </section>;
});

// A closed task: one quiet row; its runners are in its detail.
function ClosedRow({ task, board, selected, onTask }: { task: OrchTask; board: Board; selected: boolean; onTask(id: string): void }) {
  const runners = task.runnerIds.map(id => board.runners.find(runner => runner.id === id)).filter((runner): runner is BoardRunner => Boolean(runner));
  const cost = runners.reduce((sum, runner) => sum + runner.costUsd, 0);
  return <li data-flip={`c:${task.id}`}><button type="button" className="orch-closed" data-status={task.status} aria-current={selected || undefined} onClick={() => onTask(task.id)}>
    <Icon name={task.status === 'done' ? 'check' : task.status === 'failed' ? 'error' : 'x'} size={12} />
    <span>{task.title}</span>
    {task.summary && <small className="orch-closed-summary">{task.summary}</small>}
    {cost > 0 && <small>{money(cost)}</small>}
  </button></li>;
}

type Props = { orch: Orchestrator; board: Board | null; detail: DetailOf | null; onRunner(id: string): void; onTask(id: string): void; onSettings?(): void; report(cause: unknown): void };
export const Dashboard = memo(function Dashboard({ orch, board, detail, onRunner, onTask, onSettings, report }: Props) {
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

  const live = board?.runners.filter(runner => runner.state !== 'archived') ?? [];
  const working = live.filter(runner => runner.status === 'working').length, asking = live.filter(runner => runner.approvals || runner.asked || runner.status === 'attention').length;
  const empty = Boolean(board) && !groups.length && !closed.length && !board!.queue.length && !board!.stops.length;

  return <div ref={box} className="orch-dash" aria-label="대시보드">
    <header className="orch-dash-head">
      <span className="orch-dash-title" data-agent={orch.agent}><Icon name={orch.agent} size={15} /><strong>{orch.title}</strong>{orch.model && <small title="모델과 Effort. 입력창 아래에서 바꿉니다">{modelText(orch.model, orch.effort)}</small>}</span>
      <span className="orch-dash-stats" role="list" aria-label="요약">
        <span role="listitem" data-tone={working ? 'work' : undefined} title="지금 일하고 있는 러너"><i className="orch-dot" aria-hidden="true" /><b>{working}</b>일하는 중</span>
        <span role="listitem" data-tone={asking ? 'ask' : undefined} title="승인이나 답을 기다리는 러너. 입력창 위에서 답할 수 있어요"><b>{asking}</b>확인 필요</span>
        <span role="listitem" title="러너는 작업을 맡아 프로젝트에서 일하는 AI 채팅이에요"><b>{live.length}</b>러너</span>
        {board && board.totals.costUsd > 0 && <span role="listitem" title="이 오케스트레이터와 러너가 쓴 비용"><b>{money(board.totals.costUsd)}</b></span>}
      </span>
      {onSettings && can('orch/update') && <IconButton icon="settings" label="이 오케스트레이터 설정" onClick={onSettings} />}
    </header>
    {board && (board.stops.length > 0 || board.queue.length > 0) && <div className="orch-dash-notes"><SpendStops board={board} /><QueueList board={board} report={report} /></div>}
    {empty && <div className="orch-dash-empty" role="status"><Icon name="layers" size={22} /><strong>아직 맡긴 일이 없어요</strong>
      <ol>
        <li><Icon name="chat" size={14} /><span>아래 입력창에 할 일을 적으면 오케스트레이터가 작업으로 나눠요</span></li>
        <li><Icon name="hub" size={14} /><span>러너(작업을 맡은 AI 채팅)가 프로젝트에서 일하고, 러너마다 진행 상황이 여기에 보여요</span></li>
        <li><Icon name="bell" size={14} /><span>승인이나 답이 필요하면 입력창 바로 위 확인 필요에 모여요</span></li>
      </ol>
    </div>}
    {shown.map(({ item, key, leaving }) => <TaskGroup key={key} group={item} leaving={leaving} detail={detail} onRunner={onRunner} onTask={onTask} />)}
    {closed.length > 0 && <section className="orch-group orch-done" data-flip="g:~closed" aria-label="끝난 작업">
      <header className="orch-group-head" data-loose=""><span className="orch-group-title">끝난 작업</span><small>{closed.length}</small></header>
      <ul className="orch-closed-list">{closed.map(task => <ClosedRow key={task.id} task={task} board={board!} selected={detail?.kind === 'task' && detail.id === task.id} onTask={onTask} />)}</ul>
    </section>}
  </div>;
});
