// A topic opened (7차 시안, tabs cut to two by the 작업 상세 2차 시안 the user approved): the name, one line saying what it is, where it stands now, then
// 내용 (what is in place, left and decided) and 단계 (the user's turn, what is being done, what waits: WorkTabs.tsx). Results, pictures and history are no
// tabs of their own any more: a result to check is the user's turn under 단계, what a finished result put in place is a dated line under 내용 (## Done).
// The overview is only read here (the user decided so): the sessions write it (the topic's understanding on the server).
import { memo, useEffect, useMemo, type KeyboardEvent } from 'react';
import type { DiffLayoutChoice, Settings } from '../Editor';
import { Icon } from '../Icon';
import { displayModel } from '../chat-model';
import { money } from './Board';
import { PopChip } from './OrchDock';
import type { InboxApi } from './Inbox';
import { useFolds } from './Decisions';
import { Now, SeatChip, TopicChips, topicTint, hm as when } from './TopicParts';
import { nowOf } from './TopicBoard';
import { ContentTab, StepsTab } from './WorkTabs';
import { ProgressStrip } from './Progress';
import { Pages, pagesOf } from './Pages';
import type { LaterApi, useSeen } from './topics-data';
import { doneLines, parseBrief, reportOf, roundOf, seatOf, seatTask, stepsOf, SUB_LABEL, type SubState, type Topic, type Turn } from './topics';
import type { Board, Orchestrator } from './store';

// The ids the rest of the screen still uses to open a topic (topic-nav.ts NavTab): what waits on the user ('turn') is under 단계, a result already checked
// ('rs') and the history ('hi') under 내용.
export type TopicTab = 'ov' | 'turn' | 'tk' | 'rs' | 'hi';
export const TOPIC_TABS: { id: TopicTab; label: string }[] = [{ id: 'ov', label: '내용' }, { id: 'tk', label: '단계' }];
export const shownTab = (tab: TopicTab): 'ov' | 'tk' => tab === 'turn' || tab === 'tk' ? 'tk' : 'ov';
// A topic with something waiting on the user, or work going on, opens on 단계: answering is not behind a tab hunt. Otherwise on 내용.
export const firstTab = (topic: Topic): TopicTab => topic.turns.some(turn => !turn.later) || roundOf(stepsOf(topic)).some(step => step.state === 'doing') ? 'tk' : 'ov';
// 주제 안의 작업 하나만 남긴 주제: 단계·결과물·확인 필요·맡은 러너·지금 상황이 그 작업의 것이 된다. 그 작업이 주제에 없으면 주제 그대로.
export function narrowTopic(topic: Topic, taskId: string | undefined, board: Pick<Board, 'runners'>): Topic {
  const subs = taskId ? topic.subs.filter(sub => sub.task?.id === taskId) : [];
  if (!subs.length) return topic;
  const holds = (runnerId?: string) => Boolean(runnerId) && board.runners.find(runner => runner.id === runnerId)?.taskId === taskId;
  const turns = topic.turns.filter(turn => (turn.task ?? turn.sub?.task) ? (turn.task ?? turn.sub!.task)!.id === taskId : holds(turn.runnerId));
  const counts = { ask: 0, work: 0, wait: 0, done: 0 } as Record<SubState, number>;
  for (const sub of subs) counts[sub.state]++;
  return { ...topic, subs, counts, turns, asks: turns.filter(turn => turn.t === 'ask').length, fresh: topic.fresh.filter(task => task.id === taskId), cost: subs.reduce((sum, sub) => sum + sub.cost, 0) };
}

