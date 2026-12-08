// The orchestration mode's screen when no topic is open: the topics of the orchestrator in front, as cards one under the other, in the order of what needs
// the user (a question, a trouble, a new result, work in progress, the rest). A card says what the topic is in one line, what it is doing now, shows its
// questions right where they are asked, and keeps its lines of work behind one button. Opening a card reads the topic (TopicView.tsx); the user changes
// things by talking to the orchestrator in the composer below, never by choosing a topic to write to.
import { memo, useMemo } from 'react';
import type { Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import { can } from '../transport';
import { ModelTag, money } from './Board';
import { NeedList, type InboxApi } from './Inbox';
import { EfficiencyBlock } from './Efficiency';
import { QueueList, SpendStops } from './QueueList';
import { SubList, TopicChips, TopicMark } from './TopicParts';
import { parseBrief, type Topic } from './topics';
import { retryBoard, type Board, type Orchestrator } from './store';

const EXAMPLES = ['이 프로젝트가 어떻게 돌아가는지 설명해 줘', '버그를 찾아서 고쳐 줘: ', '테스트가 부족한 곳에 테스트를 추가해 줘', 'README를 처음 보는 사람도 알 수 있게 정리해 줘'];
const prefill = (chatId: string, text: string) => window.dispatchEvent(new CustomEvent('ade:ui-prefill', { detail: { chatId, text, replace: true } }));

// What the topic is, in one line: the first line of its understanding, or, before anything is understood, what is said last about its work.
export const definitionOf = (topic: Topic) => (topic.record ? parseBrief(topic.record.understanding).def : '') || '';

type CardProps = { orch: Orchestrator; topic: Topic; inbox: InboxApi; settings: Settings; onOpen(id: string, tab?: string): void; onTask(id: string): void; onRunner(id: string): void };
const TopicCard = memo(function TopicCard({ orch, topic, inbox, settings, onOpen, onTask, onRunner }: CardProps) {
  const def = definitionOf(topic), now = topic.subs.find(sub => sub.state !== 'done' && sub.line)?.line ?? topic.subs.find(sub => sub.line)?.line;
  const mine = useMemo(() => { const ids = new Set(topic.subs.flatMap(sub => sub.runners.map(runner => runner.id))); return (id: string | null) => id !== null && ids.has(id); }, [topic.subs]);
  const asking = inbox.asks.some(ask => mine(ask.from.kind === 'runner' ? ask.from.id : null)) || inbox.approvals.some(item => mine(item.runner.id));
  return <article className="tp-card" data-rank={topic.rank} data-ask={topic.asks > 0 || undefined} aria-label={topic.title}>
    <header className="tp-head">
      <button type="button" className="tp-open" onClick={() => onOpen(topic.id)} title="이 대주제 열기"><TopicMark topic={topic} /><h3>{topic.title}</h3><Icon name="chevronRight" size={14} /></button>
      <TopicChips topic={topic} />
      {topic.cost > 0 && <small className="tp-cost" title="이 대주제의 러너가 쓴 비용">{money(topic.cost)}</small>}
    </header>
    <p className="tp-def" data-empty={def ? undefined : ''}>{def || (topic.derived ? '대주제로 묶이기 전의 일이에요' : '아직 정리 전이에요. 첫 일이 끝나면 채워져요')}</p>
    {now && <p className="tp-now"><span>지금</span>{now}</p>}
    {asking && <div className="tp-needs"><NeedList orch={orch} inbox={inbox} only={mine} settings={settings} onRunner={onRunner} /></div>}
    {topic.problems > 0 && topic.counts.ask === 0 && <p className="tp-alert"><Icon name="alert" size={13} />문제 {topic.problems}건 <button type="button" onClick={() => onOpen(topic.id, 'turn')}>내 차례에서 보기</button></p>}
    {topic.fresh.length > 0 && <p className="tp-fresh"><Icon name="check" size={13} /><span>새 결과 · {topic.fresh[0]!.title}{topic.fresh.length > 1 ? ` 외 ${topic.fresh.length - 1}건` : ''}</span><button type="button" onClick={() => onOpen(topic.id, 'turn')}>확인하기</button></p>}
    <SubList topic={topic} onTask={onTask} onRunner={onRunner} />
  </article>;
});

type Props = { orch: Orchestrator; board: Board | null; failure?: string; topics: Topic[]; inbox: InboxApi; settings: Settings; onOpen(id: string, tab?: string): void; onTask(id: string): void; onRunner(id: string): void; onSettings?(): void; report(cause: unknown): void };
export const TopicBoard = memo(function TopicBoard({ orch, board, failure = '', topics, inbox, settings, onOpen, onTask, onRunner, onSettings, report }: Props) {
  const live = topics.filter(topic => !topic.closed), closed = topics.filter(topic => topic.closed);
  const orchestratorAsks = inbox.asks.some(ask => ask.from.kind !== 'runner');
  const empty = Boolean(board) && !topics.length && !board!.queue.length && !board!.stops.length;
  const own = useMemo(() => (id: string | null) => id === null, []);
  return <div className="orch-dash tp-board" aria-label="대주제">
    <header className="orch-dash-head">
      <span className="orch-dash-title" data-agent={orch.agent}><Icon name={orch.agent} size={15} /><strong>{orch.title}</strong>{orch.model && <ModelTag model={orch.model} effort={orch.effort} title="모델과 Effort. 입력창 아래에서 바꿉니다" />}</span>
      {onSettings && can('orch/update') && <IconButton icon="settings" label="이 오케스트레이터 설정" onClick={onSettings} />}
    </header>
    {!board && !failure && <p className="orch-dash-loading" role="status">보드를 불러오는 중이에요</p>}
    {failure && <div className="orch-fail" role="alert"><span>{board ? '최신 보드를 불러오지 못했어요. 지금 보이는 것은 이전 내용이에요.' : '보드를 불러오지 못했어요.'}</span><button type="button" className="secondary" onClick={() => retryBoard(orch.id)}>다시 시도</button></div>}
    {board && (board.stops.length > 0 || board.queue.length > 0) && <div className="orch-dash-notes"><SpendStops board={board} /><QueueList board={board} report={report} /></div>}
    {orchestratorAsks && <section className="tp-orchask" aria-label="오케스트레이터가 묻는 것"><h2>오케스트레이터가 묻는 것</h2><NeedList orch={orch} inbox={inbox} only={own} settings={settings} onRunner={onRunner} /></section>}
    {empty && <div className="orch-dash-empty" role="status"><Icon name="layers" size={22} /><strong>아직 맡긴 일이 없어요</strong>
      <ol>
        <li><Icon name="chat" size={14} /><span>아래 입력창에 할 일을 적으면 오케스트레이터가 대주제로 묶어 일을 나눠요</span></li>
        <li><Icon name="hub" size={14} /><span>러너(작업을 맡은 AI 채팅)가 프로젝트에서 일하고, 대주제마다 진행 상황이 카드에 보여요</span></li>
        <li><Icon name="bell" size={14} /><span>내가 정할 것이 있으면 카드 맨 위로 올라오고, 입력창 바로 위에 개수가 보여요</span></li>
      </ol>
      {can('chat/send') && <div className="orch-examples" aria-label="이렇게 시작해 보세요"><small>이렇게 시작해 보세요</small>{EXAMPLES.map(text => <button type="button" key={text} onClick={() => prefill(orch.chatId, text)}>{text.replace(/: $/, '')}</button>)}</div>}
    </div>}
    {live.map(topic => <TopicCard key={topic.id} orch={orch} topic={topic} inbox={inbox} settings={settings} onOpen={onOpen} onTask={onTask} onRunner={onRunner} />)}
    {closed.length > 0 && <section className="tp-closed" aria-label="끝난 대주제"><header><h2>끝난 대주제</h2><small>{closed.length}</small></header>
      <ul>{closed.map(topic => <li key={topic.id}><button type="button" onClick={() => onOpen(topic.id)}><Icon name="check" size={12} /><span>{topic.title}</span>{topic.cost > 0 && <small>{money(topic.cost)}</small>}</button></li>)}</ul>
    </section>}
    {board && <EfficiencyBlock board={board} report={report} />}
  </div>;
});
