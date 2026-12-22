// What a unit of the canvas looks like (Space.tsx decides which units there are and where): the orchestrator, a runner's rack, the queue of what has no runner
// yet, the work that ended with no runner, the line of retired runners. All of the look is here and in space-unit.css; the heights are space-layout.ts's.
import { createContext, memo, useContext, useRef } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { Icon } from '../Icon';
import { ModelTag } from './Board';
import { can } from '../transport';
import { useFlip } from './motion';
import type { Turn } from './topics';
import { bayHeight, titleHeight, TITLE, type Fit, type UnitState } from './space-layout';
import './space-unit.css';

// A line of the orchestrator's display: the step a piece of work is on of its steps.
export type CoreRow = { key: string; title: string; at: number; total: number; lines?: number };
// A piece of work in a rack: the big cell of the work it holds now, or a thin line (`next`: waiting in the runner's queue). `reason`: why it waits and until
// when, in its line's place; `out`: in the buttons' place when there are none, the runner's last output or why it stopped.
export type CellView = {
  key: string; topicId?: string; title: string; state: UnitState; word: string; line?: string; reason?: { text: string; short: string; tone?: UnitState; tip?: string }; steps: ('on' | 'now' | '')[];
  turn?: Turn; shared: boolean; owner?: boolean; next?: boolean; more?: number; time?: string; timeTip?: string; out?: { text: string; tone?: UnitState; mono?: boolean }; hold?: boolean; current?: boolean; slot?: string; fit?: Fit; taskId?: string;
};
// `runnerId` absent: a unit of lines only (the ended work). `runner`: the runner's state, its border; `dim`: a runner at rest, drawn faint in its place.
export type RackView = {
  kind: 'rack'; runnerId?: string; number?: string; agent?: string; name: string; chat?: string; label: string; tip: string; led?: UnitState; live?: boolean; since?: string; plate?: string[]; tag?: { model: string | null; effort: string | null }; out?: CellView['out']; facts?: { text: string; tip: string }[];
  current?: CellView; lines: CellView[]; more: number; open: boolean; crowded: boolean; mark?: UnitState; runner?: UnitState; dim?: boolean; count?: number; dispH?: number; outLine?: boolean; titleFit?: Fit;
};
export type QueueLine = { key: string; title: string; badge: string; tone?: UnitState; tip?: string; topicId?: string; taskId?: string; job?: string; failed?: boolean; more?: number; fit?: Fit };
export type View =
  | { kind: 'core'; title: string; code: string; agent?: string; led: UnitState; working: number; max: number; need: number; running: number; queued: number; tone: UnitState; rows: CoreRow[]; screenH: number }
  | { kind: 'lights'; lights: { id: string; n: string; state?: UnitState; gone: boolean; tip: string }[] }
  | RackView
  | { kind: 'queue'; lines: QueueLine[]; more: number; open: boolean; count: number; tone?: UnitState }
  | { kind: 'retired'; runners: { id: string; number: string; name: string; chat: string; label: string; kept?: string }[]; open: boolean };
// `picked`: 옆 패널에 열린 작업(작업 id, 없으면 주제 id로만 맞춘다). `cursor`, `at`: 방향키가 선 칸과 그 안의 몇 번째 작업인지.
export type SpaceNode = Node<{ view: View; h: number; picked?: { topic: string; task?: string }; cursor?: boolean; at?: number }>;
type Picked = SpaceNode['data']['picked'];
// 같은 주제의 다른 작업이 함께 켜지지 않게 작업 id로 맞춘다.
const isPicked = (picked: Picked, cell: { topicId?: string; taskId?: string }) => Boolean(picked && (picked.task ? cell.taskId === picked.task : cell.topicId === picked.topic));
export type Acts = { onPick(id: string, tab?: string, task?: string): void; onMenu(id: string): void; onTask(id: string): void; onRunner(id: string): void; onList(): void; onNeed(): void; ack(taskId: string): void; onFold(id: string): void; onJob(id: string, action: 'run' | 'cancel'): void; onLight(runnerId: string): void };
export const ActsContext = createContext<Acts | null>(null);

