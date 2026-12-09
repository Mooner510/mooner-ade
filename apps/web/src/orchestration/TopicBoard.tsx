// The orchestration mode's screen when no topic is open (7차 시안, 전체): the topics of the orchestrator in front as cards one under the other, the ones with
// something for the user first. Every piece of work is the same card, finished ones included: a band with its name, chips and cost, what it is doing now,
// what waits on the user inside it (the first thing on the screen opened as a card, the rest as lines), and its work behind one line that counts it.
// What belongs to no topic sits above the cards in the same shape. The orchestrator's name, model and settings are not repeated here: the list beside it and the
// composer below carry them (the 시안 has no head on this screen). Opening a card reads the topic (TopicView.tsx).
import { memo, useState } from 'react';
import type { Settings } from '../Editor';
import { Icon } from '../Icon';
import { can } from '../transport';
import { money } from './Board';
import type { InboxApi } from './Inbox';
import { TurnCard, TurnList } from './Decisions';
import { QueueList, SpendStops } from './QueueList';
import { Now, ResultLog, SeatChip, StepSection, SwapNote, TopicChips, TopicMark, WorkBar } from './TopicParts';
import type { LaterApi, useSeen } from './topics-data';
import { isTidy, resultLine, resultsOf, seatOf, stepsOf, workAt, type Topic, type Turn } from './topics';
import { retryBoard, type Board, type Orchestrator } from './store';
import { markEverythingRead, unreadCounts, useReadMap } from './report-read';

const EXAMPLES = ['이 프로젝트가 어떻게 돌아가는지 설명해 줘', '버그를 찾아서 고쳐 줘: ', '테스트가 부족한 곳에 테스트를 추가해 줘', 'README를 처음 보는 사람도 알 수 있게 정리해 줘'];
const prefill = (chatId: string, text: string) => window.dispatchEvent(new CustomEvent('ade:ui-prefill', { detail: { chatId, text, replace: true } }));
// What a topic is doing now, in one line: the newest word of its work still going, else of any.
export const nowOf = (topic: Topic) => topic.subs.find(sub => sub.state !== 'done' && sub.line)?.line ?? topic.subs.find(sub => sub.line)?.line ?? topic.subs[0]?.task?.summary;

type Deck = { orch: Orchestrator; board: Board; inbox: InboxApi; later: LaterApi; looked: ReturnType<typeof useSeen>; settings: Settings; onTask(id: string): void; onRunner(id: string): void };
type CardProps = Deck & { topic: Topic; open: string | null; fallback?: string; pri?: string; onOpenTurn(key: string): void; onOpen(id: string, tab?: string): void };
const TopicCard = memo(function TopicCard({ topic, open, fallback, pri, onOpenTurn, onOpen, ...deck }: CardProps) {
  const [subs, setSubs] = useState(false), now = nowOf(topic), first = topic.turns.find(turn => !turn.later), seat = seatOf(topic);
  // One piece of work: one list of steps and its results in time order (the new ones are turns above, opened in place; the checked ones a line each below).
  const steps = stepsOf(topic), at = workAt(steps), results = resultsOf(topic), fresh = new Set(topic.fresh.map(task => task.id)), checked = results.filter(result => result.past || !fresh.has(result.task.id));
  return <section className="tp-blk" data-tier={first ? first.t : undefined} aria-label={topic.title}>
    <header className="tp-bh">
      <button type="button" className="tp-bname" onClick={() => onOpen(topic.id)} title="이 작업 열기"><TopicMark topic={topic} /><span className="tp-bt">{topic.title}</span><Icon name="chevronRight" size={14} /></button>
      <TopicChips topic={topic} />
      <span className="wk-right">{seat && <button type="button" className="wk-seat-b" title="이 러너의 대화 보기" onClick={() => deck.onRunner(seat.id)}><SeatChip runner={seat} /></button>}{topic.cost > 0 && <span className="tp-gc" title="이 작업의 러너가 쓴 비용">{money(topic.cost)}</span>}</span>
    </header>
    <div className="tp-bb">
      {/* What waits on the user first (a decision, a notice, a new result); how far the work has come after it, in one line. */}
      <TurnList {...deck} turns={topic.turns} open={open} fallback={fallback} pri={pri} onOpen={onOpenTurn} />
      <Now topic={topic} line={now} />
      <SwapNote runner={seat} />
      {(at.total > 0 || checked.length > 0) && <div className="tp-subs"><WorkBar done={at.now?.at ?? at.done} total={at.total} results={checked.length} open={subs} onClick={() => setSubs(value => !value)} />
        {subs && <div className="wk-open"><ResultLog results={checked} line={result => resultLine(deck.board, result)} render={(result, fold) => <TurnCard {...deck} turn={{ key: `h:${result.key}`, t: 'review', topicId: topic.id, task: result.task, later: false, done: true, past: result.past, ...(result.asked && { asked: result.asked }) }} pri={false} onFold={fold} />} /><StepSection steps={steps} folded /></div>}</div>}
    </div>
  </section>;
});

