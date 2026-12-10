// A topic opened (7차 시안): what this topic is, read as a short document, with the lines of work and the rest one tab away. From the top: the name, one line
// saying what it is, where it stands now with the line that counts its work, then the tabs 개요, 확인 필요, 결과물, 단계, 기록. The user chose, approving the
// 시안, to keep what waits on them in a tab of its own (the count is on the tab and on the topic's card); its cards are the board's cards, and a topic with
// something waiting opens on it. The overview is only read here (the user decided so): the sessions write it (the topic's understanding on the server).
import { memo, useEffect, useMemo, type KeyboardEvent } from 'react';
import type { DiffLayoutChoice, Settings } from '../Editor';
import { Icon } from '../Icon';
import { PurgeButton } from './Closed';
import { displayModel } from '../chat-model';
import { money } from './Board';
import { PopChip } from './OrchDock';
import type { InboxApi } from './Inbox';
import { ReportBlocks } from './ReportBlocks';
import { TurnList, useFolds } from './Decisions';
import { Now, SeatChip, StepSection, TopicChips, topicTint, hm as when } from './TopicParts';
import { nowOf } from './TopicBoard';
import { useCoverPin, useTopicMedia, type LaterApi, type MediaItem, type useSeen } from './topics-data';
import { ago, parseBrief, reportOf, resultsOf, roundOf, seatOf, seatTask, stepsOf, workAt, SUB_LABEL, type Brief, type SubState, type Topic, type Turn } from './topics';
import type { Board, Orchestrator } from './store';

export type TopicTab = 'ov' | 'turn' | 'tk' | 'rs' | 'hi';
export const TOPIC_TABS: { id: TopicTab; label: string }[] = [{ id: 'ov', label: '개요' }, { id: 'turn', label: '확인 필요' }, { id: 'rs', label: '결과물' }, { id: 'tk', label: '단계' }, { id: 'hi', label: '기록' }];
// A topic that has something waiting opens on it: answering is not behind a tab hunt.
export const firstTab = (topic: Topic): TopicTab => topic.turns.some(turn => !turn.later) ? 'turn' : 'ov';
const BY: Record<string, string> = { ade: 'ADE가', user: '내가', orchestrator: '오케스트레이터가' };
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

// A picture or video of a report, drawn the way a report draws it (the viewer, the asset route).
const Figure = memo(function Figure({ orch, item, settings, onDiffLayout, home }: { orch: Orchestrator; item: MediaItem; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void; home: { projectId: string; chatId: string } }) {
  return <div className="tp-art" data-kind={item.kind}><ReportBlocks orchId={orch.id} report={item.report} author={home} sendTo={home.chatId} settings={settings} onDiffLayout={onDiffLayout} /></div>;
});
const source = (item: MediaItem) => `${item.head.title}, ${item.by}, ${ago(item.at)}`;

