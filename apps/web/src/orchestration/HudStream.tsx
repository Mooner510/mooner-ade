// The conversation stream above the composer (hud.ts holds the rules): the user's last message, where the orchestrator took it, and its answer as it is
// written. No box: the text sits on a soft blur that fades at its top edge, and clicks pass through to the board around the text. It stays until the user
// has seen the finished answer (window focused, this screen in front, the answer fully in view, then any pointer or key input), holds HUD_HOLD_MS, fades
// over HUD_FADE_MS and goes; pointing at it or focusing it holds it again. The whole conversation is one click away ("대화" on the status line).
import { memo, useEffect, useRef, useState } from 'react';
import { Markdown } from '../Markdown';
import { hudLeft, hudSeen, hudView, HUD_FADE_MS, HUD_HOLD_MS, type HudExchange } from './hud';

type Props = { item: HudExchange | null; where?: string; active: boolean; onChange(next: HudExchange): void; onOpen(): void };
export const HudStream = memo(function HudStream({ item, where, active, onChange, onOpen }: Props) {
  const box = useRef<HTMLDivElement>(null), [held, setHeld] = useState(false), [inView, setInView] = useState(false), [, tick] = useState(0);
  const latest = useRef({ item, active, inView, onChange }); latest.current = { item, active, inView, onChange };
  const now = Date.now(), view = hudView(item, now, held);
  // Fully in view: the whole stream is inside the window (nothing of it scrolled or cut off).
  useEffect(() => {
    const node = box.current;
    if (!node || typeof IntersectionObserver === 'undefined') { setInView(true); return; }
    const observer = new IntersectionObserver(([entry]) => setInView(entry.intersectionRatio >= 0.98), { threshold: [0, 0.98, 1] });
    observer.observe(node);
    return () => observer.disconnect();
  }, [item?.key, view.phase === 'gone']);
  // Any pointer or key input while the finished answer is in front of the user counts as seeing it.
  useEffect(() => {
    if (!item?.done || item.seenAt !== null) return;
    const look = () => { const { item: now, active: front, inView: shown, onChange: tell } = latest.current; if (now && front && shown && document.hasFocus() && document.visibilityState === 'visible') { const next = hudSeen(now, Date.now()); if (next !== now) tell(next); } };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const;
    for (const name of events) window.addEventListener(name, look, { passive: true, capture: true });
    return () => { for (const name of events) window.removeEventListener(name, look, { capture: true }); };
  }, [item?.key, item?.done, item?.seenAt]);
  // The next change of phase: draw again then (the fade itself is a CSS animation started at the right point).
  useEffect(() => {
    if (view.until === null) return;
    const timer = window.setTimeout(() => tick(value => value + 1), Math.max(0, view.until - Date.now()) + 16);
    return () => window.clearTimeout(timer);
  }, [view.until]);
  if (!item || view.phase === 'gone' || (!item.mine && !item.answer)) return null;
  const from = Math.max(item.seenAt ?? 0, item.heldAt ?? 0), faded = view.phase === 'fade' ? Math.min(HUD_FADE_MS, now - from - HUD_HOLD_MS) : 0;
  const release = () => { setHeld(false); if (item) onChange(hudLeft(item, Date.now())); };
  return <div ref={box} className="orch-hud" data-phase={view.phase} style={view.phase === 'fade' ? { animationDelay: `-${faded}ms`, animationDuration: `${HUD_FADE_MS}ms` } : undefined}
    onPointerEnter={() => setHeld(true)} onPointerLeave={release} onFocus={() => setHeld(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) release(); }}>
    <div className="orch-hud-in" role="log" aria-live="polite" aria-label="오케스트레이터의 답">
      <p className="orch-hud-mine"><span className="orch-hud-text">{item.mine}</span>{where && <span className="orch-hud-where">{where}</span>}</p>
      {item.answer ? <div className="orch-hud-answer"><Markdown text={item.answer} assistantReply /></div> : !item.done && <p className="orch-hud-wait"><i aria-hidden="true" />생각하는 중</p>}
      {item.done && <button type="button" className="orch-hud-more" onClick={onOpen}>대화 전체 보기</button>}
    </div>
  </div>;
});
