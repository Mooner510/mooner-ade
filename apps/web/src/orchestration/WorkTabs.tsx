// The two tabs of a piece of work (작업 상세 2차 시안, approved): 내용 says what the work is for and what is in place, left and decided; 단계 says only what goes
// on and what waits, each step with who does it (its runner's model and effort, its conversation one click away) and the user's own turn first.
// Finished steps, checked results, history and pictures are not drawn here: what was done is one dated line under 되어 있는 것 (## Done of the overview).
import { memo, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { ModelTag } from './Board';
import { TurnList, type DeckProps, type Folds } from './Decisions';
import { waitWords } from './TopicParts';
import type { Settings } from '../Editor';
import { DecisionChain } from './Progress';
import { chainOf, taskIdsOf } from './decision-chain';
import { doneLines, roundOf, stepsOf, type Brief, type DoneLine as Line, type Topic, type Turn, type WorkStep } from './topics';
import type { Board, BoardRunner, OrchTask, Orchestrator } from './store';

const SHOWN = 5;
// The day of a line, as the mockup writes it: 12-10.
const short = (day?: string) => day ? day.slice(5) : '';

function List({ lines, kind, label }: { lines: Line[]; kind: 'done' | 'open' | 'dec'; label: string }) {
  return <ul className="wd-out" data-k={kind} aria-label={label}>{lines.map((line, index) => <li key={index}><span>{line.text}</span>{line.at && <time dateTime={line.at}>{short(line.at)}</time>}</li>)}</ul>;
}

// 내용: what the work is (the definition sits above the tabs), what is in place, what is left (the orchestrator's ## Next, then ## Open), what the user decided.
export const ContentTab = memo(function ContentTab({ topic, brief, board, narrowed, orch, settings, onTab }: { topic: Topic; brief: Brief; board: Board; narrowed: boolean; orch: Orchestrator; settings: Settings; onTab(tab: 'ov' | 'tk'): void }) {
  const [all, setAll] = useState(false);
  const done = useMemo(() => doneLines(topic, brief, board, narrowed), [topic, brief, board, narrowed]);
  const left: Line[] = [...brief.next, ...brief.open].map(text => ({ text }));
  // The user's decisions as the ledger holds them (their words, what they chose) come first; the overview's own list stands in only while there are none.
  const chained = useMemo(() => chainOf(board.asks, taskIdsOf(topic)).length > 0, [board.asks, topic]);
  const mine: Line[] = chained ? [] : brief.decided.filter(item => item.by === 'me').map(item => ({ text: item.text }));
  if (!done.length && !left.length && !mine.length && !chained) return <p className="tp-calm">첫 일이 끝나면 오케스트레이터가 이 작업을 정리해 여기를 채워요.</p>;
  const shown = all ? done : done.slice(0, SHOWN), more = done.length - SHOWN;
  return <article className="wd-doc" aria-label="내용">
    {chained && <DecisionChain topic={topic} board={board} orch={orch} settings={settings} onTab={onTab} />}
    <section className="tp-sec"><h3>되어 있는 것</h3>
      {done.length ? <><List lines={shown} kind="done" label="되어 있는 것" />
        {more > 0 && <button type="button" className="wd-more" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? '최근 것만 보기' : `이전 ${more}개 더 보기`}</button>}</>
        : <p className="tp-calm">아직 끝난 일이 없어요.</p>}</section>
    {left.length > 0 && <section className="tp-sec"><h3>남은 것</h3><List lines={left} kind="open" label="남은 것" /></section>}
    {mine.length > 0 && <section className="tp-sec"><h3>내가 정한 것</h3><List lines={mine} kind="dec" label="내가 정한 것" /></section>}
  </article>;
});

// Who does a step: the runner that marked it, else the one it was given to, else the one named to take the task next, else the task's own live runner.
function runnerOf(step: WorkStep, board: Pick<Board, 'runners'>, topic: Topic): BoardRunner | undefined {
  for (const id of [step.by, step.owner, step.state === 'todo' ? step.task.nextRunner : undefined]) {
    const found = id && id !== 'user' ? board.runners.find(runner => runner.id === id) : undefined;
    if (found) return found;
  }
  const sub = topic.subs.find(item => item.task?.id === step.task.id);
  return sub?.runners.find(runner => runner.state !== 'archived');
}

// The runner of a step as a chip: its model and effort and its conversation one click away (the mockup's "Sonnet 중간 대화 ›"). A step with no runner is the
// orchestrator's to give out: said plainly, not a button.
function Who({ runner, quiet, onRunner }: { runner?: BoardRunner; quiet?: boolean; onRunner(id: string): void }) {
  if (!runner) return <span className="wd-who" data-plain="">오케스트레이터</span>;
  return <button type="button" className="wd-who" data-quiet={quiet || undefined} data-agent={runner.agent} title={`${runner.title}의 대화 열기`} onClick={() => onRunner(runner.id)}>
    <Icon name={runner.agent} size={12} /><ModelTag model={runner.model} effort={runner.effort} /><span className="wd-go">대화 ›</span>
  </button>;
}

