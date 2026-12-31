// What the chat is doing now, as one line: the steps of the work (server chat-todos.js), the subagents and the background jobs. However much runs, it is one line until
// it is opened. On a desktop it sits over the composer; on a phone it is a thin line under the pane's header, whose list opens over the thread so the conversation
// never moves or shrinks for it. What the user has to answer (an approval, a question, a limit) is not here: those keep their own cards.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Collapse } from './Collapse';
import { Icon, IconButton } from './Icon';
import type { ChatTodo, WorkLine } from './chat-model';
import { useKeyboardOpen } from './mobile';
import './chat-work.css';

type Props = { line: WorkLine; todos: ChatTodo[]; agents: ReactNode; fading?: boolean; onOpened(): void };
const STATE_LABEL = { todo: '할 일', doing: '진행 중', done: '완료' } as const;
const MARKS = { approval: 'alert', error: 'x', waiting: 'clock', paused: 'stop', stopped: 'stop', done: 'check' } as const;

const Mark = ({ tone }: { tone: WorkLine['tone'] }) => tone === 'running' ? <i className="chat-spin" aria-hidden="true" /> : <span className="chat-work-mark"><Icon name={MARKS[tone]} size={13} /></span>;
function Count({ icon, label, count, running, summary }: { icon: 'bot' | 'terminal'; label: string; count: number; running: number; summary: boolean }) {
  if (count === 0) return null;
  const activity = running === count ? ' 실행 중' : running > 0 ? ` 중 ${running}개 실행 중` : '';
  const name = `${label} ${count}개${activity}`;
  return <span className="chat-work-count" data-kind={icon} role="img" aria-label={name} title={name}>
    <Icon name={icon} size={summary ? 14 : 13} /><em>{label}</em><b>{count}</b>
    {running > 0 && <i className="chat-spin" aria-hidden="true" />}
  </span>;
}

function Line({ line, open }: { line: WorkLine; open: boolean }) {
  const summary = line.head === null;
  const steps = line.steps?.phase === line.tone ? line.steps : null;
  const counts = <>
    <Count icon="bot" label="에이전트" count={line.agents} running={line.runningAgents} summary={summary} />
    <Count icon="terminal" label="터미널" count={line.jobs} running={line.runningJobs} summary={summary} />
  </>;
  return <>{(!summary || line.tone !== 'running') && <Mark tone={line.tone} />}
    {summary ? <span className="chat-work-counts">{counts}</span> : <strong className={steps ? 'chat-work-step-label' : undefined}>
      {steps && (steps.phase === 'running' || steps.phase === 'waiting') ? <>{steps.value}<span> / {steps.total} 단계</span></> : line.head}
    </strong>}
    <span className="chat-work-text" title={steps ? line.text : undefined}>{line.text}</span>
    {!summary && counts}
    <span className="chat-agents-fold"><Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} /></span>
  </>;
}

function StepProgress({ steps }: { steps: WorkLine['steps'] }) {
  if (!steps) return <i className="chat-work-progress" aria-hidden="true" />;
  const current = steps.phase === 'running' ? steps.at : -1;
  const description = steps.phase === 'running' || steps.phase === 'waiting'
    ? `전체 ${steps.total}단계 중 ${steps.value}번째 단계${steps.phase === 'running' ? ' 진행 중' : ''}`
    : `전체 ${steps.total}단계 중 ${steps.value}단계 완료`;
  return <div className="chat-work-progress" data-phase={steps.phase} role="progressbar" aria-label="단계 진행도"
    aria-valuemin={0} aria-valuemax={steps.total} aria-valuenow={steps.value} aria-valuetext={description} title={description}>
    {Array.from({ length: steps.total }, (_, index) => <i key={index} data-filled={index < steps.value || undefined} data-current={index === current || undefined} />)}
  </div>;
}

function Body({ line, todos, agents }: Pick<Props, 'line' | 'todos' | 'agents'>) {
  const box = useRef<HTMLDivElement>(null), now = useRef<HTMLLIElement>(null), at = line.steps?.at ?? -1, paused = line.steps?.phase === 'paused';
  // A long list opens at the step that runs, not at its first finished one.
  useEffect(() => { if (now.current && box.current) box.current.scrollTop = now.current.offsetTop - box.current.clientHeight / 2 + now.current.clientHeight / 2; }, [at]);
  return <div className="chat-work-body" ref={box}>
    {line.steps && <ol className="chat-work-steps">{todos.map((item, index) => {
      const state = item.state === 'done' ? 'done' : index === at && !paused ? 'doing' : 'todo';
      return <li key={index} ref={index === at ? now : undefined} data-state={state} aria-label={`${STATE_LABEL[state]}: ${item.text}`}>
        <span className="chat-work-dot" aria-hidden="true">{state === 'done' && <Icon name="check" size={11} />}</span><span>{item.text}</span></li>;
    })}</ol>}
    {agents}
  </div>;
}

export function WorkCard({ line, todos, agents, fading, onOpened, onHide }: Props & { onHide?(): void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open) onOpened(); }, [open, line.tone]);
  return <div className="chat-agents chat-work" data-running={line.tone === 'running' || undefined} data-tone={line.tone} data-fading={fading || undefined} role="region" aria-label="진행 상황">
    <div className="chat-agents-head">
      <button type="button" className="chat-agents-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <Line line={line} open={open} />
      </button>
      {onHide && <IconButton icon="x" label="닫기" size={13} onClick={onHide} />}
    </div>
    {line.steps && <StepProgress steps={line.steps} />}
    <Collapse open={open}><Body line={line} todos={todos} agents={agents} /></Collapse>
  </div>;
}

export function WorkStrip({ line, todos, agents, fading, onOpened, covered }: Props & { covered: boolean }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), typing = useKeyboardOpen();
  useEffect(() => { if (open) onOpened(); }, [open, line.tone]);
  // The keyboard leaves little room for the thread, and an opened subagent covers it: the list steps aside for both.
  useEffect(() => { if (typing || covered) setOpen(false); }, [typing, covered]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [open]);
  if (typing) return null;
  return <div ref={box} className="m-work" data-tone={line.tone} data-fading={fading || undefined} role="region" aria-label="진행 상황">
    <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}><Line line={line} open={open} /></button>
    <StepProgress steps={line.steps} />
    {open && <div className="chat-agents m-work-panel"><Body line={line} todos={todos} agents={agents} /></div>}
  </div>;
}
