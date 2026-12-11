// The pieces of the orchestration mode's board (docs/ORCHESTRATOR.md; the screen itself is TopicBoard.tsx and TopicView.tsx): a task in full, with its steps as a to-do list and the
// runners working on it (the tasks are listed in the sidebar, OrchestratorList.tsx). Everything here is what the server's ledger says
// (store.ts useBoard); the user changes it by talking to the orchestrator, not by editing the board. The words are the user's, not the
// ledger's: a runner "waits for the next instruction", it is not "idle"; the facts that need a word of explanation carry it on hover.
import { memo, useEffect, type ReactNode } from 'react';
import { basename } from '../api';
import { effortLabel, effortLevel, effortStyle, modelColor, shortModel } from '../chat-model';
import { Icon, IconButton, SettingGlyph, type IconName } from '../Icon';
import { TaskChanges } from './Changes';
import { clock } from './QueueList';
import { isNewlyFinished, markTaskSeen, missingReport, reportsOf, unreadIn, useReadMap } from './report-read';
import type { Board, BoardRunner, OrchTask, TaskStep } from './store';
import { stopOver } from './space-racks';
import { plainWait, stoppedTask, STOPPED } from './topics';

export const STATUS_LABEL: Record<OrchTask['status'], string> = { active: '진행 중', waiting: '대기 중', done: '완료', failed: '완료', cancelled: '취소' };
// What each status means, for the hover of the status word.
export const STATUS_TIP: Record<OrchTask['status'], string> = {
  active: '러너가 이 작업을 하고 있어요', waiting: '러너 자리가 나거나 예약한 때가 오면 시작해요', done: '끝난 작업이에요', failed: '닫힌 작업이에요. 해낸 것과 못 한 것은 요약에 적혀 있어요', cancelled: '취소한 작업이에요'
};
// Why a task waits, as one word and one mark (the server's blockedOn): what only the user can do or decide shows as 확인 필요, a time or someone else's
// answer shows the time of the next look. A task that waits for nothing and was left reads as an ordinary wait (the orchestrator is told, and ADE makes sure it does not stay so).
export const WAIT_KIND: Record<NonNullable<OrchTask['blockedOn']>['kind'], { label: string; tone: 'ask' | 'wait' | 'fail'; icon: IconName; tip: string }> = {
  user_decision: { label: '결정 필요', tone: 'ask', icon: 'alert', tip: '사용자가 정해야 이어 갈 수 있어요' },
  user_action: { label: '직접 할 일', tone: 'ask', icon: 'person', tip: '사용자가 직접 해야 하는 일이에요' },
  until_time: { label: '시각 대기', tone: 'wait', icon: 'clock', tip: '정한 시각까지 기다려요. 그 시각에 이어서 해요' },
  external: { label: '응답 대기', tone: 'wait', icon: 'send', tip: '다른 사람의 응답이나 조치를 기다려요. 정해진 때마다 다시 확인해요' },
  error: { label: '진행 중', tone: 'wait', icon: 'clock', tip: '러너가 멈췄어요. 오케스트레이터가 처리 중이고, 오래 가면 내 결정으로 올라와요' }
};
const NEGLECTED = { label: '대기 중', tone: 'wait' as const, icon: 'clock' as IconName, tip: '맡은 러너가 없어요. 오케스트레이터에게 알렸어요' };
const STOPPED_MARK = { label: STOPPED.label, tone: 'wait' as const, icon: 'clock' as IconName, tip: STOPPED.tip };
export const waitMark = (task: OrchTask) => stoppedTask(task) ? STOPPED_MARK : task.status !== 'waiting' ? null : task.blockedOn ? WAIT_KIND[task.blockedOn.kind] : task.neglectedAt ? NEGLECTED : null;
export const statusLabel = (task: OrchTask) => waitMark(task)?.label ?? STATUS_LABEL[task.status];
export const statusTip = (task: OrchTask) => waitMark(task)?.tip ?? STATUS_TIP[task.status];
// What a waiting task waits for, with who and since when (and until when, or the next look).
export function BlockedLine({ task }: { task: OrchTask }) {
  const wait = task.blockedOn;
  if (!wait || task.status !== 'waiting') return null;
  const mark = WAIT_KIND[wait.kind], since = `${clock(wait.since)}부터`;
  const when = wait.kind === 'until_time' && wait.recheckAt ? `${clock(wait.recheckAt)}까지` : wait.kind === 'external' && wait.recheckAt ? `${since}, 다음 확인 ${clock(wait.recheckAt)}` : since;
  return <p className="orch-blocked" data-kind={wait.kind} data-tone={mark.tone} title={mark.tip}><Icon name={mark.icon} size={13} /><span>{wait.who && <b>{wait.who}</b>}{wait.what}</span><small>{when}</small></p>;
}
export const settled = (step: TaskStep) => step.state === 'done' || step.state === 'skipped';
// How a step reads on a task that may be closed: one left to do (or being done) on a finished, failed or cancelled task will not be done, so it reads as
// skipped, never as waiting. The server settles them when a task closes (ledger.js settleSteps); this covers tasks closed before it did.
export const stepState = (step: TaskStep, status?: OrchTask['status']): TaskStep['state'] =>
  status && status !== 'active' && status !== 'waiting' && (step.state === 'todo' || step.state === 'doing') ? 'skipped' : step.state;
