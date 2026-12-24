// The desk's screen (docs/DESK.md): one conversation with every chat. What the user says is handed to a chat of theirs (or a new one), and what the chats
// answer and ask comes back here. The chats stay ordinary tabs in the sidebar.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type ChatAgent } from '../api';
import { ApprovalCard, CwdContext } from '../ChatPane';
import { ChatSurface } from '../ChatSurface';
import { Collapse } from '../Collapse';
import { chatImageFile } from '../clipboard-image';
import type { Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import { MAX_CHAT_IMAGES, REMOTE_IMAGE_BYTES, chatThumbnail, prepareChatImage } from '../image-fit';
import { Markdown } from '../Markdown';
import { isMobile, useMobile } from '../mobile';
import { askConfirm } from '../scheduler/RunControl';
import { FileRow } from '../TurnChanges';
import { can, isRemote } from '../transport';
import { Dropdown } from '../views';
import { deskCall, putRequest, refreshDesk, type DeskBundle, type DeskChat, type DeskNeed, type DeskRequest, type DeskState } from './store';
import { blocksOf, boardOf, placeOf, projectName, same, statusOf, targetInput, targetOptions, type DeskBlock } from './thread';
import './desk.css';

const DRAFT = 'ade-desk-draft';
// A device whose PC lets it: an older remote plugin does not know the action.
const canBring = !isRemote || can('desk/bundle/bring');
// A file is called by its name here, whatever the chats show: its path is one inside a folder the user never opened.
const named = (settings: Settings): Settings => ({ ...settings, chatFileChipLabel: 'name' });
const clock = (at: number) => { const day = new Date(at), today = day.toDateString() === new Date().toDateString(); return `${today ? '' : `${day.getMonth() + 1}월 ${day.getDate()}일 `}${String(day.getHours()).padStart(2, '0')}:${String(day.getMinutes()).padStart(2, '0')}`; };
type OpenChat = (chat: { root: string; chatId: string; agent: ChatAgent; cwd: string }) => void;
type OpenDiff = (root: string, spec: string) => void;
type Picture = { mime: string; data: string; url: string };

// An answer: cut when it is long, whole on a press.
function Answer({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null), [long, setLong] = useState(false), [open, setOpen] = useState(false);
  useLayoutEffect(() => { const element = body.current; if (!element) return; const measure = () => setLong(element.scrollHeight > 380); measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect(); }, []);
  return <div className="desk-answer" data-cut={(long && !open) || undefined}><div className="desk-answer-body"><div ref={body}>{children}</div></div>
    {long && <button type="button" className="desk-more" aria-expanded={open} onClick={() => setOpen(value => !value)}><Icon name="chevronDown" size={13} />{open ? '접기' : '더 보기'}</button>}</div>;
}

type RowProps = { state: DeskState; block: DeskBlock; settings: Settings; act(action: string, input: object): void; onReply(chatId: string): void; onOpen: OpenChat; onDiff: OpenDiff; onBring(root: string): void; bringing: boolean };
// What the user said: words, pictures, and one line on where it stands. Answered, that line is the answer's own head.
function Said({ state, request, act, onOpen, quiet }: Pick<RowProps, 'state' | 'act' | 'onOpen'> & { request: DeskRequest; quiet: boolean }) {
  const status = statusOf(request, state.chats.some(chat => chat.asking && chat.chatId === request.to?.chatId)), place = request.to && placeOf(state, request.to, request), open = ['choose', 'waiting', 'working', 'failed'].includes(request.state), guess = request.alt && request.alt !== request.to?.chatId ? request.alt : undefined, waits = request.state === 'waiting' && !request.soon;
  const go = () => request.to?.chatId && request.to.agent && onOpen({ root: request.to.root, chatId: request.to.chatId, agent: request.to.agent, cwd: request.to.root });
  return <div className="desk-said" data-state={request.state}>
    {request.previews.length > 0 && <div className="chat-msg user"><div className="chat-user-images" style={{ '--cols': Math.min(3, request.previews.length) } as React.CSSProperties}>{request.previews.map((url, index) => <img key={index} src={url} alt="" />)}</div></div>}
    {request.text.trim() && <div className="chat-msg user"><div className="chat-bubble">{request.text}</div></div>}
    {!quiet && <div className="desk-meta">
      <span className="desk-state" data-tone={status.tone} role="status">{status.tone === 'work' ? <i className="chat-spin" aria-hidden="true" /> : <i className="desk-dot" aria-hidden="true" />}{status.text}</span>
      {place && (request.to?.chatId ? <button type="button" className="desk-place" title="채팅 열기" onClick={go}><b>{place.title}</b><span>{place.project}</span></button> : <span className="desk-place"><b>{place.title}</b><span>{place.project}</span></span>)}
      <span className="desk-acts">
        {waits && <button type="button" className="desk-act" onClick={() => act('desk/now', { id: request.id })}>지금 보내기</button>}
        {waits && !request.to?.fresh && <button type="button" className="desk-act" onClick={() => act('desk/move', { id: request.id, to: { root: request.to!.root } })}>새 채팅에서</button>}
        {(request.state === 'failed' || (request.state === 'stopped' && request.reason)) && request.to && !request.pr && <button type="button" className="desk-act" onClick={() => act('desk/now', { id: request.id })}>다시 보내기</button>}
        {open && !request.pr && <Dropdown className="desk-pick" label={request.state === 'choose' ? '맡길 채팅' : '다른 채팅으로 옮기기'} labelOnlyTip placeholder={request.state === 'choose' ? '채팅 고르기' : '옮기기'} value="" options={targetOptions(state, guess).filter(item => item.value !== `c:${request.to?.chatId}`)} onChange={value => act('desk/move', { id: request.id, to: targetInput(value) })} />}
        {(open || request.state === 'routing') && <button type="button" className="desk-act" onClick={() => act('desk/cancel', { id: request.id })}>{request.state === 'working' ? '중단' : '취소'}</button>}
      </span>
    </div>}
  </div>;
}

// The files a request changed, and whether the user's own folder has them yet.
function Changed({ request, onDiff, onBring, bringing }: Pick<RowProps, 'onDiff' | 'onBring' | 'bringing'> & { request: DeskRequest }) {
  const note = request.note!, changes = note.changes!, root = request.to!.root, [open, setOpen] = useState(false);
  return <div className="tc-card desk-changed" data-open={open || undefined}>
    <div className="desk-changed-head">
      <button type="button" className="tc-head" aria-expanded={open} onClick={() => setOpen(value => !value)}><Icon name="diff" size={14} /><strong>바뀐 파일 {changes.count}개</strong>
        <span className="tc-counts">{changes.add ? <ins>+{changes.add}</ins> : null}{changes.del ? <del>−{changes.del}</del> : null}</span><Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} /></button>
      {note.brought ? <span className="desk-here"><Icon name="check" size={13} />내 폴더에 있음</span> : canBring && <button type="button" className="desk-act main" disabled={bringing} onClick={() => onBring(root)}>{bringing ? '가져오는 중' : '내 폴더로 가져오기'}</button>}
    </div>
    <Collapse open={open}><div className="tc-files">{changes.files.map(file => <FileRow key={file.path} file={file} tip="바뀐 내용 보기" onOpen={() => onDiff(root, `diff:${changes.from}..${changes.to}:${file.path}`)} />)}{changes.count > changes.files.length && <p className="tc-more">외 {changes.count - changes.files.length}개 파일</p>}</div></Collapse>
  </div>;
}

