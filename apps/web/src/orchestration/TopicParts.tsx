// The small pieces the topic screens share (7차 시안): a state as a shape + a color + a word (never a color alone), the chips that say what a topic needs,
// the one line that counts a topic's work, and the work itself grouped by state (problem, in progress, waiting, done). No order is shown: the lines are
// told apart by state, and a waiting one says why it waits. Each line names the runner doing it (agent, model, effort, how it stands, its own subagents)
// with a quiet way to read the runner's conversation: not in the 시안, added because the user asked to see the runners.
import { memo, useState } from 'react';
import { Icon } from '../Icon';
import { modelFamily } from '../chat-model';
import { ModelTag, money, runnerMark } from './Board';
import { Dot, say, type DotKind } from './Decisions';
import { PurgeButton } from './Closed';
import { stepAt, stepWords, type Sub, type SubState, type Topic } from './topics';
import type { BlockedOn, BoardRunner, OrchTask, Orchestrator } from './store';

// The soft colour of a piece of the screen is its AI agent's colour and its model's colour blended (topics.css `[data-pa]`, `[data-pm]`): the orchestrator's
// behind the whole screen, a runner's on its card, its task and its conversation. Data attributes, not inline colours: an inline `--model-mythos` would
// turn the whole card's text into the mythos sheen (style.css).
export const tintOf = (agent?: string | null, model?: string | null) => ({ 'data-pa': agent || undefined, 'data-pm': modelFamily(model) });
const leadRunner = (topic: Topic) => { const all = topic.subs.flatMap(sub => sub.runners).filter(runner => runner.state !== 'archived'); return all.find(runner => runner.status === 'working') ?? all[0] ?? topic.subs[0]?.runners[0]; };
export const topicTint = (topic: Topic) => { const runner = leadRunner(topic); return tintOf(runner?.agent, runner?.model); };
export const taskTint = (runners: BoardRunner[], taskId: string) => { const runner = runners.find(item => item.task === taskId && item.state !== 'archived') ?? runners.find(item => item.task === taskId); return tintOf(runner?.agent, runner?.model); };

const WORD: Record<SubState, string> = { ask: '결정', problem: '문제', work: '진행 중', wait: '대기', done: '끝남' };
const DOTS: Record<SubState, DotKind> = { ask: 'ask', problem: 'problem', work: 'work', wait: 'wait', done: 'done' };
export const StateWord = ({ state, count }: { state: SubState; count?: number }) => <span className="tp-state" data-state={state}><Dot kind={DOTS[state]} size={12} />{WORD[state]}{count !== undefined && <b>{count}</b>}</span>;

// What a topic needs from the user and what is going on, in the order of urgency; a topic with nothing left says so.
export function TopicChips({ topic }: { topic: Topic }) {
  const bits = [
    topic.asks > 0 && <span key="a" className="tp-state" data-state="ask"><Dot kind="ask" size={12} />결정 <b>{topic.asks}</b></span>,
    topic.problems > 0 && <span key="p" className="tp-state" data-state="problem"><Dot kind="problem" size={12} />문제 <b>{topic.problems}</b></span>,
    topic.fresh.length > 0 && <span key="f" className="tp-state" data-state="fresh"><Dot kind="fresh" size={12} />새 결과 <b>{topic.fresh.length}</b></span>,
    topic.counts.work > 0 && <span key="w" className="tp-state" data-state="work"><Dot kind="work" size={12} />진행 중 <b>{topic.counts.work}</b></span>
  ].filter(Boolean);
  // Nothing at work and nothing for the user: 모두 끝남 only when it is so; work that waits its turn says so in the words of the work's summary.
  const waits = topic.counts.wait + (topic.asks ? 0 : topic.counts.ask);
  return <span className="tp-chips">{bits.length ? bits : waits ? <StateWord state="wait" count={waits} /> : <span className="tp-state" data-state="done"><Dot kind="done" size={12} />모두 끝남</span>}</span>;
}