const LED: Record<UnitState, string | undefined> = { need: 'need', fresh: 'fresh', stop: 'stop', run: 'run', wait: undefined, done: 'ok' };
// 에이전트 이름 왼쪽에 그 에이전트의 로고(ADE 다른 곳과 같은 아이콘과 색).
const AgentMark = ({ agent, text }: { agent?: string; text: string }) => <span className="sp-agent" data-agent={agent}>{agent && ['claude', 'codex', 'grok'].includes(agent) && <Icon name={agent as 'claude'} size={11} />}{text}</span>;
const Led = ({ state }: { state?: UnitState }) => <i className="sp-led" data-s={state ? LED[state] : undefined} aria-hidden="true" />;
const Vent = () => <i className="sp-vent" aria-hidden="true" />;

function Keys({ cell, small }: { cell: CellView; small?: boolean }) {
  const acts = useContext(ActsContext)!, turn = cell.turn, review = turn?.t === 'review' ? turn.task : undefined;
  if (!turn) return null;
  return <div className="sp-acts" data-small={small || undefined}>{review
    ? <><button type="button" className="nodrag" data-main="fresh" title="확인한 결과로 옮겨요" onClick={() => acts.ack(review.id)}>확인함</button>{!small && <button type="button" className="nodrag" onClick={() => acts.onTask(review.id)}>결과 보기</button>}</>
    : <button type="button" className="nodrag" data-main="" onClick={() => cell.topicId && acts.onPick(cell.topicId, 'turn', cell.taskId)}>결정 보기</button>}</div>;
}
const Name = ({ cell }: { cell: { topicId?: string; taskId?: string; title: string } }) => {
  const acts = useContext(ActsContext)!;
  // 안쪽 span이 두 줄 말줄임을 맡는다(버튼에는 line-clamp가 듣지 않는다). 잘린 제목은 마우스 설명으로 다 본다.
  return cell.topicId ? <button type="button" className="sp-name nodrag" title={`${cell.title}\n옆에 열기`} onClick={() => acts.onPick(cell.topicId!, undefined, cell.taskId)}><span>{cell.title}</span></button> : <span className="sp-name" title={cell.title}><span>{cell.title}</span></span>;
};
const Time = ({ cell }: { cell: CellView }) => cell.time ? <code className="sp-time" title={cell.timeTip}>{cell.time}</code> : null;
const With = ({ cell }: { cell: CellView }) => cell.shared ? <small className="sp-with" title="다른 러너와 함께 맡은 작업이에요. 버튼은 처음 맡은 러너의 랙에 있어요">함께</small> : null;
const Fold = ({ id, more, open }: { id: string; more: number; open: boolean }) => {
  const acts = useContext(ActsContext)!;
  return <button type="button" className="sp-fold-n nodrag" aria-expanded={open} title={open ? '줄 접기' : '모두 보기'} onClick={() => acts.onFold(id)}>{open ? '접기' : `+${more}`}</button>;
};
const fitMark = (fit?: Fit) => fit?.wrap ? { 'data-wrap': fit.wrap, 'data-under': fit.under || undefined } : {};
const foldAt = (id: string, line: { more?: number }, last: boolean, open: boolean, more: number) => line.more ? { id, more: line.more, open: false } : open && more > 0 && last ? { id, more: 0, open: true } : undefined;