const Exchange = memo(function Exchange({ state, block, settings, act, onReply, onOpen, onDiff, onBring, bringing }: RowProps) {
  const { requests, answer } = block, last = requests.at(-1)!;
  // One line for the whole turn: the corrections in it share its fate.
  const said = requests.map(request => <Said key={request.id} {...{ state, request, act, onOpen }} quiet={request !== last || !!answer} />);
  if (!answer) return <div className="desk-block">{said}</div>;
  const to = answer.to!, place = placeOf(state, to), known = state.chats.find(chat => chat.chatId === to.chatId), status = statusOf(answer), titled = !same(requests[0].text, place.title);
  const go = () => to.agent && onOpen({ root: to.root, chatId: to.chatId!, agent: to.agent, cwd: to.root });
  const stuck = answer.state === 'done' && !!answer.note && answer.note.state !== 'merged' && !answer.note.telling;
  return <div className="desk-block">{said}<article className="desk-reply" data-fresh={!answer.seen || undefined}>
    <header><Icon name={to.agent ?? 'chat'} size={14} />{titled && <b>{place.title}</b>}<span>{place.project}</span><span className="desk-state" data-tone={status.tone} role="status"><i className="desk-dot" aria-hidden="true" />{status.text}</span><time>{clock(answer.endedAt!)}</time></header>
    <ChatSurface source={known || to.projectId ? { projectId: known?.projectId ?? to.projectId!, chatId: to.chatId! } : null} settings={named(settings)} sendTo={`desk:${to.chatId}`}><Answer><Markdown text={answer.result!} assistantReply /></Answer></ChatSurface>
    {answer.note?.state === 'merged' && !!answer.note.changes?.count && <Changed request={answer} {...{ onDiff, onBring, bringing }} />}
    <footer>{stuck && <button type="button" className="desk-act" onClick={() => act('desk/land', { id: answer.id })}><Icon name="refresh" size={13} />다시 모으기</button>}<button type="button" className="desk-act" onClick={() => onReply(to.chatId!)}><Icon name="chat" size={13} />답장</button><button type="button" className="desk-act" onClick={go}><Icon name="externalLink" size={13} />채팅 열기</button></footer>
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
    <header><Icon name={need.agent} size={14} /><button type="button" className="desk-place" title="채팅 열기" onClick={() => onOpen({ root: need.root, chatId: need.chatId, agent: need.agent, cwd: need.cwd })}><b>{need.title || '채팅'}</b><span>{need.project}</span></button>
      {list.length > 1 && <span className="desk-turns"><IconButton icon="chevronLeft" label="이전" disabled={index === 0} onClick={() => setAt(index - 1)} />{index + 1}/{list.length}<IconButton icon="chevronRight" label="다음" disabled={index === list.length - 1} onClick={() => setAt(index + 1)} /></span>}</header>
    <CwdContext.Provider value={need.cwd}><ChatSurface source={{ projectId: need.projectId, chatId: need.chatId }} settings={named(settings)} sendTo={`desk:${need.chatId}`}>
      <ApprovalCard key={key} approval={{ ...need.approval, suggestions: need.approval.suggestions ?? [] }} modes={need.modes} settings={settings} claude={need.agent === 'claude'} autoMode={need.modes.includes('auto') && need.permissionMode !== 'auto' ? need.agent === 'claude' ? 'now' : need.agent === 'codex' ? 'nextTurn' : undefined : undefined}
        onAnswer={(allow, always, answers, extra) => send('chat/approve', { requestId: key, allow, always, answers, ...extra })} onInterrupt={() => send('chat/interrupt', {})} />
    </ChatSurface></CwdContext.Provider>
  </section>;
}

// What the finished work of a project came to, and the two ways out of it: into the user's folder, or a pull request.
function Results({ root, bundle, name, busy, bringing, failed, pull, onBring, report }: { root: string; bundle: DeskBundle; name: string; busy: boolean; bringing: boolean; failed?: { code: string; message: string }; pull(action: string, root: string): void; onBring(root: string): void; report(cause: unknown): void }) {
  // The folder as the PC's file manager shows it, to try the result before taking it.
  const show = () => void api<{ id: string }>('project/open', { path: root }).then(project => api('ide/open', { projectId: project.id, ide: 'files', path: bundle.path })).catch(report);
  return <li className="desk-bundle">
    <p><b>{name}</b><small>작업 {bundle.merged.length}건</small></p>
    {failed && <p className="desk-refused" role="alert">{failed.message}</p>}
    <div className="desk-bundle-acts">
      {failed?.code === 'MERGE_CONFLICT' ? <button type="button" className="desk-act main" disabled={busy} onClick={() => pull('desk/bundle/settle', root)}>{busy ? '정리하는 중' : 'AI에게 정리 맡기기'}</button>
        : canBring && <button type="button" className="desk-act main" disabled={bringing} onClick={() => onBring(root)}>{bringing ? '가져오는 중' : '내 폴더로 가져오기'}</button>}
      <button type="button" className="desk-act main" disabled={busy} onClick={() => pull('desk/bundle/pr', root)}>PR 만들기</button>
    </div>
    <details><summary><Icon name="chevronRight" size={13} />자세히</summary><ol>{bundle.merged.map((item, index) => <li key={index}>{item.title}</li>)}</ol><code>{bundle.branch}</code>
      <div>{!isRemote && <button type="button" className="desk-act" onClick={show}>결과 폴더 열기</button>}<button type="button" className="desk-act" onClick={() => void deskCall('desk/bundle/retire', { root }).catch(report)}>다음 작업부터 따로 모으기</button></div></details>
  </li>;
}

type BoardProps = { state: DeskState; act(action: string, input: object): void; report(cause: unknown): void; onReply(chatId: string): void; onOpen: OpenChat; onBring(root: string): void; bringing: string; failed: Record<string, { code: string; message: string }> };
function Board({ state, act, report, onReply, onOpen, onBring, bringing, failed }: BoardProps) {
  const { busy, rest, fresh } = useMemo(() => boardOf(state), [state]), [all, setAll] = useState(false), [making, setMaking] = useState(''), on = busy.filter(item => item.chat.working || item.chat.asking).length;
  const bundles = Object.entries(state.bundles).filter(([, bundle]) => bundle.merged.length), ended = state.requests.some(item => ['done', 'failed', 'stopped'].includes(item.state));
  const open = (chat: DeskChat) => onOpen({ root: chat.root, chatId: chat.chatId, agent: chat.agent, cwd: chat.root });
  const row = (chat: DeskChat, waiting: DeskRequest[] = []) => <li key={chat.chatId} data-state={chat.asking ? 'ask' : chat.working ? 'work' : undefined}>
    <div className="desk-chat"><button type="button" onClick={() => open(chat)} title="채팅 열기"><span className="desk-chat-name">{chat.working ? <i className="chat-spin" aria-hidden="true" /> : <Icon name={chat.agent} size={13} />}<b>{chat.title || '채팅'}</b></span><small>{chat.project}{chat.asking ? <em>답을 기다림</em> : null}</small>{(chat.working || chat.asking) && chat.doing && !same(chat.doing, chat.title) && <span className="desk-doing">{chat.doing}</span>}</button>
      <IconButton icon="chat" label="여기로 말하기" onClick={() => onReply(chat.chatId)} /></div>
    {waiting.map(item => <Waiting key={item.id} item={item} act={act} />)}
  </li>;
  const busyPr = (root: string) => making === root || state.requests.some(item => item.pr && item.state === 'working' && item.to?.root === root);
  const pull = (action: string, root: string) => { setMaking(root); void api(action, { root }).catch(report).finally(() => { setMaking(''); void refreshDesk(); }); };
  return <>
    <h3>일하는 채팅{on > 0 && <small>{on}</small>}</h3>
    {busy.length || fresh.length ? <ul>{busy.map(item => row(item.chat, item.waiting))}{fresh.length > 0 && <li><div className="desk-chat"><span className="desk-chat-name"><Icon name="clock" size={13} /><b>차례를 기다림</b></span></div>{fresh.map(item => <Waiting key={item.id} item={item} act={act} where={projectName(state, item.to!.root)} />)}</li>}</ul> : <p className="desk-none">지금 일하는 채팅이 없습니다.</p>}
    {bundles.length > 0 && <><h3>모인 결과<small>아직 내 폴더에 없음</small></h3><ul>{bundles.map(([root, bundle]) => <Results key={root} {...{ root, bundle, pull, onBring, report }} name={projectName(state, root)} busy={busyPr(root)} bringing={bringing === root} failed={failed[root]} />)}</ul></>}
    {rest.length > 0 && <><h3><button type="button" aria-expanded={all} onClick={() => setAll(value => !value)}><Icon name={all ? 'chevronDown' : 'chevronRight'} size={13} />쉬는 채팅<small>{rest.length}</small></button></h3>{all && <ul>{rest.map(chat => row(chat))}</ul>}</>}
    {ended && <button type="button" className="desk-act desk-clear" onClick={() => void deskCall('desk/clear').catch(report)}>끝난 요청 비우기</button>}
  </>;
}
const Waiting = ({ item, act, where }: { item: DeskRequest; act(action: string, input: object): void; where?: string }) => <div className="desk-wait"><Icon name="clock" size={12} /><span title={item.text}>{item.text}{where && <small>{where}</small>}</span><IconButton icon="arrowUp" label="지금 보내기" onClick={() => act('desk/now', { id: item.id })} /><IconButton icon="x" label="취소" onClick={() => act('desk/cancel', { id: item.id })} /></div>;

type Props = { active: boolean; state: DeskState | null; error: string; settings: Settings; report(cause: unknown): void; onOpen: OpenChat; onDiff: OpenDiff; onRead(chats: string[]): void; onMenu(): void; headerTools?: ReactNode };
export function DeskView({ active, state, error, settings, report, onOpen, onDiff, onRead, onMenu, headerTools }: Props) {
  const mobile = useMobile(), [text, setText] = useState(() => { try { return localStorage.getItem(DRAFT) ?? ''; } catch { return ''; } }), [images, setImages] = useState<Picture[]>([]), [target, setTarget] = useState('auto'), [side, setSide] = useState(false), [atEnd, setAtEnd] = useState(true), [bringing, setBringing] = useState(''), [failed, setFailed] = useState<Record<string, { code: string; message: string }>>({});
  const box = useRef<HTMLTextAreaElement>(null), file = useRef<HTMLInputElement>(null), scroller = useRef<HTMLDivElement>(null), stick = useRef(true);
  useEffect(() => { const timer = setTimeout(() => { try { if (text) localStorage.setItem(DRAFT, text); else localStorage.removeItem(DRAFT); } catch { /* private mode */ } }, 300); return () => clearTimeout(timer); }, [text]);
  const act = useCallback((action: string, input: object) => { void deskCall(action, input).then(item => { if (item?.id) putRequest(item); }).catch(report); }, [report]);
  const reply = useCallback((chatId: string) => { setTarget(`c:${chatId}`); setSide(false); box.current?.focus(); }, []);
  // Everything ready in the project goes together: more than the one answer it was pressed on is said first.
  const latest = useRef(state); latest.current = state;
  const bring = useCallback(async (root: string, ask: boolean) => {
    const ready = latest.current?.bundles[root]?.merged ?? [];
    if (ask && ready.length > 1 && !await askConfirm(`모인 결과 ${ready.length}건을 모두 가져올까요?`, ready.map(item => `- ${item.title}`).join('\n'), '가져오기')) return;
    setBringing(root); setFailed(({ [root]: _old, ...rest }) => rest);
    await deskCall('desk/bundle/bring', { root }).catch(cause => { setFailed(all => ({ ...all, [root]: { code: (cause as { code?: string }).code ?? '', message: cause instanceof Error ? cause.message : '가져오지 못했습니다.' } })); setSide(true); });
    setBringing('');
  }, []);
  const bringHere = useCallback((root: string) => void bring(root, true), [bring]);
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
  const submit = () => { const kept = { text, images, target }; if (!text.trim() && !images.length) return; setText(''); setImages([]); setTarget('auto'); void send(text, images, target).catch(cause => { setText(now => now ? `${kept.text}\n${now}` : kept.text); setImages(kept.images); setTarget(kept.target); report(cause); }); };
  // A form in an answer: its choice goes back to the chat that asked.
  useEffect(() => {
    if (!active) return;
    const on = (fill: boolean) => (event: Event) => {
      const detail = (event as CustomEvent<{ chatId: string; text: string; claimed?: boolean; sent?(ok: boolean): void }>).detail;
      if (detail.claimed || !detail.chatId.startsWith('desk:')) return;
      detail.claimed = true; const where = `c:${detail.chatId.slice(5)}`;
      if (fill) { setText(detail.text); setTarget(where); box.current?.focus(); detail.sent?.(true); }
      else void send(detail.text, [], where).then(() => detail.sent?.(true), cause => { detail.sent?.(false); report(cause); });
    };
    const fill = on(true), go = on(false);
    addEventListener('ade:ui-prefill', fill); addEventListener('ade:ui-send', go);
    return () => { removeEventListener('ade:ui-prefill', fill); removeEventListener('ade:ui-send', go); };
  }, [active, send, report]);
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
  const heading = <h2 className="desk-title"><Icon name="hub" size={16} /><span>오케스트레이터</span><small>V2</small></h2>, busy = state?.chats.filter(chat => chat.working || chat.asking).length ?? 0, line = state?.requests.filter(item => item.state === 'waiting' && !item.soon).length ?? 0, ready = Object.values(state?.bundles ?? {}).reduce((sum, bundle) => sum + bundle.merged.length, 0);
  const sideButton = <button type="button" className="desk-side-toggle" aria-expanded={side} onClick={() => setSide(value => !value)}><Icon name="layers" size={14} />{[busy && `일하는 채팅 ${busy}`, line && `대기 ${line}`, ready && `모인 결과 ${ready}`].filter(Boolean).join(', ') || '채팅'}</button>;
  const options = state ? [{ value: 'auto', label: '자동 배정', icon: 'hub' }, ...targetOptions(state).map((item, index) => index ? item : { ...item, divider: true })] : [{ value: 'auto', label: '자동 배정', icon: 'hub' }];
  return <section className="desk-view" hidden={!active} aria-label="오케스트레이터 V2" data-feedback-region="오케스트레이터 V2" style={{ '--agent': 'var(--accent)' } as React.CSSProperties}>
    {mobile ? <header className="desk-top phone"><IconButton icon="panelLeft" className="bar-icon mobile-menu" label="프로젝트 목록" tip="header" onClick={onMenu} />{heading}{headerTools}</header>
      : <header className="tabbar desk-top" data-feedback-region="상단 바">{heading}<span className="drag-space" />{headerTools}</header>}
    <div className="desk-body">
      <div className="desk-main">
        {state && sideButton}
        <div className="chat-scroll desk-scroll" ref={scroller} onScroll={event => { const element = event.currentTarget; stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60; setAtEnd(stick.current); }}>
          {!state ? <p className="desk-none desk-load" role="status">{error || '불러오는 중…'}</p>
            : !thread.length ? <div className="chat-empty desk-empty"><h2>무엇을 할까요?</h2><p className="chat-empty-hint">말하면 맞는 채팅에 맡기고, 결과와 질문을 여기로 모읍니다.</p></div>
            : <div className="chat-thread desk-thread">{thread.map(block => <Exchange key={block.key} {...{ state, block, settings, act, onOpen, onDiff }} onReply={reply} onBring={bringHere} bringing={!!bringing && bringing === block.answer?.to?.root} />)}</div>}
        </div>
        <div className="desk-dock">
          {!atEnd && thread.length > 0 && <button type="button" className="chat-jump" data-news={news || undefined} aria-label={news ? '새 답 보기' : '맨 아래로 이동'} title={news ? '새 답 보기' : '맨 아래로'} onClick={() => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight; }}><Icon name="arrowDown" size={16} />{news && '새 답'}</button>}
          {state && <Needs needs={state.needs} settings={settings} report={report} onOpen={onOpen} />}
          <form className="chat-composer" onSubmit={event => { event.preventDefault(); submit(); }}
            onDragOver={event => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); }} onDrop={event => { const files = [...event.dataTransfer.files]; if (files.length) { event.preventDefault(); void attach(files); } }}>
            {images.length > 0 && <div className="desk-pictures">{images.map((item, index) => <span key={index}><img src={item.url} alt={`첨부 ${index + 1}`} /><button type="button" aria-label="첨부 빼기" onClick={() => setImages(list => list.filter((_, at) => at !== index))}><Icon name="x" size={11} /></button></span>)}</div>}
            <div className="chat-input-row"><div className="chat-input-field"><textarea ref={box} rows={1} aria-label="오케스트레이터에게 말하기" value={text} placeholder={target === 'auto' ? '할 일, 고칠 것, 바꿀 것을 말하세요' : '이 채팅에 보낼 말'} onChange={event => setText(event.target.value)}
              onPaste={event => { const files = [...event.clipboardData.files].filter(item => item.type.startsWith('image/')); if (files.length) { event.preventDefault(); void attach(files); } }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') { event.preventDefault(); if (target !== 'auto') setTarget('auto'); else event.currentTarget.blur(); return; }
                const mod = event.metaKey || event.ctrlKey;
                if (event.key === 'Enter' && !event.shiftKey && !event.altKey && (settings.chatSendKey === 'mod-enter' || isMobile() ? mod : true)) { event.preventDefault(); if (!event.repeat) submit(); }
              }} /></div></div>
            <div className="chat-foot">
              <button type="button" className="chat-attach" title="이미지 첨부" aria-label="이미지 첨부" onClick={() => file.current?.click()}><Icon name="plus" size={16} /></button>
              <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={event => { const files = [...event.target.files ?? []]; event.target.value = ''; if (files.length) void attach(files); }} />
              <Dropdown className="desk-target" label="받을 채팅" labelOnlyTip value={options.some(item => item.value === target) ? target : 'auto'} options={options} onChange={setTarget} />
              <span className="drag-space" />
              <button type="submit" className="chat-send" title="보내기" aria-label="보내기" disabled={!state || (!text.trim() && !images.length)}><Icon name="arrowUp" size={16} /></button>
            </div>
          </form>
        </div>
      </div>
      {side && <button type="button" className="desk-scrim" aria-label="채팅 목록 닫기" onClick={() => setSide(false)} />}
      {state && <aside className="desk-side" data-open={side || undefined} aria-label="채팅 목록"><Board {...{ state, act, report, onOpen, bringing, failed }} onReply={reply} onBring={root => void bring(root, false)} /></aside>}
    </div>
  </section>;
}