type DocProps = { topic: Topic; brief: Brief; cover?: MediaItem; coverBy: 'user' | 'auto'; orch: Orchestrator; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void; home: { projectId: string; chatId: string }; onTab(tab: TopicTab): void };
function Overview({ topic, brief, cover, coverBy, orch, settings, onDiffLayout, home, onTab }: DocProps) {
  const record = topic.record, now = nowOf(topic);
  // Before the first summing up there is no text yet: only what was asked and where it stands now.
  if (brief.empty) return <article className="tp-doc" aria-label="개요">
    <p className="tp-note">첫 일이 끝나면 오케스트레이터가 이 작업을 정리해 여기를 채워요.</p>
    {now && <section className="tp-sec"><h3>지금 상황</h3><p>{now}</p></section>}
  </article>;
  const look = brief.look.length ? brief.look : now ? [now] : [];
  return <article className="tp-doc" aria-label="개요">
    <div className="tp-docbar"><p>{record && record.version > 0 ? <><b>v{record.version}</b>{record.updatedAt ? `, ${ago(record.updatedAt)}` : ''}{record.updatedBy ? ` ${BY[record.updatedBy] ?? record.updatedBy} 정리` : ''}{record.pending ? `. 그 뒤 끝난 일 ${record.pending}건은 아직 합치기 전이에요` : ''}</> : '아직 정리 전이에요'}</p>
      <button type="button" className="tp-btn ghost" onClick={() => onTab('hi')}>변경 내역</button></div>
    {brief.why.length > 0 && <section className="tp-sec"><h3>왜 하나요</h3>{brief.why.map((text, index) => <p key={index}>{text}</p>)}</section>}
    {(cover || look.length > 0) && <section className="tp-sec"><h3>지금 모습</h3>
      <div className="tp-look" data-art={cover ? '' : undefined}>
        {cover && <figure className="tp-fig"><Figure orch={orch} item={cover} settings={settings} onDiffLayout={onDiffLayout} home={home} />
          <figcaption><span>{cover.report.blocks[0]?.type === 'media' && cover.report.blocks[0].alt ? cover.report.blocks[0].alt : cover.head.title}</span><small>{source(cover)}{coverBy === 'user' ? ', 고른 표지' : ''}</small></figcaption></figure>}
        <div className="tp-prose">{look.map((text, index) => <p key={index}>{text}</p>)}</div>
      </div>
    </section>}
    <section className="tp-sec"><h3>정한 것과 이유</h3>
      {brief.decided.length ? <ul className="tp-decs">{brief.decided.map((item, index) => <li key={index}><b>{item.text}</b>{item.by && <span className="tp-by" data-by={item.by}>{item.by === 'me' ? '내가 정함' : '가정, 확인 전'}</span>}</li>)}</ul> : <p className="tp-calm">아직 정한 것이 없어요.</p>}</section>
    <section className="tp-sec"><h3>어떻게 나뉘어 있나</h3>{brief.map.length ? <ul className="tp-map">{brief.map.map((text, index) => <li key={index}>{text}</li>)}</ul> : <p className="tp-calm">아직 나눈 구조가 없어요.</p>}</section>
    <section className="tp-sec"><h3>아직 열려 있는 것</h3>{brief.open.length ? <ul className="tp-open-list">{brief.open.map((text, index) => <li key={index}>{text}</li>)}</ul> : <p className="tp-calm">열려 있는 것이 없어요.</p>}</section>
  </article>;
}

