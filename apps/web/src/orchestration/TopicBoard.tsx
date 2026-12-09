// The orchestration mode's screen when no topic is open (7차 시안, 전체): the topics of the orchestrator in front as cards one under the other, the ones with
// something for the user first. Every piece of work is the same card, finished ones included: a band with its name, chips and cost, what it is doing now,
// what waits on the user inside it (the first thing on the screen opened as a card, the rest as lines), and its work behind one line that counts it.
// What belongs to no topic sits above the cards in the same shape. The orchestrator's name, model and settings are not repeated here: the list beside it and the
// composer below carry them (the 시안 has no head on this screen). Opening a card reads the topic (TopicView.tsx).
import { memo, useRef, useState } from 'react';
import type { Settings } from '../Editor';
import { Icon } from '../Icon';
import { can } from '../transport';
import { money } from './Board';
import type { InboxApi } from './Inbox';
import { Dot, TurnList } from './Decisions';
import { QueueList, SpendStops } from './QueueList';
import { Now, SubSum, TaskGroups, TopicChips, TopicMark } from './TopicParts';
import type { LaterApi, useSeen } from './topics-data';
import { isTidy, type Topic, type Turn } from './topics';
import { retryBoard, type Board, type Orchestrator } from './store';

const EXAMPLES = ['이 프로젝트가 어떻게 돌아가는지 설명해 줘', '버그를 찾아서 고쳐 줘: ', '테스트가 부족한 곳에 테스트를 추가해 줘', 'README를 처음 보는 사람도 알 수 있게 정리해 줘'];
const prefill = (chatId: string, text: string) => window.dispatchEvent(new CustomEvent('ade:ui-prefill', { detail: { chatId, text, replace: true } }));
// What a topic is doing now, in one line: the newest word of its work still going, else of any.
export const nowOf = (topic: Topic) => topic.subs.find(sub => sub.state !== 'done' && sub.line)?.line ?? topic.subs.find(sub => sub.line)?.line ?? topic.subs[0]?.task?.summary;

type Deck = { orch: Orchestrator; board: Board; inbox: InboxApi; later: LaterApi; looked: ReturnType<typeof useSeen>; settings: Settings; onTask(id: string): void; onRunner(id: string): void };
type CardProps = Deck & { topic: Topic; open: string | null; fallback?: string; onOpenTurn(key: string): void; onOpen(id: string, tab?: string): void };
const TopicCard = memo(function TopicCard({ topic, open, fallback, onOpenTurn, onOpen, ...deck }: CardProps) {
  const [subs, setSubs] = useState(false), now = nowOf(topic), first = topic.turns.find(turn => !turn.later);
  return <section className="tp-blk" data-tier={first ? first.t : undefined} aria-label={topic.title}>
    <header className="tp-bh">
      <button type="button" className="tp-bname" onClick={() => onOpen(topic.id)}><span className="tp-bt">{topic.title}</span></button>
      <TopicChips topic={topic} />
      {topic.cost > 0 && <span className="tp-gc">비용 <b>{money(topic.cost)}</b></span>}
    </header>
    <div className="tp-bb">
      <Now topic={topic} line={now} />
      <TurnList {...deck} turns={topic.turns} open={open} fallback={fallback} onOpen={onOpenTurn} />
      {topic.fresh.length > 0 && <button type="button" className="tp-btn tp-newres" onClick={() => onOpen(topic.id, 'rs')}><Dot kind="fresh" size={12} />새 결과 {topic.fresh.length}개 보기</button>}
      {topic.subs.length > 0 && <div className="tp-subs"><SubSum topic={topic} open={subs} onClick={() => setSubs(value => !value)} />{subs && <TaskGroups orch={deck.orch} topic={topic} onTask={deck.onTask} onRunner={deck.onRunner} />}</div>}
    </div>
  </section>;
});

// What waits on the user and belongs to no work (an orchestrator's own question, "none" as its task; a request to change the rules or to use a project): it is a card
// like the others, so no decision floats apart from one. Its band names what it is; the turns inside are the same lines and cards as in a topic.
const LooseCard = memo(function LooseCard({ turns, open, fallback, onOpen, ...deck }: Deck & { turns: Turn[]; open: string | null; fallback?: string; onOpen(key: string): void }) {
  const first = turns.find(turn => !turn.later);
  return <section className="tp-blk tp-loose" data-tier={first ? first.t : undefined} aria-label="오케스트레이터의 질문">
    <header className="tp-bh"><span className="tp-bname"><Icon name="chat" size={14} /><span className="tp-bt">오케스트레이터의 질문</span></span></header>
    <div className="tp-bb"><TurnList {...deck} turns={turns} open={open} fallback={fallback} onOpen={onOpen} /></div>
  </section>;
});

