// A topic opened (7차 시안): what this topic is, read as a short document, with the lines of work and the rest one tab away. From the top: the name, one line
// saying what it is, where it stands now, then the tabs 개요 · 내 차례 · 작업 · 결과물 · 기록. The questions are the user's first job and have a tab of their own
// (the count is on the tab and on the topic's card); a topic with something waiting opens on it. The overview is only read here: the sessions write it
// (the topic's understanding on the server), the user corrects it by telling the orchestrator.
import { memo, useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import type { DiffLayoutChoice, Settings } from '../Editor';
import { Icon } from '../Icon';
import { money } from './Board';
import { NeedList, type InboxApi } from './Inbox';
import { ReportBlocks } from './ReportBlocks';
import { StateWord, SubList, SubRow, TopicChips, TopicMark } from './TopicParts';
import { useCoverPin, useTopicMedia, type MediaItem } from './topics-data';
import { ago, parseBrief, SUB_ORDER, type Brief, type Topic } from './topics';
import type { Board, Orchestrator } from './store';

export type TopicTab = 'ov' | 'turn' | 'tk' | 'rs' | 'hi';
export const TOPIC_TABS: { id: TopicTab; label: string }[] = [{ id: 'ov', label: '개요' }, { id: 'turn', label: '내 차례' }, { id: 'tk', label: '작업' }, { id: 'rs', label: '결과물' }, { id: 'hi', label: '기록' }];
// A topic that has something waiting opens on it: answering is not behind a tab hunt.
export const firstTab = (topic: Topic): TopicTab => topic.asks > 0 || topic.problems > 0 || topic.fresh.length > 0 ? 'turn' : 'ov';
const BY: Record<string, string> = { ade: 'ADE가 모아서', user: '내가', orchestrator: '오케스트레이터가' };

// A picture or video of a report, drawn the way a report draws it (the viewer, the asset route).
const Figure = memo(function Figure({ orch, item, settings, onDiffLayout, home }: { orch: Orchestrator; item: MediaItem; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void; home: { projectId: string; chatId: string } }) {
  return <div className="tp-art" data-kind={item.kind}><ReportBlocks orchId={orch.id} report={item.report} author={home} sendTo={home.chatId} settings={settings} onDiffLayout={onDiffLayout} /></div>;
});
const caption = (item: MediaItem) => `${item.head.title} · ${item.by} · ${ago(item.at)}`;

type DocProps = { topic: Topic; brief: Brief; cover?: MediaItem; coverBy: 'user' | 'auto'; orch: Orchestrator; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void; home: { projectId: string; chatId: string } };
function Overview({ topic, brief, cover, coverBy, orch, settings, onDiffLayout, home }: DocProps) {
  const record = topic.record, now = topic.subs.find(sub => sub.state !== 'done' && sub.line)?.line;
  const look = brief.look.length ? brief.look : now ? [now] : [];
  return <article className="tp-doc" aria-label="개요">
    <p className="tp-docbar" data-el="info">{record
      ? <>마지막 정리 <b>v{record.version}</b>{record.updatedAt ? ` · ${ago(record.updatedAt)}` : ''}{record.updatedBy ? ` · ${BY[record.updatedBy] ?? record.updatedBy} 정리` : ''}{record.pending ? ` · 그 뒤 끝난 일 ${record.pending}건은 아직 글에 합치기 전이에요` : ''}</>
      : '아직 정리 전이에요. 일이 끝날 때마다 쌓아 두었다가, 정리가 되면 이 글이 채워져요.'}</p>
    {brief.empty && !cover && <p className="tp-note">아직 쓰인 개요가 없어요. 첫 일이 끝나면 이 대주제가 무엇인지가 여기에 정리돼요. 그동안은 위의 “지금” 한 줄과 작업 탭을 보세요.</p>}
    {brief.why.length > 0 && <section className="tp-sec"><h3>왜 하나요</h3>{brief.why.map((text, index) => <p key={index}>{text}</p>)}</section>}
    {(cover || look.length > 0) && <section className="tp-sec"><h3>지금 모습</h3>
      <div className="tp-look" data-art={cover ? '' : undefined}>
        {cover && <figure className="tp-fig"><Figure orch={orch} item={cover} settings={settings} onDiffLayout={onDiffLayout} home={home} />
          <figcaption>{caption(cover)}<br /><small>{coverBy === 'user' ? '내가 고른 표지' : '자동으로 고른 표지(가장 최근 그림)'}</small></figcaption></figure>}
        <div>{look.map((text, index) => <p key={index}>{text}</p>)}</div>
      </div>
    </section>}
    {brief.decided.length > 0 && <section className="tp-sec"><h3>정한 것과 이유 <small>내가 정한 것과 가정을 나눠 적어요</small></h3>
      <ul className="tp-decs">{brief.decided.map((item, index) => <li key={index}><b>{item.text}</b>{item.by && <span className="tp-by" data-by={item.by}>{item.by === 'me' ? '내가 정함' : '가정, 확인 전'}</span>}</li>)}</ul></section>}
    {brief.map.length > 0 && <section className="tp-sec"><h3>어떻게 나뉘어 있나</h3><ul className="tp-map">{brief.map.map((text, index) => <li key={index}>{text}</li>)}</ul></section>}
    {brief.open.length > 0 && <section className="tp-sec"><h3>아직 열려 있는 것</h3><ul className="tp-open-list">{brief.open.map((text, index) => <li key={index}>{text}</li>)}</ul></section>}
  </article>;
}

type Props = {
  orch: Orchestrator; board: Board; topic: Topic; tab: TopicTab; settings: Settings; inbox: InboxApi; home: { projectId: string; chatId: string };
  onTab(tab: TopicTab): void; onBack(): void; onTask(id: string): void; onRunner(id: string): void; onSeen(): void; onDiffLayout(layout: DiffLayoutChoice): void;
};
export const TopicView = memo(function TopicView({ orch, board, topic, tab, settings, inbox, home, onTab, onBack, onTask, onRunner, onSeen, onDiffLayout }: Props) {
  const brief = useMemo(() => parseBrief(topic.record?.understanding ?? ''), [topic.record?.understanding]);
  const media = useTopicMedia(orch.id, board, topic, true), { pinned, pin } = useCoverPin(orch.id, topic.id);
  const cover = media.find(item => item.key === pinned) ?? media[0], coverBy = media.some(item => item.key === pinned) ? 'user' as const : 'auto' as const;
  const mine = useMemo(() => { const ids = new Set(topic.subs.flatMap(sub => sub.runners.map(runner => runner.id))); return (id: string | null) => id !== null && ids.has(id); }, [topic.subs]);
  const asks = inbox.asks.filter(ask => ask.from.kind === 'runner' && mine(ask.from.id)).length + inbox.approvals.filter(item => mine(item.runner.id)).length;
  const turnCount = Math.max(asks, topic.asks) + topic.problems + topic.fresh.length;
  const finished = topic.subs.filter(sub => sub.task && sub.state === 'done'), now = topic.subs.find(sub => sub.state !== 'done' && sub.line)?.line;
  const def = brief.def, counts = { tk: topic.subs.length, rs: finished.length + media.length };
  // The one reading a topic's results is the user's: leaving the 내 차례 tab on a topic with new results says they were seen.
  const seenRef = useRef(onSeen); seenRef.current = onSeen;
  useEffect(() => () => { if (tab === 'turn') seenRef.current(); }, [tab, topic.id]);
  const keys = (event: KeyboardEvent) => {
    const ids = TOPIC_TABS.map(item => item.id), at = ids.indexOf(tab);
    const next = event.key === 'ArrowRight' ? ids[(at + 1) % ids.length] : event.key === 'ArrowLeft' ? ids[(at + ids.length - 1) % ids.length] : event.key === 'Home' ? ids[0] : event.key === 'End' ? ids.at(-1) : undefined;
    if (next) { event.preventDefault(); onTab(next); const list = event.currentTarget as HTMLElement; requestAnimationFrame(() => list.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus()); }
  };
  const decisions = board.decisions.filter(item => item.task && topic.subs.some(sub => sub.task?.id === item.task));
  return <div className="orch-dash tp-view" aria-label={`대주제 ${topic.title}`}>
    <header className="tp-vhead">
      <button type="button" className="tp-back" onClick={onBack}><Icon name="chevronLeft" size={14} />전체</button>
      <TopicMark topic={topic} /><h2>{topic.title}</h2><TopicChips topic={topic} />
      {topic.cost > 0 && <small className="tp-cost" title="이 대주제의 러너가 쓴 비용">{money(topic.cost)}</small>}
    </header>
    <p className="tp-lede" data-empty={def ? undefined : ''}>{def || (topic.derived ? '대주제로 묶이기 전의 일이에요.' : '이 대주제가 무엇인지는 아직 정리되지 않았어요.')}</p>
    <div className="tp-stat">
      {now && <p className="tp-now"><span>지금</span>{now}</p>}
      {topic.subs.length > 0 && <button type="button" className="tp-subsum tp-link" onClick={() => onTab('tk')}>
        <span>하위 작업 <b>{topic.subs.length}</b></span>{SUB_ORDER.filter(state => topic.counts[state] > 0).map(state => <StateWord key={state} state={state} count={topic.counts[state]} />)}<span className="tp-chev" aria-hidden="true">▸</span></button>}
    </div>
    <div className="tp-tabbar"><div className="tp-tabs" role="tablist" aria-label="대주제 안쪽" onKeyDown={keys}>
      {TOPIC_TABS.map(item => <button key={item.id} type="button" role="tab" data-tab={item.id} id={`tp-tab-${item.id}`} aria-selected={tab === item.id} aria-controls="tp-panel" tabIndex={tab === item.id ? 0 : -1} onClick={() => onTab(item.id)}>
        {item.label}{item.id === 'turn' && turnCount > 0 && <em className="tp-badge" aria-label={`내 차례 ${turnCount}개`}>{turnCount}</em>}{(item.id === 'tk' || item.id === 'rs') && counts[item.id] > 0 && <small>{counts[item.id]}</small>}
      </button>)}
    </div></div>
    <div className="tp-panel" id="tp-panel" role="tabpanel" aria-labelledby={`tp-tab-${tab}`} tabIndex={0}>
      {tab === 'ov' && <Overview topic={topic} brief={brief} cover={cover} coverBy={coverBy} orch={orch} settings={settings} onDiffLayout={onDiffLayout} home={home} />}
      {tab === 'turn' && <div className="tp-turn">
        {asks > 0 && <section className="tp-tsec" aria-label="정할 것"><h3><StateWord state="ask" count={asks} /></h3><NeedList orch={orch} inbox={inbox} only={mine} settings={settings} onRunner={onRunner} /></section>}
        {topic.counts.problem > 0 && <section className="tp-tsec" aria-label="문제"><h3><StateWord state="problem" count={topic.counts.problem} /></h3><ul className="tp-sublist">{topic.subs.filter(sub => sub.state === 'problem').map(sub => <SubRow key={sub.key} sub={sub} onTask={onTask} onRunner={onRunner} />)}</ul></section>}
        {topic.fresh.length > 0 && <section className="tp-tsec" aria-label="새 결과"><h3><span className="tp-state" data-state="fresh"><Icon name="check" size={13} />새 결과<b>{topic.fresh.length}</b></span><button type="button" className="tp-seen" onClick={onSeen}>확인했어요</button></h3>
          <ul className="tp-results">{topic.fresh.map(task => <li key={task.id}><button type="button" onClick={() => onTask(task.id)}><b>{task.title}</b>{task.summary && <span>{task.summary}</span>}<em>결과 보기 ›</em></button></li>)}</ul></section>}
        {turnCount === 0 && <p className="tp-note">지금 내가 할 일은 없어요. 일이 끝나거나 막히면 여기에 올라와요.</p>}
      </div>}
      {tab === 'tk' && <div className="tp-tk"><SubList topic={topic} onTask={onTask} onRunner={onRunner} openAtFirst />{!topic.subs.length && <p className="tp-note">아직 하위 작업이 없어요.</p>}</div>}
      {tab === 'rs' && <div className="tp-rs">
        {finished.length > 0 && <section className="tp-tsec" aria-label="끝난 일"><h3>끝난 일 <small>{finished.length}</small></h3><ul className="tp-results">{finished.map(sub => <li key={sub.key}><button type="button" onClick={() => onTask(sub.task!.id)}><b>{sub.title}</b>{sub.task!.summary && <span>{sub.task!.summary}</span>}<em>결과 보기 ›</em></button></li>)}</ul></section>}
        <section className="tp-tsec" aria-label="그림과 영상"><h3>그림과 영상 <small>{media.length}</small></h3>
          {media.length ? <ul className="tp-gal">{media.map(item => <li key={item.key} className="tp-gitem"><Figure orch={orch} item={item} settings={settings} onDiffLayout={onDiffLayout} home={home} /><p>{caption(item)}</p>
            <button type="button" className="tp-pin" aria-pressed={cover?.key === item.key} onClick={() => pin(item.key)} title="개요의 표지로 씁니다"><Icon name="pin" size={12} />{cover?.key === item.key ? (coverBy === 'user' ? '내가 고른 표지' : '지금 표지') : '표지로 쓰기'}</button></li>)}</ul>
            : <p className="tp-note">결과에 붙은 그림이나 영상이 아직 없어요. 러너가 스크린샷이나 녹화를 보고서에 붙이면 여기에 모이고, 가장 최근 것이 개요의 표지가 돼요.</p>}
        </section>
      </div>}
      {tab === 'hi' && <div className="tp-hi">
        <section className="tp-tsec" aria-label="내가 한 지시와 결정"><h3>정한 것의 기록</h3>
          {decisions.length ? <ul className="tp-log">{decisions.map((item, index) => <li key={index}><time>{ago(item.at)}</time>{item.text}</li>)}</ul> : <p className="tp-note">아직 기록된 결정이 없어요.</p>}</section>
        <section className="tp-tsec" aria-label="개요 글의 변경 내역"><h3>개요 글의 변경 내역</h3>
          {topic.record?.versions?.length || topic.record ? <ul className="tp-log">{[...(topic.record?.versions ?? [])].sort((a, b) => b.version - a.version).map(item => <li key={item.version}><time>{ago(item.at)}</time>v{item.version} · {BY[item.by] ?? item.by}{item.version === topic.record!.version ? ' · 지금 글' : ''}</li>)}
            {!topic.record?.versions?.length && <li><time>{topic.record?.updatedAt ? ago(topic.record.updatedAt) : ''}</time>v{topic.record?.version} · 지금 글</li>}</ul> : <p className="tp-note">아직 정리된 글이 없어요.</p>}</section>
        <section className="tp-tsec" aria-label="세부 기록"><h3>세부 기록 색인 <small>개요에 싣기엔 작은 것</small></h3>
          {topic.record?.details?.length ? <ul className="tp-log">{topic.record.details.map(item => <li key={item.id}><time>{ago(item.at)}</time><b>{item.title}</b> {item.line}</li>)}</ul> : <p className="tp-note">아직 세부 기록이 없어요.</p>}
          {(brief.learned.length > 0 || brief.pitfalls.length > 0) && <div className="tp-learned">{brief.learned.length > 0 && <><h4>알게 된 것</h4><ul className="tp-map">{brief.learned.map((text, index) => <li key={index}>{text}</li>)}</ul></>}{brief.pitfalls.length > 0 && <><h4>함정</h4><ul className="tp-map">{brief.pitfalls.map((text, index) => <li key={index}>{text}</li>)}</ul></>}</div>}
        </section>
      </div>}
    </div>
  </div>;
});
