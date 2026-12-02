// The orchestrator tab (docs/ORCHESTRATOR.md): the orchestrator's own chat on the left and, on the right, what it watches: every agent chat of the project
// with what looks wrong with it, what waits on the user, and what the user asked for in each chat. The facts come from the server (orchestrator/overview);
// every button here is the user's own action, so it goes straight to the chat (no agent bus header).
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatPane, type ChatCtx } from './ChatPane';
import { Icon, IconButton, type IconName } from './Icon';
import type { Leaf } from './api';
import { useMobile } from './mobile';
import { can, isRemote } from './transport';
import './orchestrator.css';

type Flag = 'approval' | 'question' | 'stalled' | 'limit' | 'error' | 'uncommitted' | 'unpushed';
type AgentKind = 'claude' | 'codex' | 'cursor';
type Agent = { id: string; agent: AgentKind; title: string; status: string; role?: string; flags: Flag[]; lastEventAt: number; turnAt: number;
  git: { branch: string; dirty: number; unpushed: number; own?: boolean; folderDirty?: number } | null;
  lastRequest: { at: number; text: string; state: string } | null; lastAnswer: { at: number; text: string } | null; finish?: string };
type Waiting = { chatId: string; kind: 'approval' | 'question'; requestId?: string; tool?: string; text: string; at: number };
type Request = { chatId: string; at: number; text: string; state: string };
export type OrchestratorSettings = { auto: boolean; done: 'report' | 'commit' | 'push' | 'pr'; prBase: string; note: string; hourlyCap: number; stallMinutes: number };
type Overview = { agents: Agent[]; waiting: Waiting[]; requests: Request[] };
type Filter = 'all' | 'flagged' | 'working' | 'idle';