type Props = {
  orch: Orchestrator; board: Board; topic: Topic; tab: TopicTab; settings: Settings; inbox: InboxApi; turns: Turn[]; later: LaterApi; looked: ReturnType<typeof useSeen>; home: { projectId: string; chatId: string };
  onTab(tab: TopicTab): void; onBack(): void; onTask(id: string): void; onRunner(id: string): void; onSeen(): void; onReports(): void; onDiffLayout(layout: DiffLayoutChoice): void;
  // A turn to show unfolded (a notice of a finished task was clicked): its key.
  focus?: string;
  // 캔버스에서 누른 작업: 주제 안에서 그 작업만 보여 준다. `onPickTask`가 있으면 같은 주제의 다른 작업으로 옮겨 갈 수 있다(undefined: 주제 전체).
  task?: string; onPickTask?(task: string | undefined): void;
};
export const TopicView = memo(function TopicView({ orch, board, topic: whole, tab: asked, settings, inbox, later, looked, onTab, onBack, onTask, onRunner, focus, task: taskId, onPickTask }: Props) {
  const topic = useMemo(() => narrowTopic(whole, taskId, board), [whole, taskId, board]), only = topic !== whole ? topic.subs[0] : undefined;
  const tab = shownTab(asked);
  const tasks = whole.subs.filter(sub => sub.task), verdict = only?.task ? reportOf(board, only.task.id)?.verdict : undefined;
  const pages = useMemo(() => pagesOf(topic.subs.map(sub => sub.task)), [topic]);
  const brief = useMemo(() => parseBrief(topic.record?.understanding ?? ''), [topic.record?.understanding]);
  const live = topic.turns.filter(turn => !turn.later);
  const done = useMemo(() => doneLines(topic, brief, board, Boolean(only)), [topic, brief, board, only]);
  const round = roundOf(stepsOf(topic)), seat = seatOf(topic);
  // One card open at a time (Decisions.tsx useFolds); a notice that was clicked opens its card even if it was put off.
  const folds = useFolds(topic.turns), unfold = folds.set;
  useEffect(() => { if (focus) unfold(focus, true); }, [focus, unfold]);
  // The definition is the first line of the understanding; before one is written there is none (a sentence made from the title told nothing).
  const def = brief.def;
  // A result is new until the user checks it (확인하고 치우기 on its card, or all of them at once): looking at a tab is not checking.
  const keys = (event: KeyboardEvent) => {
    const ids = TOPIC_TABS.map(item => item.id), at = ids.indexOf(tab);
    const next = event.key === 'ArrowRight' ? ids[(at + 1) % ids.length] : event.key === 'ArrowLeft' ? ids[(at + ids.length - 1) % ids.length] : event.key === 'Home' ? ids[0] : event.key === 'End' ? ids.at(-1) : undefined;
    if (next) { event.preventDefault(); onTab(next); const list = event.currentTarget as HTMLElement; requestAnimationFrame(() => list.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus()); }
  };
  const deck = { orch, board, inbox, later, looked, settings, onTask, onRunner };
  const costs = topic.subs.filter(sub => sub.cost > 0).sort((a, b) => b.cost - a.cost);
  return <div className="orch-dash tp-view" {...topicTint(topic)} aria-label={`작업 ${topic.title}`}>
    <header className="tp-vhead">
      <button type="button" className="tp-back" onClick={onBack}><Icon name="chevronLeft" size={14} />전체</button>
      <h2>{only ? only.title : topic.title}</h2>{only && only.title !== whole.title && <small className="tp-of">{whole.title}</small>}<TopicChips topic={topic} />
      {topic.cost > 0 && <span className="tp-gcwrap"><PopChip title="비용" width={320} align="right" buttonClass="tp-gc" label={`비용 ${money(topic.cost)}, 자세히`} chip={<>비용 <b>{money(topic.cost)}</b><Icon name="chevronDown" size={12} /></>}>{() =>
        <table className="tp-cost"><tbody>{costs.map(sub => <tr key={sub.key}><th scope="row">{sub.title}{sub.runners[0]?.model && <small> {displayModel(sub.runners[0].model, sub.runners[0].agent)}</small>}</th><td>{money(sub.cost)}</td></tr>)}<tr className="tot"><th scope="row">합계</th><td>{money(topic.cost)}</td></tr></tbody></table>}</PopChip></span>}
    </header>
    {/* The runner on the work, above the tabs (the mockup): one at a time; a new session of it keeps the same runner, folder and branch. */}
    {seat && <div className="wk-seatbox" aria-label="맡은 러너"><h4>맡은 러너</h4><div className="wk-seatrow"><SeatChip runner={seat} task={seatTask(topic, seat)} /><span>{[seat.project ?? seat.title, seat.worktree && '워크트리'].filter(Boolean).join(', ')}</span><span className="orch-runner-facts"><span>{seat.turns}턴</span>{seat.costUsd > 0 && <span>{money(seat.costUsd)}</span>}{seat.contextTokens !== undefined && <span>컨텍스트 {Math.round(seat.contextTokens / 1000)}k</span>}{!!seat.compactions && <span>요약 {seat.compactions}회</span>}{!!seat.swaps && <span>대화 교체 {seat.swaps}회</span>}</span><button type="button" className="tp-btn ghost" onClick={() => onRunner(seat.id)}>대화 보기</button></div>
      {/* Why the runner may not remember something said before: when its conversation started anew, newest first. */}
      {!!seat.swapLog?.length && <ul className="wk-hist" aria-label="대화를 새로 시작한 때">{[...seat.swapLog].reverse().map(item => <li key={item.at}><time>{when(item.at)}</time><span>대화를 새로 시작{item.tokens ? ` (${Math.round(item.tokens / 1000)}k → 새 세션, ` : ' ('}{item.why === 'idle' ? '오래 쉼' : '대화가 큼'}, 공용 맥락, 단계, 앞 결과를 받음)</span></li>)}</ul>}</div>}
    {/* 한 주제에 작업이 여럿이면 어느 작업을 보는지와 다른 작업으로 가는 길. */}
    {onPickTask && tasks.length > 1 && <nav className="tp-tasks" aria-label="이 주제의 작업">
      <button type="button" aria-current={!only || undefined} onClick={() => onPickTask(undefined)}>전체</button>
      {tasks.map(sub => <button type="button" key={sub.key} aria-current={only?.task?.id === sub.task!.id || undefined} data-state={sub.state} onClick={() => onPickTask(sub.task!.id)}><span>{sub.title}</span><small>{SUB_LABEL[sub.state]}</small></button>)}
    </nav>}
    {only?.task && tasks.length > 1 && <section className="tp-taskbox" aria-label="이 작업"><h4>이 작업 <small>{SUB_LABEL[only.state]}</small></h4>{(verdict || only.task.summary || only.line) && <p>{verdict || only.task.summary?.split('\n')[0] || only.line}</p>}</section>}
    {def && <p className="tp-lede">{def}</p>}
    {/* Where the work stands, always in sight: whose turn it is, what is being done, what has come out of it (Progress.tsx). */}
    <ProgressStrip topic={topic} board={board} done={done} onTab={onTab} />
    {/* Pages published for this work (an Artifact): its result as the user opens it, above the tabs while the work goes on and after. */}
    <Pages pages={pages} />
    {/* The step the work is on is a line of progress: when something waits on the user (a decision, a new result) that comes first and the step is left to the 단계 tab. */}
    {!live.length && <div className="tp-stat">
      <Now topic={topic} line={nowOf(topic)} />
    </div>}
    <div className="tp-tabbar"><div className="tp-tabs" role="tablist" aria-label="작업 안쪽" onKeyDown={keys}>
      {TOPIC_TABS.map(item => <button key={item.id} type="button" role="tab" data-tab={item.id} id={`tp-tab-${item.id}`} aria-selected={tab === item.id} aria-controls="tp-panel" tabIndex={tab === item.id ? 0 : -1} onClick={() => onTab(item.id)}>
        {item.label}{item.id === 'tk' && live.length > 0 && <em className="tp-badge" aria-label={`내 차례 ${live.length}개`}>{live.length}</em>}{item.id === 'tk' && round.length > 0 && <small aria-label={`남은 단계 ${round.length}개`}>{round.length}</small>}
      </button>)}
    </div></div>
    <div className="tp-panel" id="tp-panel" role="tabpanel" aria-labelledby={`tp-tab-${tab}`} tabIndex={0}>
      {tab === 'ov' && <ContentTab topic={topic} brief={brief} board={board} narrowed={Boolean(only)} orch={orch} settings={settings} onTab={onTab} />}
      {tab === 'tk' && <StepsTab topic={topic} board={board} deck={deck} folds={folds} onRunner={onRunner} />}
    </div>
  </div>;
});