type Props = Omit<Deck, 'board'> & { board: Board | null; failure?: string; topics: Topic[]; turns: Turn[]; home: { projectId: string; chatId: string }; onOpen(id: string, tab?: string): void; report(cause: unknown): void };
export const TopicBoard = memo(function TopicBoard({ orch, board, failure = '', topics, turns, home: _home, onOpen, report, ...deck }: Props) {
  // One thing open on the whole screen: the first that waits on the user, until the user opens or folds another. It stays the one open while it is there,
  // even when something more pressing comes in above it: the screen never swaps the card under the user's eyes (only an answer, which removes it, moves on).
  const [picked, setOpen] = useState<string | null>(null), first = useRef<{ orch: string; key?: string }>({ orch: '' });
  // The card the user opened, while it is there; once answered or gone, the first one opens again.
  const open = picked && !turns.some(turn => turn.key === picked) ? null : picked;
  const loose = turns.filter(turn => turn.topicId === null), tidyIds = new Set(topics.filter(isTidy).map(topic => topic.id));
  // In the order the screen draws them: the orchestrator's own questions, then each topic's.
  const awake = [...loose, ...topics.filter(topic => !tidyIds.has(topic.id)).flatMap(topic => turns.filter(turn => turn.topicId === topic.id))].filter(turn => !turn.later);
  // Chosen once the board and the cards of this orchestrator are both read (the same screen stays mounted when another orchestrator comes to the front).
  if (first.current.orch !== orch.id) first.current = { orch: orch.id };
  if (board?.id === orch.id && deck.inbox.ready && (!first.current.key || !awake.some(turn => turn.key === first.current.key))) first.current.key = awake[0]?.key;
  const fallback = first.current.key;
  const empty = Boolean(board) && !topics.length && !board!.queue.length && !board!.stops.length && !turns.length;
  const tidy = topics.filter(isTidy), live = topics.filter(topic => !isTidy(topic));
  return <div className="orch-dash tp-board" aria-label="대주제">
    {!board && !failure && <p className="orch-dash-loading" role="status">보드를 불러오는 중이에요</p>}
    {failure && <div className="orch-fail" role="alert"><span>{board ? '최신 보드를 불러오지 못했어요. 지금 보이는 것은 이전 내용이에요.' : '보드를 불러오지 못했어요.'}</span><button type="button" className="secondary" onClick={() => retryBoard(orch.id)}>다시 시도</button></div>}
    {board && (board.stops.length > 0 || board.queue.length > 0) && <div className="orch-dash-notes"><SpendStops board={board} /><QueueList board={board} report={report} /></div>}
    {empty && <div className="orch-dash-empty" role="status"><Icon name="layers" size={22} /><strong>아직 맡긴 일이 없어요</strong>
      <ol>
        <li><Icon name="chat" size={14} /><span>아래 입력창에 할 일을 적으면 오케스트레이터가 대주제로 묶어 일을 나눠요</span></li>
        <li><Icon name="hub" size={14} /><span>러너(작업을 맡은 AI 채팅)가 프로젝트에서 일하고, 대주제마다 진행 상황이 카드에 보여요</span></li>
        <li><Icon name="bell" size={14} /><span>내가 확인할 것이 있으면 카드 맨 위로 올라오고, 입력창 바로 위에 개수가 보여요</span></li>
      </ol>
      {can('chat/send') && <div className="orch-examples" aria-label="이렇게 시작해 보세요"><small>이렇게 시작해 보세요</small>{EXAMPLES.map(text => <button type="button" key={text} onClick={() => prefill(orch.chatId, text)}>{text.replace(/: $/, '')}</button>)}</div>}
    </div>}
    {board && (loose.length > 0 || live.length > 0) && <div className="tp-blocks">{loose.length > 0 && <LooseCard {...deck} orch={orch} board={board} turns={loose} open={open} fallback={fallback} onOpen={setOpen} />}{live.map(topic => <TopicCard key={topic.id} {...deck} orch={orch} board={board} topic={topic} open={open} fallback={fallback} onOpenTurn={setOpen} onOpen={onOpen} />)}</div>}
    {board && tidy.length > 0 && <details className="tp-sec tp-checked tp-tidy" aria-label="끝난 대주제"><summary><h3>끝난 대주제 <small>{tidy.length}</small></h3></summary>
      <ul className="tp-tidy-list">{tidy.map(topic => <li key={topic.id}><button type="button" className="tp-tidy-row" onClick={() => onOpen(topic.id)}><TopicMark topic={topic} /><span className="tp-bt">{topic.title}</span>{topic.cost > 0 && <span className="tp-gc"><b>{money(topic.cost)}</b></span>}</button></li>)}</ul></details>}
  </div>;
});