const FLAG: Record<Flag, { text: string; icon: IconName; tone: 'ask' | 'error' | 'warn' }> = {
  approval: { text: '승인 대기', icon: 'shield', tone: 'ask' }, question: { text: '질문함', icon: 'chat', tone: 'ask' },
  stalled: { text: '멈춘 듯함', icon: 'clock', tone: 'error' }, limit: { text: '사용량 한도', icon: 'block', tone: 'error' }, error: { text: '오류', icon: 'error', tone: 'error' },
  uncommitted: { text: '커밋 안 함', icon: 'commit', tone: 'warn' }, unpushed: { text: '푸시 안 함', icon: 'push', tone: 'warn' }
};
// Most urgent first: a blocked tool call, then what broke, then a question (often only an offer), then what was left unfinished.
const URGENCY: Record<Flag, number> = { approval: 0, error: 1, stalled: 1, limit: 1, question: 2, uncommitted: 3, unpushed: 3 };
const STATUS: Record<string, string> = { working: '작업 중', idle: '쉬는 중', attention: '확인 필요', closed: '닫힘' };
const REQUEST: Record<string, string> = { working: '진행 중', done: '완료', failed: '실패', stopped: '중단됨', unfinished: '마무리 안 됨' };
const DONE: Record<OrchestratorSettings['done'], { text: string; detail: string }> = {
  report: { text: '보고만', detail: '알리기만 합니다' }, commit: { text: '커밋', detail: '프로젝트 규칙대로 커밋' },
  push: { text: '커밋하고 푸시', detail: '자기 브랜치에 푸시' }, pr: { text: 'PR까지', detail: '커밋, 푸시, PR 열기' }
};
// The finish button says what it asks for, and the auto confirmation what auto mode will send (both follow the setting above).
const FINISH: Record<OrchestratorSettings['done'], { label: string; asks: string; auto: string }> = {
  report: { label: '보고 요청', asks: '지금 상태를 보고하라고 요청', auto: '끝났는데 커밋이나 푸시를 안 한 채팅은 오케스트레이터에게 알리기만 합니다' },
  commit: { label: '커밋 요청', asks: '프로젝트 규칙대로 커밋하라고 요청', auto: '끝났는데 커밋하지 않은 채팅에 커밋하라고 바로 요청합니다' },
  push: { label: '푸시 요청', asks: '커밋하고 자기 브랜치에 푸시하라고 요청', auto: '끝났는데 커밋이나 푸시를 안 한 채팅에 커밋하고 자기 브랜치에 푸시하라고 바로 요청합니다' },
  pr: { label: 'PR 요청', asks: '커밋, 푸시하고 PR을 열라고 요청', auto: '끝났는데 커밋이나 푸시를 안 한 채팅에 커밋, 푸시하고 PR을 열라고 바로 요청합니다' }
};
const NAME: Record<AgentKind, string> = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor' };
const EXAMPLES = ['열린 채팅들이 어디까지 했는지 정리해 줘', '커밋 안 한 채팅을 찾아 마무리시켜 줘', '새 채팅을 열어 테스트를 돌리고 결과 알려 줘'];
const ago = (at: number) => { const minutes = Math.round((Date.now() - at) / 60_000); return !at ? '' : minutes < 1 ? '방금' : minutes < 60 ? `${minutes}분 전` : minutes < 1440 ? `${Math.round(minutes / 60)}시간 전` : `${Math.round(minutes / 1440)}일 전`; };
// How long the running turn has gone on.
const running = (at: number) => { const minutes = Math.floor((Date.now() - at) / 60_000); return !at ? '작업 중' : minutes < 1 ? '방금 시작' : minutes < 60 ? `${minutes}분째` : `${Math.floor(minutes / 60)}시간째`; };
const STATUS_ASK = 'Report your current status to the user in two or three sentences, in the language the user writes to you in: what you finished, what is left, and whether anything is blocked or uncommitted.';
const PANEL_KEY = 'ade.orchestrator.panel', VIEW_KEY = 'ade.orchestrator.mobileView', WIDTH_KEY = 'ade.orchestrator.width', SEEN_KEY = 'ade.orchestrator.seen', REQUESTS_SHOWN = 5;
// The right panel's width: dragged by its left edge, kept like the open state. From WIDE_AT on, agents and requests sit in two columns.
const PANEL_MIN = 300, PANEL_MAX = 900, PANEL_DEFAULT = 380, WIDE_AT = 640, CHAT_MIN = 360;
const readWidth = () => { const value = Number(localStorage.getItem(WIDTH_KEY)); return Number.isFinite(value) && value >= PANEL_MIN ? Math.min(value, PANEL_MAX) : 0; };
// "확인함": a chat's findings stay hidden until its next turn (approvals never: a tool call waits on them). Kept per chat as the turn it was for.
const readSeen = (): Record<string, number> => { try { const value = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}'); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
const shownFlags = (agent: Agent, seen: Record<string, number>) => seen[agent.id] === agent.turnAt ? agent.flags.filter(flag => flag === 'approval') : agent.flags;
// A chat named after its first request needs no name under that request.
const sameText = (title: string, text: string) => title.slice(0, 30) === text.replace(/\s+/g, ' ').trim().slice(0, 30);
const urgency = (agent: Agent) => Math.min(agent.flags.length ? Math.min(...agent.flags.map(flag => URGENCY[flag])) : 9, agent.status === 'working' ? 4 : 9);
const matches = (agent: Agent, filter: Filter) => filter === 'all' || (filter === 'flagged' ? agent.flags.length > 0 : filter === 'working' ? agent.status === 'working' : agent.status !== 'working' && !agent.flags.length);

export const OrchestratorPane = memo(function OrchestratorPane({ leaf, focused, zoomed, visible, ctx, onFocus, onZoom }: { leaf: Leaf; focused: boolean; zoomed: boolean; visible: boolean; ctx: ChatCtx; onFocus(id: string): void; onZoom(id: string): void }) {
  // The chat opens as the project's orchestrator (the server takes the role only from the PC's own window; another device shows the one it appointed),
  // and it stays in this tab.
  const chatCtx = useMemo<ChatCtx>(() => ({ ...ctx, call: (action, input) => ctx.call(action, action === 'chat/open' && !isRemote ? { ...input, role: 'orchestrator' } : input),
    toTerminal: () => ctx.fail(new Error('오케스트레이터 채팅은 터미널로 옮길 수 없습니다.')) }), [ctx]);
  const [view, setView] = useState<Overview | null>(null), [error, setError] = useState(''), [editing, setEditing] = useState(false), [confirmAuto, setConfirmAuto] = useState(false);
  const [open, setOpen] = useState(() => localStorage.getItem(PANEL_KEY) !== 'closed'), [filter, setFilter] = useState<Filter>('all');
  const [showRequests, setShowRequests] = useState(false), [allRequests, setAllRequests] = useState(false), [seen, setSeen] = useState(readSeen), [holding, setHolding] = useState(false);
  const order = useRef<string[]>([]), root = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(readWidth), [wide, setWide] = useState(false);
  // Another device: its buttons act on the chats only with control, and the settings (app/state) stay the PC's own.
  const control = can('chat/send'), locked = isRemote, readable = can('orchestrator/overview');
  // A phone (or a window this narrow): the chat and the panel each take the whole tab, one at a time, switched at the top.
  const mobile = useMobile(), [mobileView, setMobileView] = useState<'chat' | 'panel'>(() => localStorage.getItem(VIEW_KEY) === 'panel' ? 'panel' : 'chat');
  const showView = (next: 'chat' | 'panel') => { setMobileView(next); localStorage.setItem(VIEW_KEY, next); };
  const panelOpen = mobile || open;
  // The chat keeps CHAT_MIN, so the panel can never take the whole tab.
  const limit = () => Math.max(PANEL_MIN, Math.min(PANEL_MAX, (root.current?.clientWidth ?? 1200) - CHAT_MIN));
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault(); const handle = event.currentTarget, startX = event.clientX, start = panel.current?.getBoundingClientRect().width ?? PANEL_DEFAULT, max = limit(); let next = start;
    handle.setPointerCapture(event.pointerId); handle.classList.add('dragging'); document.body.classList.add('resizing');
    const move = (e: PointerEvent) => { next = Math.round(Math.max(PANEL_MIN, Math.min(max, start - (e.clientX - startX)))); root.current?.style.setProperty('--orch-w', `${next}px`); };
    const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); handle.classList.remove('dragging'); document.body.classList.remove('resizing'); setWidth(next); localStorage.setItem(WIDTH_KEY, String(next)); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  };
  const nudge = (to: number) => { const next = Math.max(PANEL_MIN, Math.min(limit(), Math.round(to))); setWidth(next); localStorage.setItem(WIDTH_KEY, String(next)); };
  const reset = () => { setWidth(0); localStorage.removeItem(WIDTH_KEY); };
  // Two columns follow the panel's real width (the window can also shrink it), not the saved one.
  useEffect(() => { const el = panel.current; if (!el || typeof ResizeObserver !== 'function') return; const watch = new ResizeObserver(([entry]) => setWide(entry.borderBoxSize[0].inlineSize >= WIDE_AT)); watch.observe(el); return () => watch.disconnect(); }, [panelOpen]);
  const settings = ctx.settings.orchestrator;
  // Through a ref: the workspace context is a new object on many changes (a git refresh among them), which used to start the poll over and ask at once.
  const callRef = useRef(ctx.call); callRef.current = ctx.call;
  const load = useCallback(() => callRef.current<Overview>('orchestrator/overview').then(next => { setView(next); setError(''); }, cause => setError(cause instanceof Error ? cause.message : String(cause))), []);
  // Every 5 seconds on screen; every 30 while another tab is in front, so the count on this tab in the sidebar stays true; not while the window is hidden.
  useEffect(() => {
    // A PC whose remote-access plugin predates the panel refuses the overview: say so once instead of asking every 5 seconds.
    if (!readable) { setError('원격 접속 플러그인을 업데이트하면 현황을 볼 수 있습니다.'); return; }
    void load();
    const tick = () => { if (!document.hidden) void load(); };
    const timer = setInterval(tick, visible ? 5000 : 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [visible, load, readable]);
  const toggle = (next: boolean) => { setOpen(next); localStorage.setItem(PANEL_KEY, next ? 'open' : 'closed'); };
  const act = (work: Promise<unknown>) => void work.then(load, ctx.fail);
  const reply = (id: string, text: string) => act(ctx.call('chat/send', { id, text }));
  // The buttons' canned requests go as ADE's (`by: 'ade'`): they never replace what the user last asked that chat, nor join the request list.
  const canned = (id: string, text: string) => act(ctx.call('chat/send', { id, text, by: 'ade' }));
  const save = (patch: Partial<OrchestratorSettings>) => ctx.onSettingsChange({ ...ctx.settings, orchestrator: { ...settings, ...patch } });
  const openChat = (id: string) => { const found = view?.agents.find(agent => agent.id === id); if (found) void ctx.resumeChat(found.id, found.agent).catch(ctx.fail); };
  // On a phone the chat is behind the switch: an example goes there with its text.
  const ask = (text: string) => { if (mobile) showView('chat'); window.dispatchEvent(new CustomEvent('ade:ui-prefill', { detail: { chatId: leaf.id, text, replace: true } })); };
  const dismiss = (agent: Agent) => setSeen(previous => { const next = { ...previous, [agent.id]: agent.turnAt }; localStorage.setItem(SEEN_KEY, JSON.stringify(next)); return next; });
  // Each card with the findings the user has not set aside. While the pointer is over the list, the order holds still (it would move under the click).
  const agents = useMemo(() => {
    const list = (view?.agents ?? []).filter(agent => agent.id !== leaf.id && agent.role !== 'orchestrator').map(agent => ({ ...agent, flags: shownFlags(agent, seen) }));
    if (holding && order.current.length) { const at = (id: string) => { const index = order.current.indexOf(id); return index < 0 ? order.current.length : index; }; return list.sort((a, b) => at(a.id) - at(b.id)); }
    return list.sort((a, b) => urgency(a) - urgency(b) || b.lastEventAt - a.lastEventAt);
  }, [view, leaf.id, seen, holding]);
  useEffect(() => { if (!holding) order.current = agents.map(agent => agent.id); }, [agents, holding]);
  const counts = { flagged: agents.filter(agent => matches(agent, 'flagged')).length, working: agents.filter(agent => matches(agent, 'working')).length, idle: agents.filter(agent => matches(agent, 'idle')).length };
  // A question set aside with "확인함" leaves the waiting list too.
  const asking = new Set(agents.filter(agent => agent.flags.includes('question')).map(agent => agent.id));
  const waiting = (view?.waiting ?? []).filter(item => item.kind === 'approval' || asking.has(item.chatId)), requests = view?.requests ?? [];
  const shown = agents.filter(agent => matches(agent, filter));
  const label = (id: string) => { const found = view?.agents.find(agent => agent.id === id); return found ? found.title || `${NAME[found.agent]} 채팅` : id.slice(0, 8); };
  const alerts = new Set([...waiting.map(item => item.chatId), ...agents.filter(agent => agent.flags.length).map(agent => agent.id)]).size;
  // The sidebar shows the count on this tab (Workspace listens), also while another tab is in front.
  useEffect(() => { window.dispatchEvent(new CustomEvent('ade:orchestrator-alerts', { detail: { leafId: leaf.id, count: alerts } })); }, [leaf.id, alerts]);
  useEffect(() => () => { window.dispatchEvent(new CustomEvent('ade:orchestrator-alerts', { detail: { leafId: leaf.id, count: 0 } })); }, [leaf.id]);

  return <div ref={root} className="orch" data-panel={panelOpen ? 'open' : 'closed'} data-mobile={mobile || undefined} data-view={mobile ? mobileView : undefined}
    style={width && !mobile ? { '--orch-w': `${width}px` } as React.CSSProperties : undefined}>
    {mobile && <div className="orch-switch" role="tablist" aria-label="오케스트레이터 보기" data-view={mobileView}>
      <button type="button" role="tab" aria-selected={mobileView === 'chat'} onClick={() => showView('chat')}><Icon name="chat" size={13} />채팅</button>
      <button type="button" role="tab" aria-selected={mobileView === 'panel'} onClick={() => showView('panel')}><Icon name="layers" size={13} />현황
        {alerts > 0 && <span className="orch-count" data-tone="ask">{alerts}</span>}</button>
    </div>}
    <div className="orch-chat"><ChatPane leaf={leaf} focused={focused} zoomed={zoomed} visible={visible} ctx={chatCtx} onFocus={onFocus} onZoom={onZoom} onSplit={() => {}} /></div>
    {!panelOpen && <aside className="orch-rail" aria-label="오케스트레이터 패널">
      <IconButton icon="chevronsLeft" label="패널 열기" onClick={() => toggle(true)} />
      {alerts > 0 && <span className="orch-count" data-tone="ask" title="확인 필요">{alerts}</span>}
      {counts.working > 0 && <span className="orch-dot" data-status="working" title={`작업 중 ${counts.working}`} />}
    </aside>}
    {panelOpen && !mobile && <div className="orch-resizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="패널 너비 조절 (더블클릭: 기본값)" aria-valuemin={PANEL_MIN} aria-valuemax={PANEL_MAX} aria-valuenow={width || PANEL_DEFAULT}
      onPointerDown={startResize} onDoubleClick={reset}
      onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); nudge((panel.current?.getBoundingClientRect().width ?? PANEL_DEFAULT) + (event.key === 'ArrowLeft' ? 16 : -16)); } }} />}
    {panelOpen && <aside ref={panel} className="orch-panel" data-wide={wide || undefined} aria-label="오케스트레이터 패널">
      <header className="orch-head">
        <div className="orch-head-row">
          <div className="orch-mode" role="group" aria-label="모드" data-mode={settings.auto ? 'auto' : 'manual'} data-locked={locked || undefined} title={locked ? 'PC에서 바꿀 수 있습니다' : undefined}>
            <button type="button" aria-pressed={!settings.auto} disabled={locked} title={locked ? undefined : '시킬 때만 움직임'} onClick={() => { setConfirmAuto(false); if (settings.auto) save({ auto: false }); }}><Icon name="person" size={12} />수동</button>
            <button type="button" aria-pressed={settings.auto} disabled={locked} title={locked ? undefined : '찾은 일을 알아서 처리'} onClick={() => { if (!settings.auto) { setEditing(false); setConfirmAuto(true); } }}><Icon name="sparkles" size={12} />자동</button>
          </div>
          <span className="orch-spacer" />
          {!locked && <IconButton icon="settings" label="설정" pressed={editing} onClick={() => { setConfirmAuto(false); setEditing(value => !value); }} />}
          {!mobile && <IconButton icon="chevronsRight" label="패널 닫기" onClick={() => toggle(false)} />}
        </div>
        {agents.length > 0 && <div className="orch-filters" role="group" aria-label="에이전트 거르기">
          {([['all', '전체', agents.length], ['flagged', '확인 필요', counts.flagged], ['working', '작업 중', counts.working], ['idle', '쉬는 중', counts.idle]] as const).map(([key, text, count]) =>
            <button key={key} type="button" data-filter={key} data-count={count} aria-pressed={filter === key} onClick={() => setFilter(filter === key ? 'all' : key)}>
              {key !== 'all' && <span className="orch-dot" data-status={key === 'flagged' ? 'attention' : key} />}{text}<b>{count}</b>
            </button>)}
        </div>}
      </header>
      {/* Turning auto on sends requests on the user's behalf, so it first says what it will send. */}
      <div className="orch-collapse" data-open={confirmAuto || undefined} inert={!confirmAuto}><div>
        <div className="orch-confirm">
          <strong><Icon name="sparkles" size={13} />자동으로 켜면</strong>
          <ul>
            <li>{FINISH[settings.done].auto}</li>
            <li>멈춤, 오류, 사용량 한도는 1분씩 모아 오케스트레이터가 살펴봅니다</li>
            <li>승인과 질문은 언제나 사용자가 답합니다</li>
            <li>한 시간에 {settings.hourlyCap}번까지만 보냅니다</li>
          </ul>
          <div className="orch-settings-foot">
            <button type="button" className="orch-link" onClick={() => { setConfirmAuto(false); setEditing(true); }}>설정 바꾸기</button>
            <button type="button" onClick={() => setConfirmAuto(false)}>취소</button>
            <button type="button" className="orch-primary" onClick={() => { setConfirmAuto(false); save({ auto: true }); }}>자동 켜기</button>
          </div>
        </div>
      </div></div>
      {/* Kept mounted so it can slide shut; a fresh key on each opening starts the draft from the saved settings. */}
      <div className="orch-collapse" data-open={editing || undefined} inert={!editing}><div>
        <OrchestratorSettingsForm key={String(editing)} value={settings} onCancel={() => setEditing(false)} onSave={next => { save(next); setEditing(false); }} />
      </div></div>
      {error && <p className="orch-error"><Icon name="alert" size={13} />{error}</p>}

      {!view && !error && <div className="orch-section" aria-busy="true">{[0, 1, 2].map(key => <div key={key} className="orch-card orch-skeleton" />)}</div>}

      {waiting.length > 0 && <section className="orch-section">
        <h3><Icon name="bell" size={12} />나를 기다리는 것<span className="orch-count" data-tone="ask">{waiting.length}</span></h3>
        {waiting.map(item => <WaitingItem key={`${item.chatId}:${item.requestId ?? item.at}`} item={item} chat={label(item.chatId)} control={control} onOpen={() => openChat(item.chatId)}
          onApprove={allow => act(ctx.call('chat/approve', { id: item.chatId, requestId: item.requestId, allow }))} onReply={text => reply(item.chatId, text)} />)}
      </section>}

      {view && <section className="orch-section orch-agents" onPointerEnter={() => setHolding(true)} onPointerLeave={() => setHolding(false)}>
        <h3><Icon name="layers" size={12} />에이전트</h3>
        {!agents.length ? <div className="orch-empty">
          <span className="orch-empty-mark"><Icon name="bot" size={22} /></span>
          <strong>감독할 채팅이 없습니다</strong>
          <p>{mobile ? '채팅에' : '왼쪽에'} 할 일을 말하면 맞는 채팅에 맡기거나 새 채팅을 엽니다.</p>
          {control && <div className="orch-examples">{EXAMPLES.map(text => <button key={text} type="button" onClick={() => ask(text)}><Icon name="arrowRight" size={12} />{text}</button>)}</div>}
        </div> : !shown.length ? <p className="orch-none">해당하는 채팅이 없습니다.</p>
          : shown.map(agent => <AgentCard key={agent.id} agent={agent} done={settings.done} control={control} onOpen={() => openChat(agent.id)} onSend={text => canned(agent.id, text)}
            onStop={() => act(ctx.call('chat/interrupt', { id: agent.id }))} onDismiss={() => dismiss(agent)} />)}
      </section>}

      {requests.length > 0 && <section className="orch-section orch-reqs">
        <button type="button" className="orch-section-toggle" aria-expanded={showRequests} onClick={() => setShowRequests(value => !value)}>
          <Icon name="book" size={12} />요청 목록<span className="orch-count">{requests.length}</span><Icon name={showRequests ? 'chevronDown' : 'chevronRight'} size={12} />
        </button>
        {showRequests && <>
          <ul className="orch-requests">{(allRequests ? requests : requests.slice(0, REQUESTS_SHOWN)).map(request => <li key={`${request.chatId}:${request.at}`}>
            <button type="button" data-state={request.state} onClick={() => openChat(request.chatId)}>
              <span className="orch-request-state"><span className="orch-dot" data-status={request.state} />{REQUEST[request.state] ?? request.state}</span>
              <span className="orch-request-text" title={request.text}>{request.text}</span>
              <small>{!sameText(label(request.chatId), request.text) && <span>{label(request.chatId)}</span>}<time>{ago(request.at)}</time></small>
            </button>
          </li>)}</ul>
          {requests.length > REQUESTS_SHOWN && <button type="button" className="orch-more" onClick={() => setAllRequests(value => !value)}>
            {allRequests ? '접기' : `${requests.length - REQUESTS_SHOWN}개 더 보기`}<Icon name={allRequests ? 'arrowUp' : 'chevronDown'} size={12} /></button>}
        </>}
      </section>}
    </aside>}
  </div>;
});