const sameTask = (runner: BoardRunner | undefined, task: OrchTask) => Boolean(runner && runner.taskId === task.id);
function StepRow({ step, runner, agents, onRunner }: { step: WorkStep; runner?: BoardRunner; agents: boolean; onRunner(id: string): void }) {
  // What the step is about now: its own note, else (being done) what its runner does or said last on this task. No runner and no note: whose it is.
  const said = step.state === 'doing' && sameTask(runner, step.task) ? runner!.liveLine ?? runner!.lastLine : undefined;
  const sub = step.note ?? said ?? (runner ? undefined : '맡은 러너가 없어요, 오케스트레이터가 맡길 단계');
  const subs = agents && runner?.agents?.length ? runner.agents : [];
  return <li className="wd-step" data-s={step.state} data-orch={runner ? undefined : ''}>
    <span className="wd-ic" aria-hidden="true">{runner ? '' : '◇'}</span>
    <span className="wd-t"><b>{step.text}</b>{sub && <span className="wd-s">{sub}</span>}</span>
    <Who runner={runner} quiet={step.state !== 'doing'} onRunner={onRunner} />
    {subs.length > 0 && <div className="wd-subs" aria-label="하위 에이전트"><span className="wd-lbl">하위 에이전트 {subs.length}</span>
      {subs.map(agent => <div key={agent.id} className="wd-sub"><span className="wd-t">{agent.text}{agent.now && <span className="wd-s">{agent.now}</span>}</span>{agent.model && <ModelTag model={agent.model} effort={null} />}</div>)}</div>}
  </li>;
}

// A task that waits for a time or for someone else: no step stands for it, so it is a line of its own under 대기 (what, from whom, when ADE looks again).
const PLAIN_WAITS = ['until_time', 'external', 'error'];
const waitsOf = (topic: Topic) => topic.subs.flatMap(sub => sub.task?.blockedOn && PLAIN_WAITS.includes(sub.task.blockedOn.kind) && (sub.task.status === 'active' || sub.task.status === 'waiting') ? [sub.task] : []);

type StepsProps = { topic: Topic; board: Board; deck: DeckProps; folds: Folds; onRunner(id: string): void };
// 단계: the user's turn first (decisions, results to check: the board's own cards), then what is being done, then what waits. Nothing finished.
export const StepsTab = memo(function StepsTab({ topic, board, deck, folds, onRunner }: StepsProps) {
  const round = roundOf(stepsOf(topic)), doing = round.filter(step => step.state === 'doing'), todo = round.filter(step => step.state === 'todo'), waits = waitsOf(topic);
  const turns: Turn[] = topic.turns;
  if (!turns.length && !doing.length && !todo.length && !waits.length) return <p className="tp-calm">진행 중이거나 기다리는 단계가 없어요. 한 일은 내용 탭에 있어요.</p>;
  // A runner's subagents go under the first step it is doing, once.
  const told = new Set<string>();
  const row = (step: WorkStep, index: number) => {
    const runner = runnerOf(step, board, topic), first = Boolean(runner && step.state === 'doing' && !told.has(runner.id));
    if (first) told.add(runner!.id);
    return <StepRow key={`${step.task.id}:${index}:${step.text}`} step={step} runner={runner} agents={first} onRunner={onRunner} />;
  };
  return <div className="wd-steps">
    {turns.length > 0 && <section aria-label="내 차례"><h4 className="wd-grp">내 차례 <b>{turns.length}</b></h4><TurnList {...deck} turns={turns} folds={folds} /></section>}
    {doing.length > 0 && <section aria-label="진행 중"><h4 className="wd-grp">진행 중 <b>{doing.length}</b></h4><ol className="wd-list">{doing.map(row)}</ol></section>}
    {todo.length + waits.length > 0 && <section aria-label="대기"><h4 className="wd-grp">대기 <b>{todo.length + waits.length}</b></h4><ol className="wd-list">
      {waits.map(task => <li key={`w:${task.id}`} className="wd-step" data-s="time"><span className="wd-ic" aria-hidden="true"><Icon name={task.blockedOn!.kind === 'error' ? 'alert' : 'clock'} size={11} /></span>
        <span className="wd-t"><b>{task.title}</b><span className="wd-s">{waitWords(task.blockedOn!)}</span></span></li>)}
      {todo.map(row)}</ol></section>}
  </div>;
});
