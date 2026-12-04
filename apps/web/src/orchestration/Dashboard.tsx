// The orchestration mode's screen (docs/ORCHESTRATOR.md, "대시보드"): every runner of the orchestrator in front at once, grouped under the task
// it works on, each as a tile with where it stands, what it said last, what it has cost and how full its context is. A task's header carries
// how far its steps are. Picking a tile or a header opens its detail beside the board (OrchestrationView.tsx); the board itself is read only,
// the user changes it by talking to the orchestrator in the floating chat at the bottom.
import { memo, useMemo, useRef } from 'react';
import { basename } from '../api';
import { Icon, IconButton } from '../Icon';
import { can } from '../transport';
import { money, runnerMark, settled, STATUS_LABEL, tokens } from './Board';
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
        <span className="orch-runner-state" data-tone={mark.tone}>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}{mark.label}</span>
      </span>
      <span className="orch-tile-where"><span>{basename(runner.root)}</span>{runner.model && <span>{[runner.model, runner.effort].filter(Boolean).join(' ')}</span>}</span>
      {/* The line changes as the runner works: it is keyed by its text so a new one fades in instead of snapping. */}
      <span className="orch-tile-line" key={line ?? ''}>{line || (mark.tone === 'work' ? '작업을 시작했어요' : '')}</span>
      <span className="orch-tile-foot">
        {runner.turns > 0 && <span>{runner.turns}턴</span>}
        {runner.costUsd > 0 && <span>{money(runner.costUsd)}</span>}
        {runner.contextTokens !== undefined && runner.contextTokens > 0 && <span className="orch-tile-ctx" title={runner.compactAt ? `컨텍스트 ${tokens(runner.contextTokens)} / ${tokens(runner.compactAt)}` : undefined}>
          {tokens(runner.contextTokens)}{meter !== undefined && <i className="orch-meter" aria-hidden="true"><i style={{ transform: `scaleX(${meter})` }} /></i>}
        </span>}
        {runner.compactions !== undefined && runner.compactions > 0 && <span>압축 {runner.compactions}회</span>}
      </span>
    </button>
  </li>;
});

function GroupHead({ group, selected, onTask }: { group: Group; selected: boolean; onTask(id: string): void }) {
  const task = group.task;
  if (!task) return <header className="orch-group-head" data-loose=""><span className="orch-group-title">작업 밖의 러너</span></header>;
  const done = task.steps.filter(settled).length, doing = task.steps.find(step => step.state === 'doing');
  const cost = group.runners.reduce((sum, runner) => sum + runner.costUsd, 0);
  return <header className="orch-group-head">
    <button type="button" className="orch-group-open" aria-current={selected || undefined} onClick={() => onTask(task.id)}>
      <span className="orch-group-title">{task.title}</span>
      <em data-status={task.status}>{STATUS_LABEL[task.status]}</em>
      {task.steps.length > 0 && <small className="orch-group-steps">{done}/{task.steps.length}</small>}
      {cost > 0 && <small>{money(cost)}</small>}
      <Icon name="chevronRight" size={13} />
    </button>
    {task.steps.length > 0 && <i className="orch-progress" aria-hidden="true"><i style={{ transform: `scaleX(${done / task.steps.length})` }} /></i>}
    {doing && <p className="orch-group-now" key={doing.text}>{doing.text}</p>}
  </header>;
}

const TaskGroup = memo(function TaskGroup({ group, leaving, detail, onRunner, onTask }: { group: Group; leaving: boolean; detail: DetailOf | null; onRunner(id: string): void; onTask(id: string): void }) {
  const tiles = usePresence(group.runners, runnerKey), list = useRef<HTMLUListElement>(null);
  useFlip(list, ':scope > [data-flip]');
  return <section className="orch-group" data-flip={`g:${group.key}`} data-leaving={leaving || undefined} aria-label={group.task?.title ?? '작업 밖의 러너'}>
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
      <span className="orch-dash-title" data-agent={orch.agent}><Icon name={orch.agent} size={15} /><strong>{orch.title}</strong>{orch.model && <small>{[orch.model, orch.effort].filter(Boolean).join(' ')}</small>}</span>
      <span className="orch-dash-stats" role="list" aria-label="요약">
        <span role="listitem" data-tone={working ? 'work' : undefined}><i className="orch-dot" aria-hidden="true" /><b>{working}</b>작업 중</span>
        <span role="listitem" data-tone={asking ? 'ask' : undefined}><b>{asking}</b>확인 필요</span>
        <span role="listitem"><b>{live.length}</b>러너</span>
        {board && board.totals.costUsd > 0 && <span role="listitem"><b>{money(board.totals.costUsd)}</b></span>}
      </span>
      {onSettings && can('orch/update') && <IconButton icon="settings" label="설정" onClick={onSettings} />}
    </header>
    {board && (board.stops.length > 0 || board.queue.length > 0) && <div className="orch-dash-notes"><SpendStops board={board} /><QueueList board={board} report={report} /></div>}
    {empty && <div className="orch-dash-empty" role="status"><Icon name="layers" size={22} /><p>아직 맡긴 일이 없어요</p></div>}
    {shown.map(({ item, key, leaving }) => <TaskGroup key={key} group={item} leaving={leaving} detail={detail} onRunner={onRunner} onTask={onTask} />)}
    {closed.length > 0 && <section className="orch-group orch-done" data-flip="g:~closed" aria-label="끝난 작업">
      <header className="orch-group-head" data-loose=""><span className="orch-group-title">끝난 작업</span><small>{closed.length}</small></header>
      <ul className="orch-closed-list">{closed.map(task => <ClosedRow key={task.id} task={task} board={board!} selected={detail?.kind === 'task' && detail.id === task.id} onTask={onTask} />)}</ul>
    </section>}
  </div>;
});