function AgentCard({ agent, done, control, onOpen, onSend, onStop, onDismiss }: { agent: Agent; done: OrchestratorSettings['done']; control: boolean; onOpen(): void; onSend(text: string): void; onStop(): void; onDismiss(): void }) {
  // Stopping a running turn takes a second press within three seconds.
  const [arming, setArming] = useState(false);
  useEffect(() => { if (!arming) return; const timer = setTimeout(() => setArming(false), 3000); return () => clearTimeout(timer); }, [arming]);
  const working = agent.status === 'working', idle = agent.status === 'idle';
  const status = agent.flags.length && !working ? 'attention' : agent.status, git = agent.git;
  const dismissible = idle && agent.flags.some(flag => flag !== 'approval');
  return <article className="orch-card" data-status={status} data-tone={agent.flags.length ? FLAG[agent.flags.reduce((a, b) => URGENCY[a] <= URGENCY[b] ? a : b)].tone : undefined}>
    <button type="button" className="orch-card-head" onClick={onOpen} title="채팅 열기">
      <span className="orch-dot" data-status={status} />
      <Icon name={agent.agent} size={14} />
      <strong>{agent.title || `${NAME[agent.agent]} 채팅`}</strong>
      <span className="orch-time">{working ? running(agent.turnAt) : ago(agent.lastEventAt) || STATUS[agent.status]}</span>
    </button>
    {agent.flags.length > 0 && <div className="orch-flags">{agent.flags.map(flag => <span key={flag} className="orch-flag" data-tone={FLAG[flag].tone}><Icon name={FLAG[flag].icon} size={11} />{FLAG[flag].text}</span>)}</div>}
    {agent.lastRequest && <p className="orch-line" title={agent.lastRequest.text}><Icon name="person" size={12} /><span>{agent.lastRequest.text}</span></p>}
    {agent.lastAnswer && <p className="orch-line orch-answer" title={agent.lastAnswer.text}><Icon name="bot" size={12} /><span>{agent.lastAnswer.text}</span></p>}
    <div className="orch-card-foot">
      {git && <span className="orch-git" title={git.own ? '이 채팅의 worktree' : '다른 채팅과 함께 쓰는 폴더'}><Icon name={git.own ? 'branch' : 'folder'} size={11} /><span className="orch-branch">{git.branch}</span>
        {git.dirty > 0 && <span className="orch-git-chip" title={git.own ? '커밋 안 한 파일' : '이 채팅이 바꾼, 커밋 안 한 파일'}><Icon name="edit" size={10} />{git.dirty}</span>}
        {git.own && git.unpushed > 0 && <span className="orch-git-chip" title="푸시 안 한 커밋"><Icon name="arrowUp" size={10} />{git.unpushed}</span>}</span>}
      {control && <span className="orch-actions">
        {agent.finish && idle && <button type="button" className="orch-primary" title={FINISH[done].asks} onClick={() => onSend(agent.finish!)}><Icon name="commit" size={12} />{FINISH[done].label}</button>}
        {working && <button type="button" className="orch-danger" data-armed={arming || undefined} onClick={() => { if (arming) { setArming(false); onStop(); } else setArming(true); }}>
          <Icon name="stop" size={12} />{arming ? '한 번 더 눌러 중단' : '중단'}</button>}
        {idle && <IconButton icon="chat" label="상태 묻기" size={13} onClick={() => onSend(STATUS_ASK)} />}
        {dismissible && <IconButton icon="check" label="확인함" size={13} onClick={onDismiss} />}
      </span>}
      {!control && dismissible && <span className="orch-actions"><IconButton icon="check" label="확인함" size={13} onClick={onDismiss} /></span>}
    </div>
  </article>;
}

