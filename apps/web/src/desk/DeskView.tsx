// The desk's screen (docs/DESK.md): one conversation with every chat. What the user says is handed to a chat of theirs (or a new one), and what the chats
// answer and ask comes back here. The chats stay ordinary tabs in the sidebar.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, type ChatAgent } from '../api';
import { ApprovalCard, CwdContext } from '../ChatPane';
import { ChatQuote } from '../ChatQuote';
import { excerptOf, flatQuote, splitReply, withReply } from '../chat-reply';
import { ReplyBar, useReplyEscape } from '../ChatReply';
import { ChatSurface } from '../ChatSurface';
import { ChatArtifacts, useTurnArtifacts } from '../ChatArtifacts';
import { dropMarks, hasMarks, marksAsFiles } from '../chat-artifact-marks';
import { duration } from '../chat-model';
import { chatImageFile } from '../clipboard-image';
import type { DiffLayoutChoice, Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import { MAX_CHAT_IMAGES, REMOTE_IMAGE_BYTES, chatThumbnail, prepareChatImage } from '../image-fit';
import { Markdown } from '../Markdown';
import { isMobile, useMobile } from '../mobile';
import { askConfirm } from '../scheduler/RunControl';
import { useFileChips, useLinkChips } from '../orchestration/chips';
import { QuickInput, type QuickItem, type QuickRequest } from '../QuickInput';
import { OPEN_DIFF_EVENT } from '../TurnChanges';
import { can, isRemote } from '../transport';
import { Dropdown } from '../views';
import type { Hub } from '../Workspace';
import { Changes } from './Changes';
import { Peek, type PeekAt, type PeekChat, type PeekEnv } from './Peek';
import { Load, Plans, RunsOn } from './Usage';
import { deskCall, putRequest, refreshDesk, useLive, useLiveReading, useWhole, type DeskBundle, type DeskNeed, type DeskRequest, type DeskState } from './store';
import { blocksOf, boardOf, chatTitle, hasPictures, isReport, noEmpty, placeOf, projectName, same, sameChat, severalProjects, statusOf, targetInput, targetOptions, type DeskBlock } from './thread';
import './desk.css';

const DRAFT = 'ade-desk-draft';
// A device whose PC lets it: an older remote plugin does not know the action.
const canBring = !isRemote || can('desk/bundle/bring');
// A file is called by its name here, whatever the chats show: its path is one inside a folder the user never opened.
const named = (settings: Settings): Settings => ({ ...settings, chatFileChipLabel: 'name' });
const clock = (at: number) => { const day = new Date(at), today = day.toDateString() === new Date().toDateString(); return `${today ? '' : `${day.getMonth() + 1}월 ${day.getDate()}일 `}${String(day.getHours()).padStart(2, '0')}:${String(day.getMinutes()).padStart(2, '0')}`; };
type OpenChat = (chat: { root: string; chatId: string; agent: ChatAgent; cwd: string }) => void;
type OpenDiff = (request: DeskRequest, index: number) => void;
type Picture = { mime: string; data: string; url: string };

// An answer: cut when it is long, whole on a press. `tall`: a report has pictures, half of one says nothing.
function Answer({ tall, children }: { tall: boolean; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null), [long, setLong] = useState(false), [open, setOpen] = useState(false);
  useLayoutEffect(() => { const element = body.current; if (!element) return; const measure = () => setLong(element.scrollHeight > (tall ? 1300 : 560)); measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect(); }, [tall]);
  return <div className="desk-answer" data-cut={(long && !open) || undefined} data-tall={tall || undefined}><div className="desk-answer-body"><div ref={body}>{children}</div></div>
    {long && <button type="button" className="desk-more" aria-expanded={open} onClick={() => setOpen(value => !value)}><Icon name="chevronDown" size={13} />{open ? '접기' : '더 보기'}</button>}</div>;
}

// The answer as a report (docs/DESK.md "보고서"): the words with their pictures and videos, the files it made, and what it changed.
function Result({ request, onDiff, settings, onLayout }: Pick<RowProps, 'onDiff' | 'settings' | 'onLayout'> & { request: DeskRequest }) {
  const text = noEmpty(useWhole(request)), made = useTurnArtifacts((request.files ?? []).join('\n')), pictures = hasPictures(text);
  return <><Answer tall={pictures}><Markdown text={!hasMarks(text) ? text : marksAsFiles(made ? dropMarks(text, made.found) : text)} assistantReply /></Answer>{made && <ChatArtifacts value={made} />}
    {request.note?.state === 'merged' && !!request.note.changes?.count && <Changes {...{ request, onDiff, settings, onLayout }} shown={pictures || !!request.files?.length} />}</>;
}
// Seconds since the turn began, from the moment it is known.
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  return <time>{duration(Math.max(0, now - since))}</time>;
}
// Who speaks, over the words, as in a messenger: the AI, and which chat it is when that is not plain (a request that opened its own chat, or one more to the
// chat right above, needs no name).
function Speaker({ place, project, state, why, onOpen, children, ...runs }: { place?: { title: string }; project: string; state?: ReturnType<typeof statusOf>; why?: string; onOpen(): void; children?: ReactNode; agent?: string; model?: string | null; effort?: string | null }) {
  return <header><RunsOn {...runs} why={why} />{place && <button type="button" className="desk-place" title="채팅 보기" onClick={onOpen}><b>{place.title}</b></button>}{project && <span>{project}</span>}{children}
    {state && <span className="desk-state" data-tone={state.tone} role="status"><i className="desk-dot" aria-hidden="true" />{state.text}</span>}</header>;
}
// To another chat, or a new one: its own project's first.
const MoveTo = ({ state, request, act, label = '옮기기', but = [] }: Pick<RowProps, 'state' | 'act'> & { request: DeskRequest; label?: string; but?: string[] }) => <Dropdown className="desk-pick" label={request.state === 'choose' ? '맡길 채팅' : '다른 채팅으로 옮기기'} labelOnlyTip placeholder={label} value=""
  options={targetOptions(state, request.alt, request.to?.root).filter(item => item.value !== `c:${request.to?.chatId}` && !but.some(id => item.value === `c:${id}`))} onChange={value => act('desk/move', { id: request.id, to: targetInput(value) })} />;

