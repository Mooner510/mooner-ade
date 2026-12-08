// The small pieces the topic screens share: a state as a shape + a color + a word (never a color alone), the chips that say what a topic needs, and
// a topic's lines of work. A line of work has no order shown: they are told apart by state, and the ones that need the user come first.
import { memo, useState } from 'react';
import { ModelTag, money } from './Board';
import { SUB_LABEL, SUB_ORDER, markOf, type Sub, type SubState, type Topic } from './topics';

export function StateMark({ state, size = 14 }: { state: SubState; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true as const, focusable: false as const, className: 'tp-shape' };
  switch (state) {
    case 'ask': return <svg {...common}><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M6.1 6.2a2 2 0 1 1 3 1.7c-.7.4-1.1.8-1.1 1.6M8 11.6v.4" stroke="var(--tp-on)" strokeWidth="1.5" strokeLinecap="round" fill="none" /></svg>;
    case 'problem': return <svg {...common}><path d="M8 1.5 15 14H1z" fill="currentColor" strokeLinejoin="round" stroke="currentColor" strokeWidth="1.2" /><path d="M8 6v4M8 11.7v.3" stroke="var(--tp-on)" strokeWidth="1.5" strokeLinecap="round" /></svg>;
    case 'work': return <svg {...common}><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.6" /><circle cx="8" cy="8" r="3" fill="currentColor" /></svg>;
    case 'wait': return <svg {...common}><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.4 2.4" /></svg>;
    default: return <svg {...common}><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="m4.6 8.2 2.3 2.3 4.5-4.7" stroke="var(--tp-on)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>;
  }
}

export const StateWord = ({ state, count }: { state: SubState; count?: number }) => <span className="tp-state" data-state={state}><StateMark state={state} />{SUB_LABEL[state]}{count !== undefined && <b>{count}</b>}</span>;

// What a topic needs from the user and what is going on, as chips in the order of urgency.
export function TopicChips({ topic }: { topic: Topic }) {
  return <span className="tp-chips">
    {topic.counts.ask > 0 && <StateWord state="ask" count={topic.counts.ask} />}
    {topic.counts.problem > 0 && <StateWord state="problem" count={topic.counts.problem} />}
    {topic.fresh.length > 0 && <span className="tp-state" data-state="fresh"><StateMark state="done" />새 결과<b>{topic.fresh.length}</b></span>}
    {topic.counts.work > 0 && <StateWord state="work" count={topic.counts.work} />}
  </span>;
}

export const TopicMark = ({ topic }: { topic: Topic }) => <span className="tp-mark" aria-hidden="true">{markOf(topic.title)}</span>;

// One line of work: its state in shape, color and word, its title, and what it said last. A click reads the line in full (the task or the runner, beside the screen).
export const SubRow = memo(function SubRow({ sub, onTask, onRunner }: { sub: Sub; onTask(id: string): void; onRunner(id: string): void }) {
  const open = () => sub.task ? onTask(sub.task.id) : sub.runners[0] && onRunner(sub.runners[0].id);
  const model = sub.runners[0];
  return <li className="tp-sub" data-state={sub.state}>
    <button type="button" onClick={open} title="이 일을 자세히 보기">
      <StateWord state={sub.state} />
      <b className="tp-sub-title">{sub.title}</b>
      {sub.line && <span className="tp-sub-line">{sub.line}</span>}
      <span className="tp-sub-facts">{model && <ModelTag model={model.model} effort={model.effort} />}{sub.cost > 0 && <small>{money(sub.cost)}</small>}</span>
    </button>
  </li>;
});

// The lines of work behind one button that says how they stand; the finished ones are one more fold.
export const SubList = memo(function SubList({ topic, onTask, onRunner, openAtFirst = false }: { topic: Topic; onTask(id: string): void; onRunner(id: string): void; openAtFirst?: boolean }) {
  const [open, setOpen] = useState(openAtFirst), [done, setDone] = useState(false);
  const live = topic.subs.filter(sub => sub.state !== 'done'), finished = topic.subs.filter(sub => sub.state === 'done');
  if (!topic.subs.length) return null;
  return <div className="tp-subs">
    <button type="button" className="tp-subsum" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span>하위 작업 <b>{topic.subs.length}</b></span>
      {SUB_ORDER.filter(state => topic.counts[state] > 0).map(state => <StateWord key={state} state={state} count={topic.counts[state]} />)}
      <span className="tp-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
    </button>
    {open && <>
      {live.length > 0 && <ul className="tp-sublist">{live.map(sub => <SubRow key={sub.key} sub={sub} onTask={onTask} onRunner={onRunner} />)}</ul>}
      {finished.length > 0 && <>
        <button type="button" className="tp-donebtn" aria-expanded={done} onClick={() => setDone(value => !value)}>끝난 일 {finished.length}건 {done ? '접기' : '보기'}</button>
        {done && <ul className="tp-sublist">{finished.map(sub => <SubRow key={sub.key} sub={sub} onTask={onTask} onRunner={onRunner} />)}</ul>}
      </>}
    </>}
  </div>;
});