// Its tooltip: the state in words, and for a skipped one why (the runner's note), so a skipped step says what happened instead of looking undone.
export const stepTip = (state: TaskStep['state'], note?: string) => { const word = { todo: '할 일', doing: '하는 중', done: '끝남', skipped: '건너뜀' }[state]; return state === 'skipped' && note ? `${word}: ${note}` : word; };
export const money = (usd: number) => usd >= 100 ? `$${usd.toFixed(0)}` : usd >= 0.005 ? `$${usd.toFixed(2)}` : '$0';
export const tokens = (count: number) => count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1000 ? `${Math.round(count / 1000)}k` : String(count);
// "Sonnet 보통": the model as the chat's picker names it, and the effort in words.
// Model and effort in the colors the composer gives them (the model family's color, the effort's color and bars), so the board reads the same way.
export function ModelTag({ model, effort, title = '모델과 Effort' }: { model: string | null | undefined; effort: string | null | undefined; title?: string }) {
  if (!model && !effort) return null;
  const tone = effort ? effortStyle[effortLevel(effort)] : undefined;
  return <span className="orch-model-tag" title={title}>
    {model && <span style={{ color: modelColor(model) }}>{shortModel(model)}</span>}{model && effort && ' '}
    {effort && <span style={{ color: tone?.color }}>{tone && (tone.bars != null || tone.icon) && <SettingGlyph icon={tone.icon} bars={tone.bars} size={12} />}{effortLabel(effort)}</span>}
  </span>;
}
// What a runner runs on and what it has cost so far: model and effort, turns, money, how full its context is (against where it is compacted by itself) and how often it was compacted.
export function RunnerFacts({ runner }: { runner: BoardRunner }) {
  return <span className="orch-runner-facts">
    <ModelTag model={runner.model} effort={runner.effort} />
    {runner.turns > 0 && <span title="일을 받아 답한 횟수">{runner.turns}턴</span>}
    {runner.costUsd > 0 && <span title="이 러너가 쓴 비용">{money(runner.costUsd)}</span>}
    {runner.contextTokens !== undefined && runner.contextTokens > 0 && <span title={`컨텍스트로 쓰고 있는 양(토큰)${runner.compactAt ? `. ${tokens(runner.compactAt)}에 닿으면 자동으로 요약합니다` : ''}`}>컨텍스트 {tokens(runner.contextTokens)}{runner.compactAt ? ` / ${tokens(runner.compactAt)}` : ''}</span>}
    {runner.compactions !== undefined && runner.compactions > 0 && <span title={`대화를 요약해 컨텍스트를 줄인 횟수${runner.lastCompact?.pre && runner.lastCompact.post ? `\n마지막 요약 ${tokens(runner.lastCompact.pre)} → ${tokens(runner.lastCompact.post)}` : ''}`}>요약 {runner.compactions}회</span>}
  </span>;
}
// Where a runner stands, as one word and one mark: what waits on the user first, then what it is doing. `tip` says it in a sentence.
// `task`: the task it works on; a "blocked" report of a runner whose task waits for a stated reason is a rest, not trouble.
export function runnerMark(runner: BoardRunner, task?: OrchTask): { label: string; tone: 'ask' | 'work' | 'fail' | 'done' | 'rest'; icon?: IconName; tip: string } {
  if (runner.approvals || runner.asked || runner.status === 'attention') return { label: '확인 필요', tone: 'ask', icon: 'alert', tip: '승인이나 답을 기다려요' };
  if (runner.status === 'working') return { label: '일하는 중', tone: 'work', tip: '지금 일하고 있어요' };
  if (runner.loginRequired) return { label: '계정 로그인 필요', tone: 'ask', icon: 'alert', tip: '러너가 사용하는 계정에 다시 로그인해야 계속할 수 있어요' };
  // A stop its task closed after is over (space-racks.ts stopOver): the runner reads as resting or ended, not stopped.
  const stop = !stopOver(runner, task);
  if (stop && runner.report?.status === 'blocked' && plainWait(task)) return { label: '대기 중', tone: 'rest', tip: '작업이 이유가 있어 기다리는 중이에요. 이유는 작업에 적혀 있어요' };
  if (stop && runner.report?.status === 'blocked') return { label: '멈춤', tone: 'fail', icon: 'block', tip: '더 할 수 없는 이유를 보고했어요' };
  if (stop && runner.report?.status === 'failed') return { label: '멈춤', tone: 'fail', icon: 'error', tip: '맡은 일을 끝내지 못했다고 보고했어요' };
  if (runner.report?.status === 'done') return { label: '완료', tone: 'done', icon: 'check', tip: '맡은 일을 끝냈다고 보고했어요' };
  if (runner.detached) return { label: '가져감', tone: 'rest', tip: 'ADE 모드에서 이 채팅을 오케스트레이터에서 떼었어요' };
  return runner.state === 'live' ? { label: '대기 중', tone: 'rest', tip: '다음 지시를 기다려요' }
    : runner.state === 'parked' ? restMark(runner)
    : { label: '종료', tone: 'rest', tip: runner.worktreeKept ? `일을 끝내 종료했어요. 작업 폴더는 남겨 두었어요: ${runner.worktreeKept.why}` : '일을 끝내 종료했어요. 대화는 남아 있어 다시 일을 받으면 이어 갑니다' };
}
// 쉬는 러너(세션은 닫혔고 보드에 남은 러너): 오케스트레이터가 다시 쓰려고 고정했거나, 맡은 작업이 아직 열려 있다(결정·병합 대기). 그 밖의 끝난 러너는 서버가 종료한다.
export function restMark(runner: BoardRunner): { label: string; tone: 'rest'; tip: string } {
  return runner.keep ? { label: '고정', tone: 'rest', tip: '오케스트레이터가 다시 쓰려고 남겨 둔 러너예요. 일을 다시 받으면 대화를 이어 갑니다' }
    : { label: '쉬는 중', tone: 'rest', tip: '맡은 작업이 아직 열려 있어 기다려요. 작업이 닫히면 종료돼요' };
}