// Where the answer will stand, while the chat works on it: what the AI said last, and the step it is on or what it does right now.
function Working({ state, request, follows, act, onOpen }: Pick<RowProps, 'state' | 'follows' | 'act' | 'onOpen'> & { request: DeskRequest }) {
  const to = request.to!, live = useLive(to.chatId), known = state.chats.find(chat => chat.chatId === to.chatId), place = placeOf(state, to, request), steps = live?.steps, own = follows || (request.how === 'new' && place.title === '새 채팅');
  const go = () => to.agent && onOpen({ root: to.root, chatId: to.chatId!, agent: to.agent, cwd: to.root });
  return <article className="desk-reply desk-live" data-chat={to.chatId} aria-label="진행 상황">
    <Speaker place={own ? undefined : place} project={severalProjects(state) ? place.project : ''} agent={to.agent} model={known?.model} effort={known?.effort} onOpen={go}>{live?.since && !known?.asking && <Elapsed since={live.since} />}</Speaker>
    {request.why && <p className="desk-why">{request.why}</p>}
    {live?.say && <div className="desk-say"><Markdown text={live.say} assistantReply /></div>}
    <p className="desk-now" role="status">{known?.asking ? <><i className="desk-dot" aria-hidden="true" />아래 질문의 답을 기다리는 중</> : <><i className="chat-spin" aria-hidden="true" />{steps && <b>{steps.done}/{steps.total}{steps.now && ` ${steps.now}`}</b>}<span>{live?.doing || '시작하는 중'}</span></>}</p>
    <footer><button type="button" className="desk-act" onClick={go}>채팅 보기</button><button type="button" className="desk-act" onClick={() => act('desk/cancel', { id: request.id })}>중단</button>{!request.pr && <MoveTo {...{ state, request, act }} />}</footer>
  </article>;
}
// `follows`: the block above is the same chat's.
type RowProps = { state: DeskState; block: DeskBlock; follows: boolean; settings: Settings; act(action: string, input: object): void; onReply(chatId: string, quote?: string): void; onOpen: OpenChat; onDiff: OpenDiff; onLayout(layout: DiffLayoutChoice): void };
// What the user said: words, pictures, and until a chat is on it, one line on where it stands.
function Said({ state, request, follows, act, onOpen, quiet }: Pick<RowProps, 'state' | 'follows' | 'act' | 'onOpen'> & { request: DeskRequest; quiet: boolean }) {
  const { quote, words } = splitReply(request.text), status = statusOf(request), to = request.to, place = to && placeOf(state, to, request), waits = request.state === 'waiting' && !request.soon, open = ['choose', 'waiting', 'failed'].includes(request.state), picks = request.state === 'choose' ? (request.picks ?? []).flatMap(chatId => state.chats.find(chat => chat.chatId === chatId) ?? []) : [];
  const go = () => to?.chatId && to.agent && onOpen({ root: to.root, chatId: to.chatId, agent: to.agent, cwd: to.root });
  return <div className="desk-said" data-chat={to?.chatId} data-state={request.state}>
    {request.previews.length > 0 && <div className="chat-msg user"><div className="chat-user-images" style={{ '--cols': Math.min(3, request.previews.length) } as React.CSSProperties}>{request.previews.map((url, index) => <img key={index} src={url} alt="" />)}</div></div>}
    {request.text.trim() && <div className="chat-msg user"><div className="chat-bubble">{quote && <blockquote className="chat-quoted" title={quote}>{flatQuote(quote)}</blockquote>}{words}</div></div>}
    {!quiet && <div className="desk-meta">
      {!follows && to?.chatId && place!.title !== '새 채팅' && <button type="button" className="desk-place" title="채팅 보기" onClick={go}><b>{place!.title}</b></button>}
      <span className="desk-state" data-tone={status.tone} role="status">{status.tone === 'work' ? <i className="chat-spin" aria-hidden="true" /> : <i className="desk-dot" aria-hidden="true" />}{status.text}</span>
      <span className="desk-acts">
        {waits && <button type="button" className="desk-act" onClick={() => act('desk/now', { id: request.id })}>지금 보내기</button>}
        {picks.map(chat => <button key={chat.chatId} type="button" className="desk-act main desk-choice" title={chat.title} onClick={() => act('desk/move', { id: request.id, to: { chatId: chat.chatId } })}><span>{chat.title}</span></button>)}
        {(request.state === 'failed' || (request.state === 'stopped' && request.reason)) && to && !request.pr && <button type="button" className="desk-act" onClick={() => act('desk/now', { id: request.id })}>다시 보내기</button>}
        {open && !request.pr && <MoveTo {...{ state, request, act }} label={request.state !== 'choose' ? '옮기기' : picks.length ? '다른 채팅' : '채팅 고르기'} but={picks.map(chat => chat.chatId)} />}
        {(open || request.state === 'routing' || request.state === 'working') && <button type="button" className="desk-act" onClick={() => act('desk/cancel', { id: request.id })}>취소</button>}
      </span>
    </div>}
  </div>;
}