function WaitingItem({ item, chat, control, onOpen, onApprove, onReply }: { item: Waiting; chat: string; control: boolean; onOpen(): void; onApprove(allow: boolean): void; onReply(text: string): void }) {
  const [reply, setReply] = useState(''), [full, setFull] = useState(false);
  // A question tool (AskUserQuestion and the like) has its own choices: it is answered in the chat itself. So is a command too long to show here
  // (the server cut it): nobody should allow what they cannot read.
  const question = item.kind === 'question', choice = item.kind === 'approval' && /question|input/i.test(item.tool ?? ''), cut = item.text.endsWith('…');
  const submit = () => { if (reply.trim()) { onReply(reply.trim()); setReply(''); } };
  return <div className="orch-waiting" data-kind={question || choice ? 'question' : 'approval'}>
    <button type="button" className="orch-waiting-head" onClick={onOpen} title="채팅 열기">
      <Icon name={question || choice ? 'chat' : 'shield'} size={12} /><b>{chat}</b><span className="orch-waiting-kind">{question || choice ? '질문' : item.tool}</span><span className="orch-time">{ago(item.at)}</span>
    </button>
    <p className="orch-line orch-waiting-text" data-full={full || undefined} title={full ? undefined : '모두 보기'} onClick={() => setFull(value => !value)}><span>{item.text}</span></p>
    {question && control && <form className="orch-reply" onSubmit={event => { event.preventDefault(); submit(); }}>
      <input value={reply} onChange={event => setReply(event.target.value)} placeholder="답하기" aria-label="답하기"
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }} />
      <IconButton icon="send" label="보내기" size={13} disabled={!reply.trim()} onClick={submit} />
    </form>}
    {item.kind === 'approval' && control && <div className="orch-actions">
      {choice ? <button type="button" className="orch-primary" onClick={onOpen}>채팅에서 고르기</button>
        : <><button type="button" onClick={() => onApprove(false)}>거부</button>{cut ? <button type="button" className="orch-primary" onClick={onOpen}>채팅에서 보기</button>
          : <button type="button" className="orch-primary" onClick={() => onApprove(true)}><Icon name="check" size={12} />허용</button>}</>}
    </div>}
  </div>;
}

