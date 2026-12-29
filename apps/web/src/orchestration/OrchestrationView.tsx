// Frozen as Orchestrator V1 on 2026-12-21: bug fixes only, no new features (docs/plan/ORCH_REVIEW_20261221.md, docs/ORCHESTRATOR.md).
// The orchestrator's board (TopicBoard.tsx) sits above its chat dock. The status line in the dock opens the conversation and composer
// beside the board, or fills the work area on a phone. The same ChatPane supplies the composer in both layouts. While the conversation
// is closed, HudStream shows the latest exchange over the board.
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ChatPane, type ChatCtx, type OrchDock, type OrchLast } from '../ChatPane';
import type { DiffLayoutChoice, Settings } from '../Editor';
import type { OpenTarget } from '../ide-open';
import { Icon, IconButton } from '../Icon';
import { setDrawer, useMobile } from '../mobile';
import { QuickInput, type QuickItem, type QuickRequest } from '../QuickInput';
import type { Hub } from '../Workspace';
import { clampTalkWidth, TALK_DEFAULT, TALK_MIN, TALK_KEY, TALK_STEP, readTalkWidth } from './talk-width';
import { TaskDetail } from './Board';
import { askOrchestrator } from './Changes';
// What is open beside the topics: a runner's conversation, a task with its report, the reports, or a project.
export type DetailOf = { kind: 'runner'; id: string } | { kind: 'task'; id: string; report?: string } | { kind: 'reports' } | { kind: 'project'; root: string };
import { useLinger } from './motion';
import { costChip, HistoryChip, receiptOf, receiptWords, RunChip, sentStep, type Sent } from './OrchDock';
import { taskTint, tintOf, topicTint } from './TopicParts';
import { say } from './Decisions';
import { HudStream } from './HudStream';
import { hudNext, type HudExchange } from './hud';
import { useFileChips, useLinkChips } from './chips';
import { chipProject } from './chip-paths';
import { useChatCtx } from './chat-ctx';
import { ChatSurface } from '../ChatSurface';
import { HomeProject } from './sources';
import { can, isRemote } from '../transport';
import { reportSeen } from '../seen';
import { useInbox } from './Inbox';
import { NewOrchestrator } from './NewOrchestrator';
import { ProjectDetail } from './ProjectPanel';
import { ReportCenter, TaskReports } from './ReportViewer';
import { RunnerDrawer } from './RunnerDrawer';
import { openOrchConfig } from './OrchestratorList';
import { OrchStatusBar } from './StatusBar';
import { PanelResizer, panelWidthStyle, useEdgeResize } from '../PanelResizer';
import { TopicBoard } from './TopicBoard';
import { BoardViewSwitch, Space, useBoardView } from './Space';
import { PluginStage } from './PluginStage';
import { AskPanel, useAsksWidth } from './AskPanel';
import { useStageScreens } from './stage-screens';
import { TopicView, firstTab, narrowTopic, type TopicTab } from './TopicView';
import { useSeen, useTopicRecords, useTopicScreen } from './topics-data';
import { asksOf, buildTopics, type Topic } from './topics';
import { go, goTab, needOf, publishFacts, useScreen } from './topic-nav';
import { EfficiencyScreen, ProjectScreen } from './NavScreens';
import { orchBack } from './remote';
import { watchMarkFailures } from './report-read';
import { boardFailure, closeProject as closeProjectOf, pickProject, pickTask, refreshOrchestration, useBoard, useOrchView, OPEN_REPORT_EVENT, OPEN_ITEM_EVENT, findReport, findTask, type OpenItem, type BoardRunner, type ReportLink, type OrchState, type Orchestrator } from './store';
import './orchestration.css';
import './topics.css';
import type { ChatAgent } from '../api';