const Exchange = memo(function Exchange({ state, block, follows, settings, act, onReply, onOpen, onDiff, onLayout }: RowProps) {
  const { requests, answer } = block, last = requests.at(-1)!, works = last.state === 'working' && !!last.to?.chatId;
  // One line for the whole turn: the corrections in it share its fate.
  const said = requests.map(request => <Said key={request.id} {...{ state, request, follows, act, onOpen }} quiet={request !== last || !!answer || works} />);
  if (!answer) return <div className="desk-block">{said}{works && <Working {...{ state, follows, act, onOpen }} request={last} />}</div>;
  const to = answer.to!, place = placeOf(state, to), known = state.chats.find(chat => chat.chatId === to.chatId), status = statusOf(answer), plain = follows || same(requests[0].text, place.title);
  const go = () => to.agent && onOpen({ root: to.root, chatId: to.chatId!, agent: to.agent, cwd: to.root });
  const stuck = answer.state === 'done' && !!answer.note && answer.note.state !== 'merged' && !answer.note.telling;
  return <div className="desk-block">{said}<article className="desk-reply" data-chat={to.chatId} data-report={isReport(answer) || undefined} data-fresh={!answer.seen || undefined}>
    <Speaker place={plain ? undefined : place} project={severalProjects(state) ? place.project : ''} state={status.tone === 'done' ? undefined : status} why={answer.why} agent={to.agent} {...answer.ran ?? { model: known?.model, effort: known?.effort }} onOpen={go}><time>{clock(answer.endedAt!)}</time></Speaker>
    <ChatSurface key={known ? 'open' : 'closed'} source={known || to.projectId ? { projectId: known?.projectId ?? to.projectId!, chatId: to.chatId! } : null} settings={named(settings)} sendTo={`desk:${to.chatId}`}><Result request={answer} {...{ onDiff, settings, onLayout }} /></ChatSurface>
    <footer>{answer.state === 'failed' && !answer.pr && <><button type="button" className="desk-act main" onClick={() => act('desk/now', { id: answer.id })}>다시 보내기</button>{answer.limit && <button type="button" className="desk-act main" onClick={() => act('desk/move', { id: answer.id, to: { root: to.root } })}>새 채팅에서</button>}</>}{stuck && <button type="button" className="desk-act main" onClick={() => act('desk/land', { id: answer.id })}>다시 합치기</button>}<button type="button" className="desk-act" onClick={() => onReply(to.chatId!, excerptOf(answer.result!))}>답장</button><button type="button" className="desk-act" onClick={go}>채팅 보기</button></footer>
  </article></div>;
});

// The question or approval a chat waits on, as the chat itself shows it. Several: one at a time, the oldest first.
function Needs({ needs, settings, report, onOpen }: { needs: DeskNeed[]; settings: Settings; report(cause: unknown): void; onOpen: OpenChat }) {
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set()), [at, setAt] = useState(0);
  const list = needs.filter(item => !gone.has(item.approval.requestId)), index = Math.min(at, list.length - 1), need = list[index];
  if (!need) return null;
  const key = need.approval.requestId, target = { projectId: need.projectId, id: need.chatId };
  const send = (action: string, input: object) => { setGone(all => new Set(all).add(key)); void api(action, { ...target, ...input }).catch(cause => { setGone(all => { const next = new Set(all); next.delete(key); return next; }); report(cause); }).finally(() => void refreshDesk()); };
  return <section className="desk-need" aria-label="확인 필요">
    <header><span className="desk-brand" data-agent={need.agent}><Icon name={need.agent} size={13} /></span><button type="button" className="desk-place" title="채팅 보기" onClick={() => onOpen({ root: need.root, chatId: need.chatId, agent: need.agent, cwd: need.cwd })}><b>{need.title || '채팅'}</b></button>
      {list.length > 1 && <span className="desk-turns"><IconButton icon="chevronLeft" label="이전" disabled={index === 0} onClick={() => setAt(index - 1)} />{index + 1}/{list.length}<IconButton icon="chevronRight" label="다음" disabled={index === list.length - 1} onClick={() => setAt(index + 1)} /></span>}</header>
    <CwdContext.Provider value={need.cwd}><ChatSurface source={{ projectId: need.projectId, chatId: need.chatId }} settings={named(settings)} sendTo={`desk:${need.chatId}`}>
      <ApprovalCard key={key} approval={{ ...need.approval, suggestions: need.approval.suggestions ?? [] }} modes={need.modes} settings={settings} claude={need.agent === 'claude'} autoMode={need.modes.includes('auto') && need.permissionMode !== 'auto' ? need.agent === 'claude' ? 'now' : need.agent === 'codex' ? 'nextTurn' : undefined : undefined}
        onAnswer={(allow, always, answers, extra) => send('chat/approve', { requestId: key, allow, always, answers, ...extra })} onInterrupt={() => send('chat/interrupt', {})} />
    </ChatSurface></CwdContext.Provider>
  </section>;
}