// "지금": one line saying how far the work going on has come: the step it is on (단계 3/6, …), else what it last said. Each piece of work going on opens under it,
// with its step and its last words. A problem is not repeated here: it has its own card.
const whereOf = (sub: Sub) => { const wait = sub.task?.blockedOn; if (wait) return waitWords(wait); const step = stepAt(sub.task); return step ? stepWords(step) : ''; };
export function Now({ topic, line }: { topic: Topic; line?: string }) {
  const live = topic.subs.filter(sub => sub.state !== 'done' && sub.state !== 'problem' && (whereOf(sub) || sub.line || sub.task?.summary));
  const lead = live.find(sub => sub.state === 'work' && whereOf(sub)) ?? live.find(sub => !sub.task?.blockedOn && whereOf(sub)) ?? live.find(sub => whereOf(sub));
  const text = lead ? `${topic.subs.length > 1 || lead.title !== topic.title ? `${lead.title}: ` : ''}${whereOf(lead)}` : line;
  if (!text) return null;
  const one = text.split(String.fromCharCode(10))[0];
  const more = live.length > 1 || one.length < text.length || Boolean(lead?.runners[0]?.lastLine);
  if (!more) return <p className="tp-now"><span>지금</span><em className="tp-now-t">{one}</em></p>;
  return <details className="tp-now"><summary><span>지금</span><em className="tp-now-t">{one}</em><Icon name="chevronRight" size={12} /></summary>
    <ul className="tp-now-l">{live.map(sub => { const where = whereOf(sub), said = sub.runners[0]?.lastLine ?? sub.line; return <li key={sub.key}><Dot kind={DOTS[sub.state]} size={12} /><b>{sub.title}</b><span>{where || said || sub.task?.summary}{where && said && <small className="tp-now-said">마지막 말: {said}</small>}</span></li>; })}</ul></details>;
}

// A topic's mark: the dot of the most pressing thing in it (a decision, a problem, a new result, work going on, work waiting, all finished).
export const topicDot = (topic: Topic): DotKind => topic.asks ? 'ask' : topic.problems ? 'problem' : topic.fresh.length ? 'fresh' : topic.counts.work ? 'work' : topic.counts.wait || topic.counts.ask ? 'wait' : 'done';
export const TopicMark = ({ topic, size }: { topic: Topic; size?: 'sm' | 'lg' }) => <Dot kind={topicDot(topic)} size={size === 'lg' ? 16 : size === 'sm' ? 12 : 14} />;

// The one line that counts a topic's work: problems, in progress, waiting (a decision counts as waiting), done. A button: it opens the list or its tab.
// Open, the list under it shows the same states as its groups, so the line is only the count (진행 중 was said four times on one card).
export function SubSum({ topic, open, onClick, link }: { topic: Topic; open?: boolean; onClick(): void; link?: boolean }) {
  const c = topic.counts, waiting = c.wait + c.ask, total = topic.subs.length;
  const bits: [SubState, number][] = c.done === total || (open && !link) ? [] : ([['problem', c.problem], ['work', c.work], ['wait', waiting], ['done', c.done]] as [SubState, number][]).filter(([, count]) => count > 0);
  return <button type="button" className="tp-subsum" aria-expanded={link ? undefined : open} aria-label={link ? '작업 목록 보기' : undefined} onClick={onClick}>
    <span className="tp-subsum-k">작업 <b>{total}</b></span>
    {c.done === total ? (open && !link ? null : <span className="tp-state" data-state="done"><Dot kind="done" size={12} />모두 끝남</span>) : bits.map(([state, count]) => <StateWord key={state} state={state} count={count} />)}
    <Icon name="chevronRight" size={12} />
  </button>;
}

// How the runner stands, in the board's own words (Board.tsx runnerMark): a live runner that waits for its next instruction is 대기 중, not 쉬는 중; its report
// (완료, 막힘, 실패) and a login it needs show on the line itself, not only in its drawer.
const runnerState = (runner: BoardRunner, task?: OrchTask) => runnerMark(runner, task);
// The runner doing a line of work: its agent, model and effort, how it stands, its subagents at work, and its conversation one quiet click away.
export function RunnerLine({ runner, task, onRunner }: { runner: BoardRunner; task?: OrchTask; onRunner(id: string): void }) {
  const mark = runnerState(runner, task);
  return <span className="tp-runner" data-agent={runner.agent}>
    <Icon name={runner.agent} size={12} /><span className="tp-runner-t">{runner.title}</span><ModelTag model={runner.model} effort={runner.effort} />
    <span className="tp-runner-s" data-status={runner.status} data-tone={mark.tone} title={mark.tip}>{mark.label}</span>
    {!!runner.subagents && <span className="tp-runner-sub">하위 에이전트 {runner.subagents}</span>}
    <button type="button" className="tp-runner-open" onClick={event => { event.stopPropagation(); onRunner(runner.id); }}>러너 대화</button>
  </span>;
}