// 단계 진행을 가로로 긴 점 표시로: 한 단계가 점 하나(끝난 것은 켜짐, 하는 중은 깜빡임), 끝에 n/m.
function Dots({ steps }: { steps: CellView['steps'] }) {
  const at = steps.findIndex(step => step === 'now'), done = steps.filter(step => step === 'on').length;
  return <div className="sp-dots" aria-label={`단계 ${at >= 0 ? at + 1 : done}/${steps.length}`}><span>{steps.map((step, index) => <i key={index} data-s={step || undefined} />)}</span><code>{at >= 0 ? at + 1 : done}/{steps.length}</code></div>;
}
// 지금 작업은 표시창 안에: 바뀌는 것(상태·제목·설명·경과 시간·단계·마지막 출력)만 여기 있다.
function Display({ view, picked, cursor }: { view: RackView; picked?: Picked; cursor: boolean }) {
  const acts = useContext(ActsContext)!, cell = view.current;
  const mark = cell ? { 'data-state': cell.state, 'data-picked': isPicked(picked, cell) || undefined } : {};
  // 표시창은 베이에서 읽어 온 것을 띄운다: 머리의 번호가 지금 읽는 베이(01)를 가리키고, 그 베이의 표시등이 켜진다.
  return <div className="sp-disp-wrap"><div className="sp-disp" style={{ height: view.dispH }} data-cursor={cursor || undefined} {...mark}>
    <div className="sp-d-status">{cell && <code className="sp-d-bay" title="베이 01의 작업을 띄우고 있어요">01</code>}<b data-tone={view.runner}>{view.label}</b>{view.since && <span>{view.since}</span>}</div>
    {cell ? <>
      {/* 제목 줄에는 제목만 두고(상태 낱말은 아랫줄로) 길면 두 줄까지 접는다. 작게 그릴 때 상태·시간이 제목과 안 맞으면 제목 아래 줄로. */}
      <div className="sp-cell-top" style={view.titleFit?.wrap ? { height: TITLE + titleHeight(view.titleFit) } : undefined} {...fitMark(view.titleFit)}><Name cell={cell} /><With cell={cell} />
        {view.crowded && <span className="sp-r">{cell.turn ? <Keys cell={cell} small /> : <span className="sp-word" title={cell.reason?.text}>{cell.reason ? cell.reason.short : cell.word}</span>}<Time cell={cell} /></span>}
        {!view.crowded && cell.topicId && <button type="button" className="sp-more nodrag" aria-label="작업 메뉴" title="작업 메뉴" onClick={() => acts.onMenu(cell.topicId!)}><Icon name="more" size={14} /></button>}</div>
      {!view.crowded && <div className="sp-cell-sub"><span className="sp-word">{cell.word}</span>{cell.reason ? <p className="sp-reason" data-tone={cell.reason.tone} title={cell.reason.tip}>{cell.reason.text}</p> : <p title={cell.line}>{cell.line}</p>}<Time cell={cell} /></div>}
      {!view.crowded && cell.steps.length > 0 && <Dots steps={cell.steps} />}
      {/* 마지막 출력 줄은 일하는 동안 자리를 지킨다(space-layout.ts displayHeight와 같은 조건). */}
      {cell.hold && <p className="sp-out" data-tone={cell.out?.tone} data-mono={cell.out?.mono || undefined} title={cell.out?.text}>{cell.out?.text}</p>}
    </> : <><p className="sp-d-empty">맡은 작업 없음</p>{view.out && <p className="sp-out" data-tone={view.out.tone} data-mono={view.out.mono || undefined} title={view.out.text}>{view.out.text}</p>}</>}
    {/* 맨 아랫줄: 비용·턴·컨텍스트 같은 수치(첫 줄이 넘치지 않게 따로). */}
    <div className="sp-d-facts">{view.facts?.map(fact => <span key={fact.text} title={fact.tip}>{fact.text}</span>)}</div>
  </div></div>;
}

function Line({ cell, picked, cursor, fold }: { cell: CellView; picked?: Picked; cursor: boolean; fold?: { id: string; more: number; open: boolean } }) {
  return <div className="sp-line" style={cell.fit?.wrap ? { height: bayHeight(cell.fit) } : undefined} {...fitMark(cell.fit)} data-state={cell.next ? undefined : cell.state} data-current={cell.current || undefined} data-flip={cell.key} data-picked={isPicked(picked, cell) || undefined} data-cursor={cursor || undefined}>
    {cell.slot && <code className="sp-slot">{cell.slot}</code>}<Led state={cell.next ? undefined : cell.current ? cell.state === 'wait' || cell.state === 'done' ? 'run' : cell.state : cell.state} />{cell.next && <span className="sp-next">다음</span>}<Name cell={cell} /><With cell={cell} />
    <span className="sp-r">{cell.turn ? <Keys cell={cell} small /> : !cell.next && <span className="sp-word">{cell.word}</span>}<Time cell={cell} />{fold && <Fold {...fold} />}</span>
  </div>;
}

