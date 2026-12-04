// The board of the orchestration mode (docs/ORCHESTRATOR.md): the detail of the task that is selected, with its steps as a to-do list and the
// runners working on it (the tasks are listed in the sidebar, OrchestratorList.tsx). Everything here is what the server's ledger says
// (store.ts useBoard); the user changes it by talking to the orchestrator, not by editing the board. The words are the user's, not the
// ledger's: a runner "waits for the next instruction", it is not "idle"; the facts that need a word of explanation carry it on hover.
import { memo, type ReactNode } from 'react';
import { basename } from '../api';
import { effortLabel, shortModel } from '../chat-model';
import { Icon, IconButton, type IconName } from '../Icon';
import { QueueList, SpendStops } from './QueueList';
import type { Board, BoardRunner, OrchTask, TaskStep } from './store';

export const STATUS_LABEL: Record<OrchTask['status'], string> = { active: '진행 중', waiting: '대기 중', done: '완료', failed: '실패', cancelled: '취소' };
// What each status means, for the hover of the status word.
export const STATUS_TIP: Record<OrchTask['status'], string> = {
  active: '러너가 이 작업을 하고 있어요', waiting: '러너 자리가 나거나 예약한 때가 오면 시작해요', done: '끝난 작업이에요', failed: '끝내지 못한 작업이에요', cancelled: '취소한 작업이에요'
};
export const settled = (step: TaskStep) => step.state === 'done' || step.state === 'skipped';
export const money = (usd: number) => usd >= 100 ? `$${usd.toFixed(0)}` : usd >= 0.005 ? `$${usd.toFixed(2)}` : '$0';
export const tokens = (count: number) => count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1000 ? `${Math.round(count / 1000)}k` : String(count);
// "Sonnet 보통": the model as the chat's picker names it, and the effort in words.
export const modelText = (model: string | null | undefined, effort: string | null | undefined) => [model ? shortModel(model) : '', effort ? effortLabel(effort) : ''].filter(Boolean).join(' ');
// What a runner runs on and what it has cost so far: model and effort, turns, money, how full its context is (against where it is compacted by itself) and how often it was compacted.
export function RunnerFacts({ runner }: { runner: BoardRunner }) {
  return <span className="orch-runner-facts">
    {modelText(runner.model, runner.effort) && <span title="모델과 Effort">{modelText(runner.model, runner.effort)}</span>}
    {runner.turns > 0 && <span title="일을 받아 답한 횟수">{runner.turns}턴</span>}
    {runner.costUsd > 0 && <span title="이 러너가 쓴 비용">{money(runner.costUsd)}</span>}
    {runner.contextTokens !== undefined && runner.contextTokens > 0 && <span title={`대화 기억에 쓰고 있는 양(토큰)${runner.compactAt ? `. ${tokens(runner.compactAt)}에 닿으면 자동으로 요약합니다` : ''}`}>기억 {tokens(runner.contextTokens)}{runner.compactAt ? ` / ${tokens(runner.compactAt)}` : ''}</span>}
    {runner.compactions !== undefined && runner.compactions > 0 && <span title={`대화를 요약해 기억을 줄인 횟수${runner.lastCompact?.pre && runner.lastCompact.post ? `\n마지막 요약 ${tokens(runner.lastCompact.pre)} → ${tokens(runner.lastCompact.post)}` : ''}`}>요약 {runner.compactions}회</span>}
  </span>;
}
// Where a runner stands, as one word and one mark: what waits on the user first, then what it is doing. `tip` says it in a sentence.
export function runnerMark(runner: BoardRunner): { label: string; tone: 'ask' | 'work' | 'fail' | 'done' | 'rest'; icon?: IconName; tip: string } {
  if (runner.approvals || runner.asked || runner.status === 'attention') return { label: '확인 필요', tone: 'ask', icon: 'alert', tip: '승인이나 답을 기다려요. 위의 확인 필요에서 답할 수 있어요' };
  if (runner.status === 'working') return { label: '일하는 중', tone: 'work', tip: '지금 일하고 있어요' };
  if (runner.report?.status === 'blocked') return { label: '막힘', tone: 'fail', icon: 'block', tip: '더 할 수 없는 이유를 보고했어요' };
  if (runner.report?.status === 'failed') return { label: '실패', tone: 'fail', icon: 'error', tip: '맡은 일을 끝내지 못했다고 보고했어요' };
  if (runner.report?.status === 'done') return { label: '완료', tone: 'done', icon: 'check', tip: '맡은 일을 끝냈다고 보고했어요' };
  if (runner.detached) return { label: '가져감', tone: 'rest', tip: 'ADE 모드에서 이 채팅을 오케스트레이터에서 떼었어요' };
  return runner.state === 'live' ? { label: '대기 중', tone: 'rest', tip: '다음 지시를 기다려요' }
    : runner.state === 'parked' ? { label: '쉬는 중', tone: 'rest', tip: '세션을 닫아 두었어요. 일을 다시 받으면 대화를 이어 갑니다' }
    : { label: '종료', tone: 'rest', tip: '더 쓰지 않는 러너예요. 대화는 남아 있어요' };
}