// Whether a task has reports, and whether the user has read them: a count with a dot while some are unread, a quiet count once all are read,
// and "보고서 없음" for a task that is done with none (an open task with none shows nothing: it has not had the time to write one).
// What was read is kept by the server, so every device agrees.
export function ReportBadge({ board, task }: { board: Board | null; task: OrchTask }) {
  const read = useReadMap(), heads = board ? reportsOf(board, task) : [], unread = unreadIn(read, board?.id ?? '', heads);
  if (heads.length) return <span className="orch-rbadge" data-unread={unread > 0 || undefined} title={unread ? `읽지 않은 보고서 ${unread}개 (전체 ${heads.length}개)` : `보고서 ${heads.length}개를 모두 읽었어요`}>
    <Icon name="file" size={11} />{heads.length}{unread > 0 && <i aria-label={`읽지 않음 ${unread}`} />}</span>;
  return board && missingReport(board, task) ? <span className="orch-rbadge" data-missing="" title="끝났지만 보고서를 남기지 않은 작업이에요"><Icon name="file" size={11} />보고서 없음</span> : null;
}

// The steps as a to-do list that is read, not ticked: round marks, so nothing looks like a box to click.
export function Steps({ steps, status }: { steps: TaskStep[]; status?: OrchTask['status'] }) {
  if (!steps.length) return null;
  return <ol className="orch-steps" aria-label="진행 단계">{steps.map((step, index) => { const state = stepState(step, status); return <li key={index} data-state={state} title={stepTip(state, step.note)}>
    <i aria-hidden="true">{state === 'done' ? <Icon name="check" size={10} /> : state === 'skipped' ? <Icon name="x" size={9} /> : null}</i><span>{step.text}</span>
  </li>; })}</ol>;
}
// How far a task is, as a count and a thin bar.
export function StepProgress({ steps, status }: { steps: TaskStep[]; status?: OrchTask['status'] }) {
  if (!steps.length) return null;
  const done = steps.filter(step => settled({ ...step, state: stepState(step, status) })).length;
  return <span className="orch-step-count" title={`단계 ${steps.length}개 중 ${done}개 끝남`}><i><b style={{ width: `${Math.round(done / steps.length * 100)}%` }} /></i>{done}/{steps.length}</span>;
}