// The finished work the user's folder does not have yet: one line over the composer, the only place it is taken from.
function Ready({ root, bundle, name, busy, bringing, failed, pull, onBring, report }: { root: string; bundle: DeskBundle; name: string; busy: boolean; bringing: boolean; failed?: { code: string; message: string }; pull(action: string, root: string): void; onBring(root: string): void; report(cause: unknown): void }) {
  const more: Record<string, () => void> = {
    pr: () => pull('desk/bundle/pr', root),
    // The folder as the PC's file manager shows it, to try the result before taking it.
    folder: () => void api<{ id: string }>('project/open', { path: root }).then(project => api('ide/open', { projectId: project.id, ide: 'files', path: bundle.path })).catch(report),
    retire: () => void deskCall('desk/bundle/retire', { root }).catch(report),
  };
  const conflict = failed?.code === 'MERGE_CONFLICT', count = bundle.merged.length;
  return <div className="desk-ready" data-failed={!!failed || undefined}>
    <Icon name={failed ? 'alert' : 'check'} size={14} /><p title={bundle.merged.map(item => item.title).join('\n')} role={failed ? 'alert' : undefined}>{failed ? failed.message : `${name || '내 폴더'}에 아직 없는 작업 ${count}건`}</p>
    <Dropdown className="desk-pick" label="가져오지 않고 할 일" labelOnlyTip placeholder="다른 방법" value="" onChange={key => more[key]()} options={[{ value: 'pr', label: 'PR 만들기' }, ...isRemote ? [] : [{ value: 'folder', label: '결과 폴더 열기' }], { value: 'retire', label: '다음 작업부터 따로 모으기' }]} />
    {conflict ? <button type="button" className="desk-act main" disabled={busy} onClick={() => pull('desk/bundle/settle', root)}>{busy ? '정리하는 중' : 'AI에게 정리 맡기기'}</button>
      : canBring && <button type="button" className="desk-act main" disabled={bringing || busy} onClick={() => onBring(root)}>{bringing ? '가져오는 중' : busy ? 'PR 만드는 중' : '가져오기'}</button>}
  </div>;
}

// The chats beside it, two lines each: which one, and what it runs on, how full it is, what it cost.
const FEW = 5;
function Board({ shown, state, report, onReply, onOpen }: { shown: boolean; state: DeskState; report(cause: unknown): void; onReply(chatId: string): void; onOpen: OpenChat }) {
  const chats = useMemo(() => boardOf(state), [state]), [all, setAll] = useState(false), several = severalProjects(state), busy = chats.filter(chat => chat.working || chat.asking).length, few = Math.max(FEW, busy), list = all ? chats : chats.slice(0, few);
  return <>
    {chats.length > 0 && <><h3>채팅</h3><ul>{list.map(chat => <li key={chat.chatId} data-state={chat.asking ? 'ask' : undefined}>
      <button type="button" title="채팅 보기" onClick={() => onOpen({ root: chat.root, chatId: chat.chatId, agent: chat.agent, cwd: chat.root })}>
        <span className="desk-chat-name desk-brand" data-agent={chat.agent}><Icon name={chat.agent} size={13} /><b>{chat.title || '채팅'}</b>{several && <small>{chat.project}</small>}{chat.asking ? <em>답을 기다림</em> : chat.working && <i className="chat-spin" aria-label="일하는 중" />}</span>
        <span className="desk-chat-info"><RunsOn agent={chat.agent} model={chat.model} effort={chat.effort} brief /><Load chat={chat} /></span></button>
      <IconButton icon="chat" label="여기로 말하기" onClick={() => onReply(chat.chatId)} /></li>)}</ul>
      {chats.length > few && <button type="button" className="desk-act desk-all" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? '접기' : `모두 보기 ${chats.length}`}</button>}</>}
    <Plans on={shown} chats={state.chats} />
    {state.requests.some(item => ['done', 'failed', 'stopped'].includes(item.state)) && <button type="button" className="desk-act desk-clear" onClick={() => void deskCall('desk/clear').catch(report)}>끝난 요청 비우기</button>}
  </>;
}