// What waits on the user and belongs to no work (an orchestrator's own question, "none" as its task; a request to change the rules or to use a project): it is a card
// like the others, so no decision floats apart from one. Its band names what it is; the turns inside are the same lines and cards as in a topic.
const LooseCard = memo(function LooseCard({ turns, open, fallback, pri, onOpen, ...deck }: Deck & { turns: Turn[]; open: string | null; fallback?: string; pri?: string; onOpen(key: string): void }) {
  const first = turns.find(turn => !turn.later);
  return <section className="tp-blk tp-loose" data-tier={first ? first.t : undefined} aria-label="오케스트레이터에게 온 질문">
    <header className="tp-bh"><span className="tp-bname"><span className="tp-mark" aria-hidden="true"><Icon name="chat" size={16} /></span><span className="tp-bt">오케스트레이터에게 온 질문</span></span></header>
    <div className="tp-bb"><TurnList {...deck} turns={turns} open={open} fallback={fallback} pri={pri} onOpen={onOpen} /></div>
  </section>;
});

// The numbers of what the user has not looked at (new results, reports not read), with one button that takes them all as read without opening each. The server keeps
// the marks, so every device and the phone lose them together.
function UnreadBar({ board, results }: { board: Board; results: number }) {
  useReadMap();
  const counts = unreadCounts(board);
  if (!counts.reports && !counts.tasks && !results) return null;
  return <div className="tp-unread" role="status" aria-label="확인하지 않은 것">
    {results > 0 && <span className="tp-state" data-state="fresh">새 결과 <b>{results}</b></span>}
    {counts.reports > 0 && <span className="tp-state" data-state="reports">읽지 않은 보고서 <b>{counts.reports}</b></span>}
    {can('orch/seen') && <button type="button" className="tp-btn ghost tp-all" title="하나씩 열지 않고 모두 읽은 것으로 해요. 모든 기기에 반영돼요" onClick={() => markEverythingRead(board.id)}>모두 읽음</button>}
  </div>;
}

type Props = Omit<Deck, 'board'> & { board: Board | null; failure?: string; topics: Topic[]; turns: Turn[]; home: { projectId: string; chatId: string }; onOpen(id: string, tab?: string): void; report(cause: unknown): void };
export const TopicBoard = memo(function TopicBoard({ orch, board, failure = '', topics, turns, home: _home, onOpen, report, ...deck }: Props) {
  // One thing open on the whole screen: the first that waits on the user, until the user opens or folds another.
  const [open, setOpen] = useState<string | null>(null);
  const awake = turns.filter(turn => !turn.later), fallback = awake[0]?.key, pri = (awake.find(turn => turn.t === 'ask') ?? awake[0])?.key;
  const loose = turns.filter(turn => turn.topicId === null);
  const empty = Boolean(board) && !topics.length && !board!.queue.length && !board!.stops.length && !turns.length;
  const tidy = topics.filter(isTidy), live = topics.filter(topic => !isTidy(topic));
  return <div className="orch-dash tp-board" aria-label="작업">
    {!board && !failure && <p className="orch-dash-loading" role="status">보드를 불러오는 중이에요</p>}
    {failure && <div className="orch-fail" role="alert"><span>{board ? '최신 보드를 불러오지 못했어요. 지금 보이는 것은 이전 내용이에요.' : '보드를 불러오지 못했어요.'}</span><button type="button" className="secondary" onClick={() => retryBoard(orch.id)}>다시 시도</button></div>}
    {board && <UnreadBar board={board} results={turns.filter(turn => turn.t === 'review').length} />}
    {board && (board.stops.length > 0 || board.queue.length > 0) && <div className="orch-dash-notes"><SpendStops board={board} /><QueueList board={board} report={report} /></div>}
    {empty && <div className="orch-dash-empty" role="status"><Icon name="layers" size={22} /><strong>아직 맡긴 일이 없어요</strong>
      <ol>
        <li><Icon name="chat" size={14} /><span>아래 입력창에 할 일을 적으면 오케스트레이터가 작업으로 나눠 러너에게 맡겨요</span></li>
        <li><Icon name="hub" size={14} /><span>러너(작업을 맡은 AI 채팅)가 프로젝트에서 일하고, 작업마다 진행 상황이 카드에 보여요</span></li>
        <li><Icon name="bell" size={14} /><span>내가 정할 것이 있으면 카드 맨 위로 올라오고, 입력창 바로 위에 개수가 보여요</span></li>
      </ol>
      {can('chat/send') && <div className="orch-examples" aria-label="이렇게 시작해 보세요"><small>이렇게 시작해 보세요</small>{EXAMPLES.map(text => <button type="button" key={text} onClick={() => prefill(orch.chatId, text)}>{text.replace(/: $/, '')}</button>)}</div>}
    </div>}
    {board && (loose.length > 0 || live.length > 0) && <div className="tp-blocks">{loose.length > 0 && <LooseCard {...deck} orch={orch} board={board} turns={loose} open={open} fallback={fallback} pri={pri} onOpen={setOpen} />}{live.map(topic => <TopicCard key={topic.id} {...deck} orch={orch} board={board} topic={topic} open={open} fallback={fallback} pri={pri} onOpenTurn={setOpen} onOpen={onOpen} />)}</div>}
    {board && tidy.length > 0 && <details className="tp-sec tp-checked tp-tidy" aria-label="끝난 작업"><summary><h3>끝난 작업 <small>{tidy.length}개 · 지워지지 않아요. 눌러서 다시 열 수 있어요</small></h3></summary>
      <ul className="tp-tidy-list">{tidy.map(topic => <li key={topic.id}><button type="button" className="tp-tidy-row" title="이 작업 열기" onClick={() => onOpen(topic.id)}><TopicMark topic={topic} /><span className="tp-bt">{topic.title}</span>{topic.cost > 0 && <span className="tp-gc">{money(topic.cost)}</span>}<Icon name="chevronRight" size={14} /></button></li>)}</ul></details>}
  </div>;
});