// The selected task in full: its summary, every step, and each runner with what it costs and where it stands. The report of a task is shown here too.
// `ask`: a request to the orchestrator in the user's words (merging what the task changed).
// A task that finished since the user last opened it: a small "새로" tag (not counted on the mode switch; opening the task clears it).
export function NewMark({ board, task }: { board: Board; task: OrchTask }) {
  return isNewlyFinished(useReadMap(), board.id, task) ? <span className="orch-fresh" title="새로 끝난 작업">새로</span> : null;
}

export const TaskDetail = memo(function TaskDetail({ board, task, onRunner, onPick, onClose, ask, children }: { board: Board; task: OrchTask; onRunner(id: string): void; onPick?(): void; onClose?(): void; ask?(text: string): void; children?: ReactNode }) {
  const runners = task.runnerIds.map(id => board.runners.find(runner => runner.id === id)).filter((runner): runner is BoardRunner => Boolean(runner));
  const decisions = board.decisions.filter(item => item.task === task.id), cost = runners.reduce((sum, runner) => sum + runner.costUsd, 0);
  // Opening a result reads it; one that waits for the user's check stays new until they check it (report-read.ts markTaskSeen).
  useEffect(() => { markTaskSeen(board.id, task); }, [board.id, task]);
  // The user's review of the result is their turn, not a step of the work (ledger.js reviewStep).
  const steps = task.steps.filter(step => step.kind !== 'review');
  return <section className="orch-detail" aria-label="작업 상세">
    <header className="orch-pane-head"><strong>{task.title}</strong><em data-status={task.status} data-wait={waitMark(task)?.tone} title={statusTip(task)}>{statusLabel(task)}</em><StepProgress steps={steps} status={task.status} /><ReportBadge board={board} task={task} />{cost > 0 && <small title="이 작업의 러너가 쓴 비용">{money(cost)}</small>}{onPick && board.tasks.length > 1 && <IconButton icon="chevronDown" className="orch-task-switch" label="다른 작업 보기" onClick={onPick} />}{onClose && <IconButton icon="x" className="orch-detail-close" label="닫기" onClick={onClose} />}</header>
    <div className="orch-detail-scroll">
      <BlockedLine task={task} />
      {task.summary && <p className="orch-summary">{task.summary}</p>}
      {/* The reports come first: what the work came to matters more than what files it touched (those are folded in 바뀐 것). */}
      {children}
      <Steps steps={steps} status={task.status} />
      <TaskChanges orchId={board.id} task={task} ask={ask} />
      {runners.length > 0 && <section className="orch-detail-part" aria-label="맡은 러너"><h3>맡은 러너</h3><ul className="orch-runner-rows">{runners.map(runner => {
        const mark = runnerMark(runner, board.tasks.find(item => item.id === runner.taskId));
        return <li key={runner.id}><button type="button" className="orch-runner-row" data-tone={mark.tone} data-agent={runner.agent} onClick={() => onRunner(runner.id)} title="대화 보기">
          <span className="orch-runner-name"><Icon name={runner.agent} size={13} /><b>{runner.title}</b><small title={runner.root}>{basename(runner.root)}</small></span>
          <RunnerFacts runner={runner} />
          <span className="orch-runner-state" title={mark.tip}>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}{mark.label}</span>
          {(runner.report?.summary || runner.asked || runner.lastLine) && <span className="orch-runner-line">{runner.asked ?? runner.report?.summary ?? runner.lastLine}</span>}
        </button></li>;
      })}</ul></section>}
      {decisions.length > 0 && <section className="orch-detail-part" aria-label="결정"><h3 title="오케스트레이터가 이 작업에서 정한 것과 그 이유">결정</h3><ul className="orch-decisions">{decisions.map((item, index) => <li key={index}>{item.text}</li>)}</ul></section>}
    </div>
  </section>;
});
