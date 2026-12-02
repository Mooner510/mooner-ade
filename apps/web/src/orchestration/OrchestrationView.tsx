// The orchestration mode's screen (docs/ORCHESTRATOR.md): the user talks to one orchestrator, watches the board it keeps (tasks, their steps,
// the runners on them), answers what waits on them, and reads what the runners produced. The conversation is the real chat pane (ChatPane,
// `embed`), bound to ADE's internal project where the orchestrators' chats live, so everything a chat can do works here as it does in a tab.
// Two arrangements of the same four parts (settings.orchestrationLayout): the board (tasks at the left; what waits, the selected task and the
// conversation stacked beside them) and three columns (the conversation, the progress, the selected task).
import { memo, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ChatPane } from '../ChatPane';
import type { DiffLayoutChoice, Settings } from '../Editor';
import type { OpenTarget } from '../ide-open';
import { QuickInput, type QuickItem, type QuickRequest } from '../QuickInput';
import type { Hub } from '../Workspace';
import { TaskDetail, TaskList } from './Board';
import { useFileChips, useLinkChips } from './chips';
import { useChatCtx } from './chat-ctx';
import { DevFolders } from './DevFolders';
import { Inbox } from './Inbox';
import { NewOrchestrator } from './NewOrchestrator';
import { ProjectDetail } from './ProjectPanel';
import { TaskReports } from './ReportViewer';
import { RunnerDrawer } from './RunnerDrawer';
import { refreshOrchestration, useBoard, type BoardRunner, type OrchState } from './store';
import './orchestration.css';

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
  const noop = useCallback(() => {}, []);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const open = () => setCreating(true);
    addEventListener('ade:orch-new', open);
    return () => removeEventListener('ade:orch-new', open);
  }, []);

  // ---- the board of the orchestrator in front ----
  const board = useBoard(current?.id, state, active), layout = settings.orchestrationLayout;
  const setLayout = useCallback((next: 'board' | 'columns') => setSettings(all => all.orchestrationLayout === next ? all : { ...all, orchestrationLayout: next }), [setSettings]);
  // The task shown in full: the one the user picked, else the first that is still open, else the last one closed. Remembered per orchestrator.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const task = useMemo(() => {
    if (!board || !current) return undefined;
    return board.tasks.find(item => item.id === picked[current.id]) ?? board.tasks.find(item => item.status === 'active' || item.status === 'waiting') ?? [...board.tasks].sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))[0];
  }, [board, current?.id, picked]);
  // A project shown in full takes the task's place until a task is picked again (or it is closed).
  const [place, setPlace] = useState<Record<string, string>>({});
  const project = current && board ? board.projects.find(item => item.root === place[current.id]) : undefined;
  const selectTask = useCallback((id: string) => { if (current) { setPicked(previous => ({ ...previous, [current.id]: id })); setPlace(previous => ({ ...previous, [current.id]: '' })); } }, [current?.id]);
  const selectProject = useCallback((root: string) => { if (current) setPlace(previous => ({ ...previous, [current.id]: previous[current.id] === root ? '' : root })); }, [current?.id]);
  const closeProject = useCallback(() => { if (current) setPlace(previous => ({ ...previous, [current.id]: '' })); }, [current?.id]);
  const [reading, setReading] = useState<{ orchId: string; runnerId: string } | null>(null);
  const runner = reading && board && reading.orchId === current?.id ? board.runners.find(item => item.id === reading.runnerId) : undefined;
  const readRunner = useCallback((id: string) => { if (current) setReading({ orchId: current.id, runnerId: id }); }, [current?.id]);
  const closeRunner = useCallback(() => setReading(null), []);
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
  // Nothing on the board yet: the conversation has the screen to itself.
  const hasBoard = Boolean(board && (board.tasks.length || board.runners.some(item => item.state !== 'archived') || board.queue.length || board.stops.length || project));

  const folders = !settings.orchestration.devFoldersSet && Boolean(state);
  return <section className="orch" hidden={!active} aria-label="오케스트레이션" data-feedback-region="오케스트레이션" data-layout={layout}>
    {error && !state && <div className="orch-fail" role="alert"><span>{error}</span><button type="button" className="secondary" onClick={() => void refreshOrchestration()}>다시 시도</button></div>}
    {folders && <DevFolders active={active} onConfirm={devFolders => setSettings(all => ({ ...all, orchestration: { ...all.orchestration, devFolders, devFoldersSet: true } }))} report={report} />}
    {state && !folders && !list.length && <NewOrchestrator first projects={projects} settings={settings} onDone={onSelect} report={report} />}
    {state && !folders && list.length > 0 && <div className="orch-body" data-board={hasBoard || undefined}>
      {hasBoard && board && <TaskList board={board} selected={task?.id ?? ''} project={project?.root ?? ''} layout={layout} onSelect={selectTask} onProject={selectProject} onRunner={readRunner} onLayout={setLayout} report={report} />}
      {current && <Inbox orch={current} state={state} settings={settings} report={report} onRunner={board ? readRunner : undefined} />}
      {hasBoard && board && project && <ProjectDetail board={board} project={project} onClose={closeProject} report={report} />}
      {hasBoard && board && task && !project && <TaskDetail board={board} task={task} onRunner={readRunner}><TaskReports board={board} task={task} home={home} settings={settings} onDiffLayout={setDiffLayout} /></TaskDetail>}
      <div className="orch-talk">
        {list.filter(item => shown.includes(item.id)).map(item => <div key={item.id} className="orch-chat" hidden={item.id !== current?.id}>
          <ChatPane embed="orchestrator" leaf={{ id: item.chatId, kind: 'chat', agent: item.agent }} focused={active && item.id === current?.id && !runner} zoomed={false} visible={active && item.id === current?.id} ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} />
        </div>)}
      </div>
      {runner && current && <RunnerDrawer key={runner.id} orchId={current.id} runner={runner} hub={hub} active={active} settings={settings} onSettingsChange={setAll} onOpenSettings={onOpenSettings} pick={pick} report={report} onOpenInAde={openInAde} onClose={closeRunner} />}
    </div>}
    {creating && state && list.length > 0 && <NewOrchestrator projects={projects} settings={settings} onDone={id => { setCreating(false); if (id) onSelect(id); }} onCancel={() => setCreating(false)} report={report} />}
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section>;
});
