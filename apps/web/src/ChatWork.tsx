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
const Count = ({ icon, label, count }: { icon: 'bot' | 'terminal'; label: string; count: number }) => count > 0 ? <span className="chat-work-count" role="img" aria-label={`${label} ${count}개 실행 중`}><Icon name={icon} size={13} /><em>{label}</em>{count}</span> : null;
const Line = ({ line }: { line: WorkLine }) => <><Mark tone={line.tone} /><strong>{line.head}</strong><span className="chat-work-text">{line.text}</span>
  <Count icon="bot" label="에이전트" count={line.agents} /><Count icon="terminal" label="터미널" count={line.jobs} /></>;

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
        <Line line={line} /><span className="chat-agents-fold"><Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} /></span>
      </button>
      {onHide && <IconButton icon="x" label="닫기" size={13} onClick={onHide} />}
    </div>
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
    <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}><Line line={line} /></button>
    <i className="m-work-bar" aria-hidden="true">{line.steps && <i style={{ width: `${line.steps.done / line.steps.total * 100}%` }} />}</i>
    {open && <div className="chat-agents m-work-panel"><Body line={line} todos={todos} agents={agents} /></div>}
  </div>;
}