// One orchestrator's conversation: on the screen only its dock (composer, status line). Its props stay the same while the board changes, so a board
// update does not render the chat again: the line above the status line and the status line's first chip are empty slots the screen fills through portals.
type Heard = { sent(orchId: string, text: string): void; last(orchId: string, last: OrchLast | null): void; topics(): Topic[] };
const OrchChat = memo(function OrchChat({ item, shown, focused, visible, ctx, topic, heard }: { item: Orchestrator; shown: boolean; focused: boolean; visible: boolean; ctx: ChatCtx; topic?: string; heard: Heard }) {
  const leaf = useMemo(() => ({ id: item.chatId, kind: 'chat' as const, agent: item.agent }), [item.chatId, item.agent]), noop = useCallback(() => {}, []);
  const slot = useMemo(() => <div className="orch-dock-top" data-orch={item.id} />, [item.id]);
  const dock = useMemo<OrchDock>(() => ({
    status: { lead: <span className="orch-sl-lead" data-orch={item.id} />, cost: state => costChip(state, heard.topics, item.id), keep: ['share', 'cost'] },
    topic, onSent: text => heard.sent(item.id, text), onLast: last => heard.last(item.id, last)
  }), [item.id, topic, heard]);
  return <div className="orch-chat" hidden={!shown}>
    <ChatPane embed="orchestrator" leaf={leaf} focused={focused} zoomed={false} visible={visible} ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} dockTop={slot} orchDock={dock} />
  </div>;
});

type Props = {
  active: boolean; hub: Hub; state: OrchState | null; error: string; selected: string; onSelect(id: string): void;
  settings: Settings; setSettings: Dispatch<SetStateAction<Settings>>; onOpenSettings(tab?: ChatAgent | 'accounts'): void; report(cause: unknown): void;
  headerTools: ReactNode;
  // The folders the user's projects are in (the open and recent ones), offered when an orchestrator is made.
  projects: { root: string; name: string }[];
  // "ADE 모드에서 열기": the runner's project is opened and its chat gets a tab there.
  onOpenRunner(runner: { root: string; chatId: string; agent: ChatAgent; cwd: string }): void;
  // A file a card or a report names, opened in ADE's editor (its folder is opened as a project when it is not yet).
  onOpenFile?(folder: string, file: string, location: { line?: number; column?: number }): Promise<void>;
};

