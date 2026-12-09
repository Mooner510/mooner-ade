// The orchestration mode's screen (docs/ORCHESTRATOR.md, 7차 시안): the board of the orchestrator in front (TopicBoard.tsx) and, under it, the dock
// (OrchDock.tsx): one line (the receipt of what was just sent, else the conversation's last message), the status line, the composer. The board ends
// above the dock; nothing covers it. The conversation is not on the screen: the one line opens it in a sheet. A runner, a task or a project picked
// on the board or in the sidebar opens beside it. The conversation is the real chat pane (ChatPane, `embed`), bound to ADE's internal project where
// the orchestrators' chats live; the dock is its composer and status line. A phone shows the same, narrower.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ChatPane, type ChatCtx, type OrchDock, type OrchLast } from '../ChatPane';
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
import { AskChips, costChip, DockLine, itemChip, moreChip, moveWords, RunChip, sentStep, type Sent } from './OrchDock';
import { useFileChips, useLinkChips } from './chips';
import { useChatCtx } from './chat-ctx';
import { can, isRemote } from '../transport';
import { reportSeen } from '../seen';
import { useInbox } from './Inbox';
import { NewOrchestrator } from './NewOrchestrator';
import { ProjectDetail } from './ProjectPanel';
import { ReportCenter, TaskReports } from './ReportViewer';
import { RunnerDrawer } from './RunnerDrawer';
import { OrchStatusBar } from './StatusBar';
import { TopicBoard } from './TopicBoard';
import { TopicView, firstTab, type TopicTab } from './TopicView';
import { useSeen, useTopicRecords, useTopicScreen } from './topics-data';
import { buildTopics, type Topic } from './topics';
import { go, goTab, needOf, publishFacts, useScreen } from './topic-nav';
import { EfficiencyScreen, ProjectScreen } from './NavScreens';
import { orchBack } from './remote';
import { boardFailure, closeProject as closeProjectOf, pickProject, pickTask, refreshOrchestration, useBoard, useOrchView, OPEN_REPORT_EVENT, OPEN_ITEM_EVENT, findReport, findTask, type OpenItem, type BoardRunner, type ReportLink, type OrchState, type Orchestrator } from './store';
import './orchestration.css';
import './topics.css';
import type { ChatAgent } from '../api';