// 러너 하나가 랙 하나: 섀시에 새긴 번호·폴더·이름판, 바뀌는 것은 표시창, 누를 것은 그 아래 버튼, 다음·지난 작업은 베이.
const Rack = memo(function Rack({ id, view, h, picked, cursor, at }: { id: string; view: RackView; h: number; picked?: Picked; cursor: boolean; at?: number }) {
  const acts = useContext(ActsContext)!, box = useRef<HTMLDivElement>(null), base = 0;
  // 러너가 새 작업으로 옮기면 랙 안에서 새 작업이 위로, 이전 작업이 지난 줄로 미끄러진다.
  useFlip(box, '[data-flip]');
  // 강조는 누른(커서가 선) 칸 하나만: 같은 주제의 다른 작업이나 표시창이 함께 켜지지 않게. 표시창은 베이 01과 같은 작업이라 01일 때만 같이, 머리줄을 고르면(at -1) 랙 테두리만.
  const here = (index: number) => cursor && at === index;
  return <div ref={box} className="sp-unit sp-rack" data-runner={view.runner} data-dim={view.dim || undefined} data-medium={view.crowded || undefined} data-cursor={here(-1) || undefined} style={{ height: h }} aria-label={view.number ? `${view.number} ${view.name}` : view.name}>
    <div className="sp-head">
      {view.runnerId
        ? <button type="button" className="sp-rack-name nodrag" title={`${view.chat}\n러너 대화 보기`} onClick={() => acts.onRunner(view.runnerId!)}><Led state={view.led} /><span className="sp-num">{view.number}</span><span className="sp-folder">{view.name}</span></button>
        : <span className="sp-rack-name"><Led /><span className="sp-folder" data-title="">{view.name}</span></span>}
      <span className="sp-r"><Vent />{!view.runnerId && <code className="sp-count">{view.count}</code>}</span>
    </div>
    {/* 이름판: 바뀌지 않는 것(에이전트·모델·작업 폴더)을 새긴 것처럼. */}
    {view.runnerId && <div className="sp-plate">{view.plate?.slice(0, 1).map(text => <span key={text}><AgentMark agent={view.agent} text={text} /></span>)}{view.tag && <span><ModelTag model={view.tag.model} effort={view.tag.effort} /></span>}{view.plate?.slice(1).map(text => <span key={text}>{text}</span>)}</div>}
    {view.runnerId && <Display view={view} picked={here(0) && view.current ? picked : undefined} cursor={here(0) && Boolean(view.current)} />}
    {view.runnerId && !view.crowded && view.current?.turn && <div className="sp-press"><Keys cell={view.current} /></div>}
    <div className="sp-lines">{view.lines.map((cell, index) => <Line key={cell.key} cell={cell} picked={here(base + index) ? picked : undefined} cursor={here(base + index)} fold={foldAt(id, cell, index === view.lines.length - 1, view.open, view.more)} />)}
      {/* 작게 그릴 때는 마지막 출력·멈춘 이유를 비어 있는 베이 자리에 둔다. */}
      {view.outLine && <div className="sp-line"><p className="sp-out" data-tone={view.current?.out?.tone} data-mono={view.current?.out?.mono || undefined} title={view.current?.out?.text}>{view.current?.out?.text}</p></div>}</div>
  </div>;
});

