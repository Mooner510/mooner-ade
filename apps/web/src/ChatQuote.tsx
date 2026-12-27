// 답장, 옆에서 묻기: text selected in the conversation gets small buttons beside it; a press makes it what the next message replies to (chat-reply.ts), here or
// in a side chat (`onAside`, SideChat.tsx). The same
// selection is what "채팅으로 보내기" sends (its key and the command palette), like one in the editor or a terminal.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { registerSendSource } from './send-to-chat';
import './chat-quote.css';

/** What is selected inside `thread`, or null: nothing, a selection that leaves the messages, or one in a field of its own. */
export function threadSelection(thread: HTMLElement | null): { text: string; range: Range } | null {
  const selection = getSelection();
  if (!thread || !selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0), of = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest('.chat-msg, .chat-turn, .desk-reply') ?? null;
  if (!thread.contains(range.startContainer) || !thread.contains(range.endContainer) || !of(range.startContainer) || !of(range.endContainer)) return null;
  const text = selection.toString().replace(/\r\n?/g, '\n').trim();
  return text ? { text, range } : null;
}

export function ChatQuote({ thread, scroller, enabled, onReply, onAside }: { thread: RefObject<HTMLDivElement | null>; scroller: RefObject<HTMLDivElement | null>; enabled: boolean; onReply(text: string, from: Element | null): void; onAside?(text: string): void }) {
  const [spot, setSpot] = useState<{ x: number; y: number; below: boolean } | null>(null), picked = useRef(''), from = useRef<Element | null>(null);
  useEffect(() => { const el = thread.current; if (el) return registerSendSource(el, () => { const now = threadSelection(el); return now && { kind: 'quote', text: now.text }; }, '대화에서 보낼 부분을 먼저 선택하세요.'); }, []);
  useEffect(() => {
    if (!enabled) { setSpot(null); return; }
    const hide = () => setSpot(null);
    // After the mouse is up: a button that follows the pointer while text is being selected gets in the way.
    const show = () => requestAnimationFrame(() => {
      const now = threadSelection(thread.current), box = scroller.current?.getBoundingClientRect();
      if (!now || !box) { hide(); return; }
      const rects = now.range.getClientRects(), last = rects[rects.length - 1] ?? now.range.getBoundingClientRect(), first = rects[0] ?? last;
      // Above the first line, or under the last one when the first is out of sight.
      const below = first.top - 38 < box.top, y = below ? Math.min(last.bottom + 6, box.bottom - 36) : first.top - 36;
      picked.current = now.text; from.current = now.range.startContainer.parentElement;
      setSpot({ x: Math.max(box.left + 8, Math.min((below ? last : first).left, box.right - (onAside ? 220 : 110))), y, below });
    });
    const up = (event: PointerEvent) => { if (event.pointerType === 'mouse' && !(event.target instanceof Element && event.target.closest('.chat-quote'))) show(); };
    const changed = () => { if (getSelection()?.isCollapsed) hide(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };
    const el = scroller.current;
    document.addEventListener('pointerup', up); document.addEventListener('selectionchange', changed); document.addEventListener('keydown', key);
    el?.addEventListener('scroll', hide, { passive: true }); window.addEventListener('resize', hide);
    return () => { document.removeEventListener('pointerup', up); document.removeEventListener('selectionchange', changed); document.removeEventListener('keydown', key); el?.removeEventListener('scroll', hide); window.removeEventListener('resize', hide); };
  }, [enabled, !onAside]);
  if (!spot) return null;
  const act = (run: () => void) => () => { run(); getSelection()?.removeAllRanges(); setSpot(null); };
  return createPortal(<div className="chat-quote" role="group" aria-label="선택한 글" style={{ left: spot.x, top: spot.y }} onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()}>
    <button type="button" onClick={act(() => onReply(picked.current, from.current))}><Icon name="reply" size={14} />답장</button>
    {onAside && <button type="button" onClick={act(() => onAside(picked.current))}><Icon name="sideChat" size={14} />옆에서 묻기</button>}
  </div>, document.body);
}
