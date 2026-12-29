// Side chats (사이드 채팅, the server's chat-side.js): questions about a conversation, asked beside it while it goes on. A chat pane and, to its right, the
// pane of its side chats with a tab each. Each one is an ordinary chat pane (`embed="side"`) on a chat of its own that began as a copy of this conversation.
// A helper is one of them too: the chat that does work this conversation handed to an account with a role (여러 계정, the server's account-roles.js).
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { ChatPane, type ChatCtx } from './ChatPane';
import type { ChatState } from './chat-model';
import { Icon, IconButton } from './Icon';
import { PanelResizer, panelWidthStyle, useEdgeResize } from './PanelResizer';
import './side-chat.css';

type Props = Omit<ComponentProps<typeof ChatPane>, 'side' | 'embed' | 'quote'>;
type Side = NonNullable<ChatState['sides']>[number];
const MIN = 320, MAX = 1100, MAIN = 340; // px: the side pane's limits, and what the conversation beside it keeps
const noop = () => {};
const nameOf = (side: Side) => side.helper ? `${side.helper.name}${side.title ? `: ${side.title}` : ''}` : side.title;
// Which chats had their side pane open, and on which tab: a pane that is moved to another tab is mounted again.
const places = new Map<string, { open: boolean; at: string }>();

export function ChatWithSides(props: Props) {
  const { leaf, focused, visible, ctx, onFocus } = props, id = leaf.id, kept = places.get(id);
  const [sides, setSides] = useState<Side[]>([]), [open, setOpen] = useState(kept?.open ?? false), [at, setAt] = useState(kept?.at ?? ''), [inSide, setInSide] = useState(false);
  const [quote, setQuote] = useState<{ id: string; text: string } | null>(null), [making, setMaking] = useState(false), busy = useRef(false);
  const current = sides.some(side => side.id === at) ? at : sides.at(-1)?.id ?? '', shown = open && current !== '';
  useEffect(() => { places.set(id, { open, at: current }); }, [id, open, current]);
  // A tab once looked at stays mounted (hidden), so what was being typed there is still there.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => { if (shown) setSeen(list => list.has(current) ? list : new Set(list).add(current)); }, [shown, current]);
  // Asking puts the caret in the question, also when the pane had the focus already (on its + button).
  const [asked, setAsked] = useState(0), aside = useRef<HTMLElement>(null);
  useEffect(() => { if (asked) aside.current?.querySelector<HTMLElement>('.side-chat-body:not([hidden]) .chat-composer textarea')?.focus({ preventScroll: true }); }, [asked]);
  const live = useRef({ ctx, sides, current, open }); live.current = { ctx, sides, current, open };

  const hide = useCallback(() => { setOpen(false); setInSide(false); }, []);
  // A new side chat, or the one nobody has asked anything in yet. `text`: the words picked in the conversation, which the question is about.
  const ask = useCallback(async (text = '') => {
    if (busy.current) return;
    const { ctx, sides, current } = live.current;
    const blank = sides.filter(side => !side.title && !side.helper);
    let next = (blank.find(side => side.id === current) ?? blank[0])?.id;
    if (!next) {
      busy.current = true; setMaking(true);
      try { next = crypto.randomUUID(); await ctx.call('chat/side', { id, newId: next }); const made = { id: next, title: '' }; setSides(list => list.some(side => side.id === made.id) ? list : [...list, made]); }
      catch (error) { ctx.fail(error); return; }
      finally { busy.current = false; setMaking(false); }
    }
    setAt(next); setOpen(true); setInSide(true); setAsked(count => count + 1); onFocus(id);
    if (text) setQuote({ id: next, text });
  }, [id, onFocus]);
  const openAt = useCallback((side: string) => { setAt(side); setOpen(true); setInSide(true); onFocus(id); }, [id, onFocus]);
  const toggle = useCallback(() => {
    const { open, sides, current } = live.current;
    if (open && current) return hide();
    // The one that waits for an answer is what the button was marked for.
    const next = sides.find(side => side.asks)?.id ?? current;
    if (next) openAt(next); else void ask();
  }, [openAt, hide, ask]);
  const remove = async (side: Side) => {
    const text = side.helper ? `맡긴 일 “${nameOf(side)}”의 채팅을 지울까요? ${side.owed ? '하던 일이 멈추고 ' : ''}여기 있는 내용이 사라집니다. 본 대화로 돌아간 결과는 남습니다.` : `사이드 채팅 “${side.title}”을 지울까요? 여기서 묻고 답한 내용이 사라집니다.`;
    if ((side.title || side.helper) && await ctx.pick(text, [{ id: 'no', label: '취소' }, { id: 'yes', label: '지우기', icon: 'trash' }]) !== 'yes') return;
    try { await ctx.call('chat/side-close', { id, sideId: side.id }); } catch (error) { ctx.fail(error); return; }
    if (sides.length === 1) hide();
    setSides(list => list.filter(item => item.id !== side.id));
  };

  // The conversation's own state names its side chats; everything else about this chat goes on to the workspace as before.
  const mainCtx = useMemo<ChatCtx>(() => ({ ...ctx, onState: (chat, state) => { if (chat === id && state.sides) setSides(old => JSON.stringify(old) === JSON.stringify(state.sides) ? old : state.sides!); ctx.onState(chat, state); } }), [ctx, id]);
  // A side chat is not in a tab: the sidebar, the notices and the commands that work on a tab leave it out.
  // One that asks something while its pane is closed marks the button that opens it.
  const [asking, setAsking] = useState<ReadonlySet<string>>(new Set());
  const noteAsking = useCallback((chat: string, on: boolean) => setAsking(old => old.has(chat) === on ? old : new Set(on ? [...old, chat] : [...old].filter(item => item !== chat))), []);
  const sideCtx = useMemo<ChatCtx>(() => ({ ...ctx, recordActivity: undefined, worktreeMerge: null, onState: (chat, state) => noteAsking(chat, state.status === 'attention'), onResolved: noop, onTitle: noop, onClose: hide, toTerminal: noop, isOpen: () => false,
    branchChat: async () => {}, resumeChat: async () => {}, importCliChat: async () => {}, switchAgent: async () => false, newChat: noop }), [ctx, hide, noteAsking]);
  const focusMain = useCallback((leafId: string) => { setInSide(false); onFocus(leafId); }, [onFocus]), focusSide = useCallback(() => { setInSide(true); onFocus(id); }, [id, onFocus]);
  // A helper nobody has opened has no pane here yet: the conversation's own state says that it asks (`asks`).
  const waiting = !shown && sides.some(item => item.asks || asking.has(item.id));
  const side = useMemo(() => ({ open: shown, waiting, toggle, openAt, ask: (text?: string) => void ask(text) }), [shown, waiting, toggle, openAt, ask]);
  const size = useEdgeResize({ storageKey: 'ade.chat.side', min: MIN, max: MAX, fallback: 440, sign: -1, reserve: MAIN, rowOf: el => el.closest<HTMLElement>('.chat-host'), measure: el => el.parentElement?.getBoundingClientRect().width ?? 440 });

  return <div className={`chat-host${focused ? ' focused' : ''}`} data-side={shown || undefined}>
    <ChatPane {...props} ctx={mainCtx} onFocus={focusMain} focused={focused && !(shown && inSide)} side={side} />
    {sides.length > 0 && <aside className="side-chat" ref={aside} hidden={!shown} aria-label="사이드 채팅" data-sized={size.width != null || undefined} style={panelWidthStyle('--side-chat-w', size.width)}>
      <PanelResizer label="사이드 채팅 너비 조절 (더블클릭: 기본값)" edge="start" resize={size} min={MIN} max={MAX} />
      <header>
        <Icon name="sideChat" size={12} />
        <div role="tablist" aria-label="사이드 채팅">{sides.map(item => <button type="button" role="tab" key={item.id} aria-selected={item.id === current} data-asks={(item.asks || asking.has(item.id)) && item.id !== current || undefined} title={nameOf(item) || undefined} onClick={() => { setAt(item.id); focusSide(); }}>{item.helper && <Icon name={item.agent ?? 'claude'} size={12} />}<span>{item.helper ? item.helper.name : item.title || '새 질문'}</span></button>)}</div>
        <IconButton icon="plus" label="새 사이드 채팅" busy={making} onClick={() => void ask()} />
        <IconButton icon="trash" label={sides.find(item => item.id === current)?.helper ? '이 역할 채팅 지우기' : '이 사이드 채팅 지우기'} onClick={() => { const item = sides.find(entry => entry.id === current); if (item) void remove(item); }} />
        <IconButton icon="x" label="사이드 채팅 닫기 (내용은 남습니다)" onClick={hide} />
      </header>
      {sides.filter(item => seen.has(item.id) || item.id === current && shown).map(item => <div className="side-chat-body" key={item.id} hidden={item.id !== current}>
        <ChatPane embed="side" leaf={{ id: item.id, kind: 'chat', agent: item.agent ?? leaf.agent, cwd: leaf.cwd }} focused={focused && inSide && shown && item.id === current} zoomed={false} visible={visible && shown && item.id === current} ctx={sideCtx}
          onFocus={focusSide} onZoom={noop} onSplit={noop} side={side} quote={quote?.id === item.id ? quote.text : undefined} onQuoted={() => setQuote(null)} />
      </div>)}
    </aside>}
  </div>;
}
