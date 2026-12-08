// The orchestration mode's screen (docs/ORCHESTRATOR.md): the whole of it is the board of the orchestrator in front, every runner at once
// (TopicBoard.tsx). The orchestrator has no area of its own: its composer floats at the bottom centre, and its conversation rises over the board
// as glass while the pointer is near it or it has the focus, and otherwise fades to a faint trace. What waits on the user ("확인 필요") sits right
// above the composer. A runner, a task or a project picked on the board or in the sidebar opens beside it. The conversation is the real chat
// pane (ChatPane, `embed`), bound to ADE's internal project where the orchestrators' chats live. Below: the status bar. A phone shows the
// conversation or the board at a time.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ChatPane, type ChatCtx } from '../ChatPane';
import type { DiffLayoutChoice, Settings } from '../Editor';
import type { OpenTarget } from '../ide-open';
import { IconButton } from '../Icon';
import { setDrawer, useMobile } from '../mobile';
import { QuickInput, type QuickItem, type QuickRequest } from '../QuickInput';
import type { Hub } from '../Workspace';
import { TaskDetail } from './Board';
import { askOrchestrator } from './Changes';
// What is open beside the topics: a runner's conversation, a task with its report, the reports, or a project.
export type DetailOf = { kind: 'runner'; id: string } | { kind: 'task'; id: string; report?: string } | { kind: 'reports' } | { kind: 'project'; root: string };
import { useLinger } from './motion';
import { useFileChips, useLinkChips } from './chips';
import { useChatCtx } from './chat-ctx';
import { can, isRemote } from '../transport';
import { reportSeen } from '../seen';
import { useInbox } from './Inbox';
import { NewOrchestrator } from './NewOrchestrator';
import { openOrchConfig } from './OrchestratorList';
import { ProjectDetail } from './ProjectPanel';
import { ReportCenter, TaskReports } from './ReportViewer';
import { RunnerDrawer } from './RunnerDrawer';
import { OrchStatusBar } from './StatusBar';
import { StatusLine } from './StatusLine';
import { TopicBoard } from './TopicBoard';
import { TopicView, firstTab, type TopicTab } from './TopicView';
import { useSeen, useTopicRecords } from './topics-data';
import { buildTopics } from './topics';
import { go, goTab, needOf, publishFacts, useScreen } from './topic-nav';
import { EfficiencyScreen, ProjectScreen } from './NavScreens';
import { orchBack } from './remote';
import { boardFailure, closeProject as closeProjectOf, pickProject, pickTask, refreshOrchestration, useBoard, useOrchView, OPEN_REPORT_EVENT, type BoardRunner, type ReportLink, type OrchState, type Orchestrator } from './store';
import './orchestration.css';
import './topics.css';
import type { ChatAgent } from '../api';

// One orchestrator's conversation. Its props stay the same while the board changes, so a board update does not render the chat again.
// Floating (not on a phone), it keeps an empty slot above its composer that the screen fills with "확인 필요" through a portal.
const OrchChat = memo(function OrchChat({ item, shown, focused, visible, ctx, floating }: { item: Orchestrator; shown: boolean; focused: boolean; visible: boolean; ctx: ChatCtx; floating: boolean }) {
  const leaf = useMemo(() => ({ id: item.chatId, kind: 'chat' as const, agent: item.agent }), [item.chatId, item.agent]), noop = useCallback(() => {}, []);
  const slot = useMemo(() => floating ? <div className="orch-dock-top" data-orch={item.id} /> : undefined, [floating, item.id]);
  return <div className="orch-chat" hidden={!shown}>
    <ChatPane embed="orchestrator" leaf={leaf} focused={focused} zoomed={false} visible={visible} ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} dockTop={slot} />
  </div>;
});

