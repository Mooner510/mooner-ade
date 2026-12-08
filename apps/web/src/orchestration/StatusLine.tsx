// One line above the composer (7차 시안): what the user needs to look at before typing. How many decisions wait (a click opens the first topic that has one, on its 내 차례
// tab), how many runners work out of how many may, and what it cost, with the cost by topic one click away. It says nothing else: the rest is on the cards.
import { memo, useEffect, useRef, useState } from 'react';
import type { Settings } from '../Editor';
import { Icon } from '../Icon';
import { money } from './Board';
import type { InboxApi } from './Inbox';
import type { Board, Orchestrator } from './store';
import type { Topic } from './topics';

type Props = { orch: Orchestrator; board: Board | null; topics: Topic[]; inbox: InboxApi; settings: Settings; onOpen(id: string, tab?: string): void; onHome(): void };
export const StatusLine = memo(function StatusLine({ orch, board, topics, inbox, settings, onOpen, onHome }: Props) {
  const [costs, setCosts] = useState(false), box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!costs) return;
    const away = (event: Event) => { if (!box.current?.contains(event.target as Node)) setCosts(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setCosts(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [costs]);
  const asks = Math.max(inbox.count, topics.reduce((sum, topic) => sum + topic.asks, 0)), first = topics.find(topic => topic.asks > 0);
  const live = board?.runners.filter(runner => runner.state === 'live' && runner.status === 'working').length ?? 0;
  const max = orch.config.runners?.maxActive ?? settings.orchestration.runners.maxActive;
  const spent = board?.totals.costUsd ?? 0, byTopic = topics.filter(topic => topic.cost > 0).sort((a, b) => b.cost - a.cost);
  if (!board && !asks) return null;
  return <div className="tp-status" role="status" aria-label="지금 상태">
    {asks > 0
      ? <button type="button" className="tp-st-ask" onClick={() => first ? onOpen(first.id, 'turn') : onHome()} title="정할 것이 있는 대주제를 엽니다"><Icon name="alert" size={13} />내 결정 <b>{asks}</b></button>
      : <span className="tp-st-calm"><Icon name="check" size={13} />정할 것 없음</span>}
    <span className="tp-st-fact" title="지금 일하는 러너 / 한꺼번에 일할 수 있는 러너">러너 <b>{live}</b>/{max}</span>
    <span className="tp-st-cost" ref={box}>
      <button type="button" aria-expanded={costs} aria-haspopup="true" onClick={() => setCosts(value => !value)} title="대주제별 비용 보기">비용 <b>{money(spent)}</b><span aria-hidden="true">{costs ? '▾' : '▸'}</span></button>
      {costs && <div className="tp-st-pop" role="group" aria-label="대주제별 비용">
        {byTopic.length ? <ul>{byTopic.map(topic => <li key={topic.id}><button type="button" onClick={() => { setCosts(false); onOpen(topic.id); }}><span>{topic.title}</span><b>{money(topic.cost)}</b></button></li>)}</ul> : <p>아직 쓴 비용이 없어요.</p>}
      </div>}
    </span>
  </div>;
});
