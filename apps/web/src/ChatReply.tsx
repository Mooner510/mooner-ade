// The line over an input that says what is being replied to (chat-reply.ts), as in a messenger. Esc or its x takes the reply back; the words typed stay.
import { useEffect, useRef, type RefObject } from 'react';
import { flatQuote } from './chat-reply';
import { Icon, IconButton } from './Icon';
import './chat-reply.css';

export function ReplyBar({ quote, to, label = '답장', onCancel }: { quote: string; to?: string; label?: string; onCancel(): void }) {
  return <div className="chat-replying" role="status"><Icon name="reply" size={14} />
    <p><span><b>{label}</b>{to && <> {to}</>}</span><span title={quote}>{flatQuote(quote)}</span></p>
    <IconButton icon="x" label={`${label} 취소 (Esc)`} onClick={onCancel} /></div>;
}

// While a reply is open Esc takes it back wherever the focus is in `pane`, before anything else there reads the key: in a chat it would stop the running turn.
// A menu, a dialog and another field close by their own Esc first.
export function useReplyEscape(on: boolean, { pane, box, except, cancel }: { pane: RefObject<HTMLElement | null>; box: RefObject<HTMLTextAreaElement | null>; except?: string; cancel(): void }) {
  const run = useRef(cancel); run.current = cancel;
  useEffect(() => {
    if (!on) return;
    const key = (event: KeyboardEvent) => {
      const root = pane.current, target = event.target instanceof Element ? event.target : null;
      if (event.key !== 'Escape' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !root || !target) return;
      if (target === document.body ? document.querySelector('[aria-modal=true], dialog[open]') : !root.contains(target) || (except && target.closest(except))) return;
      if (target !== box.current && target.matches('input, textarea, select, [contenteditable=true]')) return;
      if (target.closest('details[open] [popover], .menu') || box.current?.closest('.chat-composer')?.querySelector('details[open], .chat-commands')) return;
      // In the middle of a Hangul syllable the key also ends the syllable, which must still happen.
      if (!event.isComposing) event.preventDefault();
      event.stopImmediatePropagation(); run.current();
    };
    document.addEventListener('keydown', key, true); return () => document.removeEventListener('keydown', key, true);
  }, [on, except]);
}