type Props = { active: boolean; state: DeskState | null; error: string; settings: Settings; hub: Hub; setSettings(next: (previous: Settings) => Settings): void; onOpenSettings(agent?: ChatAgent): void; onOpenFile(folder: string, file: string, location: { line?: number; column?: number }): Promise<void>; report(cause: unknown): void; onOpen: OpenChat; onDiff(root: string, spec: string): void; onRead(chats: string[]): void; onMenu(): void; headerTools?: ReactNode };
export function DeskView({ active, state, error, settings, setSettings, hub, onOpenSettings, onOpenFile, report, onOpen: onTab, onDiff: onEditor, onRead, onMenu, headerTools }: Props) {
  const mobile = useMobile(), [text, setText] = useState(() => { try { return localStorage.getItem(DRAFT) ?? ''; } catch { return ''; } }), [images, setImages] = useState<Picture[]>([]), [target, setTarget] = useState('auto'), [quote, setQuote] = useState(''), [side, setSide] = useState(false), [atEnd, setAtEnd] = useState(true), [bringing, setBringing] = useState(''), [making, setMaking] = useState(''), [failed, setFailed] = useState<Record<string, { code: string; message: string }>>({});
  const talk = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), file = useRef<HTMLInputElement>(null), scroller = useRef<HTMLDivElement>(null), stick = useRef(true);
  useEffect(() => { const timer = setTimeout(() => { try { if (text) localStorage.setItem(DRAFT, text); else localStorage.removeItem(DRAFT); } catch { /* private mode */ } }, 300); return () => clearTimeout(timer); }, [text]);
  const act = useCallback((action: string, input: object) => { void deskCall(action, input).then(item => { if (item?.id) putRequest(item); }).catch(report); }, [report]);
  // To a chat; `words`: what of it is replied to, over the input until it is sent.
  const reply = useCallback((chatId: string, words = '') => { setTarget(chatId ? `c:${chatId}` : 'auto'); setQuote(words); setSide(false); box.current?.focus(); }, []), unreply = useCallback(() => { setTarget('auto'); setQuote(''); box.current?.focus(); }, []);
  // Everything ready in the project goes together; more than one is listed first.
  const latest = useRef(state); latest.current = state;
  const bring = useCallback(async (root: string) => {
    const ready = latest.current?.bundles[root]?.merged ?? [];
    if (ready.length > 1 && !await askConfirm(`작업 ${ready.length}건을 내 폴더로 가져올까요?`, ready.map(item => `- ${item.title}`).join('\n'), '가져오기')) return;
    setBringing(root); setFailed(({ [root]: _old, ...rest }) => rest);
    await deskCall('desk/bundle/bring', { root }).catch(cause => { setFailed(all => ({ ...all, [root]: { code: (cause as { code?: string }).code ?? '', message: cause instanceof Error ? cause.message : '가져오지 못했습니다.' } })); });
    setBringing('');
  }, []);
  const pull = (action: string, root: string) => { setMaking(root); void api(action, { root }).catch(report).finally(() => { setMaking(''); void refreshDesk(); }); };
  const busyPr = (root: string) => making === root || !!state?.requests.some(item => item.pr && item.state === 'working' && item.to?.root === root);
  const attach = async (files: File[]) => {
    const usable = files.map(chatImageFile).filter((item): item is File => !!item).slice(0, MAX_CHAT_IMAGES - images.length);
    if (usable.length < files.length) report(new Error(`이미지는 ${MAX_CHAT_IMAGES}장까지, PNG, JPEG, GIF, WebP만 보낼 수 있습니다.`));
    for (const item of usable) try { const ready = await prepareChatImage(item, isRemote ? REMOTE_IMAGE_BYTES : undefined); setImages(list => list.length < MAX_CHAT_IMAGES ? [...list, ready] : list); } catch (cause) { report(cause); }
  };
  const send = useCallback(async (words: string, pictures: Picture[], where: string) => {
    if (!words.trim() && !pictures.length) return;
    stick.current = true;
    const previews = (await Promise.all(pictures.map(item => chatThumbnail(item.url)))).filter((url): url is string => !!url), to = targetInput(where);
    putRequest(await deskCall('desk/send', { text: words, images: pictures.map(({ mime, data }) => ({ mime, data })), previews, ...(to && { to }) }));
  }, []);
  // What was typed is given back when it could not be handed over.
  const submit = () => { const kept = { text, images, target, quote }; if (!text.trim() && !images.length) return; setText(''); setImages([]); setTarget('auto'); setQuote(''); void send(quote ? withReply(quote, text.trim() || '(이미지)') : text, images, target).catch(cause => { setText(now => now ? `${kept.text}\n${now}` : kept.text); setImages(kept.images); setTarget(kept.target); setQuote(kept.quote); report(cause); }); };
  // A form in an answer: its choice goes back to the chat that asked.
  useEffect(() => {
    if (!active) return;
    const on = (fill: boolean) => (event: Event) => {
      const detail = (event as CustomEvent<{ chatId: string; text: string; claimed?: boolean; sent?(ok: boolean): void }>).detail;
      if (detail.claimed || !detail.chatId.startsWith('desk:')) return;
      detail.claimed = true; const where = `c:${detail.chatId.slice(5)}`;
      if (fill) { setText(detail.text); setTarget(where); setQuote(''); box.current?.focus(); detail.sent?.(true); }
      else void send(detail.text, [], where).then(() => detail.sent?.(true), cause => { detail.sent?.(false); report(cause); });
    };
    const fill = on(true), go = on(false);
    addEventListener('ade:ui-prefill', fill); addEventListener('ade:ui-send', go);
    return () => { removeEventListener('ade:ui-prefill', fill); removeEventListener('ade:ui-send', go); };
  }, [active, send, report]);
  // ---- beside the conversation ----
  const root = useRef<HTMLElement>(null), [narrow, setNarrow] = useState(false), [peek, setPeek] = useState<PeekAt[]>([]), shown = peek.at(-1), held = useRef<{ block: Element; top: number } | null>(null);
  useEffect(() => { const element = root.current; if (!element) return; const observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width) setNarrow(entry.contentRect.width <= 900); }); observer.observe(element); return () => observer.disconnect(); }, []);
  // The conversation gets narrower beside it: what the user was reading stays where it was.
  const show = useCallback((next: PeekAt[]) => {
    const view = scroller.current, top = view?.getBoundingClientRect().top ?? 0, block = document.activeElement?.closest('.desk-block') ?? [...view?.querySelectorAll('.desk-block') ?? []].find(item => item.getBoundingClientRect().bottom > top + 40);
    held.current = block ? { block, top: block.getBoundingClientRect().top } : null; setPeek(next); setSide(false);
  }, []);
  useLayoutEffect(() => { const from = held.current, view = scroller.current; held.current = null; if (from && view && !stick.current) view.scrollTop += from.block.getBoundingClientRect().top - from.top; }, [peek]);
  const onOpen = useCallback<OpenChat>(({ root: folder, chatId, agent, cwd }) => {
    if (isRemote && !can('desk/view')) return onTab({ root: folder, chatId, agent, cwd });
    const now = latest.current; if (!now) return;
    show([{ kind: 'chat', root: folder, chatId, agent, ...placeOf(now, { root: folder, chatId }) }]);
  }, [show, onTab]);
  const onDiff = useCallback<OpenDiff>((request, index) => {
    const changes = request.note!.changes!, folder = request.to!.root;
    show([{ kind: 'diff', root: folder, title: latest.current ? projectName(latest.current, folder) : '', at: index, files: changes.files.map(file => ({ spec: `diff:${changes.from}..${changes.to}:${file.path}`, path: file.path, row: file })), more: changes.count - changes.files.length }]);
  }, [show]);
  const onLayout = useCallback((diffLayout: DiffLayoutChoice) => setSettings(previous => ({ ...previous, diffLayout })), [setSettings]);
  const toTab = (at: PeekAt) => at.kind === 'chat' ? onTab({ root: at.root, chatId: at.chatId, agent: at.agent, cwd: at.root }) : onEditor(at.root, at.files[at.at].spec);
  // Read beside the conversation is read: its tab loses the mark once an answer is in.
  const reading = active ? peek.find((item): item is PeekChat => item.kind === 'chat')?.chatId : undefined, still = !!reading && !state?.chats.find(chat => chat.chatId === reading)?.working;
  useEffect(() => { if (!reading || !still) return; const look = () => { if (document.hasFocus()) onRead([reading]); }; const timer = setTimeout(look, 1200); addEventListener('focus', look); return () => { clearTimeout(timer); removeEventListener('focus', look); }; }, [reading, still, onRead]);
  // The change card of the chat beside it opens here too, over that chat; the project's own workspace, out of sight, must not take it (capture: before it).
  const front = useRef<PeekChat | null>(null); front.current = active ? peek.find((item): item is PeekChat => item.kind === 'chat') ?? null : null;
  useEffect(() => {
    const open = (event: Event) => {
      const chat = front.current, detail = (event as CustomEvent<{ projectId: string; spec: string }>).detail, file = /^diff:[^:]*:([^\t]*)/.exec(detail?.spec ?? '')?.[1];
      if (!chat || !file) return;
      event.preventDefault(); event.stopImmediatePropagation();
      setPeek([chat, { kind: 'diff', root: chat.root, projectId: detail.projectId, title: chat.title, at: 0, files: [{ spec: detail.spec, path: file }] }]);
    };
    window.addEventListener(OPEN_DIFF_EVENT, open, true); return () => window.removeEventListener(OPEN_DIFF_EVENT, open, true);
  }, []);
  // A file, a link and a colour in an answer: this screen answers their clicks while it is in front.
  const [quick, setQuick] = useState<{ key: number; request: QuickRequest } | null>(null), here = useRef(active); here.current = active;
  const pick = useCallback((title: string, items: QuickItem[]) => new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title, items, resolve } }; })), []);
  useLinkChips(() => here.current, pick);
  useFileChips(() => here.current, target => { const now = latest.current, chat = now?.chats.find(item => item.chatId === target.chatId), to = chat ?? now?.requests.filter(item => item.to?.chatId === target.chatId).at(-1)?.to; return to?.projectId ? { projectId: to.projectId, chatId: target.chatId, root: to.root } : null; }, pick, report, onOpenFile);
  const env = useMemo<PeekEnv>(() => ({ hub, settings, setSettings, onOpenSettings, pick, report }), [hub, settings, setSettings, onOpenSettings, pick, report]);
  useLayoutEffect(() => { const element = box.current; if (!element) return; element.style.height = ''; element.style.height = `${Math.min(220, element.scrollHeight)}px`; }, [text, active, mobile]);
  const thread = useMemo(() => state ? blocksOf(state.requests) : [], [state]);
  useLayoutEffect(() => { const element = scroller.current; if (!active || !element) return; if (element.scrollHeight - element.clientHeight < 60) { stick.current = true; setAtEnd(true); } if (stick.current) element.scrollTop = element.scrollHeight; }, [thread, state?.needs.length, active]);
  // The conversation gets shorter as the composer or a question grows under it: its end stays in view.
  useEffect(() => { const element = scroller.current; if (!element) return; const observer = new ResizeObserver(() => { if (stick.current) element.scrollTop = element.scrollHeight; }); observer.observe(element); return () => observer.disconnect(); }, []);
  useEffect(() => { if (active && !mobile) box.current?.focus(); }, [active, mobile]);
  // Looked at: the end of the conversation, where new answers come, on screen while the window has the focus.
  const news = !atEnd && (state?.requests ?? []).some(item => item.result && !item.seen), unread = active && atEnd ? (state?.requests ?? []).filter(item => ['done', 'failed'].includes(item.state) && !item.seen) : [], fresh = unread.map(item => item.id).join(), from = [...new Set(unread.flatMap(item => item.to?.chatId ?? []))].join();
  useEffect(() => {
    if (!fresh) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => { clearTimeout(timer); if (document.hasFocus()) timer = setTimeout(() => { if (from) onRead(from.split(',')); void api('desk/seen', { ids: fresh.split(',') }).catch(() => {}); }, 1500); };
    look(); addEventListener('focus', look); return () => { clearTimeout(timer); removeEventListener('focus', look); };
  }, [fresh, from, onRead]);
  useLiveReading(active && !!state?.chats.some(chat => chat.working));
  useReplyEscape(active && !!quote, { pane: root, box, except: '.desk-peek', cancel: unreply });
  const heading = <h2 className="desk-title"><Icon name="hub" size={16} /><span>오케스트레이터</span><small>V2</small></h2>, busy = state?.chats.filter(chat => chat.working || chat.asking).length ?? 0, ready = Object.entries(state?.bundles ?? {}).filter(([, bundle]) => bundle.merged.length), beside = !!state && state.chats.length > 0;
  const sideButton = <button type="button" className="desk-side-toggle" aria-expanded={side} onClick={() => setSide(value => !value)}><Icon name="layers" size={14} />{busy ? `일하는 채팅 ${busy}` : `채팅 ${state?.chats.length}`}</button>;
  const options = state ? [{ value: 'auto', label: '자동 배정', icon: 'hub' }, ...targetOptions(state).map((item, index) => index ? item : { ...item, divider: true })] : [{ value: 'auto', label: '자동 배정', icon: 'hub' }];
  // The words said before, with the arrow keys in an empty box (as in a chat).
  const recall = (step: 1 | -1) => {
    const said = (state?.requests ?? []).filter(item => item.text.trim() && !item.pr).map(item => splitReply(item.text).words), at = text ? said.lastIndexOf(text) : said.length, next = text && at < 0 ? -1 : at + step;
    if (next < 0 || (at === said.length && step > 0)) return false;
    setText(said[next] ?? ''); return true;
  };
  return <section ref={root} className="desk-view" hidden={!active} aria-label="오케스트레이터 V2" data-feedback-region="오케스트레이터 V2" style={{ '--agent': 'var(--accent)' } as React.CSSProperties}>
    {mobile ? <header className="desk-top phone"><IconButton icon="panelLeft" className="bar-icon mobile-menu" label="프로젝트 목록" tip="header" onClick={onMenu} />{heading}{headerTools}</header>
      : <header className="tabbar desk-top" data-feedback-region="상단 바">{heading}<span className="drag-space" />{headerTools}</header>}
    <div className="desk-body" data-peek={!!shown || undefined}>
      <div className="desk-main">
        {beside && sideButton}
        <ChatQuote thread={talk} scroller={scroller} enabled={active} onReply={(words, from) => { reply(from?.closest<HTMLElement>('[data-chat]')?.dataset.chat ?? '', words); }} />
        <div className="chat-scroll desk-scroll" ref={scroller} onScroll={event => { const element = event.currentTarget; stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60; setAtEnd(stick.current); }}>
          {!state ? <p className="desk-none desk-load" role="status">{error || '불러오는 중…'}</p>
            : !thread.length ? <div className="chat-empty desk-empty"><h2>무엇을 할까요?</h2><p className="chat-empty-hint">말하면 맞는 채팅에 맡기고, 결과와 질문을 여기로 모읍니다.</p></div>
            : <div className="chat-thread desk-thread" ref={talk}>{thread.map((block, index) => <Exchange key={block.key} {...{ state, block, settings, act, onOpen, onDiff, onLayout }} follows={sameChat(thread[index - 1], block)} onReply={reply} />)}</div>}
        </div>
        <div className="desk-dock">
          {!atEnd && thread.length > 0 && <button type="button" className="chat-jump" data-news={news || undefined} aria-label={news ? '새 답 보기' : '맨 아래로 이동'} title={news ? '새 답 보기' : '맨 아래로'} onClick={() => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight; }}><Icon name="arrowDown" size={16} />{news && '새 답'}</button>}
          {state && <Needs needs={state.needs} settings={settings} report={report} onOpen={onOpen} />}
          {state && !state.needs.length && ready.length > 0 && <div className="desk-readies">{ready.map(([root, bundle]) => <Ready key={root} {...{ root, bundle, pull, report }} name={severalProjects(state) ? projectName(state, root) : ''} busy={busyPr(root)} bringing={bringing === root} failed={failed[root]} onBring={folder => void bring(folder)} />)}</div>}
          <form className="chat-composer" onSubmit={event => { event.preventDefault(); submit(); }}
            onDragOver={event => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); }} onDrop={event => { const files = [...event.dataTransfer.files]; if (files.length) { event.preventDefault(); void attach(files); } }}>
            {images.length > 0 && <div className="desk-pictures">{images.map((item, index) => <span key={index}><img src={item.url} alt={`첨부 ${index + 1}`} /><button type="button" aria-label="첨부 빼기" onClick={() => setImages(list => list.filter((_, at) => at !== index))}><Icon name="x" size={11} /></button></span>)}</div>}
            {quote && state && <ReplyBar quote={quote} to={target === 'auto' ? undefined : chatTitle(state, { root: '', chatId: target.slice(2) })} onCancel={unreply} />}
            <div className="chat-input-row"><div className="chat-input-field"><textarea ref={box} rows={1} aria-label="오케스트레이터에게 말하기" value={text} placeholder={quote ? '답장 쓰기' : target === 'auto' ? '할 일, 고칠 것, 바꿀 것을 말하세요' : '이 채팅에 보낼 말'} onChange={event => setText(event.target.value)}
              onPaste={event => { const files = [...event.clipboardData.files].filter(item => item.type.startsWith('image/')); if (files.length) { event.preventDefault(); void attach(files); } }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') { event.preventDefault(); if (target !== 'auto') setTarget('auto'); else event.currentTarget.blur(); return; }
                const mod = event.metaKey || event.ctrlKey;
                if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !mod && !event.shiftKey && !event.altKey && recall(event.key === 'ArrowUp' ? -1 : 1)) { event.preventDefault(); return; }
                if (event.key === 'Enter' && !event.shiftKey && !event.altKey && (settings.chatSendKey === 'mod-enter' || isMobile() ? mod : true)) { event.preventDefault(); if (!event.repeat) submit(); }
              }} /></div></div>
            <div className="chat-foot">
              <button type="button" className="chat-attach" title="이미지 첨부" aria-label="이미지 첨부" onClick={() => file.current?.click()}><Icon name="plus" size={16} /></button>
              <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={event => { const files = [...event.target.files ?? []]; event.target.value = ''; if (files.length) void attach(files); }} />
              {!quote && <><Dropdown className="desk-target" label="받을 채팅" labelOnlyTip value={options.some(item => item.value === target) ? target : 'auto'} options={options} onChange={setTarget} />{target !== 'auto' && <IconButton icon="x" label="자동 배정으로" className="desk-untarget" onClick={unreply} />}</>}
              <span className="drag-space" />
              <button type="submit" className="chat-send" title="보내기" aria-label="보내기" disabled={!state || (!text.trim() && !images.length)}><Icon name="arrowUp" size={16} /></button>
            </div>
          </form>
        </div>
      </div>
      {shown && <Peek at={shown} active={active} env={env} onPick={index => setPeek(list => list.map((item, at) => at === list.length - 1 && item.kind === 'diff' ? { ...item, at: index } : item))} onBack={peek.length > 1 ? () => setPeek(list => list.slice(0, -1)) : undefined} onClose={() => show([])} onTab={toTab} />}
      {side && <button type="button" className="desk-scrim" aria-label="채팅 목록 닫기" onClick={() => setSide(false)} />}
      {beside && <aside className="desk-side" data-open={side || undefined} aria-label="채팅 목록"><Board shown={active && (side || !narrow)} {...{ state, report, onOpen }} onReply={reply} /></aside>}
    </div>
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section>;
}
