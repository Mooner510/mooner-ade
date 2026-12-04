// The orchestration mode's screen (docs/ORCHESTRATOR.md): the user talks to one orchestrator, watches the board it keeps (tasks, their steps,
// the runners on them), answers what waits on them, and reads what the runners produced. The conversation is the real chat pane (ChatPane,
// `embed`), bound to ADE's internal project where the orchestrators' chats live, so everything a chat can do works here as it does in a tab.
// The sidebar (OrchestratorList.tsx) lists the orchestrators with their tasks; here are what waits on the user and the selected task in full, and
// the conversation as a column of its own, full height, on the right (or the left, settings.orchestrationLayout). The divider between the task
// and the conversation is dragged and its width saved (settings.orchestrationChatWidth); a window too narrow for both stacks them. Below: the status bar.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ChatPane, type ChatCtx } from '../ChatPane';
import type { DiffLayoutChoice, Settings } from '../Editor';
import type { OpenTarget } from '../ide-open';
import { Icon, IconButton } from '../Icon';
import { setDrawer, useMobile } from '../mobile';
import { QuickInput, type QuickItem, type QuickRequest } from '../QuickInput';
import type { Hub } from '../Workspace';
import { BoardAlerts, BoardEmpty, BoardNotes, modelText, TaskDetail } from './Board';
import { useFileChips, useLinkChips } from './chips';
import { useChatCtx } from './chat-ctx';
import { can, isRemote } from '../transport';
import { Inbox } from './Inbox';
import { NewOrchestrator } from './NewOrchestrator';
import { openOrchConfig } from './OrchestratorList';
import { ProjectDetail } from './ProjectPanel';
import { TaskReports } from './ReportViewer';
import { RunnerDrawer } from './RunnerDrawer';
import { OrchStatusBar } from './StatusBar';
import { chatWidthCss, clampChatWidth, CHAT_WIDTH, normalizeChatWidth } from './split';
import { orchBack } from './remote';
import { closeProject as closeProjectOf, pickTask, refreshOrchestration, shownTask, useBoard, useOrchView, type BoardRunner, type OrchState, type Orchestrator } from './store';
import './orchestration.css';

// One orchestrator's conversation. Its props stay the same while the board changes, so a board update does not render the chat again.
const OrchChat = memo(function OrchChat({ item, shown, focused, visible, ctx }: { item: Orchestrator; shown: boolean; focused: boolean; visible: boolean; ctx: ChatCtx }) {
  const leaf = useMemo(() => ({ id: item.chatId, kind: 'chat' as const, agent: item.agent }), [item.chatId, item.agent]), noop = useCallback(() => {}, []);
  return <div className="orch-chat" hidden={!shown}>
    <ChatPane embed="orchestrator" leaf={leaf} focused={focused} zoomed={false} visible={visible} ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} />
  </div>;
});

type Props = {
  active: boolean; hub: Hub; state: OrchState | null; error: string; selected: string; onSelect(id: string): void;
  settings: Settings; setSettings: Dispatch<SetStateAction<Settings>>; onOpenSettings(agent?: 'claude' | 'codex' | 'cursor'): void; report(cause: unknown): void;
  // The folders the user's projects are in (the open and recent ones), offered when an orchestrator is made.
  projects: { root: string; name: string }[];
  // "ADE 모드에서 열기": the runner's project is opened and its chat gets a tab there.
  onOpenRunner(runner: { root: string; chatId: string; agent: 'claude' | 'codex' | 'cursor'; cwd: string }): void;
};