export const OrchestrationView = memo(function OrchestrationView({ active, hub, state, error, selected, onSelect, settings, setSettings, onOpenSettings, report, projects, onOpenRunner, onOpenFile, headerTools }: Props) {
  const homeId = state?.homeId ?? '', list = useMemo(() => (state?.orchestrators ?? []).filter(item => !item.archivedAt), [state]);
  const current = list.find(item => item.id === selected) ?? list[0];
  const mobile = useMobile();
  // Task, report, project and space peek drawers share one dragged width. The runner's conversation drawer keeps its own.
  const panelDrawer = useEdgeResize({
    storageKey: 'ade.orch.panelDrawer', min: 360, max: 1100, fallback: 620, sign: -1, reserve: 72,
    rowOf: el => el.closest<HTMLElement>('.orch-body'),
    measure: el => el.parentElement?.getBoundingClientRect().width ?? 620,
  });
  const talk = useRef<HTMLElement>(null), talkHeading = useRef<HTMLHeadingElement>(null), talkId = useId();
  const [history, setHistory] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null), [talkW, setTalkW] = useState<number | null>(readTalkWidth), [dragging, setDragging] = useState(false);
  const commitTalkW = useCallback((value: number | null) => {
    setTalkW(value);
    try { if (value == null) localStorage.removeItem(TALK_KEY); else localStorage.setItem(TALK_KEY, String(value)); } catch { /* storage is optional */ }
  }, []);
  const talkWidthNow = () => clampTalkWidth(talkW ?? TALK_DEFAULT, bodyRef.current?.clientWidth ?? 0);
  const startTalkResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX, start = talkWidthNow(), body = bodyRef.current?.clientWidth ?? 0, bar = event.currentTarget;
    bar.setPointerCapture(event.pointerId);
    setDragging(true); document.body.classList.add('resizing');
    const move = (e: PointerEvent) => setTalkW(clampTalkWidth(start + startX - e.clientX, body));
    const stop = (e: PointerEvent) => {
      bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', stop); bar.removeEventListener('pointercancel', stop);
      document.body.classList.remove('resizing'); setDragging(false);
      commitTalkW(clampTalkWidth(start + startX - e.clientX, body));
    };
    bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', stop); bar.addEventListener('pointercancel', stop);
  };
  const openHistory = useCallback(() => setHistory(true), []);
  const closeHistory = useCallback(() => {
    if (talk.current?.contains(document.activeElement)) {
      talk.current.querySelector<HTMLButtonElement>('.orch-chat:not([hidden]) .orch-chip-talk')?.focus({ preventScroll: true });
    }
    setHistory(false);
  }, []);
  useLayoutEffect(() => { if (active && history) talkHeading.current?.focus({ preventScroll: true }); }, [active, history]);
  useEffect(() => { setHistory(false); }, [current?.id]);
  useEffect(() => {
    if (!active || !mobile) return;
    const onPane = (event: Event) => { if ((event as CustomEvent<'board' | 'talk'>).detail === 'board') closeHistory(); };
    addEventListener('ade:orch-pane', onPane);
    return () => removeEventListener('ade:orch-pane', onPane);
  }, [active, mobile, closeHistory]);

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
  // A check (확인함, 모두 읽음) that did not reach the PC is said, not dropped: the result is back among the new ones.
  useEffect(() => watchMarkFailures(report), [report]);
  const inbox = useInbox(current, state, report), records = useTopicRecords(current?.id, state, active);
  const { topics, turns, looked, later } = useTopicScreen(board, records, inbox, current?.id);
  // What is in front (the whole view, a topic, the project screen, the efficiency screen) is kept in topic-nav.ts, where the sidebar sets it too;
  // the sidebar lists the topics built here, and counts what waits on the user the same way.
  const screen = useScreen(current?.id);
  const topicNow = screen.kind === 'topic' ? topics.find(item => item.id === screen.id) : undefined;
  const topicTab: TopicTab = screen.kind === 'topic' && screen.tab ? screen.tab : topicNow ? firstTab(topicNow) : 'ov';
  useEffect(() => { if (current && screen.kind === 'topic' && !screen.tab && topicNow) goTab(current.id, firstTab(topicNow)); }, [current?.id, screen, topicNow]);
  const openTopic = useCallback((id: string, tab?: string) => {
    if (!current) return;
    go(current.id, { kind: 'topic', id, tab: tab as TopicTab | undefined });
    if (mobile) closeHistory();
  }, [current?.id, mobile, closeHistory]);
  const closeTopic = useCallback(() => { if (current) go(current.id, { kind: 'all' }); }, [current?.id]);
  const topicsRef = useRef(topics); topicsRef.current = topics;
  // The canvas keeps its place while a piece of work is read: a unit pressed opens beside it (`peek`), not instead of it.
  // `task`: 그 주제 안에서 누른 작업(한 러너가 이어 맡은 작업들은 한 주제라, 주제만으로는 어느 베이를 눌렀는지 알 수 없다).
  const [peek, setPeek] = useState<{ orchId: string; id: string; tab?: TopicTab; task?: string } | null>(null);
  const pickTopic = useCallback((id: string | null, tab?: string, task?: string) => setPeek(id && current ? { orchId: current.id, id, tab: tab as TopicTab | undefined, ...(task && { task }) } : null), [current?.id]);
  const pickPeekTask = useCallback((task: string | undefined) => setPeek(now => now && { orchId: now.orchId, id: now.id, ...(task && { task }) }), []);
  const closePeek = useCallback(() => setPeek(null), []);
  // Picking the orchestrator in the sidebar (OrchestratorList.tsx openWhole) is the way back to its whole view: the conversation sheet and the piece
  // of work open beside the canvas close, on a PC as on a phone.
  useEffect(() => {
    const home = () => { closeHistory(); setPeek(null); };
    addEventListener('ade:orch-home', home);
    return () => removeEventListener('ade:orch-home', home);
  }, [closeHistory]);
  // The whole view is a canvas ("스페이스") or the cards one under the other ("목록"); a phone has only the cards, and so has a board with nothing on it or one that never loaded (the list says those).
  // A plugin's view of the board (plugin API v5, PluginStage.tsx) is a third one, "무대", on a PC and in a window of another PC; a phone keeps the cards.
  const stages = useStageScreens(), stageScreen = mobile ? undefined : stages[0];
  const [boardView, setBoardView] = useBoardView(stageScreen?.name), failure = boardFailure(current?.id);
  const showList = useCallback(() => setBoardView('list'), [setBoardView]);
  const stageFailed = useCallback((message: string) => { setBoardView('space'); report(new Error(message)); }, [setBoardView, report]);
  const stageOn = boardView === 'stage' && Boolean(stageScreen) && !mobile;
  const spaceOn = boardView === 'space' && !mobile && (topics.length > 0 || turns.some(turn => turn.topicId === null));
  const peekTopic = (spaceOn || stageOn) && screen.kind === 'all' && peek && peek.orchId === current?.id ? topics.find(item => item.id === peek.id) : undefined;
  const peekOne = peekTopic && board ? narrowTopic(peekTopic, peek?.task, board) : undefined, peekTitle = peekOne && peekOne !== peekTopic ? peekOne.subs[0]!.title : peekTopic?.title;
  const peekTab: TopicTab = peek?.tab ?? (peekOne ? firstTab(peekOne) : 'ov');
  // The questions as a list at the side of the canvas (AskPanel.tsx): a column of the board's area, so the canvas makes room for it.
  const [asksFor, setAsksFor] = useState<string | null>(null), [asksWidth, setAsksWidth] = useAsksWidth();
  const asksOn = spaceOn && screen.kind === 'all' && asksFor === current?.id;
  const askCount = useMemo(() => asksOf(turns).length, [turns]);
  const toggleAsks = useCallback(() => setAsksFor(now => now === current?.id ? null : current?.id ?? null), [current?.id]);
  const closeAsks = useCallback(() => setAsksFor(null), []);
  const need = needOf(topics, inbox.count, board?.stops.length ?? 0), effWarn = board?.efficiency?.signals.length ?? 0;
  useEffect(() => { if (current && board) publishFacts(current.id, { topics, need, effWarn, eff: Boolean(board.efficiency) }); }, [current?.id, board, topics, need, effWarn]);
  const open = detail && detail.orchId === current?.id ? detail.of : null;
  const readRunner = useCallback((id: string) => { if (current) setDetail({ orchId: current.id, of: { kind: 'runner', id } }); }, [current?.id]);
  const openTask = useCallback((id: string, report?: string) => { if (current) { setDetail({ orchId: current.id, of: { kind: 'task', id, report } }); pickTask(current.id, id); } }, [current?.id]);
  const openReports = useCallback(() => { if (current) setDetail(now => now?.orchId === current.id && now.of.kind === 'reports' ? null : { orchId: current.id, of: { kind: 'reports' } }); }, [current?.id]);
  // "보고서 보기" in the conversation (ChatPane NoticeCard): the task opens with its reports, the newest first.
  useEffect(() => {
    const open = (event: Event) => {
      const link = (event as CustomEvent<ReportLink>).detail;
      if (!link || link.orchId !== current?.id) return;
      const first = board?.reports.filter(item => item.taskId === link.taskId).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      openTask(link.taskId, first?.id);
      if (mobile) closeHistory();
    };
    addEventListener(OPEN_REPORT_EVENT, open);
    return () => removeEventListener(OPEN_REPORT_EVENT, open);
  }, [current?.id, board, openTask, mobile, closeHistory]);
  // A link to a report or a task inside a card or a report.
  useEffect(() => {
    const open = (event: Event) => {
      const item = (event as CustomEvent<OpenItem>).detail;
      if (!item || !board || (item.orchId && item.orchId !== current?.id)) return;
      const head = item.report ? findReport(board, item.report) : undefined, task = head ? head.taskId : item.task ? findTask(board, item.task)?.id : undefined;
      if (task) {
        openTask(task, head?.id);
        if (mobile) closeHistory();
      }
    };
    addEventListener(OPEN_ITEM_EVENT, open);
    return () => removeEventListener(OPEN_ITEM_EVENT, open);
  }, [current?.id, board, openTask, mobile, closeHistory]);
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
  useFileChips(() => front.current.active, (target: OpenTarget) => chipProject(target, front.current.board?.runners ?? [], { projectId: front.current.homeId, chatId: front.current.chatId }), pick, report, onOpenFile);
  const home = useMemo(() => ({ projectId: homeId, chatId: current?.chatId ?? '' }), [homeId, current?.chatId]);
  const setDiffLayout = useCallback((diffLayout: DiffLayoutChoice) => setSettings(all => ({ ...all, diffLayout })), [setSettings]);
  const hasBoard = Boolean(board && (board.tasks.length || board.runners.some(item => item.state !== 'archived') || board.queue.length || board.stops.length));
  // ---- the dock (OrchDock.tsx): the stream above the composer while the conversation is closed ----
  // What was just sent (where it went) and the last exchange (the stream), per orchestrator, as its chat reports them (ChatPane `orchDock`).
  const [sent, setSent] = useState<Record<string, Sent>>({}), [hud, setHud] = useState<Record<string, HudExchange | null>>({});
  const heard = useMemo<Heard>(() => ({
    sent: (orchId, text) => setSent(all => ({ ...all, [orchId]: { text, at: Date.now(), known: topicsRef.current.map(topic => topic.id) } })),
    // The receipt follows the conversation: the sent message, then the answer and the topics it went to (OrchDock.tsx `sentStep`).
    last: (orchId, said) => {
      setSent(all => { const now = all[orchId], next = now && said ? sentStep(now, said) : now; return next === now || !next ? all : { ...all, [orchId]: next }; });
      setHud(all => { const now = all[orchId] ?? null, next = hudNext(now, said?.hud ?? null, said?.working ?? false); return next === now ? all : { ...all, [orchId]: next }; });
    },
    topics: () => topicsRef.current
  }), []);
  const changeHud = useCallback((next: HudExchange) => { if (current) setHud(all => ({ ...all, [current.id]: next })); }, [current?.id]);
  // On a phone the back gesture returns to the board before closing what was open on it.
  const back = useRef<() => boolean>(() => false);
  back.current = () => { if (history) { closeHistory(); return true; } if (panel) { closeDetail(); return true; } if (screen.kind !== 'all') { closeTopic(); return true; } return false; };
  useEffect(() => {
    if (!active) return;
    const handler = () => back.current();
    orchBack.current = handler;
    return () => { if (orchBack.current === handler) orchBack.current = null; };
  }, [active]);
  // Escape closes the pane in use, after its own shortcuts and menus have handled the key.
  useEffect(() => {
    if (!active || (!panel && !history && !peekTopic && !asksOn)) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('.quick-backdrop, dialog[open]')) return;
      const inTalk = talk.current?.contains(event.target as Node | null);
      if (history && (mobile || inTalk || !panel)) closeHistory();
      else if (panel && (!inTalk || panel.kind === 'runner')) closeDetail();
      else if (peekTopic && !panel && !inTalk) setPeek(null);
      else if (asksOn && !panel && !inTalk && !(event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable]')) setAsksFor(null);
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, panel?.kind, history, mobile, closeHistory, closeDetail, peekTopic?.id, asksOn]);

  // What the screen asks of the orchestrator in the user's words (merging a task's changes): sent in its conversation as if typed.
  const chatId = current?.chatId, ask = useCallback((text: string) => { if (chatId) askOrchestrator(chatId, text); }, [chatId]);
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
  const [slots, setSlots] = useState<{ top: HTMLElement | null; lead: HTMLElement | null }>({ top: null, lead: null });
  useLayoutEffect(() => {
    const find = (cls: string) => current ? talk.current?.querySelector<HTMLElement>(`.${cls}[data-orch="${current.id}"]`) ?? null : null;
    const top = find('orch-dock-top'), lead = find('orch-sl-lead');
    setSlots(previous => previous.top === top && previous.lead === lead ? previous : { top, lead });
  });
  const maxRunners = current?.config.runners?.maxActive ?? settings.orchestration.runners.maxActive;
  const keepDays = current?.config.runners?.keepDays ?? settings.orchestration.runners.keepDays;
  // The small menu of a piece of work on the canvas (its "…" and the right button): only what the list and the topic's screen already do.
  const topicMenu = useCallback(async (id: string) => {
    const topic = topicsRef.current.find(item => item.id === id), orch = current;
    if (!topic || !orch) return;
    const turn = topic.turns.find(item => !item.later), review = turn?.t === 'review' ? turn.task : undefined;
    const items: QuickItem[] = [{ id: 'side', label: '옆에 열기', icon: 'panelLeft' }, { id: 'full', label: '전체 화면으로 열기', icon: 'maximize' },
      ...(review ? [{ id: 'ack', label: '확인함', icon: 'check' as const }, { id: 'result', label: '결과 보기', icon: 'file' as const }] : turn ? [{ id: 'turn', label: '결정 보기', icon: 'alert' as const }] : []),
      { id: 'say', label: '이 일에 대해 말하기', icon: 'chat' }];
    const chosen = await pick(topic.title, items);
    if (chosen === 'side') pickTopic(id); else if (chosen === 'turn') pickTopic(id, 'turn');
    else if (chosen === 'full') { setPeek(null); openTopic(id); }
    else if (chosen === 'ack' && review) looked.ack(review.id); else if (chosen === 'result' && review) openTask(review.id);
    else if (chosen === 'say') say(orch, `「${topic.title}」 `);
  }, [current, pick, pickTopic, openTopic, openTask, looked]);

  // A device paired for viewing chooses and makes nothing: with no orchestrator yet it only says so.
  // On a remote device the PC's value (orch/state) counts as soon as it arrives, before main.tsx lays it over the settings this page holds.
  const devFoldersSet = settings.orchestration.devFoldersSet || (isRemote && state?.settings.devFoldersSet === true);
  const devFolders = devFoldersSet ? (isRemote && state ? state.settings.devFolders : settings.orchestration.devFolders) : null;
  const saveDevFolders = useCallback((folders: string[]) => setSettings(all => ({ ...all, orchestration: { ...all.orchestration, devFolders: folders, devFoldersSet: true } })), [setSettings]);
  const watching = !can('orch/create'), nothing = watching && Boolean(state) && !list.length;
  const shownSent = current ? sent[current.id] ?? null : null, shownHud = current ? hud[current.id] ?? null : null;
  // Where the message in the stream went: only for the message just sent from here (the receipt follows that one).
  const where = shownSent?.mine && !shownSent.past && shownHud ? receiptWords(receiptOf(shownSent, topics, orchStatus === 'working')) : '';
  return <HomeProject.Provider value={homeId}><section className="orch" hidden={!active} aria-label="오케스트레이션" data-feedback-region="오케스트레이션" style={{ '--chat-font': `${settings.chatFontSize}px` } as React.CSSProperties}>
    {mobile ? <header className="orch-mhead">
      <IconButton icon="panelLeft" className="bar-icon mobile-menu" label="오케스트레이터 목록" tip="header" onClick={() => setDrawer(open => !open)} />
      <strong className="orch-mhead-title">{current?.title ?? '오케스트레이션'}</strong>
      {current && state && list.length > 0 && <RunChip orch={current} board={board} topics={topics} need={need} max={maxRunners} active={active} talking={orchStatus === 'working'} onOpen={openTopic} />}
      {headerTools}
    </header> : <header className="tabbar orch-topbar" data-feedback-region="상단 바">
      {/* Which orchestrator this is and how it stands: what waits on the user, or whether work goes on, and its runners (the window says more). */}
      {current && state && list.length > 0 && <span className="orch-head"><strong className="orch-head-title">{current.title}</strong><RunChip orch={current} board={board} topics={topics} need={need} max={maxRunners} active={active} talking={orchStatus === 'working'} onOpen={openTopic} /></span>}
      <span className="drag-space" />
      {current && state && list.length > 0 && screen.kind === 'all' && <BoardViewSwitch view={boardView} stage={stageScreen?.name} onChange={setBoardView} />}
      {current && can('orch/update') && <IconButton icon="tune" className="bar-icon" label="오케스트레이터 설정" onClick={() => openOrchConfig(current.id)} />}
      {headerTools}
    </header>}
    {!state && !error && <div className="orch-empty" role="status"><span>오케스트레이션을 불러오는 중이에요</span></div>}
    {error && state && <div className="orch-fail" role="alert"><span>최신 내용을 불러오지 못했어요. 지금 보이는 것은 이전 내용이에요.</span><button type="button" className="secondary" onClick={() => void refreshOrchestration()}>다시 시도</button></div>}
    {error && !state && <div className="orch-fail" role="alert"><span>{error}</span><button type="button" className="secondary" onClick={() => void refreshOrchestration()}>다시 시도</button></div>}
    {nothing && <div className="orch-empty" role="status"><span>아직 오케스트레이터가 없어요. PC나 제어 권한으로 연결한 기기에서 만들 수 있어요.</span></div>}
    {!watching && state && !list.length && <NewOrchestrator first projects={projects} devFolders={devFolders} onDevFolders={saveDevFolders} onDone={onSelect} report={report} />}
    {state && list.length > 0 && <div ref={bodyRef} className="orch-body" style={(history && talkW != null) || asksOn ? { ...(history && talkW != null && { '--orch-talk-w': `${talkW}px` }), ...(asksOn && { '--asks-w': `${asksWidth}px` }) } as React.CSSProperties : undefined} {...tintOf(current?.agent, current?.model)} data-board={hasBoard || undefined} data-history={history || undefined} data-stage={(stageOn && !topicNow && screen.kind === 'all') || undefined} data-asks={asksOn || undefined}>
      <div className="orch-main" data-asks={asksOn || undefined}>
        {current && (topicNow && board
          ? <TopicView key={topicNow.id} orch={current} board={board} topic={topicNow} tab={topicTab} settings={settings} inbox={inbox} turns={turns} later={later} looked={looked} home={home} onTab={tab => goTab(current.id, tab)} onBack={closeTopic} onTask={openTask} onRunner={readRunner} onSeen={() => looked.mark(topicNow.id, topicNow.fresh.map(task => task.id))} onReports={openReports} onDiffLayout={setDiffLayout} focus={screen.kind === 'topic' ? screen.focus : undefined} />
          : screen.kind === 'proj' ? <ProjectScreen orch={current} board={board} topics={topics} active={active} onBack={closeTopic} onOpen={openTopic} onProject={root => pickProject(current.id, root)} />
          : screen.kind === 'eff' && board ? <EfficiencyScreen board={board} onBack={closeTopic} report={report} />
          : stageOn && stageScreen && board ? <PluginStage key={`${current.id}:${stageScreen.id}`} screen={stageScreen} orch={current} board={board} topics={topics} turns={turns} max={maxRunners} active={active} hud={shownHud} where={where} focused={runner?.id ?? null} onHud={changeHud} onRunner={readRunner} onPick={pickTopic} onConversation={openHistory} onFail={stageFailed} />
          : spaceOn && board ? <Space orch={current} board={board} failure={failure} topics={topics} turns={turns} looked={looked} need={need} max={maxRunners} selected={peekTopic?.id} selectedTask={peekOne && peekOne !== peekTopic ? peek?.task : undefined} onPick={pickTopic} onMenu={topicMenu} onTask={openTask} onRunner={readRunner} onList={showList} report={report} keepDays={keepDays} askCount={askCount} asksOpen={asksOn} onAsks={toggleAsks} />
          : <TopicBoard orch={current} board={board} failure={failure} topics={topics} inbox={inbox} turns={turns} later={later} looked={looked} home={home} settings={settings} onOpen={openTopic} onTask={openTask} onRunner={readRunner} report={report} />)}
        {asksOn && current && board && <AskPanel orch={current} board={board} inbox={inbox} later={later} looked={looked} settings={settings} onTask={openTask} onRunner={readRunner} turns={turns} topics={topics} width={asksWidth} onWidth={setAsksWidth} onClose={closeAsks} />}
      </div>
      <section ref={talk} id={talkId} className="orch-talk" data-agent={current?.agent} aria-labelledby={history ? `${talkId}-title` : undefined}>
        {history && <div className="orch-talk-resizer" data-dragging={dragging || undefined} role="separator" tabIndex={0} aria-orientation="vertical" aria-label="대화 너비 조절 (더블클릭: 기본값)" aria-valuemin={TALK_MIN} aria-valuenow={talkWidthNow()}
          onPointerDown={startTalkResize} onDoubleClick={() => commitTalkW(null)}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === 'Home') { event.preventDefault(); commitTalkW(null); return; }
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            commitTalkW(clampTalkWidth(talkWidthNow() + (event.key === 'ArrowLeft' ? TALK_STEP : -TALK_STEP), bodyRef.current?.clientWidth ?? 0));
          }} />}
        {history && <header className="orch-history-head"><h3 ref={talkHeading} id={`${talkId}-title`} tabIndex={-1}>오케스트레이터와의 대화</h3><IconButton icon="x" className="orch-history-x" label="오케스트레이터와의 대화 닫기" keys="Esc" onClick={closeHistory} /></header>}
        {list.filter(item => shown.includes(item.id)).map(item => <OrchChat key={item.id} item={item} shown={item.id === current?.id} focused={active && item.id === current?.id && (!runner || (history && !mobile))} visible={active && item.id === current?.id} ctx={ctx} topic={item.id === current?.id ? (topicNow ?? peekTopic)?.title : undefined} heard={heard} />)}
      </section>
      {slots.top && current && !history && createPortal(<>
        {/* The piece of work open beside the canvas, named over the composer, with the way to say something about it (the composer's own "이 일에 대해 말하기"). */}
        {peekTopic && <p className="sp-talk"><span>「{peekTopic.title}」</span>{can('chat/send') && <button type="button" onClick={() => say(current, `「${peekTopic.title}」 `)}>이 일에 대해 말하기</button>}</p>}
        {/* The orchestrator's answer, read in its chat as the conversation reads it (pictures, file chips, ui fences). */}
        {/* Not over a runner's drawer: its own composer sits where the stream would float. An answer not seen yet comes back when the drawer closes. */}
        {!stageOn && showPanel?.kind !== 'runner' && <ChatSurface source={home} settings={settings}><HudStream item={shownHud} where={where} active={active} onChange={changeHud} onOpen={openHistory} /></ChatSurface>}</>, slots.top)}
      {slots.lead && current && createPortal(<HistoryChip open={history} controls={talkId} onClick={history ? closeHistory : openHistory} />, slots.lead)}
      {/* A piece of work opened from the canvas: the topic's own screen in a drawer beside it (the runner's drawer's shape and ways to close). */}
      {peekTopic && board && current && <aside className="orch-drawer orch-panel sp-peek" role="complementary" aria-label={`작업 ${peekTitle}`} {...topicTint(peekTopic)} data-sized={panelDrawer.width != null || undefined} style={panelWidthStyle('--orch-drawer-w', panelDrawer.width)}>
        <PanelResizer label="패널 너비 조절 (더블클릭: 기본값)" edge="start" resize={panelDrawer} min={360} max={1100} />
        <header className="orch-pane-head"><strong>{peekTitle}</strong><span className="sp-peek-gap" />
          <button type="button" className="secondary" onClick={() => { setPeek(null); openTopic(peekTopic.id, peekTab); }}><Icon name="maximize" size={13} />전체 화면으로 열기</button>
          <IconButton icon="x" label="닫기" keys="Esc" onClick={closePeek} /></header>
        <div className="sp-peek-body"><TopicView key={peekTopic.id} orch={current} board={board} topic={peekTopic} task={peek?.task} onPickTask={pickPeekTask} tab={peekTab} settings={settings} inbox={inbox} turns={turns} later={later} looked={looked} home={home} onTab={tab => setPeek(now => now && { ...now, tab })} onBack={closePeek} onTask={openTask} onRunner={readRunner} onSeen={() => looked.mark(peekTopic.id, peekTopic.fresh.map(task => task.id))} onReports={openReports} onDiffLayout={setDiffLayout} /></div>
      </aside>}
      {showPanel?.kind === 'runner' && current && <RunnerDrawer key={showPanel.runner.id} orchId={current.id} runner={showPanel.runner} hub={hub} active={active && !(history && mobile)} focused={active && !history} settings={settings} onSettingsChange={setAll} onOpenSettings={onOpenSettings} pick={pick} report={report} onOpenInAde={openInAde} onClose={closeDetail} leaving={!panel} />}
      {showPanel && showPanel.kind !== 'runner' && board && <>
        <div className="orch-drawer-backdrop" aria-hidden="true" data-leaving={!panel || undefined} onClick={closeDetail} />
        <aside className="orch-drawer orch-panel" {...(showPanel.kind === 'task' ? taskTint(board.runners, showPanel.task.id) : {})} role="complementary" aria-label={showPanel.kind === 'task' ? '작업 상세' : showPanel.kind === 'reports' ? '보고서 모음' : '프로젝트 상세'} data-leaving={!panel || undefined} inert={!panel || undefined} data-sized={panelDrawer.width != null || undefined} style={panelWidthStyle('--orch-drawer-w', panelDrawer.width)}>
          <PanelResizer label="패널 너비 조절 (더블클릭: 기본값)" edge="start" resize={panelDrawer} min={360} max={1100} />
          {showPanel.kind === 'reports' ? <ReportCenter board={board} onOpen={(taskId, reportId) => openTask(taskId, reportId || undefined)} onClose={closeDetail} />
            : showPanel.kind === 'task' ? <TaskDetail key={showPanel.task.id} board={board} task={showPanel.task} onRunner={readRunner} onClose={closeDetail} ask={ask}><TaskReports board={board} task={showPanel.task} focus={open?.kind === 'task' ? open.report : undefined} home={home} settings={settings} onDiffLayout={setDiffLayout} /></TaskDetail>
            : <ProjectDetail key={showPanel.project.root} board={board} project={showPanel.project} settings={settings} onClose={closeDetail} report={report} />}
        </aside>
      </>}
    </div>}
    {state && current && <OrchStatusBar orch={current} board={board} active={active} colors={settings.usageColors} usageStyle={settings.usageStyle} usageShown={settings.usageShown} claudeSession={settings.claudeSession} />}
    {creating && state && list.length > 0 && <NewOrchestrator projects={projects} devFolders={devFolders} onDevFolders={saveDevFolders} onDone={id => { setCreating(false); if (id) onSelect(id); }} onCancel={() => setCreating(false)} report={report} />}
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section></HomeProject.Provider>;
});