export const Unit = memo(function Unit({ id, data }: NodeProps<SpaceNode>) {
  const acts = useContext(ActsContext)!, view = data.view, mark = { 'data-cursor': data.cursor || undefined };
  if (view.kind === 'rack') return <Rack id={id} view={view} h={data.h} picked={data.picked} cursor={Boolean(data.cursor)} at={data.at} />;
  // 들어올 일: 러너가 아직 없는 것. 무엇을 기다리는지와 언제인지가 줄 끝 딱지에.
  if (view.kind === 'queue') return <div className="sp-unit sp-rack" data-runner={view.tone} data-cursor={(data.cursor && data.at === -1) || undefined} style={{ height: data.h }} aria-label="대기열">
    <div className="sp-head"><span className="sp-rack-name"><Led /><span className="sp-folder" data-title="">대기열</span></span><span className="sp-r"><Vent /><code className="sp-count">{view.count}</code></span></div>
    <div className="sp-lines">{view.lines.map((line, index) => <div key={line.key} className="sp-line" style={line.fit?.wrap ? { height: bayHeight(line.fit) } : undefined} {...fitMark(line.fit)} data-state={line.tone} data-picked={(data.cursor && data.at === index && isPicked(data.picked, line)) || undefined} data-cursor={(data.cursor && data.at === index) || undefined}>
      <Led state={line.tone} /><Name cell={line} />
      <span className="sp-r"><span className="sp-badge" data-tone={line.tone} title={line.tip}>{line.badge}</span>
        {line.job && can('orch/queue/run') && <><button type="button" className="sp-qact nodrag" title={line.failed ? '다시 실행' : '지금 실행'} aria-label={line.failed ? '다시 실행' : '지금 실행'} onClick={() => acts.onJob(line.job!, 'run')}><Icon name="play" size={11} /></button>
          {!line.failed && <button type="button" className="sp-qact nodrag" title="예약 취소" aria-label="예약 취소" onClick={() => acts.onJob(line.job!, 'cancel')}><Icon name="trash" size={11} /></button>}</>}
        {(() => { const fold = foldAt(id, line, index === view.lines.length - 1, view.open, view.more); return fold && <Fold {...fold} />; })()}</span>
    </div>)}</div>
  </div>;
  // 돌아올 수 없는 러너는 한 줄로 접는다. 펼치면 이름, 누르면 그 대화.
  if (view.kind === 'retired') return <div className="sp-unit sp-rack sp-retired" style={{ height: data.h }} data-cursor={(data.cursor && (!view.open || data.at === -1)) || undefined} aria-label="종료된 러너">
    <div className="sp-head"><button type="button" className="sp-rack-name nodrag" aria-expanded={view.open} onClick={() => acts.onFold(id)}><Led /><span className="sp-folder" data-title="">종료된 러너</span><Icon name={view.open ? 'chevronDown' : 'chevronRight'} size={12} /></button><span className="sp-r"><code className="sp-count">{view.runners.length}</code></span></div>
    {view.open && <div className="sp-lines">{view.runners.map((runner, index) => <div key={runner.id} className="sp-line" data-state="done" data-cursor={(data.cursor && data.at === index) || undefined}>
      <button type="button" className="sp-name nodrag" title={`${runner.chat}\n러너 대화 보기`} onClick={() => acts.onRunner(runner.id)}><code className="sp-num">{runner.number}</code> {runner.name}</button><span className="sp-r">{runner.kept ? <span className="sp-word" data-kept="" title={runner.kept}>폴더 남김</span> : <span className="sp-word">{runner.label}</span>}</span>
    </div>)}</div>}
  </div>;
  // 러너 표시등 판: 등 하나가 러너 하나, 아래에 번호를 새긴다. 종료된 러너는 꺼진 등으로 자리를 지키고, 많으면 줄을 바꿔 늘어난다.
  if (view.kind === 'lights') return <div className="sp-unit sp-rack sp-lightboard" style={{ height: data.h }} aria-label="러너 표시등">
    <div className="sp-head"><span className="sp-rack-name"><span className="sp-folder" data-title="">RUNNER</span></span><span className="sp-r"><Vent /><code className="sp-count">{view.lights.filter(light => !light.gone).length}</code></span></div>
    <div className="sp-lightgrid" style={{ ["--n" as string]: Math.min(12, Math.max(1, view.lights.length)) }}>{view.lights.map(light => <button type="button" key={light.id} className="sp-light nodrag" data-gone={light.gone || undefined} title={light.tip} aria-label={light.tip} onClick={() => acts.onLight(light.id)}><Led state={light.state} /><small>{light.n.slice(1)}</small></button>)}</div>
  </div>;
  // 오케스트레이터: 머리줄에 이름과 에이전트를 새기고, 표시창에 무엇이 몇인지 글자로, 아래에 번호가 새겨진 러너 표시등.
  return <div className="sp-unit sp-core" {...mark} aria-label={view.title}>
    <div className="sp-head"><Led state={view.led} /><strong>{view.title}</strong><span className="sp-r"><Vent /><span className="sp-engrave"><AgentMark agent={view.agent} text={view.code} /></span></span></div>
    <div className="sp-screen" style={{ height: view.screenH }}>
      <div className="sp-c-main"><b>{view.working}</b><small>/ {view.max}</small><span>일하는 러너 / 자리</span></div>
      <div className="sp-c-stats">
        <span>진행 중 작업 <b>{view.running}</b></span>
        {view.need > 0 ? <button type="button" className="sp-need nodrag" data-tone={view.tone} title="내 차례를 급한 순서로 차례로 이동해요" onClick={acts.onNeed}>내 차례 <b>{view.need}</b></button> : <span>내 차례 <b>0</b></span>}
        <span>대기열 <b>{view.queued}</b></span>
      </div>
      <div className="sp-c-rows">{view.rows.length ? view.rows.map(row => <div key={row.key} title={row.title} {...fitMark((row.lines ?? 1) > 1 ? { wrap: row.lines } : undefined)} style={{ height: (row.lines ?? 1) * 14 }}><span>{row.title}</span><Dots steps={Array.from({ length: row.total }, (_, index) => index < row.at - 1 ? 'on' as const : index === row.at - 1 ? 'now' as const : '' as const)} /></div>) : <p>진행 중인 단계 없음</p>}</div>
    </div>
    <div className="sp-leds"><span className="sp-engrave">PWR</span><Led state="done" /></div>
  </div>;
});