type Props = {
  orch: Orchestrator; board: Board; topic: Topic; tab: TopicTab; settings: Settings; inbox: InboxApi; turns: Turn[]; later: LaterApi; looked: ReturnType<typeof useSeen>; home: { projectId: string; chatId: string };
  onTab(tab: TopicTab): void; onBack(): void; onTask(id: string): void; onRunner(id: string): void; onSeen(): void; onReports(): void; onDiffLayout(layout: DiffLayoutChoice): void;
  // A turn to show unfolded (a notice of a finished task was clicked): its key.
  focus?: string;
  // 캔버스에서 누른 작업: 주제 안에서 그 작업만 보여 준다. `onPickTask`가 있으면 같은 주제의 다른 작업으로 옮겨 갈 수 있다(undefined: 주제 전체).
  task?: string; onPickTask?(task: string | undefined): void;
};
export const TopicView = memo(function TopicView({ orch, board, topic: whole, tab, settings, inbox, later, looked, home, onTab, onBack, onTask, onRunner, onSeen, onReports, onDiffLayout, focus, task: taskId, onPickTask }: Props) {
  const topic = useMemo(() => narrowTopic(whole, taskId, board), [whole, taskId, board]), only = topic !== whole ? topic.subs[0] : undefined;
  const tasks = whole.subs.filter(sub => sub.task), verdict = only?.task ? reportOf(board, only.task.id)?.verdict : undefined;
  const brief = useMemo(() => parseBrief(topic.record?.understanding ?? ''), [topic.record?.understanding]);
  const media = useTopicMedia(orch.id, board, topic, true), { pinned, pin } = useCoverPin(orch.id, topic.id);
  const cover = media.find(item => item.key === pinned) ?? media[0], coverBy = media.some(item => item.key === pinned) ? 'user' as const : 'auto' as const;
  // Every card that waits is open (Decisions.tsx useFolds); a notice that was clicked opens its card even if it was checked or put off.
  const folds = useFolds(), unfold = folds.set;
  useEffect(() => { if (focus) unfold(focus, true); }, [focus, unfold]);
  const live = topic.turns.filter(turn => !turn.later);
  const finished = topic.subs.filter(sub => sub.task && sub.state === 'done'), freshIds = new Set(topic.fresh.map(task => task.id));
  const results: Turn[] = [...topic.fresh.map(task => ({ key: `res:${task.id}`, t: 'review' as const, topicId: topic.id, since: task.closedAt ?? task.updatedAt, task, later: false })),
    ...finished.filter(sub => !freshIds.has(sub.task!.id)).map(sub => ({ key: `res:${sub.task!.id}`, t: 'review' as const, topicId: topic.id, since: sub.task!.closedAt ?? sub.task!.updatedAt, task: sub.task!, later: false, done: true })),
    // The earlier results of a task that opened again: kept, read only, in time order with the rest.
    ...resultsOf(topic).filter(result => result.past).map(result => ({ key: `res:${result.key}`, t: 'review' as const, topicId: topic.id, since: result.at, task: result.task, later: false, done: true, past: true, ...(result.asked && { asked: result.asked }) }))]
    .sort((a: Turn, b: Turn) => Number(Boolean(a.done)) - Number(Boolean(b.done)) || (b.since ?? 0) - (a.since ?? 0));
  const steps = stepsOf(topic), at = workAt(roundOf(steps)), seat = seatOf(topic);
  // The definition: the first line of the understanding; before any, what was asked.
  const newResults = results.filter(turn => !turn.done), checkedResults = results.filter(turn => turn.done);
  // The definition is the first line of the understanding; before one is written there is none (a sentence made from the title told nothing).
  const def = brief.def, counts = { tk: at.total, rs: results.length + media.length };
  // A result is new until the user checks it (확인하고 치우기 on its card, or all of them at once): looking at the tab is not checking.
  const keys = (event: KeyboardEvent) => {
    const ids = TOPIC_TABS.map(item => item.id), at = ids.indexOf(tab);
    const next = event.key === 'ArrowRight' ? ids[(at + 1) % ids.length] : event.key === 'ArrowLeft' ? ids[(at + ids.length - 1) % ids.length] : event.key === 'Home' ? ids[0] : event.key === 'End' ? ids.at(-1) : undefined;
    if (next) { event.preventDefault(); onTab(next); const list = event.currentTarget as HTMLElement; requestAnimationFrame(() => list.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus()); }
  };
  const deck = { orch, board, inbox, later, looked, settings, onTask, onRunner };
  const decisions = board.decisions.filter(item => item.task && topic.subs.some(sub => sub.task?.id === item.task));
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
    {/* The step the work is on is a line of progress: when something waits on the user (a decision, a new result) that comes first and the step is left to the 단계 tab. */}
    {!live.length && !newResults.length && <div className="tp-stat">
      <Now topic={topic} line={nowOf(topic)} />
    </div>}
    <div className="tp-tabbar"><div className="tp-tabs" role="tablist" aria-label="작업 안쪽" onKeyDown={keys}>
      {TOPIC_TABS.map(item => <button key={item.id} type="button" role="tab" data-tab={item.id} id={`tp-tab-${item.id}`} aria-selected={tab === item.id} aria-controls="tp-panel" tabIndex={tab === item.id ? 0 : -1} onClick={() => onTab(item.id)}>
        {item.label}{item.id === 'turn' && live.length > 0 && <em className="tp-badge" aria-label={`확인 필요 ${live.length}개`}>{live.length}</em>}{(item.id === 'tk' || item.id === 'rs') && counts[item.id] > 0 && <small>{counts[item.id]}</small>}
      </button>)}
    </div></div>
    <div className="tp-panel" id="tp-panel" role="tabpanel" aria-labelledby={`tp-tab-${tab}`} tabIndex={0}>
      {tab === 'ov' && <Overview topic={topic} brief={brief} cover={cover} coverBy={coverBy} orch={orch} settings={settings} onDiffLayout={onDiffLayout} home={home} onTab={onTab} />}
      {tab === 'turn' && <section className="tp-sec" aria-label="확인 필요">
        {topic.turns.length ? <TurnList {...deck} turns={topic.turns} folds={folds} /> : <p className="tp-calm">확인할 것이 없어요. 결정이 필요하거나 일이 막히거나 끝나면 여기에 올라와요.</p>}</section>}
      {tab === 'tk' && <div className="tp-col">
        {/* The order the orchestrator set (## Next of the overview). None written: it says so, no order is made up from the tasks. */}
        <section className="tp-sec" aria-label="다음에 할 일"><h3>다음에 할 일</h3>
          {brief.next.length ? <ol className="tp-next">{brief.next.map((text, index) => <li key={index}><span className="tp-num">{index + 1}</span>{text}</li>)}</ol> : <p className="tp-calm">오케스트레이터가 아직 순서를 적지 않았어요.</p>}</section>
        {steps.length ? <StepSection steps={steps} /> : <p className="tp-calm">단계가 아직 없어요.</p>}
      </div>}
      {tab === 'rs' && <div className="tp-col">
        {/* New results sit here until they are checked; checked ones go to their own folded place below (nothing is deleted, and each can be opened again). */}
        <section className="tp-sec" aria-label="새 결과"><h3>새 결과 {newResults.length > 0 && <small>{newResults.length}</small>}<span className="tp-all">{board.reports.length > 0 && <button type="button" className="tp-btn ghost" onClick={onReports}>보고서 모두 보기</button>}{newResults.length > 1 && <button type="button" className="tp-btn ghost" onClick={onSeen}>모두 확인함</button>}</span></h3>
          {newResults.length ? <TurnList {...deck} turns={newResults} folds={folds} /> : <p className="tp-calm">{checkedResults.length ? '새 결과는 모두 확인했어요.' : '아직 끝난 결과가 없어요.'}</p>}</section>
        {checkedResults.length > 0 && <details className="tp-sec tp-checked" aria-label="확인한 결과"><summary><h3>확인한 결과 <small>{checkedResults.length}</small></h3></summary>
          <TurnList {...deck} turns={checkedResults} folds={folds} />
          <div className="tp-closed-foot"><PurgeButton orch={orch} ids={checkedResults.flatMap(turn => turn.task ? [turn.task.id] : [])} label="확인한 결과 모두 지우기" /></div></details>}
        <section className="tp-sec" aria-label="그림과 영상"><h3>그림과 영상</h3>
          {media.length ? <ul className="tp-gal">{media.map(item => <li key={item.key} className="tp-gitem"><figure className="tp-fig"><Figure orch={orch} item={item} settings={settings} onDiffLayout={onDiffLayout} home={home} /><figcaption><small>{source(item)}</small></figcaption></figure>
            <button type="button" className="tp-btn" aria-pressed={cover?.key === item.key} onClick={() => pin(item.key)}>{cover?.key === item.key ? '개요 표지' : '개요 표지로 쓰기'}</button></li>)}</ul>
            : <p className="tp-calm">아직 그림이나 영상이 없어요.</p>}
        </section>
      </div>}
      {tab === 'hi' && <div className="tp-col">
        <section className="tp-sec" aria-label="내 결정"><h3>내 결정</h3>
          {decisions.length ? <ul className="tp-hist">{decisions.map((item, index) => <li key={index}><span className="tp-hk ok">결정함</span><span>{item.text}</span><time>{ago(item.at)}</time></li>)}</ul> : <p className="tp-calm">아직 기록이 없어요.</p>}</section>
        <section className="tp-sec" aria-label="개요 변경 내역"><h3>개요 변경 내역</h3>
          {topic.record && topic.record.version > 0 ? <ul className="tp-hist">{(topic.record.versions?.length ? [...topic.record.versions].sort((a, b) => b.version - a.version) : [{ version: topic.record.version, at: topic.record.updatedAt ?? 0, by: topic.record.updatedBy ?? '' }]).map(item => <li key={item.version}><span className="tp-hk">v{item.version}</span><span>{item.at ? ago(item.at) : ''}{item.by ? ` ${BY[item.by] ?? item.by} 정리` : ''}</span>{item.version === topic.record!.version && <span className="tp-pill">지금 글</span>}</li>)}</ul>
            : <p className="tp-calm">아직 정리된 글이 없어서 변경 내역도 없어요.</p>}</section>
        <section className="tp-sec" aria-label="세부 기록"><h3>세부 기록</h3>
          {topic.record?.details?.length ? <ul className="tp-hist">{topic.record.details.map(item => <li key={item.id}><span className="tp-hk">기록</span><span><b>{item.title}</b> {item.line}</span><time>{ago(item.at)}</time></li>)}</ul> : <p className="tp-calm">아직 세부 기록이 없어요.</p>}
        </section>
      </div>}
    </div>
  </div>;
});