function OrchestratorSettingsForm({ value, onSave, onCancel }: { value: OrchestratorSettings; onSave(next: OrchestratorSettings): void; onCancel(): void }) {
  const [draft, setDraft] = useState(value);
  const set = (patch: Partial<OrchestratorSettings>) => setDraft(previous => ({ ...previous, ...patch }));
  const number = (raw: string, min: number, max: number, fallback: number) => { const parsed = Number.parseInt(raw, 10); return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback; };
  return <form className="orch-settings" onSubmit={event => { event.preventDefault(); onSave(draft); }}>
    <fieldset>
      <legend>끝났다면서 마무리하지 않은 채팅</legend>
      <div className="orch-choices">{(Object.keys(DONE) as OrchestratorSettings['done'][]).map(key => <label key={key} data-checked={draft.done === key || undefined}>
        <input type="radio" name="orch-done" checked={draft.done === key} onChange={() => set({ done: key })} /><b>{DONE[key].text}</b><small>{DONE[key].detail}</small>
      </label>)}</div>
    </fieldset>
    {draft.done === 'pr' && <label className="orch-field">PR 대상 브랜치<input value={draft.prBase} placeholder="develop" pattern="[\w./-]{0,100}" onChange={event => set({ prBase: event.target.value })} /></label>}
    <label className="orch-field">요청에 덧붙일 말<textarea rows={2} maxLength={1000} value={draft.note} placeholder="예: 커밋 메시지는 한국어로" onChange={event => set({ note: event.target.value })} /></label>
    <div className="orch-settings-row">
      <label className="orch-field">멈춤 판단<span className="orch-unit"><input type="number" min={2} max={120} value={draft.stallMinutes} onChange={event => set({ stallMinutes: number(event.target.value, 2, 120, draft.stallMinutes) })} />분</span></label>
      <label className="orch-field">자동 실행 한도<span className="orch-unit"><input type="number" min={1} max={120} value={draft.hourlyCap} onChange={event => set({ hourlyCap: number(event.target.value, 1, 120, draft.hourlyCap) })} />회/시간</span></label>
    </div>
    <div className="orch-settings-foot"><button type="button" onClick={onCancel}>취소</button><button type="submit" className="orch-primary">저장</button></div>
  </form>;
}