export const OrchestrationView = memo(function OrchestrationView({ active, hub, state, error, selected, onSelect, settings, setSettings, onOpenSettings, report, projects, onOpenRunner }: Props) {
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

  // ---- the board of the orchestrator in front ----
  const board = useBoard(current?.id, state, active), layout = settings.orchestrationLayout;
  const setLayout = useCallback((next: 'board' | 'columns') => setSettings(all => all.orchestrationLayout === next ? all : { ...all, orchestrationLayout: next }), [setSettings]);
  // The conversation's width: dragging moves a CSS variable only, and the width is saved once the pointer is released.
  const body = useRef<HTMLDivElement>(null), chatWidth = normalizeChatWidth(settings.orchestrationChatWidth);
  const setChatWidth = useCallback((value: number) => setSettings(all => all.orchestrationChatWidth === value ? all : { ...all, orchestrationChatWidth: value }), [setSettings]);
  const startResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget, box = body.current, talk = handle.parentElement;
    if (!box || !talk) return;
    const startX = event.clientX, start = talk.getBoundingClientRect().width, sign = box.dataset.chat === 'left' ? 1 : -1; let width = clampChatWidth(start, box.clientWidth);
    handle.setPointerCapture(event.pointerId); handle.classList.add('dragging'); document.body.classList.add('resizing');
    const move = (e: PointerEvent) => { width = clampChatWidth(start + sign * (e.clientX - startX), box.clientWidth); box.style.setProperty('--orch-chat-w', `${width}px`); };
    const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); handle.classList.remove('dragging'); document.body.classList.remove('resizing'); setChatWidth(width); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  }, [setChatWidth]);
  // The task shown in full (the sidebar picks it, store.ts): the one picked, else the first still open, else the last one closed. A project shown in
  // full takes the task's place until a task is picked again (or it is closed).
  const view = useOrchView();
  const task = useMemo(() => shownTask(board, current && view.picked[current.id]), [board, current?.id, view.picked]);
  const project = current && board ? board.projects.find(item => item.root === view.place[current.id]) : undefined;
  const closeProject = useCallback(() => { if (current) closeProjectOf(current.id); }, [current?.id]);
  const [reading, setReading] = useState<{ orchId: string; runnerId: string } | null>(null);
  const runner = reading && board && reading.orchId === current?.id ? board.runners.find(item => item.id === reading.runnerId) : undefined;
  const readRunner = useCallback((id: string) => { if (current) setReading({ orchId: current.id, runnerId: id }); }, [current?.id]);
  const closeRunner = useCallback(() => setReading(null), []);
  // With the sidebar folded its task rows are gone: the task's header picks another one.
  const pickFrom = useCallback(() => {
    if (!current || !board) return;
    void pick('작업', board.tasks.map(item => ({ id: item.id, label: item.title, icon: item.status === 'done' ? 'check' as const : item.status === 'failed' ? 'error' as const : 'plan' as const, detail: item.status === 'active' ? '진행 중' : item.status === 'waiting' ? '자리 대기' : item.status === 'done' ? '완료' : item.status === 'failed' ? '실패' : '취소' }))).then(id => { if (id) pickTask(current.id, id); });
  }, [current?.id, board, pick]);
  const openInAde = useCallback((item: BoardRunner) => { setReading(null); onOpenRunner({ root: item.root, chatId: item.chatId, agent: item.agent, cwd: item.cwd }); }, [onOpenRunner]);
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
  // The board keeps its place beside the conversation from the start: with nothing on it yet it says what will come there, so the screen does not
  // rearrange itself under the user when the first task arrives. (A phone shows one of the two at a time and offers the board once it has something.)
  const hasContent = Boolean(board && (board.tasks.length || board.runners.some(item => item.state !== 'archived') || board.queue.length || board.stops.length || project));
  const hasBoard = Boolean(current);
  // A phone (760px and narrower, mobile.ts): one of the two at a time, the conversation or the board (what waits on the user, then the task), switched
  // in a top bar that also opens the drawer. Picking a task or a project in the drawer shows the board, picking an orchestrator its conversation
  // (main.tsx sends `ade:orch-pane`). New questions only change the number on the switch.
  const mobile = useMobile(), [pane, setPane] = useState<'talk' | 'board'>('talk');
  const panes = mobile && Boolean(current) && (hasContent || (current?.needs ?? 0) > 0), shownPane = panes ? pane : 'talk';
  useEffect(() => {
    const show = (event: Event) => { const next = (event as CustomEvent<'talk' | 'board'>).detail; if (next === 'talk' || next === 'board') setPane(next); };
    addEventListener('ade:orch-pane', show);
    return () => removeEventListener('ade:orch-pane', show);
  }, []);
  // The back gesture closes a runner's conversation, then goes from the board back to the conversation.
  const back = useRef<() => boolean>(() => false);
  back.current = () => { if (reading) { setReading(null); return true; } if (panes && pane === 'board') { setPane('talk'); return true; } return false; };
  useEffect(() => {
    if (!active) return;
    const handler = () => back.current();
    orchBack.current = handler;
    return () => { if (orchBack.current === handler) orchBack.current = null; };
  }, [active]);

  // A device paired for viewing chooses and makes nothing: with no orchestrator yet it only says so.
  // On a remote device the PC's value (orch/state) counts as soon as it arrives, before main.tsx lays it over the settings this page holds.
  const devFoldersSet = settings.orchestration.devFoldersSet || (isRemote && state?.settings.devFoldersSet === true);
  const devFolders = devFoldersSet ? (isRemote && state ? state.settings.devFolders : settings.orchestration.devFolders) : null;
  const saveDevFolders = useCallback((folders: string[]) => setSettings(all => ({ ...all, orchestration: { ...all.orchestration, devFolders: folders, devFoldersSet: true } })), [setSettings]);
  const watching = !can('orch/create'), nothing = watching && Boolean(state) && !list.length;
  return <section className="orch" hidden={!active} aria-label="오케스트레이션" data-feedback-region="오케스트레이션" data-layout={layout} style={{ '--chat-font': `${settings.chatFontSize}px` } as React.CSSProperties}>
    {mobile && <header className="orch-mhead">
      <IconButton icon="panelLeft" className="bar-icon mobile-menu" label="오케스트레이터 목록" tip="header" onClick={() => setDrawer(open => !open)} />
      <strong className="orch-mhead-title">{current?.title ?? '오케스트레이션'}</strong>
      {panes && current && <span className="orch-mtabs" role="tablist" aria-label="화면">
        <button type="button" role="tab" aria-selected={shownPane === 'talk'} onClick={() => setPane('talk')}>대화</button>
        <button type="button" role="tab" aria-selected={shownPane === 'board'} onClick={() => setPane('board')}>보드{current.needs > 0 && <em className="mode-count" aria-label={`확인 필요 ${current.needs}개`}>{current.needs}</em>}</button>
      </span>}
    </header>}
    {error && !state && <div className="orch-fail" role="alert"><span>{error}</span><button type="button" className="secondary" onClick={() => void refreshOrchestration()}>다시 시도</button></div>}
    {nothing && <div className="orch-empty" role="status"><span>아직 오케스트레이터가 없어요. PC나 제어 권한으로 연결한 기기에서 만들 수 있어요.</span></div>}
    {!watching && state && !list.length && <NewOrchestrator first projects={projects} devFolders={devFolders} onDevFolders={saveDevFolders} onDone={onSelect} report={report} />}
    {state && list.length > 0 && <div ref={body} className="orch-body" data-board={hasBoard || undefined} data-mpane={mobile ? shownPane : undefined} data-chat={layout === 'columns' ? 'left' : 'right'} style={{ '--orch-chat-w': chatWidthCss(chatWidth) } as React.CSSProperties}>
      {/* One scroll for the whole column: what waits on the user, what holds the runners back, the task (or project) in full, then what was put off. */}
      <div className="orch-main">
        {current && <Inbox orch={current} state={state} settings={settings} report={report} onRunner={board ? readRunner : undefined} />}
        {board && <BoardAlerts board={board} />}
        {board && project && <ProjectDetail board={board} project={project} onClose={closeProject} report={report} />}
        {board && task && !project && <TaskDetail board={board} task={task} onRunner={readRunner} onPick={pickFrom}><TaskReports board={board} task={task} home={home} settings={settings} onDiffLayout={setDiffLayout} /></TaskDetail>}
        {board && !task && !project && <BoardEmpty />}
        {board && <BoardNotes board={board} onRunner={readRunner} report={report} />}
      </div>
      <div className="orch-talk" data-agent={current?.agent}>
        {hasBoard && <div className="orch-resizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="대화 너비 조절 (더블클릭: 기본값)" aria-valuemin={CHAT_WIDTH.min} aria-valuemax={CHAT_WIDTH.max} aria-valuenow={chatWidth || undefined}
          data-tip={'끌기: 너비 조절\n더블클릭: 기본 너비 (Enter)'} onPointerDown={startResize} onDoubleClick={() => setChatWidth(CHAT_WIDTH.fallback)}
          onKeyDown={event => {
            const grow = layout === 'columns' ? 'ArrowRight' : 'ArrowLeft';
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); const now = event.currentTarget.parentElement?.getBoundingClientRect().width ?? chatWidth; setChatWidth(clampChatWidth(now + (event.key === grow ? 24 : -24), body.current?.clientWidth ?? 0)); }
            else if (event.key === 'Enter' || event.key === 'Home') { event.preventDefault(); setChatWidth(CHAT_WIDTH.fallback); }
          }} />}
        {current && !mobile && <header className="orch-pane-head orch-chat-head">
          <Icon name={current.agent} size={14} /><strong>{current.title}</strong>{current.model && <small title="모델과 Effort. 입력창 아래에서 바꿉니다">{modelText(current.model, current.effort)}</small>}
          {can('orch/update') && <IconButton icon="settings" label="이 오케스트레이터 설정" onClick={() => openOrchConfig(current.id)} />}
          {hasBoard && <IconButton icon="splitH" label={layout === 'board' ? '대화를 왼쪽으로' : '대화를 오른쪽으로'} onClick={() => setLayout(layout === 'board' ? 'columns' : 'board')} />}
        </header>}
        {list.filter(item => shown.includes(item.id)).map(item => <OrchChat key={item.id} item={item} shown={item.id === current?.id} focused={active && item.id === current?.id && !runner} visible={active && item.id === current?.id} ctx={ctx} />)}
      </div>
      {runner && current && <RunnerDrawer key={runner.id} orchId={current.id} runner={runner} hub={hub} active={active} settings={settings} onSettingsChange={setAll} onOpenSettings={onOpenSettings} pick={pick} report={report} onOpenInAde={openInAde} onClose={closeRunner} />}
    </div>}
    {state && current && <OrchStatusBar orch={current} state={state} board={board} active={active} colors={settings.usageColors} usageStyle={settings.usageStyle} />}
    {creating && state && list.length > 0 && <NewOrchestrator projects={projects} devFolders={devFolders} onDevFolders={saveDevFolders} onDone={id => { setCreating(false); if (id) onSelect(id); }} onCancel={() => setCreating(false)} report={report} />}
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section>;
});