// One orchestrator's conversation: on the screen only its dock (composer, status line). Its props stay the same while the board changes, so a board
// update does not render the chat again: the line above the status line and the status line's first chip are empty slots the screen fills through portals.
// The mockup's narrow screen (700px or less): the composer's shorter idle line.
const NARROW = '(max-width: 700px)';
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => { const query = window.matchMedia(NARROW), change = () => setNarrow(query.matches); change(); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }, []);
  return narrow;
}
type Heard = { sent(orchId: string, text: string): void; last(orchId: string, last: OrchLast | null): void; topics(): Topic[] };
const OrchChat = memo(function OrchChat({ item, shown, focused, visible, ctx, topic, heard }: { item: Orchestrator; shown: boolean; focused: boolean; visible: boolean; ctx: ChatCtx; topic?: string; heard: Heard }) {
  const leaf = useMemo(() => ({ id: item.chatId, kind: 'chat' as const, agent: item.agent }), [item.chatId, item.agent]), noop = useCallback(() => {}, []);
  const slot = useMemo(() => <div className="orch-dock-top" data-orch={item.id} />, [item.id]), narrow = useNarrow();
  const dock = useMemo<OrchDock>(() => ({
    status: { lead: <span className="orch-sl-lead" data-orch={item.id} />, cost: state => costChip(state, heard.topics, item.id), more: moreChip, item: itemChip },
    topic, narrow, inBox: <div className="orch-kc-slot" data-orch={item.id} />, onSent: text => heard.sent(item.id, text), onLast: last => heard.last(item.id, last)
  }), [item.id, topic, narrow, heard]);
  return <div className="orch-chat" hidden={!shown}>
    <ChatPane embed="orchestrator" leaf={leaf} focused={focused} zoomed={false} visible={visible} ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} dockTop={slot} orchDock={dock} />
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
  const inbox = useInbox(current, state, report), records = useTopicRecords(current?.id, state, active);
  const { topics, turns, looked, later } = useTopicScreen(board, records, inbox, current?.id);
  // What is in front (the whole view, a topic, the project screen, the efficiency screen) is kept in topic-nav.ts, where the sidebar sets it too;
  // the sidebar lists the topics built here, and counts what waits on the user the same way.
  const screen = useScreen(current?.id);
  const topicNow = screen.kind === 'topic' ? topics.find(item => item.id === screen.id) : undefined;
  const topicTab: TopicTab = screen.kind === 'topic' && screen.tab ? screen.tab : topicNow ? firstTab(topicNow) : 'ov';
  useEffect(() => { if (current && screen.kind === 'topic' && !screen.tab && topicNow) goTab(current.id, firstTab(topicNow)); }, [current?.id, screen, topicNow]);
  const openTopic = useCallback((id: string, tab?: string) => { if (current) go(current.id, { kind: 'topic', id, tab: tab as TopicTab | undefined }); }, [current?.id]);
  const closeTopic = useCallback(() => { if (current) go(current.id, { kind: 'all' }); }, [current?.id]);
  const topicsRef = useRef(topics); topicsRef.current = topics;
  const need = needOf(topics, inbox.count, board?.stops.length ?? 0), effWarn = board?.efficiency?.signals.length ?? 0;
  useEffect(() => { if (current && board) publishFacts(current.id, { topics, need, effWarn, eff: Boolean(board.efficiency) }); }, [current?.id, board, topics, need, effWarn]);
  const open = detail && detail.orchId === current?.id ? detail.of : null;
  const readRunner = useCallback((id: string) => { if (current) setDetail({ orchId: current.id, of: { kind: 'runner', id } }); }, [current?.id]);
  const openTask = useCallback((id: string, report?: string) => { if (current) { setDetail({ orchId: current.id, of: { kind: 'task', id, report } }); pickTask(current.id, id); } }, [current?.id]);
  const openReports = useCallback(() => { if (current) setDetail(now => now?.orchId === current.id && now.of.kind === 'reports' ? null : { orchId: current.id, of: { kind: 'reports' } }); }, [current?.id]);
  // "보고서 보기" in the conversation (ChatPane NoticeCard): the task opens with its reports, the newest first.
  useEffect(() => {
    const open = (event: Event) => { const link = (event as CustomEvent<ReportLink>).detail; if (!link || link.orchId !== current?.id) return; const first = board?.reports.filter(item => item.taskId === link.taskId).sort((a, b) => b.updatedAt - a.updatedAt)[0]; openTask(link.taskId, first?.id); setHistory(false); };
    addEventListener(OPEN_REPORT_EVENT, open);
    return () => removeEventListener(OPEN_REPORT_EVENT, open);
  }, [current?.id, board, openTask]);
  // A link to a report or a task inside a card or a report.
  useEffect(() => {
    const open = (event: Event) => {
      const item = (event as CustomEvent<OpenItem>).detail;
      if (!item || !board || (item.orchId && item.orchId !== current?.id)) return;
      const head = item.report ? findReport(board, item.report) : undefined, task = head ? head.taskId : item.task ? findTask(board, item.task)?.id : undefined;
      if (task) { openTask(task, head?.id); setHistory(false); }
    };
    addEventListener(OPEN_ITEM_EVENT, open);
    return () => removeEventListener(OPEN_ITEM_EVENT, open);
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
  const hasBoard = Boolean(board && (board.tasks.length || board.runners.some(item => item.state !== 'archived') || board.queue.length || board.stops.length));
  const mobile = useMobile();
  // ---- the dock (OrchDock.tsx): the one line above the status line, and the conversation in a sheet that only a click opens ----
  // What was just sent (the receipt) and the conversation's last message, per orchestrator, as its chat reports them (ChatPane `orchDock`).
  const [sent, setSent] = useState<Record<string, Sent>>({}), [last, setLast] = useState<Record<string, OrchLast | null>>({});
  const [history, setHistory] = useState(false);
  const heard = useMemo<Heard>(() => ({
    sent: (orchId, text) => setSent(all => ({ ...all, [orchId]: { text, at: Date.now(), known: topicsRef.current.map(topic => topic.id) } })),
    // The receipt follows the conversation: the sent message, then the answer and the topics it went to (OrchDock.tsx `sentStep`).
    last: (orchId, said) => {
      setLast(all => all[orchId]?.from === said?.from && all[orchId]?.text === said?.text ? all : { ...all, [orchId]: said });
      setSent(all => { const now = all[orchId], next = now && said ? sentStep(now, said) : now; return next === now || !next ? all : { ...all, [orchId]: next }; });
    },
    topics: () => topicsRef.current
  }), []);
  // "잘못 갔어요": said to the orchestrator in words; the receipt shows the move until it answers.
  const sentRef = useRef(sent); sentRef.current = sent;
  const moveSent = useCallback((topic: Topic) => {
    const now = current && sentRef.current[current.id];
    if (!current || !now) return;
    const words = moveWords(now.text, topic.title);
    setSent(all => all[current.id] ? { ...all, [current.id]: { ...all[current.id], moved: { id: topic.id, text: words } } } : all);
    askOrchestrator(current.chatId, words);
  }, [current?.id, current?.chatId]);
  const clearSent = useCallback(() => { if (current) setSent(all => { const { [current.id]: _gone, ...rest } = all; return rest; }); }, [current?.id]);
  const openHistory = useCallback(() => setHistory(true), []), closeHistory = useCallback(() => setHistory(false), []);
  useEffect(() => { setHistory(false); }, [current?.id]);
  // The back gesture closes the conversation sheet, then what is open beside the board, then the topic.
  const back = useRef<() => boolean>(() => false);
  back.current = () => { if (history) { setHistory(false); return true; } if (panel) { closeDetail(); return true; } if (screen.kind !== 'all') { closeTopic(); return true; } return false; };
  useEffect(() => {
    if (!active) return;
    const handler = () => back.current();
    orchBack.current = handler;
    return () => { if (orchBack.current === handler) orchBack.current = null; };
  }, [active]);
  // Escape closes a task or a project beside the board (a runner's drawer closes itself), and the conversation sheet.
  useEffect(() => {
    if (!active || !panel || panel.kind === 'runner') return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !(event.target as HTMLElement | null)?.closest?.('.orch-talk')) { event.preventDefault(); closeDetail(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, panel?.kind, closeDetail]);
  useEffect(() => {
    if (!active || !history) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !document.querySelector('.quick-backdrop, dialog[open]')) { event.preventDefault(); setHistory(false); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, history]);

  // What the screen asks of the orchestrator in the user's words (merging a task's changes): sent in its conversation as if typed.
  const chatId = current?.chatId, ask = useCallback((text: string) => { if (chatId) askOrchestrator(chatId, text); }, [chatId]);
  const body = useRef<HTMLDivElement>(null), talk = useRef<HTMLDivElement>(null);
  const orchStatus = current?.status;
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
  // The slots each conversation keeps in its dock (the line above the status line, the status line's first chip), filled by portals so the chat itself is not rendered again.
  const [slots, setSlots] = useState<{ top: HTMLElement | null; lead: HTMLElement | null; box: HTMLElement | null }>({ top: null, lead: null, box: null });
  useLayoutEffect(() => {
    const find = (cls: string) => current ? talk.current?.querySelector<HTMLElement>(`.${cls}[data-orch="${current.id}"]`) ?? null : null;
    const top = find('orch-dock-top'), lead = find('orch-sl-lead'), box = find('orch-kc-slot');
    setSlots(previous => previous.top === top && previous.lead === lead && previous.box === box ? previous : { top, lead, box });
  });
  // A question chip in the composer's box: sent as if typed, with its receipt.
  const askChip = useCallback((text: string) => { if (current) { heard.sent(current.id, text); askOrchestrator(current.chatId, text); } }, [current?.id, current?.chatId, heard]);
  const asks = Math.max(inbox.count, topics.reduce((sum, topic) => sum + topic.asks, 0));
  const maxRunners = current?.config.runners?.maxActive ?? settings.orchestration.runners.maxActive;

  // A device paired for viewing chooses and makes nothing: with no orchestrator yet it only says so.
  // On a remote device the PC's value (orch/state) counts as soon as it arrives, before main.tsx lays it over the settings this page holds.
  const devFoldersSet = settings.orchestration.devFoldersSet || (isRemote && state?.settings.devFoldersSet === true);
  const devFolders = devFoldersSet ? (isRemote && state ? state.settings.devFolders : settings.orchestration.devFolders) : null;
  const saveDevFolders = useCallback((folders: string[]) => setSettings(all => ({ ...all, orchestration: { ...all.orchestration, devFolders: folders, devFoldersSet: true } })), [setSettings]);
  const watching = !can('orch/create'), nothing = watching && Boolean(state) && !list.length;
  const shownSent = current ? sent[current.id] ?? null : null, shownLast = current ? last[current.id] ?? null : null;
  return <section className="orch" hidden={!active} aria-label="오케스트레이션" data-feedback-region="오케스트레이션" style={{ '--chat-font': `${settings.chatFontSize}px` } as React.CSSProperties}>
    {mobile ? <header className="orch-mhead">
      <IconButton icon="panelLeft" className="bar-icon mobile-menu" label="오케스트레이터 목록" tip="header" onClick={() => setDrawer(open => !open)} />
      <strong className="orch-mhead-title">{current?.title ?? '오케스트레이션'}</strong>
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
    {state && list.length > 0 && <div ref={body} className="orch-body" data-board={hasBoard || undefined} data-history={history || undefined}>
      <div className="orch-main">
        {current && (topicNow && board
          ? <TopicView key={topicNow.id} orch={current} board={board} topic={topicNow} tab={topicTab} settings={settings} inbox={inbox} turns={turns} later={later} looked={looked} home={home} onTab={tab => goTab(current.id, tab)} onBack={closeTopic} onTask={openTask} onRunner={readRunner} onSeen={() => looked.mark(topicNow.id)} onDiffLayout={setDiffLayout} />
          : screen.kind === 'proj' ? <ProjectScreen orch={current} board={board} topics={topics} active={active} onBack={closeTopic} onOpen={openTopic} onProject={root => pickProject(current.id, root)} />
          : screen.kind === 'eff' && board ? <EfficiencyScreen board={board} onBack={closeTopic} report={report} />
          : <TopicBoard orch={current} board={board} failure={boardFailure(current.id)} topics={topics} inbox={inbox} turns={turns} later={later} looked={looked} home={home} settings={settings} onOpen={openTopic} onTask={openTask} onRunner={readRunner} report={report} />)}
      </div>
      {history && <>
        <div className="orch-scrim" aria-hidden="true" onClick={closeHistory} />
        <header className="orch-history-head"><h3>오케스트레이터와의 대화</h3><IconButton icon="x" className="orch-history-x" label="닫기" keys="Esc" onClick={closeHistory} /></header>
      </>}
      <div ref={talk} className="orch-talk" data-agent={current?.agent} role={history ? 'dialog' : undefined} aria-label={history ? '오케스트레이터와의 대화' : undefined}>
        {list.filter(item => shown.includes(item.id)).map(item => <OrchChat key={item.id} item={item} shown={item.id === current?.id} focused={active && item.id === current?.id && !runner} visible={active && item.id === current?.id} ctx={ctx} topic={item.id === current?.id ? topicNow?.title : undefined} heard={heard} />)}
      </div>
      {slots.top && current && createPortal(<DockLine sent={shownSent} last={shownLast} working={orchStatus === 'working'} topics={topics} onOpen={openHistory} onClear={clearSent} onTopic={openTopic} onMove={moveSent} />, slots.top)}
      {slots.box && current && createPortal(<AskChips onAsk={askChip} />, slots.box)}
      {slots.lead && current && createPortal(<RunChip orch={current} board={board} topics={topics} asks={asks} max={maxRunners} active={active} onOpen={openTopic} />, slots.lead)}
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
    {state && current && <OrchStatusBar orch={current} board={board} active={active} colors={settings.usageColors} usageStyle={settings.usageStyle} usageShown={settings.usageShown} claudeSession={settings.claudeSession} />}
    {creating && state && list.length > 0 && <NewOrchestrator projects={projects} devFolders={devFolders} onDevFolders={saveDevFolders} onDone={id => { setCreating(false); if (id) onSelect(id); }} onCancel={() => setCreating(false)} report={report} />}
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section>;
});