// What a waiting piece of work waits for, from whom, and when ADE looks again (blocked.js recheck): so the line says whether anything is late.
export function waitWords(wait: BlockedOn, now = Date.now()) {
  const left = wait.recheckAt ? Math.round((wait.recheckAt - now) / 60000) : null;
  const again = left === null ? '' : left <= 0 ? '곧 다시 봐요' : left < 60 ? `${left}분 뒤 다시 봐요` : left < 1440 ? `${Math.round(left / 60)}시간 뒤 다시 봐요` : `${Math.round(left / 1440)}일 뒤 다시 봐요`;
  return [wait.what, wait.who, again].filter(Boolean).join(', ');
}
// A line of work says what it waits for, or the step it is on (its last words are one press away), or, finished, its result.
// An open task nobody is on (its runner went to another task) says so instead of nothing: it waited with an empty reason (seen: 작업 한 층으로 되돌리기).
const nobody = (sub: Sub) => Boolean(sub.task && sub.state === 'wait' && !sub.task.blockedOn && !sub.runners.some(runner => runner.state !== 'archived'));
const unmanned = (sub: Sub) => sub.task?.neglectedAt ? '맡은 러너가 없어요, 오케스트레이터에게 알렸어요' : '맡은 러너가 없어요';
const whyOf = (sub: Sub) => sub.state === 'ask' ? '결정을 기다려요' : sub.state === 'work' || sub.state === 'wait' ? nobody(sub) ? [unmanned(sub), whereOf(sub)].filter(Boolean).join(', ') : whereOf(sub) || sub.line || ''
  : sub.task?.status === 'cancelled' ? `취소했어요${sub.line ?? sub.task.summary ? `, ${sub.line ?? sub.task.summary}` : ''}` : sub.line ?? sub.task?.summary ?? '';
const facts = (sub: Sub) => {
  const runner = sub.runners[0];
  return <dl className="tp-facts">
    {runner && <div><dt>턴</dt><dd>{runner.turns}</dd></div>}
    <div><dt>비용</dt><dd>{money(sub.cost)}</dd></div>
  </dl>;
};

// One line of work. `detail`: the topic's 작업 tab, where a line opens in place to say more.
export const TaskRow = memo(function TaskRow({ orch, sub, detail, fresh, onTask, onRunner, onTurn }: { orch: Orchestrator; sub: Sub; detail?: boolean; fresh?: boolean; onTask(id: string): void; onRunner(id: string): void; onTurn?(): void }) {
  const [open, setOpen] = useState(false), why = whyOf(sub), live = sub.runners.filter(runner => runner.state !== 'archived' || sub.state !== 'done');
  const main = <span className="tp-j-main"><b className="tp-j-name">{sub.title}{fresh && <em className="tp-new">새 결과</em>}</b>{why && <span className="tp-j-now">{why}</span>}</span>;
  const runners = live.length > 0 && <span className="tp-runners">{live.map(runner => <RunnerLine key={runner.id} runner={runner} task={sub.task} onRunner={onRunner} />)}</span>;
  if (!detail) return <li className="tp-tr" data-st={sub.state}><span className="tp-tr-body">{main}{runners}</span>
    {sub.task && sub.state === 'done' && <span className="tp-tr-acts"><button type="button" className="tp-btn ghost" onClick={() => onTask(sub.task!.id)}>작업 보기</button><PurgeButton orch={orch} ids={[sub.task.id]} /></span>}</li>;
  const last = sub.runners[0]?.lastLine;
  return <li className="tp-tr tp-jrow" data-st={sub.state} data-open={open || undefined}>
    <button type="button" className="tp-jhead" aria-expanded={open} onClick={() => setOpen(value => !value)}>{main}<span className="tp-j-meta">{money(sub.cost)}</span><Icon name="chevronRight" size={12} /></button>
    {runners && <div className="tp-jrunners">{runners}</div>}
    {open && <div className="tp-jbody">
      {last && <p className="tp-muted">마지막 말: “{last}”</p>}
      {/* The decision itself lives in its card (확인 필요): this only points at it, never repeats it as text. */}
      {sub.state === 'ask' && <p>결정을 기다려요{onTurn && <> <button type="button" className="tp-btn" onClick={onTurn}>결정 보기</button></>}</p>}
      {facts(sub)}
      <div className="tp-dec-acts">{sub.task && <button type="button" className="tp-btn" onClick={() => onTask(sub.task!.id)}>작업 보기</button>}<button type="button" className="tp-btn ghost" onClick={() => say(orch, `「${sub.title}」 `)}>이 일에 대해 말하기</button>{sub.task && sub.state === 'done' && <PurgeButton orch={orch} ids={[sub.task.id]} />}</div>
    </div>}
  </li>;
});