type Props = {
  active: boolean; hub: Hub; state: OrchState | null; error: string; selected: string; onSelect(id: string): void;
  settings: Settings; setSettings: Dispatch<SetStateAction<Settings>>; onOpenSettings(agent?: ChatAgent): void; report(cause: unknown): void;
  headerTools: ReactNode;
  // The folders the user's projects are in (the open and recent ones), offered when an orchestrator is made.
  projects: { root: string; name: string }[];
  // "ADE 모드에서 열기": the runner's project is opened and its chat gets a tab there.
  onOpenRunner(runner: { root: string; chatId: string; agent: ChatAgent; cwd: string }): void;
};

const UNREAD_SHOW_MS = 20000; // how long a new answer stays clear when the user is not looking (15 to 30 s)
export const OrchestrationView = memo(function OrchestrationView({ active, hub, state, error, selected, onSelect, settings, setSettings, onOpenSettings, report, projects, onOpenRunner, headerTools }: Props) {
  const homeId = state?.homeId ?? '', list = useMemo(() => (state?.orchestrators ?? []).filter(item => !item.archivedAt), [state]);
  const current = list.find(item => item.id === selected) ?? list[0];

  const [quick, setQuick] = useState<{ key: number; request: QuickRequest } | null>(null);
  const pick = useCallback((title: string, items: QuickItem[]) => new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title, items, resolve } }; })), []);
  const setAll = useCallback((next: Settings) => setSettings(next), [setSettings]);
  // The list shows which orchestrator is working or waiting: it is read again when one of them changes between those.
  const onStatus = useCallback(() => { void refreshOrchestration(); }, []);
  const ctx = useChatCtx({ hub, projectId: homeId, settings, onSettingsChange: setAll, onOpenSettings, pick, report, onStatus });

  // A conversation stays mounted once shown (its draft and scroll position are kept), like the tabs of a project.
  const [shown, setShown] = useState<string[]>([]);
  useEffect(() => { if (current && active) setShown(previous => previous.includes(current.id) ? previous : [...previous, current.id]); }, [current?.id, active]);
  useEffect(() => { setShown(previous => previous.some(id => !list.some(item => item.id === id)) ? previous.filter(id => list.some(item => item.id === id)) : previous); }, [list]);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const open = () => setCreating(true);
    addEventListener('ade:orch-new', open);
    return () => removeEventListener('ade:orch-new', open);
  }, []);

  // ---- the board of the orchestrator in front, and what is open beside it ----
  const board = useBoard(current?.id, state, active);
  const [detail, setDetail] = useState<{ orchId: string; of: DetailOf } | null>(null);
  // ---- the topics: the cards of the whole screen, and the one opened (with its tab) ----
  const inbox = useInbox(current, state, report), records = useTopicRecords(current?.id, state, active), looked = useSeen(current?.id);
  const asked = useMemo(() => {
    const out = new Map<string, number>();
    for (const ask of inbox.asks) if (ask.from.kind === 'runner') out.set(ask.from.id, (out.get(ask.from.id) ?? 0) + 1);
    for (const item of inbox.approvals) out.set(item.runner.id, (out.get(item.runner.id) ?? 0) + 1);
    return out;
  }, [inbox.asks, inbox.approvals]);
  const topics = useMemo(() => buildTopics(board, records, { asks: asked, seen: looked.seen, base: looked.base }), [board, records, asked, looked.seen, looked.base]);
  // What is in front (the whole view, a topic, the project screen, the efficiency screen) is kept in topic-nav.ts, where the sidebar sets it too;
  // the sidebar lists the topics built here, and counts what waits on the user the same way.
  const screen = useScreen(current?.id);
  const topicNow = screen.kind === 'topic' ? topics.find(item => item.id === screen.id) : undefined;
  const topicTab: TopicTab = screen.kind === 'topic' && screen.tab ? screen.tab : topicNow ? firstTab(topicNow) : 'ov';
  // A topic opened without a tab (from the sidebar) keeps the tab it opened on, as one opened from its card does, while its state changes under it.
  useEffect(() => { if (current && screen.kind === 'topic' && !screen.tab && topicNow) goTab(current.id, firstTab(topicNow)); }, [current?.id, screen, topicNow]);
  const openTopic = useCallback((id: string, tab?: string) => { if (current) go(current.id, { kind: 'topic', id, tab: tab as TopicTab | undefined }); }, [current?.id]);
  const closeTopic = useCallback(() => { if (current) go(current.id, { kind: 'all' }); }, [current?.id]);
  const need = needOf(topics, inbox.count, board?.stops.length ?? 0), effWarn = board?.efficiency?.signals.length ?? 0;
  useEffect(() => { if (current && board) publishFacts(current.id, { topics, need, effWarn, eff: Boolean(board.efficiency) }); }, [current?.id, board, topics, need, effWarn]);
  const open = detail && detail.orchId === current?.id ? detail.of : null;
  const readRunner = useCallback((id: string) => { if (current) setDetail({ orchId: current.id, of: { kind: 'runner', id } }); }, [current?.id]);
  const openTask = useCallback((id: string, report?: string) => { if (current) { setDetail({ orchId: current.id, of: { kind: 'task', id, report } }); pickTask(current.id, id); } }, [current?.id]);
  const openReports = useCallback(() => { if (current) setDetail(now => now?.orchId === current.id && now.of.kind === 'reports' ? null : { orchId: current.id, of: { kind: 'reports' } }); }, [current?.id]);
  // "보고서 보기" in the conversation (ChatPane NoticeCard): the task opens with its reports, the newest first.
  useEffect(() => {
    const open = (event: Event) => { const link = (event as CustomEvent<ReportLink>).detail; if (!link || link.orchId !== current?.id) return; const first = board?.reports.filter(item => item.taskId === link.taskId).sort((a, b) => b.updatedAt - a.updatedAt)[0]; openTask(link.taskId, first?.id); setFocusIn(false); setPane('board'); };
    addEventListener(OPEN_REPORT_EVENT, open);
    return () => removeEventListener(OPEN_REPORT_EVENT, open);
  }, [current?.id, board, openTask]);
  const closeDetail = useCallback(() => { setDetail(null); if (current) closeProjectOf(current.id); }, [current?.id]);
  // The sidebar picks a task or a project (store.ts): it opens beside the board. Only a pick made now does; the one remembered from before does not.
  const view = useOrchView(), seen = useRef(view);
  useEffect(() => {
    const before = seen.current; seen.current = view;
    if (!current) return;
    const task = view.picked[current.id], place = view.place[current.id];
    if (place && place !== before.place[current.id]) setDetail({ orchId: current.id, of: { kind: 'project', root: place } });
    else if (task && (task !== before.picked[current.id] || view.pick !== before.pick)) setDetail(now => now?.orchId === current.id && now.of.kind === 'task' && now.of.id === task ? now : { orchId: current.id, of: { kind: 'task', id: task } });
  }, [view, current?.id]);
  const runner = open?.kind === 'runner' && board ? board.runners.find(item => item.id === open.id) : undefined;
  const task = open?.kind === 'task' && board ? board.tasks.find(item => item.id === open.id) : undefined;
  const project = open?.kind === 'project' && board ? board.projects.find(item => item.root === open.root) : undefined;
  // What was open stays a moment after it closes, fading out (motion.ts).
  const panel = runner ? { kind: 'runner' as const, runner } : open?.kind === 'reports' && board ? { kind: 'reports' as const } : task ? { kind: 'task' as const, task } : project ? { kind: 'project' as const, project } : null;
  const lastPanel = useRef(panel); if (panel) lastPanel.current = panel;
  const linger = useLinger(Boolean(panel)), showPanel = panel ?? (linger.shown ? lastPanel.current : null);
  const openInAde = useCallback((item: BoardRunner) => { setDetail(null); onOpenRunner({ root: item.root, chatId: item.chatId, agent: item.agent, cwd: item.cwd }); }, [onOpenRunner]);
  // The chips in the conversation and in reports: this screen answers them while it is in front (a project's workspace does for its tabs).
  const front = useRef({ active, board, homeId, chatId: current?.chatId ?? '' }); front.current = { active, board, homeId, chatId: current?.chatId ?? '' };
  useLinkChips(() => front.current.active, pick);
  useFileChips(() => front.current.active, (target: OpenTarget) => {
    const runners = front.current.board?.runners ?? [], path = target.path.replace(/\\/g, '/');
    const wrote = runners.find(item => item.chatId === target.chatId);
    if (wrote) return { projectId: wrote.projectId, chatId: wrote.chatId };
    // The orchestrator names files of its runners' projects by their full path: the runner whose folder holds it.
    const holds = runners.filter(item => path.startsWith(`${item.root.replace(/\\/g, '/')}/`)).sort((a, b) => b.root.length - a.root.length)[0];
    return holds ? { projectId: holds.projectId } : null;
  }, pick, report);
  const home = useMemo(() => ({ projectId: homeId, chatId: current?.chatId ?? '' }), [homeId, current?.chatId]);
  const setDiffLayout = useCallback((diffLayout: DiffLayoutChoice) => setSettings(all => ({ ...all, diffLayout })), [setSettings]);
  // Nothing on the board yet: the conversation stays in view, there is nothing behind it to look at.
  const hasBoard = Boolean(board && (board.tasks.length || board.runners.some(item => item.state !== 'archived') || board.queue.length || board.stops.length));
  // A phone (760px and narrower, mobile.ts): one of the two at a time, the conversation or the board (what waits on the user, then the runners), switched
  // in a top bar that also opens the drawer. Picking a task or a project in the drawer shows the board, picking an orchestrator its conversation
  // (main.tsx sends `ade:orch-pane`). New questions only change the number on the switch.
  const mobile = useMobile(), [pane, setPane] = useState<'talk' | 'board'>('talk');
  const panes = mobile && Boolean(current) && (hasBoard || (current?.needs ?? 0) > 0), shownPane = panes ? pane : 'talk';
  useEffect(() => {
    const show = (event: Event) => { const next = (event as CustomEvent<'talk' | 'board'>).detail; if (next === 'talk' || next === 'board') setPane(next); };
    addEventListener('ade:orch-pane', show);
    return () => removeEventListener('ade:orch-pane', show);
  }, []);
  // The back gesture closes what is open beside the board, then goes from the board back to the conversation.
  const back = useRef<() => boolean>(() => false);
  back.current = () => { if (panel) { closeDetail(); return true; } if (screen.kind !== 'all') { closeTopic(); return true; } if (panes && pane === 'board') { setPane('talk'); return true; } return false; };
  useEffect(() => {
    if (!active) return;
    const handler = () => back.current();
    orchBack.current = handler;
    return () => { if (orchBack.current === handler) orchBack.current = null; };
  }, [active]);
  // Escape closes a task or a project beside the board (a runner's drawer closes itself).
  useEffect(() => {
    if (!active || !panel || panel.kind === 'runner') return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !(event.target as HTMLElement | null)?.closest?.('.orch-talk')) { event.preventDefault(); closeDetail(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, panel?.kind, closeDetail]);

  // What the screen asks of the orchestrator in the user's words (merging a task's changes): sent in its conversation as if typed.
  const chatId = current?.chatId, ask = useCallback((text: string) => { if (chatId) { askOrchestrator(chatId, text); setFocusIn(true); } }, [chatId]);
  // ---- the floating conversation: it rises, as glass, only when the user clicks into it (the composer, the model or effort controls): the pointer passing over it does nothing ----
  const floating = !mobile, body = useRef<HTMLDivElement>(null), talk = useRef<HTMLDivElement>(null);
  // The body is there only once there is an orchestrator to show (it is not on the first paint after a load): the listener waits for it.
  // Open (risen glass) is a state of its own, not "the keyboard focus is inside": a click on the text moves the focus to the page, and that must not close it.
  // It opens on a click in the conversation or a Tab into it (a focus the pane gave itself, at start or when an orchestrator is picked, does not count), and closes on a click on the board or Esc.
  const [focusIn, setFocusIn] = useState(false);
  const engaged = focusIn || (floating && !hasBoard);
  const lastInput = useRef(0);
  useEffect(() => {
    if (!floating) return;
        const outside = (event: PointerEvent) => { if (!(event.target as HTMLElement | null)?.closest?.('.orch-talk, .orch-drawer, .orch-drawer-backdrop, dialog, [role=menu], [role=dialog], .tooltip')) setFocusIn(false); };
    const esc = (event: KeyboardEvent) => { if (event.key === 'Tab') lastInput.current = Date.now(); if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && !document.querySelector('.quick-backdrop, dialog[open]') && !(event.target as HTMLElement | null)?.closest?.('.orch-talk')) setFocusIn(false); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', esc, true); };
  }, [floating]);
  const fold = useCallback(() => { setFocusIn(false); const inside = talk.current?.contains(document.activeElement); if (inside) (document.activeElement as HTMLElement).blur(); }, []);
  // An answer that arrived while the user looked elsewhere (measured: a finished task's report sat at 24% under the board, unread) stays clear,
  // its last lines over the board, until the user comes to the conversation.
  const [unread, setUnread] = useState(false), wasBusy = useRef(false), engagedNow = useRef(engaged);
  engagedNow.current = engaged;
  const orchStatus = current?.status;
  useEffect(() => { const busy = orchStatus === 'working'; if (wasBusy.current && !busy && !engagedNow.current) setUnread(true); wasBusy.current = busy; }, [orchStatus]);
  useEffect(() => { if (engaged) setUnread(false); }, [engaged]);
  // A new answer shows itself for UNREAD_SHOW_MS and then sinks back; "여기까지 봄" marks the last message the user saw, drawn on that message.
  useEffect(() => { if (!unread) return; const timer = setTimeout(() => setUnread(false), UNREAD_SHOW_MS); return () => clearTimeout(timer); }, [unread]);
  const leftAt = useRef<Element | null>(null);
  useEffect(() => {
    const items = () => [...(talk.current?.querySelectorAll('.orch-chat:not([hidden]) .chat-msg, .orch-chat:not([hidden]) .chat-turn') ?? [])];
    const clear = () => talk.current?.querySelectorAll('[data-seen-end]').forEach(el => el.removeAttribute('data-seen-end'));
    if (engaged) { leftAt.current = items().at(-1) ?? null; clear(); return; }
    if (leftAt.current?.isConnected && items().at(-1) !== leftAt.current) leftAt.current.setAttribute('data-seen-end', '');
  }, [engaged, unread, current?.id]);
  useEffect(() => { setUnread(false); wasBusy.current = false; }, [current?.id]);
  // The person has this orchestrator in front of them (window focused, its view shown): tell the desktop shell, so the remote-access plugin
  // drops the phone push about its events (apps/desktop/src/activity.js `seen`). Repeated, as the plugin compares the time with each event's.
  const seenChat = current?.chatId;
  useEffect(() => {
    if (!active || !seenChat) return;
    const tell = () => { if (document.hasFocus()) reportSeen(seenChat); };
    tell();
    const timer = window.setInterval(tell, 5_000);
    window.addEventListener('focus', tell);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', tell); };
  }, [active, seenChat, orchStatus]);
  // "확인 필요" sits right above the composer (ChatPane `dockTop`): a slot each conversation keeps, filled by a portal so the chat itself is not rendered again.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const next = floating && current ? talk.current?.querySelector<HTMLElement>(`.orch-dock-top[data-orch="${current.id}"]`) ?? null : null;
    setSlot(previous => previous === next ? previous : next);
  });
  // The board leaves room under it for what floats over it.
  useEffect(() => {
    const host = body.current, dock = floating ? talk.current?.querySelector<HTMLElement>(`.orch-chat:not([hidden]) .chat-dock`) : null;
    if (!host || !dock || typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(() => host.style.setProperty('--orch-dock-h', `${Math.round(dock.getBoundingClientRect().height)}px`));
    watch.observe(dock);
    return () => watch.disconnect();
  }, [floating, current?.id, shown.length]);

  // A device paired for viewing chooses and makes nothing: with no orchestrator yet it only says so.
  // On a remote device the PC's value (orch/state) counts as soon as it arrives, before main.tsx lays it over the settings this page holds.
  const devFoldersSet = settings.orchestration.devFoldersSet || (isRemote && state?.settings.devFoldersSet === true);
  const devFolders = devFoldersSet ? (isRemote && state ? state.settings.devFolders : settings.orchestration.devFolders) : null;
  const saveDevFolders = useCallback((folders: string[]) => setSettings(all => ({ ...all, orchestration: { ...all.orchestration, devFolders: folders, devFoldersSet: true } })), [setSettings]);
  const watching = !can('orch/create'), nothing = watching && Boolean(state) && !list.length;
  const status = current && <StatusLine orch={current} board={board} topics={topics} inbox={inbox} settings={settings} onOpen={openTopic} onHome={closeTopic} />;
  return <section className="orch" hidden={!active} aria-label="오케스트레이션" data-feedback-region="오케스트레이션" style={{ '--chat-font': `${settings.chatFontSize}px` } as React.CSSProperties}>
    {mobile ? <header className="orch-mhead">
      <IconButton icon="panelLeft" className="bar-icon mobile-menu" label="오케스트레이터 목록" tip="header" onClick={() => setDrawer(open => !open)} />
      <strong className="orch-mhead-title">{current?.title ?? '오케스트레이션'}</strong>
      {panes && current && <span className="orch-mtabs" role="tablist" aria-label="화면">
        <button type="button" role="tab" aria-selected={shownPane === 'talk'} onClick={() => setPane('talk')}>대화</button>
        <button type="button" role="tab" aria-selected={shownPane === 'board'} onClick={() => setPane('board')}>보드{current.needs > 0 && <em className="mode-count" aria-label={`확인 필요 ${current.needs}개`}>{current.needs}</em>}</button>
      </span>}
      {headerTools}
    </header> : <header className="tabbar orch-topbar" data-feedback-region="상단 바">
      <span className="drag-space" />
      {headerTools}
    </header>}
    {!state && !error && <div className="orch-empty" role="status"><span>오케스트레이션을 불러오는 중이에요</span></div>}
    {error && state && <div className="orch-fail" role="alert"><span>최신 내용을 불러오지 못했어요. 지금 보이는 것은 이전 내용이에요.</span><button type="button" className="secondary" onClick={() => void refreshOrchestration()}>다시 시도</button></div>}
    {error && !state && <div className="orch-fail" role="alert"><span>{error}</span><button type="button" className="secondary" onClick={() => void refreshOrchestration()}>다시 시도</button></div>}
    {nothing && <div className="orch-empty" role="status"><span>아직 오케스트레이터가 없어요. PC나 제어 권한으로 연결한 기기에서 만들 수 있어요.</span></div>}
    {!watching && state && !list.length && <NewOrchestrator first projects={projects} devFolders={devFolders} onDevFolders={saveDevFolders} onDone={onSelect} report={report} />}
    {state && list.length > 0 && <div ref={body} className="orch-body" data-board={hasBoard || undefined} data-float={floating || undefined} data-engaged={(floating && engaged) || undefined} data-unread={(floating && unread && !engaged) || undefined} data-mpane={mobile ? shownPane : undefined}>
      <div className="orch-main">
        {mobile && status}
        {current && (topicNow && board
          ? <TopicView key={topicNow.id} orch={current} board={board} topic={topicNow} tab={topicTab} settings={settings} inbox={inbox} home={home} onTab={tab => goTab(current.id, tab)} onBack={closeTopic} onTask={openTask} onRunner={readRunner} onSeen={() => looked.mark(topicNow.id)} onDiffLayout={setDiffLayout} />
          : screen.kind === 'proj' ? <ProjectScreen orch={current} board={board} topics={topics} active={active} onBack={closeTopic} onOpen={openTopic} onProject={root => pickProject(current.id, root)} />
          : screen.kind === 'eff' && board ? <EfficiencyScreen board={board} onBack={closeTopic} report={report} />
          : <TopicBoard orch={current} board={board} failure={boardFailure(current.id)} topics={topics} inbox={inbox} settings={settings} onOpen={openTopic} onTask={openTask} onRunner={readRunner} onSettings={() => openOrchConfig(current.id)} report={report} />)}
      </div>
      <div ref={talk} className="orch-talk" data-agent={current?.agent}
        onPointerDownCapture={() => setFocusIn(true)} onFocus={() => { if (Date.now() - lastInput.current < 400) setFocusIn(true); }}
        onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing && engaged && hasBoard && !document.querySelector('.quick-backdrop') && !(event.target as HTMLElement).closest('[role=menu], [role=dialog], dialog')) setFocusIn(false); }}>
        {list.filter(item => shown.includes(item.id)).map(item => <OrchChat key={item.id} item={item} shown={item.id === current?.id} focused={active && item.id === current?.id && !runner} visible={active && item.id === current?.id} ctx={ctx} floating={floating} />)}
        {floating && hasBoard && engaged && <IconButton icon="chevronDown" className="orch-talk-fold" label="접기" keys="Esc" onClick={fold} />}
      </div>
      {floating && slot && status && createPortal(status, slot)}
      {showPanel?.kind === 'runner' && current && <RunnerDrawer key={showPanel.runner.id} orchId={current.id} runner={showPanel.runner} hub={hub} active={active} settings={settings} onSettingsChange={setAll} onOpenSettings={onOpenSettings} pick={pick} report={report} onOpenInAde={openInAde} onClose={closeDetail} leaving={!panel} />}
      {showPanel && showPanel.kind !== 'runner' && board && <>
        <div className="orch-drawer-backdrop" aria-hidden="true" data-leaving={!panel || undefined} onClick={closeDetail} />
        <aside className="orch-drawer orch-panel" role="complementary" aria-label={showPanel.kind === 'task' ? '작업 상세' : showPanel.kind === 'reports' ? '보고서 모음' : '프로젝트 상세'} data-leaving={!panel || undefined} inert={!panel || undefined}>
          {showPanel.kind === 'reports' ? <ReportCenter board={board} onOpen={(taskId, reportId) => openTask(taskId, reportId || undefined)} onClose={closeDetail} />
            : showPanel.kind === 'task' ? <TaskDetail key={showPanel.task.id} board={board} task={showPanel.task} onRunner={readRunner} onClose={closeDetail} ask={ask}><TaskReports board={board} task={showPanel.task} focus={open?.kind === 'task' ? open.report : undefined} home={home} settings={settings} onDiffLayout={setDiffLayout} /></TaskDetail>
            : <ProjectDetail key={showPanel.project.root} board={board} project={showPanel.project} onClose={closeDetail} report={report} />}
        </aside>
      </>}
    </div>}
    {state && current && <OrchStatusBar orch={current} state={state} board={board} active={active} colors={settings.usageColors} usageStyle={settings.usageStyle} usageShown={settings.usageShown} claudeSession={settings.claudeSession} />}
    {creating && state && list.length > 0 && <NewOrchestrator projects={projects} devFolders={devFolders} onDevFolders={saveDevFolders} onDone={id => { setCreating(false); if (id) onSelect(id); }} onCancel={() => setCreating(false)} report={report} />}
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section>;
});

