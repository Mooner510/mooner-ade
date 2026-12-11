// The 진행판 of a piece of work (decision-chain.ts): three cells that always say where it stands (내 차례, 진행 중, 결과: each says "없음" and why when empty, so the
// user never meets a screen with none of the three), and the user's decisions as one line: their own words, what that fixed, the pictures of what they chose,
// and what it leads to now.
import { memo, useMemo } from 'react';
import type { Settings } from '../Editor';
import { Evidence, LinkChips } from './Rich';
import { waitWords, hm } from './TopicParts';
import { askTitle, chainOf, decidedCount, taskIdsOf, type ChainNode, type Said } from './decision-chain';
import { roundOf, stepsOf, taskName, stoppedTask, STOPPED, type DoneLine, type Topic } from './topics';
import type { Board, Orchestrator } from './store';

const PLAIN_WAITS = ['until_time', 'external', 'error'];
const short = (day?: string) => day ? day.slice(5) : '';

type StripProps = { topic: Topic; board: Board; done: DoneLine[]; onTab(tab: 'ov' | 'tk'): void };
export const ProgressStrip = memo(function ProgressStrip({ topic, board, done, onTab }: StripProps) {
  const live = topic.turns.filter(turn => !turn.later), round = roundOf(stepsOf(topic)), doing = round.filter(step => step.state === 'doing'), todo = round.filter(step => step.state === 'todo');
  const waits = topic.subs.flatMap(sub => sub.task?.blockedOn && PLAIN_WAITS.includes(sub.task.blockedOn.kind) && (sub.task.status === 'active' || sub.task.status === 'waiting') ? [sub.task] : []);
  const first = live[0], mine = first ? (first.t === 'ask' ? askTitle(board, first.ask) ?? '답할 것이 있어요' : `결과 확인: ${taskName((first.task ?? first.sub?.task)?.title ?? topic.title)}`) : undefined;
  // Nothing in progress is never left bare: it says what the work waits for.
  // A runner at work with no step marked is still work in progress (the header counts it): the cell names that work, never "없음".
  const busy = topic.subs.filter(sub => sub.state === 'work'), count = doing.length || busy.length, what = doing[0]?.text ?? (busy[0] ? busy[0].line ?? busy[0].title : undefined);
  const stopped = topic.subs.some(sub => stoppedTask(sub.task));
  const idle = live.length ? '내 답을 기다리는 중' : waits.length ? waitWords(waits[0].blockedOn!) : stopped ? `${STOPPED.label}: ${STOPPED.line}${todo.length ? `. 다음 단계: ${todo[0].text}` : ''}` : todo.length ? `다음 단계: ${todo[0].text}` : '남은 단계가 없어요';
  return <section className="pg-strip" aria-label="지금 상태">
    <button type="button" className="pg-cell" data-k="turn" data-on={live.length ? '' : undefined} onClick={() => onTab('tk')}>
      <span className="pg-k">내 차례 <b>{live.length}</b></span><span className="pg-v">{mine ?? '없음'}</span>
      <span className="pg-s">{first ? `${first.since ? `${hm(first.since)}부터 기다리는 중` : '기다리는 중'}${live.length > 1 ? `, 외 ${live.length - 1}건` : ''}` : '지금 정하거나 확인할 것이 없어요'}</span>
    </button>
    <button type="button" className="pg-cell" data-k="work" data-on={count ? '' : undefined} onClick={() => onTab('tk')}>
      <span className="pg-k">진행 중 <b>{count}</b></span><span className="pg-v">{what ?? '없음'}</span>
      <span className="pg-s">{doing.length ? (doing[0].note ?? (doing.length > 1 ? `외 ${doing.length - 1}단계` : '러너가 하고 있어요')) : busy.length ? (busy.length > 1 ? `${busy[0].title}, 외 ${busy.length - 1}건` : busy[0].title) : idle}</span>
    </button>
    <button type="button" className="pg-cell" data-k="done" data-on={done.length ? '' : undefined} onClick={() => onTab('ov')}>
      <span className="pg-k">결과 <b>{done.length}</b></span><span className="pg-v">{done[0]?.text ?? '없음'}</span>
      <span className="pg-s">{done.length ? `${done[0].at ? `가장 최근 ${short(done[0].at)}` : '가장 최근'}${done.length > 1 ? `, 외 ${done.length - 1}건` : ''}` : '첫 일이 끝나면 여기에 나와요'}</span>
    </button>
  </section>;
});

