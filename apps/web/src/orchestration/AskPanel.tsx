// The questions waiting on the user as a list at the side of the canvas ("스페이스"), the way a popup would list them, except that the canvas
// makes room instead of being covered: the panel is a column of the board's own area, so the canvas gets narrower while it is open and whole
// again when it closes. A row says the kind of question, what it asks, who it is for, how long it waited and the answers it takes; pressing a
// row opens the same card the topic's screen uses (Decisions.tsx TurnCard) under it, where it is answered. One card is open at a time, except
// one the user is writing an answer in. An answered question fades out and the ones under it glide up (motion.ts).
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Icon, IconButton } from '../Icon';
import { askRowOf, Dot, TurnCard, waited, type DeckProps } from './Decisions';
import { isTyping } from './Rich';
import { useFlip, usePresence, type Present } from './motion';
import { asksOf, type Topic, type Turn } from './topics';
import './ask-panel.css';

const KEY = 'ade.orch.asks-width';
// The column keeps this much, and the canvas beside it keeps its own minimum.
export const ASKS_WIDTH = { min: 300, fallback: 400, max: 640, canvas: 360 };
const clamp = (value: number, room: number) => Math.round(Math.min(ASKS_WIDTH.max, Math.max(ASKS_WIDTH.min, room > 0 ? Math.min(value, room - ASKS_WIDTH.canvas) : value)));
const read = () => { try { const saved = Number(localStorage.getItem(KEY)); return Number.isFinite(saved) && saved > 0 ? clamp(saved, 0) : ASKS_WIDTH.fallback; } catch { return ASKS_WIDTH.fallback; } };
// The width the column has, saved when it is dragged (or set with the arrow keys).
export function useAsksWidth(): [number, (next: number) => void] {
  const [width, set] = useState(read);
  const change = useCallback((next: number) => { const value = clamp(next, 0); set(value); try { localStorage.setItem(KEY, String(value)); } catch { /* 저장이 막히면 다음에 기본 폭으로 열린다 */ } }, []);
  return [width, change];
}

type Props = DeckProps & { turns: Turn[]; topics: Topic[]; width: number; onWidth(next: number): void; onClose(): void };
export function AskPanel({ turns, topics, width, onWidth, onClose, ...deck }: Props) {
  const asks = useMemo(() => asksOf(turns), [turns]), shown = usePresence(asks, turn => turn.key), box = useRef<HTMLDivElement>(null), side = useRef<HTMLElement>(null);
  useFlip(box, '[data-flip]');
  // How long each has waited is read again while the panel is open.
  const [, tick] = useState(0);
  useEffect(() => { const timer = setInterval(() => tick(count => count + 1), 30_000); return () => clearInterval(timer); }, []);
  // Which rows are open: a row opened by the user stays until they close it or open another one (one they are typing in stays too).
  const [open, setOpen] = useState<readonly string[]>([]);
  const toggle = (key: string) => setOpen(now => now.includes(key) ? now.filter(item => item !== key) : [...now.filter(item => isTyping(item)), key]);
  // The card just opened is brought into view (a row far down the list opens below the fold).
  useEffect(() => { const key = open[open.length - 1]; if (key) box.current?.querySelector(`[data-flip="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' }); }, [open]);
  // Whether there was ever a question here, so "none left" can say they were answered.
  const had = useRef(false); if (asks.length) had.current = true;
  const live = shown.filter(entry => !entry.item.later), put = shown.filter(entry => entry.item.later);
  const name = (turn: Turn) => topics.find(topic => topic.id === turn.topicId)?.title;
  const row = ({ item: turn, leaving }: Present<Turn>) => {
    const info = askRowOf(deck.board, deck.inbox, turn, name(turn)), on = open.includes(turn.key), wait = turn.later ? '나중에' : waited(turn.since);
    // A row that is open is its card (the card says the same and has its own fold), as an open line is in a topic's list.
    return <li key={turn.key} className="ap-item" data-flip={turn.key} data-open={on || undefined} data-leaving={leaving || undefined} inert={leaving || undefined}>
      {on ? <div id={`ap-${turn.key}`} className="ap-card"><TurnCard {...deck} turn={turn} topicName={name(turn)} onFold={() => setOpen(now => now.filter(item => item !== turn.key))} /></div>
        : <button type="button" className="ap-row" aria-expanded="false" aria-controls={`ap-${turn.key}`} onClick={() => toggle(turn.key)}>
          <Dot kind="ask" />
          <span className="ap-main">
            <span className="ap-top"><b className="ap-tag">{info.tag}</b><span className="ap-who" title={info.who}>{info.who}</span>{wait && <time className="ap-wait">{wait}</time>}</span>
            <span className="ap-title">{info.title}</span>
            {(info.choices.length > 0 || info.hint) && <span className="ap-choices">{info.choices.map(choice => <i key={choice}>{choice}</i>)}{info.more > 0 && <i data-more="">+{info.more}</i>}{info.hint && <em>{info.hint}</em>}</span>}
          </span>
          <Icon name="chevronRight" size={13} />
        </button>}
    </li>;
  };
  const onResizeKey = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === 'ArrowLeft') { event.preventDefault(); onWidth(clamp(width + step, side.current?.parentElement?.clientWidth ?? 0)); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); onWidth(width - step); }
  };
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = side.current;
    if (!element || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget, room = element.parentElement?.clientWidth ?? 0, right = element.getBoundingClientRect().right;
    handle.setPointerCapture(event.pointerId);
    const move = (at: PointerEvent) => onWidth(clamp(right - at.clientX, room));
    const stop = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', stop); handle.removeEventListener('pointercancel', stop); document.body.style.removeProperty('cursor'); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', stop); handle.addEventListener('pointercancel', stop);
    document.body.style.cursor = 'col-resize';
  };
  return <aside ref={side} className="ap" role="complementary" aria-label="질문 목록" style={{ width }}>
    <div className="ap-grip" role="separator" aria-orientation="vertical" aria-label="질문 목록 너비" aria-valuemin={ASKS_WIDTH.min} aria-valuemax={ASKS_WIDTH.max} aria-valuenow={width} tabIndex={0} onPointerDown={startResize} onKeyDown={onResizeKey} />
    <header className="ap-head"><strong>질문</strong>{asks.length > 0 && <em className="ap-count">{asks.length}</em>}<span className="ap-gap" /><IconButton icon="x" label="질문 목록 닫기" keys="Esc" onClick={onClose} /></header>
    <div ref={box} className="ap-body">
      {!!deck.inbox.queued && <p className="ap-queued" role="status">대기 중인 질문 {deck.inbox.queued}건. 질문에 답하면 차례로 올라와요.</p>}
      {shown.length > 0
        ? <><ul className="ap-list">{live.map(row)}</ul>
          {put.length > 0 && <><h4 className="ap-later">나중에 볼 것 {put.length}</h4><ul className="ap-list">{put.map(row)}</ul></>}</>
        : <div className="ap-empty" role="status"><Icon name="check" size={20} /><b>{had.current ? '모두 답했어요' : '기다리는 질문이 없어요'}</b><span>{had.current ? '다음 질문이 오면 여기에 나타나요.' : '오케스트레이터나 러너가 물으면 여기에 모여요.'}</span></div>}
    </div>
  </aside>;
}
