// The board of the orchestration mode (docs/ORCHESTRATOR.md): the detail of the task that is selected, with its steps as a to-do list and the
// runners working on it (the tasks are listed in the sidebar, OrchestratorList.tsx). Everything here is what the server's ledger says
// (store.ts useBoard); the user changes it by talking to the orchestrator, not by editing the board.
import { memo, type ReactNode } from 'react';
import { basename } from '../api';
import { Icon, IconButton, type IconName } from '../Icon';
import { QueueList, SpendStops } from './QueueList';
import type { Board, BoardRunner, OrchTask, TaskStep } from './store';

export const STATUS_LABEL: Record<OrchTask['status'], string> = { active: '진행 중', waiting: '자리 대기', done: '완료', failed: '실패', cancelled: '취소' };
export const settled = (step: TaskStep) => step.state === 'done' || step.state === 'skipped';
export const money = (usd: number) => usd >= 100 ? `$${usd.toFixed(0)}` : usd >= 0.005 ? `$${usd.toFixed(2)}` : '$0';
export const tokens = (count: number) => count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1000 ? `${Math.round(count / 1000)}k` : String(count);
// What a runner runs on and what it has cost so far: model and effort, turns, money, how full its context is (against where it is compacted by itself) and how often it was compacted.
export function RunnerFacts({ runner }: { runner: BoardRunner }) {
  return <span className="orch-runner-facts">{[runner.model, runner.effort].filter(Boolean).join(' ')}{runner.turns > 0 && <span>{runner.turns}턴</span>}{runner.costUsd > 0 && <span>{money(runner.costUsd)}</span>}
    {runner.contextTokens !== undefined && runner.contextTokens > 0 && <span>컨텍스트 {tokens(runner.contextTokens)}{runner.compactAt ? ` / ${tokens(runner.compactAt)}` : ''}</span>}
    {runner.compactions !== undefined && runner.compactions > 0 && <span title={runner.lastCompact?.pre && runner.lastCompact.post ? `마지막 압축 ${tokens(runner.lastCompact.pre)} → ${tokens(runner.lastCompact.post)}` : undefined}>압축 {runner.compactions}회</span>}</span>;
}
// Where a runner stands, as one word and one mark: what waits on the user first, then what it is doing.
export function runnerMark(runner: BoardRunner): { label: string; tone: 'ask' | 'work' | 'fail' | 'done' | 'rest'; icon?: IconName } {
  if (runner.approvals || runner.asked || runner.status === 'attention') return { label: '확인 필요', tone: 'ask', icon: 'alert' };
  if (runner.status === 'working') return { label: '작업 중', tone: 'work' };
  if (runner.report?.status === 'blocked') return { label: '막힘', tone: 'fail', icon: 'block' };
  if (runner.report?.status === 'failed') return { label: '실패', tone: 'fail', icon: 'error' };
  if (runner.report?.status === 'done') return { label: '완료 보고', tone: 'done', icon: 'check' };
  if (runner.detached) return { label: '떼어 냄', tone: 'rest' }; // the user took the chat back
  return { label: runner.state === 'live' ? '유휴' : runner.state === 'parked' ? '쉬는 중' : '은퇴', tone: 'rest' };
}

function Steps({ steps }: { steps: TaskStep[] }) {
  if (!steps.length) return null;
  return <ul className="orch-steps">{steps.map((step, index) => <li key={index} data-state={step.state}>
    <i aria-hidden="true">{step.state === 'done' ? <Icon name="check" size={11} /> : step.state === 'skipped' ? <Icon name="x" size={10} /> : null}</i><span>{step.text}</span>
  </li>)}</ul>;
}
function RunnerChip({ runner, onOpen }: { runner: BoardRunner; onOpen(id: string): void }) {
  const mark = runnerMark(runner);
  return <button type="button" className="orch-runner-chip" data-tone={mark.tone} data-agent={runner.agent} aria-label={`${runner.title} ${mark.label}`} onClick={event => { event.stopPropagation(); onOpen(runner.id); }}>
    <Icon name={runner.agent} size={12} /><span>{runner.title}</span>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}
  </button>;
}

// What the sidebar's task rows leave out and still matters now: the spending rules that hold, the jobs that wait, and the runners that are on no task.
// Nothing here when none of them exists. (The tasks themselves are the sidebar's rows, OrchestratorList.tsx.)
export const BoardNotes = memo(function BoardNotes({ board, onRunner, report }: { board: Board; onRunner(id: string): void; report(cause: unknown): void }) {
  // Runners on no task still do work the user may want to look at.
  const loose = board.runners.filter(runner => runner.state !== 'archived' && !board.tasks.some(task => task.runnerIds.includes(runner.id)));
  if (!board.stops.length && !board.queue.length && !loose.length) return null;
  return <div className="orch-notes-strip">
    <SpendStops board={board} />
    <QueueList board={board} report={report} />
    {loose.length > 0 && <section className="orch-loose" aria-label="러너"><h3>작업에 속하지 않은 러너</h3><div className="orch-runner-chips">{loose.map(runner => <RunnerChip key={runner.id} runner={runner} onOpen={onRunner} />)}</div></section>}
  </div>;
});

// The selected task in full: its summary, every step, and each runner with what it costs and where it stands. The report of a task is shown here too.
export const TaskDetail = memo(function TaskDetail({ board, task, onRunner, onPick, children }: { board: Board; task: OrchTask; onRunner(id: string): void; onPick?(): void; children?: ReactNode }) {
  const runners = task.runnerIds.map(id => board.runners.find(runner => runner.id === id)).filter((runner): runner is BoardRunner => Boolean(runner));
  const decisions = board.decisions.filter(item => item.task === task.id), cost = runners.reduce((sum, runner) => sum + runner.costUsd, 0);
  return <section className="orch-detail" aria-label="작업 상세">
    <header className="orch-pane-head"><strong>{task.title}</strong><em data-status={task.status}>{STATUS_LABEL[task.status]}</em>{cost > 0 && <small>{money(cost)}</small>}{onPick && board.tasks.length > 1 && <IconButton icon="chevronDown" className="orch-task-switch" label="다른 작업" onClick={onPick} />}</header>
    <div className="orch-detail-scroll">
      {task.summary && <p className="orch-summary">{task.summary}</p>}
      <Steps steps={task.steps} />
      {runners.length > 0 && <ul className="orch-runner-rows">{runners.map(runner => {
        const mark = runnerMark(runner);
        return <li key={runner.id}><button type="button" className="orch-runner-row" data-tone={mark.tone} data-agent={runner.agent} onClick={() => onRunner(runner.id)}>
          <span className="orch-runner-name"><Icon name={runner.agent} size={13} /><b>{runner.title}</b><small>{basename(runner.root)}</small></span>
          <RunnerFacts runner={runner} />
          <span className="orch-runner-state">{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}{mark.label}</span>
          {(runner.report?.summary || runner.asked || runner.lastLine) && <span className="orch-runner-line">{runner.asked ?? runner.report?.summary ?? runner.lastLine}</span>}
        </button></li>;
      })}</ul>}
      {decisions.length > 0 && <ul className="orch-decisions">{decisions.map((item, index) => <li key={index}>{item.text}</li>)}</ul>}
      {children}
    </div>
  </section>;
});