function Words({ said }: { said: Said }) {
  return <blockquote className="pg-said">{said.said.map((line, index) => <p key={index}>{line}</p>)}<cite>내 말, {hm(said.at)}</cite></blockquote>;
}

type ChainProps = { topic: Topic; board: Board; orch: Orchestrator; settings: Settings; onTab(tab: 'ov' | 'tk'): void };
function Node({ node, index, board, orch, settings }: { node: ChainNode; index: number } & Pick<ChainProps, 'board' | 'orch' | 'settings'>) {
  return <li className="pg-node" data-s={node.decided ? 'done' : 'said'}>
    <span className="pg-dot" aria-hidden="true">{index + 1}</span>
    <div className="pg-body">
      <p className="pg-q">{node.question} <time dateTime={new Date(node.at).toISOString()}>{hm(node.at)}</time></p>
      {node.decided ? <h4>{node.decided}</h4> : <h4 className="pg-open">아직 정리되지 않은 답</h4>}
      <Words said={node} />
      {node.picked && <><Evidence board={board} orch={orch} evidence={node.picked} settings={settings} noText /><LinkChips links={[{ label: '고르지 않은 안까지 보기', report: node.picked.report }]} board={board} orch={orch} /></>}
      {node.before.length > 0 && <details className="pg-before"><summary>그 앞에 돌려보낸 말 {node.before.length}건</summary>{node.before.map(said => <div key={said.key}><p className="pg-q">{said.question}</p><Words said={said} /></div>)}</details>}
    </div>
  </li>;
}

// 내가 정한 것: the decisions in the order they were made, then where the line stands now and what is still to come.
export const DecisionChain = memo(function DecisionChain({ topic, board, orch, settings, onTab }: ChainProps) {
  const chain = useMemo(() => chainOf(board.asks, taskIdsOf(topic)), [board.asks, topic]);
  if (!chain.length) return null;
  const live = topic.turns.filter(turn => !turn.later), round = roundOf(stepsOf(topic)), doing = round.filter(step => step.state === 'doing'), todo = round.filter(step => step.state === 'todo');
  const first = live[0], mine = first ? (first.t === 'ask' ? askTitle(board, first.ask) ?? '답할 것이 있어요' : `결과 확인: ${taskName((first.task ?? first.sub?.task)?.title ?? topic.title)}`) : undefined;
  const decided = decidedCount(chain), busy = topic.subs.find(sub => sub.state === 'work'), work = doing[0]?.text ?? (busy ? busy.line ?? busy.title : undefined);
  return <section className="tp-sec pg-chain" aria-label="내가 정한 것">
    <h3>내가 정한 것 <small>{decided ? `결정 ${decided}건` : `답 ${chain.length}건`}, 정한 순서대로</small></h3>
    <ol className="pg-stem">
      {chain.map((node, index) => <Node key={node.key} node={node} index={index} board={board} orch={orch} settings={settings} />)}
      {(mine || work) && <li className="pg-node" data-s={mine ? 'turn' : 'work'}>
        <span className="pg-dot" aria-hidden="true">{chain.length + 1}</span>
        <div className="pg-body"><p className="pg-q">{mine ? '지금, 내 차례' : '지금, 진행 중'}</p><h4>{mine ?? work}</h4>
          <button type="button" className="tp-btn ghost pg-go" onClick={() => onTab('tk')}>{mine ? '답하러 가기' : '단계 보기'}</button></div>
      </li>}
      {todo.slice(0, 5).map((step, index) => <li key={`${step.task.id}:${index}`} className="pg-node" data-s="later">
        <span className="pg-dot" aria-hidden="true">{chain.length + (mine || work ? 2 : 1) + index}</span>
        <div className="pg-body"><h4>{step.text}</h4></div>
      </li>)}
    </ol>
  </section>;
});