// A topic's work grouped by state. What is still going on is open; finished work is out of sight in one folded place ("끝난 작업"), told only by its count and
// the quiet "새 결과" on the ones not looked at yet. Opened, it lists them (each: its result, saying something about it, removing it) and can remove them all.
export const TaskGroups = memo(function TaskGroups({ orch, topic, detail, onTask, onRunner, onTurn }: { orch: Orchestrator; topic: Topic; detail?: boolean; onTask(id: string): void; onRunner(id: string): void; onTurn?(): void }) {
  const [doneOpen, setDoneOpen] = useState(false);
  const by = (state: SubState) => topic.subs.filter(sub => sub.state === state), asks = by('ask'), waits = by('wait'), done = by('done');
  const head = (state: SubState, count: number, tail?: string) => <h4 className="tp-tg-h" data-st={state}><Dot kind={DOTS[state]} size={12} /><span>{WORD[state]}</span><b>{count}</b>{tail && <small>{tail}</small>}</h4>;
  const rows = (list: Sub[], isFresh?: Set<string>, plain?: boolean) => <ul className="tp-tg-l">{list.map(sub => <TaskRow key={sub.key} orch={orch} sub={sub} detail={detail && !plain} fresh={Boolean(sub.task && isFresh?.has(sub.task.id))} onTask={onTask} onRunner={onRunner} onTurn={onTurn} />)}</ul>;
  if (!topic.subs.length) return <p className="tp-calm">하위 작업이 아직 없어요.</p>;
  const fresh = new Set(topic.fresh.map(task => task.id)), news = done.filter(sub => sub.task && fresh.has(sub.task.id)).length;
  const open = by('problem').length + by('work').length + asks.length + waits.length;
  // Each state is one bundle drawn with its own line in the state's colour. Its head (진행 중 2) is there only when there are several bundles: one bundle
  // alone is already named by the card's chips right above it.
  const groups = [by('problem').length, by('work').length, asks.length + waits.length, done.length].filter(Boolean).length, named = groups > 1;
  return <div className="tp-tg">
    {by('problem').length > 0 && <div className="tp-tg-g" data-st="problem">{named && head('problem', by('problem').length)}{rows(by('problem'))}</div>}
    {by('work').length > 0 && <div className="tp-tg-g" data-st="work">{named && head('work', by('work').length)}{rows(by('work'))}</div>}
    {asks.length + waits.length > 0 && <div className="tp-tg-g" data-st={asks.length ? 'ask' : 'wait'}>{(named || asks.length > 0) && head('wait', asks.length + waits.length, asks.length ? `결정 ${asks.length}개 포함` : undefined)}{rows([...asks, ...waits])}</div>}
    {!open && done.length > 0 && <p className="tp-calm">진행 중이거나 기다리는 일은 없어요.</p>}
    {done.length > 0 && <div className="tp-tg-g tp-closed">
      <button type="button" className="tp-tg-fold" aria-expanded={doneOpen} onClick={() => setDoneOpen(value => !value)}><Icon name="chevronRight" size={12} /><span>끝난 작업</span><b>{done.length}</b>{news > 0 && <em className="tp-new">새 결과 {news}</em>}{!doneOpen && <span className="tp-tg-names">{done.map(sub => sub.title).join(', ')}</span>}</button>
      {doneOpen && <>{rows(done, fresh, true)}<div className="tp-closed-foot"><small>일정 기간이 지나면 저절로 지워져요</small><PurgeButton orch={orch} ids={done.flatMap(sub => sub.task ? [sub.task.id] : [])} label="끝난 작업 모두 지우기" /></div></>}
    </div>}
  </div>;
});