// The steps as a to-do list that is read, not ticked: round marks, so nothing looks like a box to click.
function Steps({ steps }: { steps: TaskStep[] }) {
  if (!steps.length) return null;
  const TIP = { todo: '할 일', doing: '하는 중', done: '끝남', skipped: '건너뜀' };
  return <ol className="orch-steps" aria-label="진행 단계">{steps.map((step, index) => <li key={index} data-state={step.state} title={TIP[step.state]}>
    <i aria-hidden="true">{step.state === 'done' ? <Icon name="check" size={10} /> : step.state === 'skipped' ? <Icon name="x" size={9} /> : null}</i><span>{step.text}</span>
  </li>)}</ol>;
}
// How far a task is, as a count and a thin bar.
export function StepProgress({ steps }: { steps: TaskStep[] }) {
  if (!steps.length) return null;
  const done = steps.filter(settled).length;
  return <span className="orch-progress" title={`단계 ${steps.length}개 중 ${done}개 끝남`}><i><b style={{ width: `${Math.round(done / steps.length * 100)}%` }} /></i>{done}/{steps.length}</span>;
}
function RunnerChip({ runner, onOpen }: { runner: BoardRunner; onOpen(id: string): void }) {
  const mark = runnerMark(runner);
  return <button type="button" className="orch-runner-chip" data-tone={mark.tone} data-agent={runner.agent} aria-label={`${runner.title} ${mark.label}`} title={`${mark.label}: ${mark.tip}`} onClick={event => { event.stopPropagation(); onOpen(runner.id); }}>
    <Icon name={runner.agent} size={12} /><span>{runner.title}</span>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}
  </button>;
}

// What holds the runners back right now, above everything else: the spending rules that hold. Nothing when none does.
export const BoardAlerts = memo(function BoardAlerts({ board }: { board: Board }) {
  return <SpendStops board={board} />;
});
// What the task rows leave out and may still matter, under the task: the jobs that wait, and the runners that are on no task.
export const BoardNotes = memo(function BoardNotes({ board, onRunner, report }: { board: Board; onRunner(id: string): void; report(cause: unknown): void }) {
  // Runners on no task still do work the user may want to look at.
  const loose = board.runners.filter(runner => runner.state !== 'archived' && !board.tasks.some(task => task.runnerIds.includes(runner.id)));
  if (!board.queue.length && !loose.length) return null;
  return <div className="orch-notes-strip">
    <QueueList board={board} report={report} />
    {loose.length > 0 && <section className="orch-loose" aria-label="러너"><h3 title="지금 맡은 작업이 없는 러너예요. 누르면 대화를 볼 수 있어요">작업 없는 러너</h3><div className="orch-runner-chips">{loose.map(runner => <RunnerChip key={runner.id} runner={runner} onOpen={onRunner} />)}</div></section>}
  </div>;
});

// No task yet: what this side of the screen will show, so it is not an empty hole and the screen does not jump when the first task comes.
export function BoardEmpty() {
  return <section className="orch-board-empty" aria-label="작업">
    <Icon name="plan" size={22} />
    <strong>작업이 생기면 여기에 보여요</strong>
    <ol>
      <li><Icon name="chat" size={14} /><span>옆의 대화에 할 일을 적으면 오케스트레이터가 작업으로 나눠요</span></li>
      <li><Icon name="hub" size={14} /><span>러너(작업을 맡은 AI 채팅)가 프로젝트에서 일하고, 진행 단계가 여기에 표시돼요</span></li>
      <li><Icon name="bell" size={14} /><span>승인이나 답이 필요하면 맨 위 확인 필요에 모여요</span></li>
    </ol>
  </section>;
}

// The selected task in full: its summary, every step, and each runner with what it costs and where it stands. The report of a task is shown here too.
export const TaskDetail = memo(function TaskDetail({ board, task, onRunner, onPick, children }: { board: Board; task: OrchTask; onRunner(id: string): void; onPick?(): void; children?: ReactNode }) {
  const runners = task.runnerIds.map(id => board.runners.find(runner => runner.id === id)).filter((runner): runner is BoardRunner => Boolean(runner));
  const decisions = board.decisions.filter(item => item.task === task.id), cost = runners.reduce((sum, runner) => sum + runner.costUsd, 0);
  return <section className="orch-detail" aria-label="작업 상세">
    <header className="orch-pane-head"><strong>{task.title}</strong><em data-status={task.status} title={STATUS_TIP[task.status]}>{STATUS_LABEL[task.status]}</em><StepProgress steps={task.steps} />{cost > 0 && <small title="이 작업의 러너가 쓴 비용">{money(cost)}</small>}{onPick && board.tasks.length > 1 && <IconButton icon="chevronDown" className="orch-task-switch" label="다른 작업 보기" onClick={onPick} />}</header>
    <div className="orch-detail-scroll">
      {task.summary && <p className="orch-summary">{task.summary}</p>}
      <Steps steps={task.steps} />
      {runners.length > 0 && <section className="orch-detail-part" aria-label="맡은 러너"><h3>맡은 러너</h3><ul className="orch-runner-rows">{runners.map(runner => {
        const mark = runnerMark(runner);
        return <li key={runner.id}><button type="button" className="orch-runner-row" data-tone={mark.tone} data-agent={runner.agent} onClick={() => onRunner(runner.id)} title="대화 보기">
          <span className="orch-runner-name"><Icon name={runner.agent} size={13} /><b>{runner.title}</b><small title={runner.root}>{basename(runner.root)}</small></span>
          <RunnerFacts runner={runner} />
          <span className="orch-runner-state" title={mark.tip}>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}{mark.label}</span>
          {(runner.report?.summary || runner.asked || runner.lastLine) && <span className="orch-runner-line">{runner.asked ?? runner.report?.summary ?? runner.lastLine}</span>}
        </button></li>;
      })}</ul></section>}
      {decisions.length > 0 && <section className="orch-detail-part" aria-label="결정"><h3 title="오케스트레이터가 이 작업에서 정한 것과 그 이유">결정</h3><ul className="orch-decisions">{decisions.map((item, index) => <li key={index}>{item.text}</li>)}</ul></section>}
      {children}
    </div>
  </section>;
});
