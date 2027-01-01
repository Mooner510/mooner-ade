import { AppKeysContext, appKey, appKeysOf, keyBelongsToField, keyPlace, matches, showAppKey } from './shortcuts';
import { QuickInput, fuzzy, type QuickItem, type QuickRequest, type QuickSource } from './QuickInput';
import { agentOrder, dispatchProjects, noteDispatchAgent, onTaskNews, orphanRoots, pickDetail, queueBackgroundChat, queuedTasks, readDispatchAgent, setQueuedTasks, tellTaskNews, type AgentPick, type QueuedTask } from './task-dispatch';
import { TaskRow, useQueuedTasks } from './TaskRows';
import { modelChoices, type AgentModels } from './ModelSelect';
import { displayModel, effortLabel } from './chat-model';
import { useHiddenAgents } from './installed-agents';
import { installTooltips } from './tooltip';
import { startFocusReturn } from './focus-return';
import { dragStartsOnButton, notePress } from './drag-guard';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { useExit, useNotice, useTipNotice } from './use-notice';
import { Spotlight } from './Spotlight';
import { BgAnimTip } from './BgAnimTip';
import { api, basename, chooseFolder } from './api';
import { RemotePcDialog, remoteBridge } from './RemotePc';
import { can, closeRemote, isRemote, onRemoteBack, openEvents, phoneScreenReady, readOnly, remoteClient, remoteVibrate, startDataSaver, type Events } from './transport';
import { useClipboardInbox, WelcomeClipBar } from './ClipboardShare';
import { setDrawer, useDrawer, useMobile, useSwipeClose, useSwipeOpen, useSwipeOpenChoice, closeDrawer, openDrawer, noKeyboard } from './mobile';
import { agentNames, defaultSettings, migrateSettings, syncMonacoTheme, TOUR_VERSION, type Settings } from './Editor';
import { installThemes, nextTheme, themeById } from './themes';
import { playSound } from './sound';
import { Icon, IconButton, type IconName } from './Icon';
import { visibleSections, type Section } from './settings-sections';
import { KeyGuide } from './KeyGuide';
import { bindKeyGuide, bindSettingsSection, openKeyGuide, openSettingsSection } from './app-events';
import { attentionTargets, nextAttention } from './attention-nav';
import { DeskView } from './desk/DeskView';
import { OPEN_DIFF_EVENT } from './TurnChanges';
import { deskHere, onDeskChanged, ORCH_VERSION, useDesk, useDeskState } from './desk/store';
import { treeKey, type TreeRow } from './tree-nav';
import { useWindowAttention } from './window-attention';
import { toast } from './toast';
import type { PaletteEntry, PaletteHost } from './palette';
import { AppUpdate, RemoteUpdateLayer, remoteUpdateReconnected, setRemoteUpdate } from './AppUpdate';
import { onPluginChatOpen, onPluginNotice, onPluginsOpen, pluginsBridge, usePluginsState, usePluginUpdateCount, type PluginChatNotice } from './PluginSettings';
import { remoteConsoleEvent, remoteConsoleReconnected } from './console-events';
import { AppVersion, Modal } from './views';
import { CacheTimer } from './Panes';
import { expiredCacheTabIds } from './cache-timer-state';
import { Splash } from './Splash';
import { Hint } from './Hint';
import { changelogDue, changelogVersions, hasUnreadChangelog, setChangelogDue, syncChangelogVersion } from './changelog-meta';
import { bindUsageReview } from './usage-review-open';
import { syncUsageLedger } from './usage-sync';
import { refreshUsageMeters } from './Usage';
import { LEGACY_CHANGELOG_VERSION } from './changelog-state';
import { Workspace, showKeys, type Command, type Hub, type AgentAlert, type WorkspaceHandle, type WorkspaceStatus, type TerminalCursors } from './Workspace';
import { ErrorBoundary } from './error-boundary';
import { errorText, pushError } from './errors';
import { byLastUsed, ideList, rememberIde, type IdeList } from './ide-open';
import { IdeIcon } from './IdeIcon';
import { GithubRepoPicker, type GithubRepo } from './GithubRepoPicker';
import { copyText } from './toast';
import { ErrorCorner } from './error-ui';
import { FeedbackPanel } from './FeedbackPanel';
import { FeedbackCapture } from './FeedbackCapture';
import { bytesToBase64 } from './feedback-model';
import type { FileLocation } from './file-buffer';
import { menuKeys, useFitMenu } from './use-fit-menu';
import { canCapture, endCapture, ensureDraft, feedbackCall, openFeedback, refreshFeedback, requestCapture, useFeedback } from './feedback-store';
import '@material-symbols/font-400/outlined.css';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/noto-sans-kr/wght.css';
import '@fontsource-variable/jetbrains-mono/wght.css';

// data-blurred: the window is not the one in use. A blur also comes when focus moves into a chat's UI iframe, so it is decided by hasFocus() a tick later.
const syncFocus = () => document.documentElement.toggleAttribute('data-blurred', !document.hasFocus() && !document.documentElement.hasAttribute('data-keep-anim'));
addEventListener('focus', syncFocus); addEventListener('blur', () => setTimeout(syncFocus)); syncFocus();
import './style.css';
import './mobile.css';
import { WorktreeRowMark } from './ChatWorktree';
import { OrchestratorList, newOrchestrator } from './orchestration/OrchestratorList';
import { needsCount, onOrchEvent, orchAvailable, refreshOrchestration, tellOrchEvents, useOrchestration } from './orchestration/store';
import { useNeeds } from './orchestration/topic-nav';
import { orchNotice } from './orchestration/notify';
import { readScreens } from './orchestration/stage-screens';
import { pageEvent, readPages, readPanels } from './plugin-screens';
import { RemotePluginAsks, remotePluginsChanged } from './plugins-remote';
import { goResult } from './orchestration/topic-nav';
import { saveSettingsHere, settingsToSave, sharedSettings } from './remote-settings';
import { deviceView, keepDeviceView, orchBack, orchHere, orchSettingsHere, orchSettingsOf, sameOrchSettings } from './orchestration/remote';
import { SchedulerView, newWorkflow } from './scheduler/SchedulerView';
import { SchedulerList } from './scheduler/SchedulerList';
import { QuickBar, schedPaletteEntries, WidgetLayer } from './scheduler/QuickRun';
import { ConfirmHost } from './scheduler/RunControl';
import { needsOf, onSchedChanged, schedEditable, schedHere, setSchedLive, useScheduler } from './scheduler/store';
import { edgeHaptic, haptic, hapticTarget, setHapticEnabled } from './haptic';
import type { ChatAgent } from './api';

// What a remote device may ask of its PC (an older remote plugin offers neither): sending a task to a project, and the PC's GitHub repositories to clone.
const sendTaskHere = !isRemote || can('task/send'), githubHere = !isRemote || can('github/repos');
const refreshQueued = () => api<{ tasks: QueuedTask[] }>('task/list').then(result => setQueuedTasks(result.tasks)).catch(() => {});
// Opened on demand, so they are loaded then and not with the first screen (a phone gets every file over a slow link).
const SettingsModal = lazy(() => import('./Settings').then(module => ({ default: module.SettingsModal })));
const Tutorial = lazy(() => import('./Tutorial').then(module => ({ default: module.Tutorial })));
const Changelog = lazy(() => import('./Changelog').then(module => ({ default: module.Changelog })));
const UsageReview = lazy(() => import('./UsageReview').then(module => ({ default: module.UsageReview })));
const OrchestrationView = lazy(() => import('./orchestration/OrchestrationView').then(module => ({ default: module.OrchestrationView })));
installThemes();
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

type Entry = { root: string; id: string };
type Recent = { id?: string; root: string; pinned?: boolean };
type TabDrag = { root: string; id: string; pane?: string };
type TabDrop = { id: string; mode: 'merge' } | { id: string; mode: 'before' | 'after'; y: number };
type ProjectMenuTarget = { x: number; y: number; root: string; id: string };
type TabMenuTarget = { x: number; y: number; root: string; tabId: string; paneId?: string };
function tabDropTarget(list: HTMLUListElement, tabs: WorkspaceStatus['tabs'], y: number, drag: TabDrag): TabDrop | null {
  const boxes = [...list.querySelectorAll(':scope > li[draggable=true]')].map(row => row.getBoundingClientRect());
  if (!boxes.length) return null;

  let slot = boxes.findIndex(box => y < box.bottom);
  if (slot < 0) slot = boxes.length;
  const box = boxes[slot];
  if (box && y >= box.top) {
    const id = tabs[slot].id;
    if (id === drag.id) return null;
    const ratio = (y - box.top) / box.height;
    if (ratio >= 0.25 && ratio <= 0.75) return { id, mode: 'merge' };
    if (ratio > 0.75) slot++;
  }

  // The bottom of one tab and the top of the next share one insertion slot.
  const previous = tabs[slot - 1], next = tabs[slot];
  if (!drag.pane && (previous?.id === drag.id || next?.id === drag.id)) return null;
  const bottom = boxes[slot - 1]?.bottom, top = boxes[slot]?.top;
  const line = bottom === undefined ? top - 1 : top === undefined ? bottom + 1 : (bottom + top) / 2;
  return { id: (next ?? previous).id, mode: next ? 'before' : 'after', y: line - list.getBoundingClientRect().top };
}
const idle: WorkspaceStatus = { id: '', name: '', loaded: false, attention: 0, tabs: [], activeTab: '' };
const sameStatus = (a: WorkspaceStatus, b: WorkspaceStatus) => (Object.keys(a) as (keyof WorkspaceStatus)[]).every(key => key === 'tabs' ? JSON.stringify(a.tabs) === JSON.stringify(b.tabs) : a[key] === b[key]);
// First and last character, so projects that start alike (app-web, app-api) stay distinguishable.
const initials = (name: string) => (name.length > 1 ? name[0] + name[name.length - 1] : name).toUpperCase();
const shortName = (root: string) => basename(root.replace(/\\/g, '/'));

// One event stream serves every open project (the /ws socket, or a phone's link to its PC). Each project subscribes by id and only receives messages tagged with it.
// A project can have more than one listener (its workspace, and the orchestration mode reading a runner's conversation in it): the stream is
// asked for the project once, by the first, and let go with the last.
// `onSettings`: settings changed away from this window (an agent's ade-control, a remote device's orchestration settings), to lay over what it holds.
function useHub(enabled: boolean, onSettings: (changed: Partial<Settings>) => void, onProjectLists: () => void) {
  const [connection, setConnection] = useState('연결 대기');
  const settingsSink = useRef(onSettings); settingsSink.current = onSettings;
  const projectListsSink = useRef(onProjectLists); projectListsSink.current = onProjectLists;
  const state = useRef({ events: null as Events | null, open: false, subs: new Map<string, Map<(message: any) => void, (() => TerminalCursors) | undefined>>() });
  const sendSubscription = (projectId: string) => {
    const { events, subs } = state.current;
    const sources = subs.get(projectId);
    const since = remoteClient === 'phone' && sources ? [...sources.values()].find(source => source)?.() : undefined;
    events?.send({ type: 'subscribe', projectId, ...(since && Object.keys(since).length && { since }) });
  };
  const hub = useMemo<Hub>(() => ({
    subscribe(projectId, handler, cursors) {
      const { subs, open } = state.current, first = !subs.has(projectId);
      if (first) subs.set(projectId, new Map());
      subs.get(projectId)!.set(handler, cursors);
      if (first && open) sendSubscription(projectId);
      return () => {
        const mine = subs.get(projectId);
        if (!mine?.delete(handler) || mine.size) return;
        subs.delete(projectId);
        if (state.current.open) state.current.events?.send({ type: 'unsubscribe', projectId });
      };
    },
    send(message) { return state.current.open && Boolean(state.current.events?.send(message)); }
  }), []);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false, generation = 0;
    const events = openEvents(text => {
      if (stopped) return;
      let message: any;
      try { message = JSON.parse(text); } catch { return; }
      // The feedback inbox is global: the screen with no project open (no subscribers) must hear it too; the store folds a burst into one reload.
      if (message.type === 'feedback/changed') { void refreshFeedback(); return; }
      // So is the orchestration mode's state (the list, what waits on the user): it is read again, whichever screen is in front.
      if (message.type === 'orch/changed') { void refreshOrchestration(); tellOrchEvents(message.events); return; }
      // The accounts changed (one was added here, or by signing in with the CLI itself): the settings page reads them again (Settings.tsx).
      if (message.type === 'agent-accounts/changed') { window.dispatchEvent(new Event('ade-accounts-changed')); return; }
      // A setting the app and the CLIs share changed, here or in the CLI: whoever shows it reads it again (AgentDefaults.tsx).
      if (message.type === 'agent-settings/changed') { window.dispatchEvent(new Event('ade-agent-settings-changed')); return; }
      // …and the scheduler's (its Commands, what runs, the schedules): any window may have a run button somewhere.
      if (message.type === 'sched/changed') { onSchedChanged(message); return; }
      // …and the orchestration screens plugins offer (the stage): the view switch asks again.
      // …and what the plugins page shows (a remote device asks again; the PC's window has its bridge).
      if (message.type === 'plugins/changed') { remotePluginsChanged(); return; }
      if (message.type === 'plugins/ui-changed') { readScreens(); return; }
      // …and the pages plugins add to the scheduler (API v6): the list, and what the server relays to an open one.
      if (message.type === 'plugins/pages-changed') { readPages(); return; }
      if (message.type === 'plugins/panels-changed') { readPanels(); return; }
      if (message.type === 'plugin/page') { pageEvent(message); return; }
      // The PC's own update (a remote device draws its countdown and restart from this; the PC's window has its own bridge).
      if (message.type === 'app/update') { if (isRemote) setRemoteUpdate(message.state); return; }
      // A console tab's events on a remote device (the remote-access plugin sends them while a tab is open; the PC's window has its bridge).
      if (message.type === 'plugin/console') { if (isRemote) remoteConsoleEvent(message.event); return; }
      // …and 새 작업 보내기 (task-dispatch.ts): a task became a chat (its tab is added without moving there), or its send failed after it started.
      if (message.type === 'task/changed') { tellTaskNews(message); return; }
      // …and the desk (desk/store.ts): its requests or a chat of theirs changed.
      if (message.type === 'desk/changed') { onDeskChanged(message); return; }
      if (message.type === 'usage/changed') {
        if ((message.provider === 'claude' || message.provider === 'codex' || message.provider === 'grok') && typeof message.account === 'string') refreshUsageMeters(message.provider, message.account);
        return;
      }
      // …and changed settings (local server `settings/patch`, `orch/settings/set`): they apply at once, and the next save writes them back unchanged.
      if (message.type === 'settings/changed') { if (message.settings && typeof message.settings === 'object' && !Array.isArray(message.settings)) settingsSink.current(message.settings); return; }
      if (message.type === 'projects/changed') { projectListsSink.current(); return; }
      // Errors that name no project are shown by every project; everything else goes to its owner.
      const told = typeof message.projectId === 'string' ? [state.current.subs.get(message.projectId)] : [...state.current.subs.values()];
      for (const handlers of told) if (handlers) for (const handler of [...handlers.keys()]) handler(message);
    }, open => {
      const opening = ++generation;
      state.current.open = false;
      setSchedLive(open);
      if (!open) { setConnection('연결 끊김, 재연결 중'); return; }
      setConnection('연결됨');
      remoteUpdateReconnected();
      remoteConsoleReconnected(); remotePluginsChanged();
      // A session that saves data turns it on before its first subscription (each new session of the link starts with it off).
      void startDataSaver().then(() => {
        if (stopped || opening !== generation || !state.current.events) return;
        state.current.open = true;
        projectListsSink.current();
        for (const projectId of state.current.subs.keys()) sendSubscription(projectId);
      });
    });
    state.current.events = events;
    return () => { stopped = true; state.current.open = false; state.current.events = null; events.close(); };
  }, [enabled]);
  return { hub, connection };
}

type PickerProps = { ready: boolean; recent: Recent[]; open: Set<string>; errorScope: string; onOpen(path: string): Promise<void>; onCreate(name: string, parent: string, git: boolean): Promise<void>; onClone(url: string, parent: string, name: string, account?: string): Promise<void>; onPin(root: string, pinned: boolean): void; onRemove(root: string): Promise<void>; onClose?(): void };
type PickerTab = 'open' | 'create' | 'clone';
const pickerTabs: { id: PickerTab; label: string; icon: IconName }[] = [
  { id: 'open', label: '기존 프로젝트 추가', icon: 'folder' },
  { id: 'create', label: '새 프로젝트 생성', icon: 'folderPlus' },
  { id: 'clone', label: 'GitHub에서 가져오기', icon: 'branch' }
];
// Where a create/clone will land, shown before it happens; the separator follows whatever the parent path already uses.
const joinPath = (parent: string, name: string) => !parent || !name ? '' : parent.replace(/[\\/]+$/, '') + (parent.includes('\\') ? '\\' : '/') + name;
const repoName = (url: string) => url.trim().replace(/\.git$/, '').replace(/\/+$/, '').split(/[/:]/).pop() || '';
type FolderFieldProps = { label: string; ariaLabel: string; title: string; value: string; placeholder: string; disabled: boolean; onChange(path: string): void; onError(message: string): void };
function FolderField({ label, ariaLabel, title, value, placeholder, disabled, onChange, onError }: FolderFieldProps) {
  const [picking, setPicking] = useState(false);
  const pick = () => {
    if (disabled || picking) return;
    setPicking(true); onError('');
    void chooseFolder(title, value).then(picked => { if (picked) onChange(picked); }).catch(cause => onError(cause instanceof Error ? cause.message : String(cause))).finally(() => setPicking(false));
  };
  // Read-only: a click (or Enter/Space) opens the dialog. onChange stays only so scripted tests can still fill it.
  return <div className="field"><span className="field-label">{label}</span><div className="folder-field">
    <input readOnly aria-label={ariaLabel} className="folder-path" value={value} title={value} placeholder={picking ? '폴더 선택 창에서 고르는 중…' : placeholder} disabled={disabled}
      onClick={pick} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(); } }} onChange={event => onChange(event.target.value)} />
    <button type="button" className={value ? '' : 'primary'} disabled={disabled || picking} onClick={pick}><Icon name="folder" size={15} />{picking ? '선택 중…' : value ? '변경…' : '폴더 선택…'}</button>
  </div></div>;
}
function PickerCard({ ready, recent, open, errorScope, onOpen, onCreate, onClone, onPin, onRemove, onClose }: PickerProps) {
  const [tab, setTab] = useState<PickerTab>(() => { try { const saved = localStorage.getItem('ade-picker-tab'); return pickerTabs.some(item => item.id === saved) ? saved as PickerTab : 'open'; } catch { return 'open'; } });
  const [path, setPath] = useState(''), [url, setUrl] = useState(''), [parent, setParent] = useState(''), [name, setName] = useState(''), [folder, setFolder] = useState(''), [git, setGit] = useState(true), [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(''), [deleting, setDeleting] = useState(false);
  // Clone from one of this computer's GitHub accounts (the list) or from a typed address. A phone has only the address: the accounts belong to the PC.
  const [cloneBy, setCloneBy] = useState<'list' | 'url'>(() => { try { return githubHere && localStorage.getItem('ade-clone-by') !== 'url' ? 'list' : 'url'; } catch { return githubHere ? 'list' : 'url'; } });
  const [account, setAccount] = useState(() => { try { return localStorage.getItem('ade-clone-account') ?? ''; } catch { return ''; } }), [picked, setPicked] = useState<GithubRepo | null>(null);
  const chooseCloneBy = (value: 'list' | 'url') => { setCloneBy(value); try { localStorage.setItem('ade-clone-by', value); } catch {} };
  const chooseAccount = useCallback((login: string) => { setAccount(login); try { localStorage.setItem('ade-clone-account', login); } catch {} }, []);
  const pickRepo = useCallback((repo: GithubRepo | null) => setPicked(repo), []);
  const fail = (message: string) => pushError(errorScope, message);
  const tabRefs = useRef<Partial<Record<PickerTab, HTMLButtonElement | null>>>({});
  useEffect(() => { try { localStorage.setItem('ade-picker-tab', tab); } catch {} }, [tab]);
  useEffect(() => { if (tab !== 'open' && !parent) void api<{ path: string }>('picker/parent').then(home => setParent(previous => previous || home.path)).catch(() => {}); }, [tab, parent]);
  const run = (work: () => Promise<void>) => { setBusy(true); void work().finally(() => setBusy(false)); };
  const fieldState = { disabled: !ready || busy, onError: fail };
  const onTabKey = (event: React.KeyboardEvent) => {
    const index = pickerTabs.findIndex(item => item.id === tab);
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? pickerTabs.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const target = pickerTabs[(next + pickerTabs.length) % pickerTabs.length].id;
    setTab(target); tabRefs.current[target]?.focus();
  };
  const favorites = recent.filter(item => item.pinned), others = recent.filter(item => !item.pinned);
  // Already-open projects stand out; choosing one just switches to it.
  const row = (item: Recent) => { const isOpen = open.has(item.root); return <div className={`recent${item.pinned ? ' pinned' : ''}${isOpen ? ' open' : ''}`} key={item.root}>
    <button type="button" className="recent-open" disabled={readOnly && !isOpen} onClick={() => void onOpen(item.root)}><strong><span className="recent-name">{shortName(item.root)}</span>{isOpen && <span className="open-badge">열림</span>}</strong><small data-tip-overflow="">{item.root}</small></button>
    {!readOnly && <><button type="button" className="recent-pin" aria-pressed={!!item.pinned} aria-label={item.pinned ? '즐겨찾기 해제' : '즐겨찾기에 추가'} title={item.pinned ? '즐겨찾기 해제' : '즐겨찾기에 추가'} onClick={() => onPin(item.root, !item.pinned)}>{item.pinned ? '★' : '☆'}</button>
    <button type="button" className="recent-remove" aria-label={`${shortName(item.root)} 최근 프로젝트에서 삭제`} disabled={!ready} onClick={() => setRemoving(item.root)}><Icon name="x" size={14} /></button></>}</div>; };
  const submitLabel = tab === 'open' ? (busy ? '여는 중…' : '열기') : tab === 'create' ? (busy ? '만드는 중…' : '만들고 열기') : (busy ? '클론 중…' : '클론하고 열기');
  const fromList = cloneBy === 'list', source = fromList ? picked?.fullName ?? '' : url.trim();
  const createTarget = joinPath(parent.trim(), name.trim()), cloneTarget = joinPath(parent.trim(), folder.trim() || repoName(source));
  return <><div className="welcome-card picker"><h1 id="picker-title" className="picker-title">프로젝트 추가</h1>
    <div className="picker-split">
      <aside className="picker-side" aria-label="즐겨찾기와 최근 프로젝트">
        <h2>즐겨찾기</h2>
        {favorites.length ? <div className="recent-list">{favorites.map(row)}</div> : <p className="hint">최근 프로젝트의 ☆를 눌러 고정하세요.</p>}
        <h2>최근 프로젝트</h2>
        {others.length ? <div className="recent-list">{others.map(row)}</div> : <p className="hint">{recent.length ? '모두 즐겨찾기에 있습니다.' : '아직 연 프로젝트가 없습니다.'}</p>}
      </aside>
      <section className="picker-main">
        <div role="tablist" aria-label="프로젝트 추가 방법" className="picker-tabs" onKeyDown={onTabKey}>
          {pickerTabs.map(item => <button key={item.id} ref={element => { tabRefs.current[item.id] = element; }} type="button" role="tab" id={`picker-tab-${item.id}`} aria-controls="picker-panel" aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1} className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)}><Icon name={item.icon} size={15} />{item.label}</button>)}
        </div>
        <div role="tabpanel" id="picker-panel" aria-labelledby={`picker-tab-${tab}`} className="picker-panel">
          {tab === 'open' && <form id="picker-form" className="picker-form" onSubmit={event => { event.preventDefault(); if (path) run(() => onOpen(path)); }}>
            <p className="hint">이미 있는 폴더를 프로젝트로 엽니다.</p>
            <FolderField label="프로젝트 폴더" ariaLabel="프로젝트 절대 경로" title="프로젝트 폴더 선택" value={path} placeholder="열 프로젝트 폴더를 선택하세요" onChange={setPath} {...fieldState} /></form>}
          {tab === 'create' && <form id="picker-form" className="picker-form" onSubmit={event => { event.preventDefault(); if (parent) run(() => onCreate(name.trim(), parent, git)); }}>
            <p className="hint">선택한 위치에 빈 폴더를 만들고 바로 엽니다.</p>
            <FolderField label="만들 위치" ariaLabel="새 프로젝트를 만들 위치" title="새 프로젝트를 만들 위치 선택" value={parent} placeholder="프로젝트를 만들 상위 폴더를 선택하세요" onChange={setParent} {...fieldState} />
            <div className="field"><span className="field-label">프로젝트 이름</span>
              <input aria-label="새 프로젝트 이름" value={name} onChange={event => setName(event.target.value)} placeholder="my-project" pattern="[A-Za-z0-9_.\-]+" title="허용 문자: 영문, 숫자, . _ -" required disabled={busy} autoFocus /></div>
            <label className="check"><input type="checkbox" checked={git} onChange={event => setGit(event.target.checked)} disabled={busy} />git 저장소로 초기화 (git init)</label>
            {createTarget && <p className="picker-target">만들 경로 <code>{createTarget}</code></p>}</form>}
          {tab === 'clone' && <form id="picker-form" className="picker-form picker-clone" onSubmit={event => { event.preventDefault(); if (parent && source) run(() => onClone(source, parent, folder.trim(), fromList ? account : undefined)); }}>
            <p className="hint">{fromList ? '이 컴퓨터에 로그인된 GitHub 계정의 저장소를 골라 클론해서 엽니다.' : 'GitHub 저장소를 클론해서 엽니다. 비공개 저장소는 git 인증이 필요합니다.'}</p>
            {githubHere && <div className="clone-by" role="group" aria-label="저장소를 고르는 방법">
              <button type="button" aria-pressed={fromList} disabled={busy} onClick={() => chooseCloneBy('list')}><Icon name="search" size={14} />내 저장소</button>
              <button type="button" aria-pressed={!fromList} disabled={busy} onClick={() => chooseCloneBy('url')}><Icon name="link" size={14} />주소로 입력</button></div>}
            {fromList ? <GithubRepoPicker account={account} picked={picked?.fullName ?? ''} disabled={!ready || busy} open={open} onAccount={chooseAccount} onPick={pickRepo} onManual={() => chooseCloneBy('url')} onOpenProject={root => run(() => onOpen(root))} />
              : <div className="field"><span className="field-label">GitHub 저장소</span>
                <input aria-label="GitHub 저장소" value={url} onChange={event => setUrl(event.target.value)} placeholder="owner/repo 또는 https://github.com/owner/repo" required disabled={busy} autoFocus /></div>}
            <FolderField label="클론할 위치" ariaLabel="클론할 위치(루트 경로)" title="클론할 위치 선택" value={parent} placeholder="저장소를 받을 상위 폴더를 선택하세요" onChange={setParent} {...fieldState} />
            <div className="field"><span className="field-label">폴더 이름 <small>(선택)</small></span>
              <input aria-label="클론할 폴더 이름" value={folder} onChange={event => setFolder(event.target.value)} placeholder={repoName(source) || '저장소 이름'} pattern="[A-Za-z0-9_.\-]+" title="허용 문자: 영문, 숫자, . _ -" disabled={busy} /></div>
            <p className="picker-target">{cloneTarget && <>클론 경로 <code>{cloneTarget}</code></>}</p></form>}
        </div>
      </section>
    </div>
    {!ready && <p className="hint">서버 터미널에 표시된 접속 링크를 여세요.</p>}
    <div className="picker-actions">
      {onClose && <button type="button" onClick={onClose}>닫기</button>}
      <button type="submit" form="picker-form" className="primary" disabled={!ready || busy || (tab === 'open' ? !path : !parent || (tab === 'clone' && !source))}>{submitLabel}</button>
    </div></div>
    {removing && <Modal className="recent-remove-modal" labelledBy="recent-remove-title" onClose={() => { if (!deleting) setRemoving(''); }}>
      <h2 id="recent-remove-title">최근 프로젝트에서 삭제할까요?</h2>
      <p><strong>{shortName(removing)}</strong></p><p className="hint">{removing}</p>
      <p>목록에서만 제거하며 실제 폴더와 파일, 열려 있는 프로젝트는 유지됩니다.</p>
      <div className="actions"><button autoFocus disabled={deleting} onClick={() => setRemoving('')}>취소</button>
        <button disabled={deleting} onClick={() => {
          setDeleting(true);
          void onRemove(removing).then(() => setRemoving('')).catch(cause => fail(errorText(cause))).finally(() => setDeleting(false));
        }}>{deleting ? '삭제 중…' : '삭제'}</button></div>
    </Modal>}</>;
}

// "⌘⇧T" / "Ctrl+Shift+T" / "F2": one keycap per key, the same split the tooltip uses.
function MenuKeys({ keys }: { keys: string }) {
  const parts = keys.includes('+') && keys.length > 1 ? keys.split('+') : [...keys.match(/^[⌘⌃⌥⇧]*/)?.[0] ?? '', keys.replace(/^[⌘⌃⌥⇧]*/, '')].filter(Boolean);
  return <>{parts.map((part, index) => <kbd key={index}>{part}</kbd>)}</>;
}


// Right-click menu for a sidebar project: show its folder in the file manager, pick a file to open, or open the whole project in an editor found on this computer.
function ProjectMenu({ target, tabs, handle, onPickFile, onClose }: { target: ProjectMenuTarget; tabs: WorkspaceStatus['tabs']; handle?: WorkspaceHandle; onPickFile(): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<IdeList | null>(null);
  useEffect(() => {
    let live = true;
    if (isRemote) return; // this computer's editors and file manager open out of sight of a remote device
    ideList().then(value => { if (live) setList(value); }, () => { if (live) setList({ ides: [], fileManager: '파일 관리자' }); });
    return () => { live = false; };
  }, []);
  useEffect(() => { ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, [Boolean(list)]);
  const fail = (cause: unknown) => pushError(target.root, errorText(cause));
  const open = (ide: string) => { onClose(); if (ide !== 'files') rememberIde(ide); void api('ide/open', { projectId: target.id, ide, path: target.root }).catch(fail); };
  const item = (icon: IconName, label: string, run: () => void) => <button role="menuitem" onClick={() => { onClose(); run(); }}><Icon name={icon} size={14} /><span className="menu-label">{label}</span></button>;
  const ides = byLastUsed(list?.ides ?? []), expired = expiredCacheTabIds(tabs, Date.now());
  useFitMenu(ref, target.x, target.y);
  return <><button className="context-dismiss" aria-label="메뉴 닫기" onClick={onClose} onContextMenu={event => { event.preventDefault(); onClose(); }} />
    <div ref={ref} className="menu tab-menu" role="menu" aria-label={`${shortName(target.root)} 메뉴`} onKeyDown={menuKeys(ref, onClose)}>
      {!isRemote && <button role="menuitem" onClick={() => open('files')}><Icon name="folderOpen" size={14} /><span className="menu-label">{list ? `${list.fileManager}에서 폴더 열기` : '폴더 열기'}</span></button>}
      {item('fileOpen', '파일 열기…', onPickFile)}
      {!isRemote && (!list || ides.length > 0) && <>
        <hr />
        {ides.map(ide => <button key={ide.id} role="menuitem" onClick={() => open(ide.id)}><IdeIcon ide={ide} size={14} /><span className="menu-label">{ide.label}에서 열기</span></button>)}
        {!list && <button role="menuitem" disabled>편집기를 찾는 중…</button>}
      </>}
      <hr />
      {item('copy', '경로 복사', () => copyText(target.root))}
      {handle && <>
        <hr />
        <button role="menuitem" disabled={!tabs.length} onClick={() => { onClose(); handle.closeTabs(tabs.map(tab => tab.id)); }}><Icon name="x" size={14} /><span className="menu-label">모든 탭 닫기</span></button>
        <button role="menuitem" disabled={!expired.length} onClick={() => { onClose(); handle.closeTabs(expired); }}><Icon name="x" size={14} /><span className="menu-label">캐시 만료된 모든 탭 닫기</span></button>
      </>}
    </div></>;
}

// Right-click menu for a sidebar tab or split terminal: only the everyday actions (detach, rename, close); moving and merging are drag gestures and shortcuts.
function TabMenu({ target, tabs, handle, onClose }: { target: TabMenuTarget; tabs: WorkspaceStatus['tabs']; handle?: WorkspaceHandle; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, []);
  const index = tabs.findIndex(tab => tab.id === target.tabId), tab = tabs[index];
  useFitMenu(ref, target.x, target.y);
  if (!tab || !handle) return null;
  const pane = tab.panes.find(item => item.id === target.paneId), noun = tab.kind === 'chat' ? '채팅' : '탭';
  const ids = tabs.map(item => item.id), others = ids.filter(id => id !== tab.id), before = ids.slice(0, index), after = ids.slice(index + 1);
  const item = (icon: IconName, label: string, run: (event: React.MouseEvent) => void, keys?: string, disabled?: boolean) =>
    <button role="menuitem" disabled={disabled} onClick={event => { onClose(); run(event); }}><Icon name={icon} size={14} /><span className="menu-label">{label}</span>{keys && <MenuKeys keys={keys} />}</button>;
  const onKey = menuKeys(ref, onClose);
  return <><button className="context-dismiss" aria-label="메뉴 닫기" onClick={onClose} onContextMenu={event => { event.preventDefault(); onClose(); }} />
    <div ref={ref} className="menu tab-menu" role="menu" aria-label={`${pane?.label ?? tab.label} 메뉴`} onKeyDown={onKey}>
      {pane && <>
        {item('externalLink', '새 탭으로 분리', () => handle.movePane(tab.id, pane.id, undefined, 'after'))}
        {item('x', pane.kind === 'chat' ? '이 채팅 닫기' : pane.kind === 'editor' ? '이 편집기 닫기' : pane.kind === 'panel' ? '이 패널 닫기' : '이 터미널 닫기', () => handle.closePane(pane.id), 'Del')}
        {item('copy', pane.kind === 'chat' ? '채팅 ID 복사' : '분할 ID 복사', () => copyText(pane.id))}
        <hr />
      </>}
      {item('copy', '탭 ID 복사', () => copyText(tab.id))}
      {item('edit', '이름 바꾸기', () => handle.renameTab(tab.id), 'F2')}
      {item('x', '탭 닫기', event => handle.closeTab(tab.id, event.shiftKey), pane ? undefined : 'Del')}
      <hr />
      {item('x', `이 ${noun} 제외하고 모두 닫기`, () => handle.closeTabs(others), undefined, !others.length)}
      {item('x', `이 ${noun} 이전 탭 모두 닫기`, () => handle.closeTabs(before), undefined, !before.length)}
      {item('x', `이 ${noun} 다음 탭 모두 닫기`, () => handle.closeTabs(after), undefined, !after.length)}
    </div></>;
}

// The feedback inbox is global, so it also opens from the screen with no project (the workspace has its own copy in its right panel).
// ponytail: window.prompt/confirm stand in for the workspace's quick dialogs; no AI screen context without a project.
const plainAsk = { input: async (title: string, initial = '') => window.prompt(title, initial), confirm: async (message: string) => window.confirm(message) };
function WelcomeFeedback({ settings, setSettings, open, setOpen, inHeader = false }: { settings: Settings; setSettings: Dispatch<SetStateAction<Settings>>; open: boolean; setOpen: Dispatch<SetStateAction<boolean>>; inHeader?: boolean }) {
  const [wide, setWide] = useState(false), { capture } = useFeedback();
  const fail = (cause: unknown) => pushError('shell', errorText(cause));
  return <>
    <button type="button" className={inHeader ? 'bar-button' : 'bar-button welcome-feedback-button'} title="피드백 요청" aria-label="피드백 요청" aria-pressed={open} onClick={() => setOpen(value => !value)}><Icon name="feedback" /></button>
    {open && <aside className={`right-panel welcome-feedback feedback-side ${wide ? 'wide' : ''}`} aria-label="피드백 요청">
      <FeedbackPanel ask={plainAsk} fail={fail} wide={wide} toggleWide={() => setWide(value => !value)} onClose={() => setOpen(false)} aiContext={async () => undefined} aiModel={settings.feedbackAiModel} aiEffort={settings.feedbackAiEffort} onAiChange={patch => setSettings(previous => ({ ...previous, ...patch }))} />
    </aside>}
    {capture && <FeedbackCapture mode={capture} fallbackZoom={settings.uiZoom / 100} onCancel={endCapture} onError={cause => { endCapture(); fail(cause); }}
      onCaptured={async bytes => { endCapture(); const item = await ensureDraft(); await feedbackCall('feedback/image/add', { id: item.id, data: bytesToBase64(bytes), mime: 'image/png' }); openFeedback(item.id); setOpen(true); }} />}
  </>;
}
function Shell() {
  useClipboardInbox();
  const [ready, setReady] = useState(false), [booted, setBooted] = useState(false), [bootError, setBootError] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]), [activeRoot, setRoot] = useState('');
  // Keep a workspace with unsaved files mounted until its project is reopened.
  const [retained, setRetained] = useState<Entry[]>([]);
  const projectListsRead = useRef(0);
  const [status, setStatus] = useState<Record<string, WorkspaceStatus>>({});
  const [requestedFile, setRequestedFile] = useState<{ root: string; path: string; location: FileLocation }>();
  const clearFileRequest = useCallback((request: { path: string; location: FileLocation }) => {
    setRequestedFile(previous => previous === request ? undefined : previous);
  }, []);
  const [requestedChat, setRequestedChat] = useState<{ root: string; id: string; agent: ChatAgent; cwd: string }>();
  const clearChatRequest = useCallback((request: { id: string }) => setRequestedChat(previous => previous?.id === request.id ? undefined : previous), []);
  const [recent, setRecent] = useState<Recent[]>([]), [picker, setPicker] = useState(false);
  const recentRef = useRef(recent); recentRef.current = recent;
  // splash: the launch animation, on every start once onboarded and when the tour ends.
  const [splash, setSplash] = useState(false);
  const [settings, setSettings] = useState<Settings>(defaultSettings), [settingsOpen, setSettingsOpen] = useState<false | 'default' | 'plugins' | 'accounts' | ChatAgent>(false), [changelogOpen, setChangelogOpen] = useState(false), [usageOpen, setUsageOpen] = useState(false), [remotePcOpen, setRemotePcOpen] = useState(false), [changelogUnread, setChangelogUnread] = useState(hasUnreadChangelog), [animTip, setAnimTip] = useState(false);
  const settingsRef = useRef(settings); settingsRef.current = settings;
  const touringRef = useRef(false);
  // The first time the window leaves the foreground, say that animations pause and where to keep them running.
  useEffect(() => {
    const onBlur = () => window.setTimeout(() => {
      if (document.hasFocus() || touringRef.current) return;
      const current = settingsRef.current;
      if (!current.tips || !current.onboarded || current.animateInBackground) return;
      setAnimTip(true);
    }, 80);
    addEventListener('blur', onBlur);
    return () => removeEventListener('blur', onBlur);
  }, []);
  const [changelogPending, setChangelogPending] = useState(false);
  // Run once at boot, when it is known whether settings were saved: someone who used the app before but left no record here (never opened the changelog)
  // is updating, so the notes open for them too instead of being recorded as a first launch.
  const checkChangelog = useCallback((existingUser: boolean) => {
    const desktop = (window as unknown as { adeDesktop?: { appInfo?(): Promise<{ version: string }> } }).adeDesktop;
    void (desktop?.appInfo?.().then(info => info.version, () => undefined) ?? Promise.resolve(undefined)).then(version => {
      const updated = syncChangelogVersion(version ?? changelogVersions[0] ?? '0.0.0', undefined, existingUser ? LEGACY_CHANGELOG_VERSION : undefined);
      const unread = hasUnreadChangelog();
      setChangelogUnread(unread);
      // `changelogDue`: this start is not the update itself, but an earlier start that did not get to show the notes (closed during the tour) left them due.
      // A phone keeps no record of what it has read, so it would open the notes on every visit; it shows them only when asked.
      if (unread && (updated || changelogDue()) && !isRemote) { setChangelogDue(true); setChangelogPending(true); }
    });
  }, []);
  const shell = useRef<HTMLDivElement>(null);
  // Sidebar display: expanded folders with tabs, or a narrow strip of initials. Saved with the other settings.
  // On a phone the sidebar is a drawer over the workspace, always drawn full (the narrow strip of initials is a desktop choice).
  const mobile = useMobile(), drawer = useDrawer();
  const drawerRef = useRef(drawer); drawerRef.current = drawer;
  useSwipeClose(shell, mobile && drawer, closeDrawer);
  const swipeOpenOn = useSwipeOpenChoice();
  // Orchestrator V1 on the PC (docs/ORCHESTRATOR.md "V1 동결", orchestration/store.ts orchAvailable): off, nothing of the mode is shown. `orchShown`
  // for its buttons, badges and notices; `orchKept` keeps a saved orchestration screen until the first answer says otherwise.
  const orch = useOrchestration(booted && orchHere);
  const orchShown = orchHere && orchAvailable(orch.state, false), orchKept = orchHere && orchAvailable(orch.state, true);
  // The shell is drawn only once a project is open (the welcome page comes first), so the hook must run again when it appears.
  useSwipeOpen(shell, mobile && !drawer && swipeOpenOn && (entries.length > 0 || (orchKept && settings.appMode === 'orchestration') || (schedHere && settings.appMode === 'scheduler')), openDrawer);
  // On a phone the back gesture closes the dialog on top, then the drawer; with nothing open the app goes back to its PC list.
  useEffect(() => onRemoteBack(() => {
    const dialogs = document.querySelectorAll('dialog[open]'), top = dialogs[dialogs.length - 1];
    if (top) { top.dispatchEvent(new Event('cancel', { cancelable: true })); return true; }
    const tools = document.querySelector<HTMLElement>('.mobile-tools:popover-open');
    if (tools) { tools.hidePopover(); return true; }
    const launcherDismiss = document.querySelector<HTMLButtonElement>('.app:not([hidden]) .tabbar .context-dismiss');
    if (launcherDismiss) { launcherDismiss.click(); return true; }
    if (!drawerRef.current && orchBack.current?.()) return true;
    if (drawerRef.current) { setDrawer(false); return true; }
    return false;
  }), []);
  const compact = settings.sidebarCompact && !mobile, setCompact = (update: (value: boolean) => boolean) => setSettings(all => ({ ...all, sidebarCompact: update(all.sidebarCompact) }));
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<TabDrag | null>(null), [dropAt, setDropAt] = useState<TabDrop | null>(null);
  const endTabDrag = () => { setDrag(null); setDropAt(null); };
  const [menu, setMenu] = useState<TabMenuTarget | null>(null), [projectMenu, setProjectMenu] = useState<ProjectMenuTarget | null>(null);
  const [projectDrag, setProjectDrag] = useState(''), [projectDrop, setProjectDrop] = useState<{ root: string; after: boolean } | null>(null);
  // What the PC last said of the settings (a remote device saves only what differs from it: below).
  const pcSettings = useRef<Settings | null>(null);
  const onSettingsChanged = useCallback((told: Partial<Settings>) => {
    // A remote device keeps what is its own (its zoom, its layout), and takes the rest as the PC has it.
    const changed = isRemote ? sharedSettings(told) : told;
    if (pcSettings.current) pcSettings.current = { ...pcSettings.current, ...changed };
    setSettings(previous => ({ ...previous, ...changed }));
  }, []);
  const { hub, connection } = useHub(ready, onSettingsChanged, () => { void refreshProjectLists(); });
  // The two screens of the app (docs/ORCHESTRATOR.md). A remote device has the orchestration mode when its PC's remote plugin lets it ask for it;
  // which screen it shows is its own (orchestration/remote.ts), the orchestrators and their settings are the PC's.
  // The scheduler is the third screen (docs/SCHEDULER.md); a device that may not read it stays on the others.
  // The desk (docs/DESK.md) is not a mode of its own in the sidebar: it is the first row above the projects, which stay where they are.
  // It is Orchestrator V2, and V1 is the orchestration mode: only one of the two is on at the PC (desk/Versions.tsx), so only one is ever shown.
  const deskShown = !useDeskState().off && deskHere && !orchShown;
  const mode = settings.appMode === 'orchestration' ? (orchKept ? 'orchestration' : 'ade') : settings.appMode === 'scheduler' ? (schedHere ? 'scheduler' : 'ade') : settings.appMode === 'desk' && deskShown ? 'desk' : 'ade';
  const orchestrating = mode === 'orchestration', scheduling = mode === 'scheduler', modes = orchShown || schedHere, atDesk = mode === 'desk', inAde = mode === 'ade' || atDesk;
  const desk = useDesk(booted && deskHere, atDesk), deskSeen = useRef(false); if (atDesk) deskSeen.current = true;
  // Going to a project or a tab leaves the desk.
  const setActiveRoot = useCallback((root: string) => { setRoot(root); setSettings(all => all.appMode === 'desk' ? { ...all, appMode: 'ade' } : all); }, []);
  const sched = useScheduler(booted && schedHere), schedNeeds = needsOf(sched.state);
  const [schedSelected, setSchedSelected] = useState(() => { try { return localStorage.getItem('ade-sched-selected') ?? ''; } catch { return ''; } });
  const selectSched = useCallback((id: string) => { setSchedSelected(id); try { localStorage.setItem('ade-sched-selected', id); } catch { /* private mode */ } }, []);
  const schedSeen = useRef(false); if (scheduling) schedSeen.current = true;
  const setMode = useCallback((next: Settings['appMode']) => setSettings(all => all.appMode === next ? all : { ...all, appMode: next }), []);
  const builtNeeds = useNeeds(), orchNeeds = needsCount(orch.state, builtNeeds);
  const [orchSelected, setOrchSelected] = useState(() => { try { return localStorage.getItem('ade-orch-selected') ?? ''; } catch { return ''; } });
  const selectOrch = useCallback((id: string) => { setOrchSelected(id); try { localStorage.setItem('ade-orch-selected', id); } catch { /* private mode */ } }, []);
  // A chat was handed to an orchestrator (orchestration/SuggestCard.tsx): its screen comes to the front with that orchestrator.
  useEffect(() => {
    const open = (event: Event) => { const id = (event as CustomEvent<string>).detail; if (typeof id !== 'string' || !orchShown) return; selectOrch(id); setMode('orchestration'); void refreshOrchestration(); };
    addEventListener('ade:orch-open', open);
    return () => removeEventListener('ade:orch-open', open);
  }, [selectOrch, setMode, orchShown]);
  // The settings switched to the other orchestrator (desk/Versions.tsx): its screen comes to the front.
  useEffect(() => {
    const show = (event: Event) => { setSettingsOpen(false); setMode((event as CustomEvent<1 | 2>).detail === 1 ? 'orchestration' : 'desk'); };
    addEventListener(ORCH_VERSION, show);
    return () => removeEventListener(ORCH_VERSION, show);
  }, [setMode]);
  // A workflow, an issue DB or an issue shown from elsewhere (a quick-run button's menu, a run's issue link) (scheduler/QuickRun.tsx): the scheduler screen with it.
  useEffect(() => {
    const show = (event: Event) => { const id = (event as CustomEvent<string>).detail; if (typeof id !== 'string' || !schedHere) return; selectSched(id); setMode('scheduler'); };
    addEventListener('ade:sched-show', show);
    return () => removeEventListener('ade:sched-show', show);
  }, [selectSched, setMode]);
  // Once shown, the orchestration screen stays mounted behind the projects (as each project's workspace does), so a draft or a scroll position survives a switch.
  const orchSeen = useRef(false); if (orchestrating) orchSeen.current = true;
  // The folders offered when an orchestrator is made: the open projects first, then the recent ones.
  const orchProjects = useMemo(() => {
    const roots = [...entries.map(entry => entry.root), ...recent.map(item => item.root)].filter((root, index, list) => list.indexOf(root) === index).slice(0, 24);
    return roots.map(root => ({ root, name: status[root]?.name || shortName(root) }));
  }, [entries, recent, status]);
  const entriesRef = useRef(entries); entriesRef.current = entries;
  const activeRootRef = useRef('');
  const handles = useRef(new Map<string, WorkspaceHandle>());
  // One ref callback per project, kept: a new function every render makes the memoized Workspace re-render each time, for every open project.
  const handleRefs = useRef(new Map<string, (handle: WorkspaceHandle | null) => void>());
  const handleRef = (root: string) => {
    let ref = handleRefs.current.get(root);
    if (!ref) handleRefs.current.set(root, ref = handle => { if (handle) handles.current.set(root, handle); else { handles.current.delete(root); handleRefs.current.delete(root); } });
    return ref;
  };
  const statusRef = useRef(status); statusRef.current = status;
  const globalSettings = useRef(false);
  const current = entries.some(entry => entry.root === activeRoot) ? activeRoot : entries[0]?.root ?? '';
  activeRootRef.current = current;
  const commit = (next: Entry[]) => { entriesRef.current = next; setEntries(next); };
  async function refreshProjectLists() {
    const read = ++projectListsRead.current;
    try {
      const [saved, latestRecent] = await Promise.all([
        api<{ openProjects: Entry[] }>('app/state'), api<Recent[]>('recent')
      ]);
      if (read !== projectListsRead.current) return;
      const next = saved.openProjects ?? [], previous = entriesRef.current;
      setRecent(latestRecent);
      if (next.length === previous.length && next.every((entry, index) => entry.id === previous[index].id && entry.root === previous[index].root)) return;
      const removed = previous.filter(entry => !next.some(item => item.root === entry.root));
      const dirty = removed.filter(entry => handles.current.get(entry.root)?.hasUnsavedFiles());
      for (const entry of removed) triedRoots.current.add(entry.root);
      setRetained(all => [...all.filter(entry => !next.some(item => item.root === entry.root)), ...dirty]);
      if (dirty.length) toast('info', '다른 화면에서 닫은 프로젝트에 저장하지 않은 파일이 있습니다. 프로젝트를 다시 열면 편집을 이어갈 수 있습니다.');
      const watching = activeRootRef.current;
      if (watching && !next.some(entry => entry.root === watching)) {
        const index = previous.findIndex(entry => entry.root === watching);
        setRoot(next[Math.min(Math.max(0, index), next.length - 1)]?.root ?? '');
      }
      commit(next);
    } catch { /* A connection that dropped will read the lists again on reconnect. */ }
  }
  const moveProject = (root: string, targetRoot: string, after: boolean) => {
    if (readOnly) return;
    const list = entriesRef.current, from = list.findIndex(entry => entry.root === root), target = list.findIndex(entry => entry.root === targetRoot);
    if (from < 0 || target < 0 || from === target) return;
    if (can('project/sidebar')) {
      void api('project/sidebar', { op: 'move', projectId: list[from].id, targetId: list[target].id, after }).then(refreshProjectLists).catch(report);
      return;
    }
    const next = [...list], [entry] = next.splice(from, 1), index = next.findIndex(item => item.root === targetRoot);
    next.splice(index + (after ? 1 : 0), 0, entry);
    commit(next);
  };
  const scopeRef = useRef('shell');
  scopeRef.current = current || 'shell';
  const report = useCallback((cause: unknown) => pushError(scopeRef.current, errorText(cause)), []);
  // The orchestration mode shows no project, so what fails there has its own place (a project's errors are shown by its workspace, which is hidden then).
  const orchReport = useCallback((cause: unknown) => pushError('orchestration', errorText(cause)), []);

  // ---- boot: sign in, then reopen the projects that were open last time ----
  useEffect(() => {
    const token = new URLSearchParams(location.hash.slice(1)).get('token');
    // The token is cleared from the address; a phone's hello stays, so a reload of the page comes back as the same phone.
    if (!isRemote) history.replaceState(null, '', location.pathname);
    // A phone is already signed in to its PC by the app's paired, encrypted link; there is no session cookie to get.
    (isRemote ? Promise.resolve({} as { verifyPlugins?: boolean }) : api('auth', { token })).then(async capabilities => {
      if (import.meta.env.DEV && capabilities.verifyPlugins) (await import('./verify-plugins')).installVerifyPlugins();
      const state = api<{ openProjects: Entry[]; activeProjectId: string; settings: Settings | null }>('app/state');
      const saved = remoteClient === 'phone' ? await state : await Promise.all([state, api<Recent[]>('recent')]).then(([value, list]) => { setRecent(list); return value; });
      globalSettings.current = Boolean(saved.settings);
      const loaded = saved.settings ? migrateSettings(saved.settings) : null;
      // Someone who finished an older tutorial gets the new one again (migrateSettings clears `onboarded`), but not the theme and font screen.
      // (`onboarded: false` with a tour version above 0 is a tour that is due again or was replayed and left unfinished, not a first run.)
      if (saved.settings && (saved.settings.onboarded !== false || (saved.settings.tourVersion ?? 0) > 0)) onboardedOnce.current = true;
      // The rail state used to live only in this browser's localStorage; carry it over once.
      const wasCompact = saved.settings?.sidebarCompact === undefined && (() => { try { return localStorage.getItem('ade-sidebar-compact') === '1'; } catch { return false; } })();
      if (loaded) setSettings(wasCompact ? { ...loaded, sidebarCompact: true } : loaded);
      else if (wasCompact) setSettings(all => ({ ...all, sidebarCompact: true }));
      if (isRemote) setSettings(all => ({ ...all, ...deviceView() }));
      setSplash(remoteClient !== 'phone' && Boolean(loaded?.onboarded));
      const open: Entry[] = saved.openProjects || [], active = open.find(entry => entry.id === saved.activeProjectId)?.root ?? open[0]?.root ?? '';
      commit(open); setRoot(active); setReady(true); setBooted(true);
      checkChangelog(Boolean(saved.settings));
    }).catch(cause => setBootError(errorText(cause)));
  }, [checkChangelog]);
  useEffect(() => {
    if (remoteClient !== 'phone' || !booted) return;
    void api<Recent[]>('recent').then(setRecent).catch(() => {});
  }, [booted]);
  useEffect(() => {
    if (bootError || (booted && (!entries.length || orchestrating || scheduling || atDesk))) phoneScreenReady();
  }, [bootError, booted, entries.length, orchestrating, scheduling, atDesk]);
  useEffect(() => {
    const theme = themeById(settings.theme), root = document.documentElement;
    root.dataset.theme = theme.id; root.dataset.scheme = theme.scheme; syncMonacoTheme(theme.id);
  }, [settings.theme]);
  useEffect(() => { document.documentElement.toggleAttribute('data-keep-anim', settings.animateInBackground); syncFocus(); }, [settings.animateInBackground]);
  // Whole-window zoom through Electron (same as browser zoom, so terminal and diff coordinates stay right). A plain browser has its own Ctrl +/-.
  useEffect(() => { (window as unknown as { adeDesktop?: { setZoom?(percent: number): void } }).adeDesktop?.setZoom?.(settings.uiZoom); }, [settings.uiZoom]);
  // A custom accent replaces the theme's accent family inline; an empty one removes the override so the stylesheet applies again.
  useEffect(() => {
    const style = document.documentElement.style, color = settings.accentColor, names = ['--accent', '--accent-strong', '--accent-fg', '--accent-soft', '--selected', '--focus'];
    if (!/^#[0-9a-f]{6}$/i.test(color)) { names.forEach(name => style.removeProperty(name)); return; }
    const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    style.setProperty('--accent', color); style.setProperty('--focus', color);
    style.setProperty('--accent-strong', `color-mix(in srgb, ${color}, black 18%)`);
    style.setProperty('--accent-soft', `${color}1f`); style.setProperty('--selected', `${color}26`);
    style.setProperty('--accent-fg', (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#06141a' : '#ffffff');
  }, [settings.accentColor]);

  // Each window keeps its selection. This save leaves the server's shared sidebar list intact.
  useEffect(() => {
    // A remote device does not rewrite the PC window's open list and look; it saves its settings on their own (`app/settings`, below).
    if (!booted || isRemote) return;
    const timer = setTimeout(() => {
      const open = entries.filter((entry, index) => entry.id && entries.findIndex(other => other.id === entry.id) === index).map(({ root, id }) => ({ root, id }));
      const activeId = entries.find(entry => entry.root === current)?.id ?? '';
      globalSettings.current = true;
      void api('app/state', { preserveProjects: true, state: { openProjects: open, activeProjectId: open.some(entry => entry.id === activeId) ? activeId : '', settings } }).catch(report);
    }, 400);
    return () => clearTimeout(timer);
  }, [booted, entries, current, settings, report]);

  // A remote device keeps its own screen and layout of the orchestration mode (not saved on the PC).
  useEffect(() => { if (booted && isRemote) keepDeviceView({ appMode: settings.appMode, orchestrationLayout: settings.orchestrationLayout, orchestrationChatWidth: settings.orchestrationChatWidth }); }, [booted, settings.appMode, settings.orchestrationLayout, settings.orchestrationChatWidth]);
  // …while the app-wide orchestration settings are the PC's: what `orch/state` says replaces what the device holds, and a change made here is
  // saved whole (`orch/settings/set`) the way the PC window saves its settings, a moment after the last edit.
  const orchSaved = useRef('');
  useEffect(() => {
    if (!isRemote || !orch.state) return;
    const told = orch.state.settings, value = JSON.stringify(orchSettingsOf(told));
    // Only news from the PC replaces it: `orch/state` is read again on every change of the mode, and a change made here a moment ago is not saved yet.
    if (value === orchSaved.current) return;
    orchSaved.current = value;
    setSettings(all => sameOrchSettings(all.orchestration, told) ? all : { ...all, orchestration: orchSettingsOf(told) });
  }, [orch.state]);
  useEffect(() => {
    if (!isRemote || !booted || !orchSaved.current || readOnly || !orchShown) return;
    const now = JSON.stringify(orchSettingsOf(settings.orchestration));
    if (now === orchSaved.current) return;
    const timer = setTimeout(() => { orchSaved.current = now; void api('orch/settings/set', { settings: settings.orchestration }).catch(cause => { orchSaved.current = ''; report(cause); void refreshOrchestration(); }); }, 400);
    return () => clearTimeout(timer);
  }, [booted, settings.orchestration, report, orchShown]);

  // The general settings are the PC's one value, as the orchestration ones are: a change made here is saved a moment after the last edit (only what differs
  // from what the PC said; `app/settings`), and the PC's windows and the other devices show it. An older remote plugin does not know the action: the change then
  // applies to this screen only. A change that fails stays on this screen too, and the error says so.
  useEffect(() => {
    if (!booted || !saveSettingsHere) return;
    if (!pcSettings.current) { pcSettings.current = settings; return; }
    const changed = settingsToSave(settings, pcSettings.current);
    if (!Object.keys(changed).length) return;
    const timer = setTimeout(() => {
      pcSettings.current = { ...(pcSettings.current ?? settings), ...changed };
      void api('app/settings', { settings: changed }).catch(report);
    }, 400);
    return () => clearTimeout(timer);
  }, [booted, settings, report]);

  const onLegacySettings = useCallback((legacy: Partial<Settings>) => {
    if (globalSettings.current) return;
    globalSettings.current = true; setSettings(migrateSettings(legacy));
  }, []);
  const onStatus = useCallback((root: string, next: WorkspaceStatus) => {
    setStatus(all => all[root] && sameStatus(all[root], next) ? all : { ...all, [root]: next });
    const mine = entriesRef.current.find(entry => entry.root === root);
    if (mine && next.id && mine.id !== next.id) commit(entriesRef.current.map(entry => entry.root === root ? { ...entry, id: next.id } : entry));
  }, []);
  // A project that fails to open stays listed and shows a retry in its own workspace.
  const onFailed = useCallback((_root: string, _cause: unknown) => {}, []);

  // ---- background activity: a project you are not looking at can still need you ----
  // Terminal agents (Claude Code, Codex) that stopped or asked something: a notification plus a short sound, unless you are already watching.
  const onAgentAlert = useCallback((root: string, alert: AgentAlert) => {
    if (settings.agentsMuted.includes(alert.agent)) return;
    remoteVibrate(alert.kind === 'done' ? 'done' : 'ask'); // the phone app buzzes (its own pattern and switch); nothing elsewhere. No name or title goes with it.
    // No OS banner while the user is in this window (the tab and the sidebar show it), unless asked for; no sound for the pane the user is on (they see the request).
    const wanted = (!(alert.inWindow ?? alert.looking) || settings.notifyLooking) && (alert.kind === 'done' ? settings.notifyDone : settings.notifyApproval);
    const sound = settings.notifySound && !alert.looking;
    if (!wanted && !sound) return;
    const project = statusRef.current[root]?.name || shortName(root), agent = agentNames[alert.agent];
    const title = `${project} - ${agent} ${alert.kind === 'done' ? '작업 멈춤' : '입력 요청'}`;
    if (wanted && 'Notification' in window) {
      if (Notification.permission === 'default') void Notification.requestPermission();
      if (Notification.permission === 'granted') {
        const popup = new Notification(title, { body: `${alert.name} — ${alert.kind === 'done' ? '완료되었거나 입력을 기다리고 있습니다.' : '확인이 필요합니다.'}`, tag: `ade:agent:${alert.paneId}` });
        popup.onclick = () => { window.focus(); setActiveRoot(root); handles.current.get(root)?.selectPane(alert.tabId, alert.paneId); popup.close(); };
      }
    }
    if (sound) playSound(alert.kind === 'done' ? settings.soundDone : settings.soundAttention, settings.soundVolume);
  }, [settings.agentsMuted, settings.notifyLooking, settings.notifyDone, settings.notifyApproval, settings.notifySound, settings.soundDone, settings.soundAttention, settings.soundVolume]);

  // The orchestration mode: something waits on the user, the work came to rest, a runner failed or stalled. Each kind has its own switch
  // (settings.orchestration.notify); a popup is skipped while the user looks at that very orchestrator, as for a terminal agent.
  useEffect(() => {
    if (!orchShown) return;
    return onOrchEvent(event => {
      if (!settings.orchestration.notify[event.kind]) return;
      const notice0 = orchNotice(event);
      remoteVibrate(notice0.sound === 'done' ? 'done' : 'ask'); // the phone app buzzes (its own pattern and switch), as for a chat
      const shown = (orch.state?.orchestrators ?? []).filter(item => !item.archivedAt), current = shown.find(item => item.id === orchSelected) ?? shown[0];
      const looking = document.hasFocus() && orchestrating && current?.id === event.orchId, notice = notice0;
      if ((!looking || settings.notifyLooking) && 'Notification' in window) {
        if (Notification.permission === 'default') void Notification.requestPermission();
        if (Notification.permission === 'granted') {
          const popup = new Notification(notice.title, { body: notice.body, tag: `ade:orch:${event.orchId}:${event.kind}` });
          popup.onclick = () => { window.focus(); setMode('orchestration'); selectOrch(event.orchId); if (event.kind === 'done' && event.taskId) goResult(event.orchId, event.taskId); popup.close(); };
        }
      }
      if (settings.notifySound) playSound(notice.sound === 'done' ? settings.soundDone : settings.soundAttention, settings.soundVolume);
    });
  }, [settings.orchestration.notify, settings.notifyLooking, settings.notifySound, settings.soundDone, settings.soundAttention, settings.soundVolume, orch.state, orchSelected, orchestrating, setMode, selectOrch, orchShown]);

  // ---- project list ----
  const addProject = useCallback(async (path: string) => {
    if (readOnly) {
      if (entriesRef.current.some(entry => entry.root === path)) { setActiveRoot(path); setPicker(false); }
      return;
    }
    await openEntry('project/open', { path, sidebar: true });
  }, [setActiveRoot]);
  const cloneProject = useCallback((url: string, parent: string, name: string, account?: string) => openEntry('project/clone', { url, parent, ...(name ? { name } : {}), ...(account ? { account } : {}) }), []);
  const createProject = useCallback((name: string, parent: string, git: boolean) => openEntry('project/create', { name, parent, git }), []);
  // A runner taken out of the orchestration mode: its project is opened like any other, and its chat (which runs on, tab or no tab) gets a tab there.
  async function openRunner(runner: { root: string; chatId: string; agent: ChatAgent; cwd: string }) {
    try {
      const opened = await api<{ id: string; root: string }>('project/open', { path: runner.root, sidebar: true });
      await refreshProjectLists();
      setActiveRoot(opened.root); setRequestedChat({ root: opened.root, id: runner.chatId, agent: runner.agent, cwd: runner.cwd }); setMode('ade');
    } catch (cause) { report(cause); }
  }
  const openRunnerRef = useRef(openRunner); openRunnerRef.current = openRunner;
  // Answers read at the desk are read: their tabs lose the mark.
  const onDeskRead = useCallback((chats: string[]) => { for (const handle of handles.current.values()) for (const id of chats) handle.readPane(id); }, []);
  const onOpenRunner = useCallback((runner: Parameters<typeof openRunner>[0]) => { void openRunnerRef.current(runner); }, []);
  // A file a desk's request changed: its project comes up with the diff in the editor. A project that is only opening now listens a moment later.
  const onDeskDiff = useCallback(async (root: string, spec: string) => {
    try {
      const opened = await api<{ id: string; root: string }>('project/open', { path: root, sidebar: true });
      await refreshProjectLists();
      setActiveRoot(opened.root); setMode('ade');
      for (let i = 0; i < 40; i++) { await new Promise(resolve => setTimeout(resolve, 100)); if (!window.dispatchEvent(new CustomEvent(OPEN_DIFF_EVENT, { cancelable: true, detail: { projectId: opened.id, spec } }))) return; }
    } catch (cause) { report(cause); }
  }, []);
  async function openEntry(action: string, input: object, file?: { folder: string; path: string; location: FileLocation }) {
    try {
      const opened = await api<{ id: string; root: string }>(action, input);
      if (file && opened.root !== file.folder) throw new Error('ADE에서 이 파일의 폴더를 별도로 열 수 없습니다.');
      await refreshProjectLists();
      setActiveRoot(opened.root);
      if (file) setRequestedFile({ root: opened.root, path: file.path, location: file.location });
      setPicker(false);
      if (!file && 'Notification' in window && Notification.permission === 'default' && entriesRef.current.length > 1) void Notification.requestPermission();
    } catch (cause) { report(cause); }
  }
  const openExternalFile = useCallback(async (folder: string, path: string, location: FileLocation) => {
    const windows = /^[a-z]:/i.test(folder);
    const normalize = (value: string) => (windows ? value.replace(/\\/g, '/') : value).replace(/\/+$/, '');
    const directory = normalize(folder);
    const match = (value: string) => windows ? value.toLowerCase() : value;
    const owner = entriesRef.current.map(entry => ({ entry, base: normalize(entry.root) }))
      .filter(({ base }) => match(directory) === match(base) || match(directory).startsWith(`${match(base)}/`))
      .sort((a, b) => b.base.length - a.base.length)[0];
    if (owner) {
      const relative = directory.slice(owner.base.length).replace(/^\//, '');
      setActiveRoot(owner.entry.root);
      setRequestedFile({ root: owner.entry.root, path: relative ? `${relative}/${path}` : path, location });
    } else await openEntry('project/open', { path: folder, sidebar: true }, { folder, path, location });
  }, []);
  // A file named in the orchestration screen: the project holding it opens in ADE mode with the file in its editor.
  const openFileFromOrch = useCallback(async (folder: string, path: string, location: FileLocation) => { await openExternalFile(folder, path, location); setMode('ade'); }, [openExternalFile]);
  const closeProject = useCallback(async (root: string, forceAsk = false) => {
    if (readOnly) return;
    const handle = handles.current.get(root); if (!handle) return;
    // Tasks waiting to start in it would have no row left to show them: closing cancels them, after asking.
    const waiting = queuedTasks().filter(task => task.root === root);
    if (waiting.length && await quick({ kind: 'pick', title: `시작하지 않은 작업 ${waiting.length}개가 있습니다. 작업을 취소하고 프로젝트를 닫을까요?`, items: [{ id: 'yes', label: '확인' }, { id: 'no', label: '취소' }] }) !== 'yes') return;
    let closed = false;
    try {
      closed = await handle.requestClose(forceAsk);
      if (closed && isRemote && can('project/sidebar')) {
        const entry = entriesRef.current.find(item => item.root === root);
        if (entry) await api('project/sidebar', { op: 'hide', projectId: entry.id });
      }
    } catch (cause) { report(cause); return; }
    if (!closed) return;
    triedRoots.current.add(root); // not opened again by the list that still holds them until the cancels land
    for (const task of waiting) void api('task/cancel', { id: task.id }).catch(() => {});
    if (can('project/sidebar')) { void refreshProjectLists(); return; }
    const list = entriesRef.current, index = list.findIndex(entry => entry.root === root), rest = list.filter(entry => entry.root !== root);
    commit(rest); setStatus(all => { const { [root]: _gone, ...others } = all; return others; });
    // Closing a project you are not looking at leaves you where you were. Closing the one on screen moves to its neighbour.
    const watching = activeRootRef.current;
    const fallback = rest[Math.min(index, rest.length - 1)]?.root ?? '';
    setRoot(watching !== root && rest.some(entry => entry.root === watching) ? watching : fallback);
    void api<Recent[]>('recent').then(setRecent).catch(() => {});
  }, [report]);
  // ---- 새 작업 보내기 (task-dispatch.ts, docs/CHAT_MODE_FEATURES.md §3): project → AI 에이전트 → request, sent without leaving the screen in front ----
  // The server opens the project (it joins the sidebar here without being selected), opens a chat in it and sends the text; `task/changed` adds the tab.
  const hiddenAgents = useHiddenAgents(settings.agentsOff);
  const hiddenRef = useRef(hiddenAgents); hiddenRef.current = hiddenAgents;
  const quick = (request: { kind: 'pick'; title: string; items: QuickItem[]; source?: QuickSource } | { kind: 'input'; title: string; initial?: string }) =>
    new Promise<string | null>(resolve => setWelcomeQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { ...request, resolve } }; }));
  async function sendTask() {
    const recentNow = await api<Recent[]>('recent').then(list => { setRecent(list); return list; }, () => recentRef.current);
    const projects = dispatchProjects(entriesRef.current.map(entry => ({ root: entry.root, id: entry.id, name: statusRef.current[entry.root]?.name })), recentNow);
    if (!projects.length) throw new Error('먼저 프로젝트를 하나 여세요.');
    const root = await quick({ kind: 'pick', title: '새 작업 보내기', items: projects.map(item => ({ id: item.root, label: item.name, icon: 'folder', detail: item.root })) });
    const project = projects.find(item => item.root === root);
    if (!project) return;
    // Also says, before anything is typed, that the folder is gone.
    const { picks } = await api<{ picks: Record<string, AgentPick> }>('task/picks', { root: project.root });
    const agents = agentOrder((['claude', 'codex', 'grok'] as const).filter(agent => !hiddenRef.current.includes(agent)), readDispatchAgent());
    if (!agents.length) throw new Error('쓸 수 있는 AI 에이전트가 없습니다. 설정에서 켜세요.');
    // Another model than the last pick: the agents' model lists, asked of a project open here (the target if it is open).
    const listFrom = entriesRef.current.find(entry => entry.root === project.root)?.id ?? entriesRef.current.find(entry => entry.id)?.id;
    const chosen = await quick({ kind: 'pick', title: 'AI 에이전트', items: [
      // A line under the agents sets "모델 고르기…" apart (`divider` draws it below its row).
      ...agents.map((agent, index): QuickItem => ({ id: agent, label: agentNames[agent], icon: agent, detail: pickDetail(picks[agent], value => displayModel(value, agent), effortLabel), ...(listFrom && index === agents.length - 1 && { divider: true }) })),
      ...(listFrom ? [{ id: 'models', label: '모델 고르기…', icon: 'tune' as const }] : [])
    ] });
    if (!chosen) return;
    let agent = agents.find(item => item === chosen), model: string | undefined;
    if (chosen === 'models' && listFrom) {
      // The list opens at once and each agent's models join it as that agent answers (one that is not installed can take half a minute to fail).
      let items: QuickItem[] = [], pending = agents.length; const lists: (AgentModels | null)[] = agents.map(() => null), heard = new Set<() => void>();
      agents.forEach((item, index) => void api<AgentModels>('chat/models', { projectId: listFrom, agent: item }).catch(() => null).then(list => {
        lists[index] = list; pending -= 1;
        const groups = agents.map((name, at) => modelChoices(name, lists[at]).map((option): QuickItem => ({ id: `${name}\t${option.value}`, label: option.label, icon: name, detail: agentNames[name] }))).filter(group => group.length);
        items = groups.flatMap((group, at) => group.map((entry, row) => row === group.length - 1 && at < groups.length - 1 ? { ...entry, divider: true } : entry));
        for (const listener of heard) listener();
      }));
      const value = await quick({ kind: 'pick', title: '모델', items: [], source: {
        filter: typed => { const query = typed.trim(); return !query ? items : items.map(item => ({ item, score: fuzzy(query, item.label) })).filter(entry => entry.score >= 0).sort((x, y) => y.score - x.score).map(entry => entry.item); },
        subscribe: listener => { heard.add(listener); listener(); return () => { heard.delete(listener); }; },
        empty: typed => pending ? '모델을 불러오는 중…' : typed.trim() ? '일치하는 항목이 없습니다.' : '사용할 수 있는 모델이 없습니다.' } });
      if (!value) return;
      const [name, id] = value.split('\t');
      agent = agents.find(item => item === name); model = id;
    }
    if (!agent) return;
    // The text is never lost to a failure: the box comes back with it and the reason.
    let text = '', title = `${project.name}에 보낼 작업`;
    for (;;) {
      const typed = await quick({ kind: 'input', title, initial: text });
      if (!typed) return;
      text = typed;
      try {
        const opened = await api<{ id: string; root: string }>('project/open', { path: project.root, sidebar: true });
        void refreshProjectLists();
        const sent = await api<{ state: 'started' | 'waiting' | 'failed'; reason?: string }>('task/send', { root: opened.root, agent, ...(model && { model }), text });
        noteDispatchAgent(agent);
        // Not started: the row under the project keeps the text and the reason, to start again or cancel.
        if (sent.state === 'failed') report(new Error(`${project.name}: ${sent.reason ?? '시작하지 못했습니다.'}`));
        return;
      } catch (cause) { title = `보내지 못했습니다\n${errorText(cause)}`; }
    }
  }
  // The chat a task started: its project joins the sidebar if it is not there (without being selected) and its workspace adds the tab in the background.
  useEffect(() => onTaskNews(news => {
    if (news.tasks) setQueuedTasks(news.tasks); else if (news.stale && sendTaskHere) void refreshQueued();
    const found = news.started ?? news.error;
    if (!found) return;
    const known = entriesRef.current.find(entry => entry.id === found.projectId || entry.root === found.root);
    if (!known) commit([...entriesRef.current, { root: found.root, id: found.projectId }]);
    queueBackgroundChat(known?.root ?? found.root, { id: found.chatId, agent: found.agent, cwd: found.cwd });
    if (news.error) report(new Error(`${statusRef.current[known?.root ?? found.root]?.name || basename(found.root)}: ${news.error.message}`));
  }), [report]);
  // 시작 전 대기열 (TaskRows.tsx): the list once connected (again), and a project with tasks that is not in the sidebar opened there in the background, once.
  const tasks = useQueuedTasks(), triedRoots = useRef(new Set<string>());
  useEffect(() => { if (sendTaskHere && booted && connection === '연결됨') void refreshQueued(); }, [booted, connection]);
  useEffect(() => {
    if (!booted) return;
    for (const root of orphanRoots(tasks, entriesRef.current.map(entry => entry.root), triedRoots.current)) {
      triedRoots.current.add(root);
      void api('project/open', { path: root, sidebar: true }).then(refreshProjectLists,
        cause => report(new Error(`${basename(root)}: ${errorText(cause)}`)));
    }
  }, [tasks, booted, report]);
  // A waiting row's menu: the same choice list the palette uses, under the whole text (the row shows its first line). A failed task says why instead.
  const cancelQueued = (task: QueuedTask) => void api('task/cancel', { id: task.id }).catch(report);
  const openQueued = async (task: QueuedTask) => {
    const choice = await quick({ kind: 'pick', title: task.state === 'failed' ? `시작하지 못했습니다\n${task.reason ?? ''}` : task.text, items: [
      { id: 'start', label: '지금 시작', icon: 'play' }, { id: 'edit', label: '내용 고치기…', icon: 'edit' }, { id: 'cancel', label: '취소', icon: 'x' }] });
    if (choice === 'start') void api<{ state: string; reason?: string }>('task/start', { id: task.id }).then(result => { if (result.state === 'failed') report(new Error(result.reason ?? '시작하지 못했습니다.')); }, report);
    else if (choice === 'cancel') cancelQueued(task);
    else if (choice === 'edit') {
      const value = await quick({ kind: 'input', title: '내용 고치기', initial: task.text });
      if (value && value !== task.text) await api('task/edit', { id: task.id, text: value }).catch(report);
    }
  };
  const actions = useRef({ select: (_index: number) => {}, cycle: (_step: number) => {}, close: () => {}, add: () => {}, toggle: () => {}, settings: () => {}, tutorial: () => {}, sendTask: () => {} });
  actions.current = {
    select: index => { const entry = entriesRef.current[index === 8 ? entriesRef.current.length - 1 : index]; if (entry) setActiveRoot(entry.root); },
    cycle: step => { const list = entriesRef.current; if (list.length > 1) setActiveRoot(list[(Math.max(0, list.findIndex(entry => entry.root === current)) + step + list.length) % list.length].root); },
    close: () => void closeProject(current), add: () => setPicker(true), toggle: () => setCompact(value => !value), settings: () => setSettingsOpen('default'),
    tutorial: () => { if (!isRemote) setSettings(previous => ({ ...previous, onboarded: false })); },
    sendTask: () => void sendTask().catch(report)
  };
  // Stable identity, so a project that is not being shown does not re-render when another changes.
  const projectCommands = useMemo<Command[]>(() => [
    { id: 'addProject', label: '프로젝트 열기…', icon: 'folderOpen', run: () => actions.current.add() },
    ...(!sendTaskHere ? [] : [{ id: 'sendTask', label: '새 작업 보내기…', icon: 'send' as const, run: () => actions.current.sendTask() }]),
    { id: 'toggleProjects', label: '프로젝트 사이드바 접기/펼치기', icon: 'panelLeft', run: () => actions.current.toggle() },
    { id: 'settings', label: '설정 열기', icon: 'settings', run: () => actions.current.settings() },
    { id: 'closeProject', label: '프로젝트 닫기', icon: 'x', run: () => actions.current.close() },
    { id: 'tutorial', label: '둘러보기 다시 보기', icon: 'book', run: () => actions.current.tutorial() },
    { id: 'nextProject', label: '다음 프로젝트', icon: 'arrowRight', run: () => actions.current.cycle(1) },
    { id: 'prevProject', label: '이전 프로젝트', icon: 'arrowLeft', run: () => actions.current.cycle(-1) },
    { id: 'focusSidebar', label: '사이드바의 현재 탭으로 이동', icon: 'panelLeft', run: () => keyActions.current.sidebar() },
    { id: 'nextAttention', label: '다음 확인 필요 탭/pane으로 이동', icon: 'alert', run: () => keyActions.current.attention(1) },
    { id: 'prevAttention', label: '이전 확인 필요 탭/pane으로 이동', icon: 'alert', run: () => keyActions.current.attention(-1) },
    // Not inside the editor: Monaco's Ctrl+/ comments the line out.
    ...(noKeyboard() ? [] : [{ id: 'keyGuide', label: '단축키 한눈에 보기', icon: 'keyboard' as const, run: openKeyGuide, when: (event: KeyboardEvent) => keyPlace(event.target) !== 'editor' }]),
    { id: 'changelog', label: '변경 내역 보기', icon: 'sparkles', run: () => keyActions.current.changelog() },
    ...Array.from({ length: 9 }, (_, index): Command => ({ id: `project${index + 1}`, label: index === 8 ? '마지막 프로젝트' : `${index + 1}번 프로젝트`, hidden: true, run: () => actions.current.select(index) }))
  ], []);
  const onAddProject = useCallback(() => setPicker(true), []);
  // With an agent, Settings opens on that agent's AI 툴 tab (where its API key is).
  // (Also used directly as a click handler, so anything that is not an agent name, such as the event, means the default page.)
  const onOpenSettings = useCallback((agent?: unknown) => setSettingsOpen(agent === 'claude' || agent === 'codex' || agent === 'accounts' ? agent : 'default'), []);
  const onOpenPlugins = useCallback(() => setSettingsOpen('plugins'), []);

  // ---- keyboard: the shell's part (shortcuts.ts workspaceKeyDefs, docs/LOCAL_IDE.md 단축키) ----
  // A settings section asked for by the palette (`,`) or the shortcut guide; the shortcut guide itself (mod+/).
  const [settingsAt, setSettingsAt] = useState<Section>(), [keyGuideOpen, setKeyGuideOpen] = useState(false);
  useEffect(() => bindSettingsSection(section => { setSettingsAt(section); setSettingsOpen('default'); }), []);
  useEffect(() => bindKeyGuide(() => setKeyGuideOpen(true)), []);
  // The sidebar is one Tab stop (roving tabindex): the row last focused, else the current tab's row; arrow keys walk it (tree-nav.ts).
  const [roving, setRoving] = useState('');
  const focusTreeRow = (key: string) => { setRoving(key); requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tree-key="${CSS.escape(key)}"]`)?.focus()); };
  const currentRowKey = () => {
    const root = activeRootRef.current, item = statusRef.current[root], tab = item?.tabs.find(entry => entry.id === item.activeTab), pane = tab?.panes.find(entry => entry.focused);
    return compact || folded.has(root) || !tab ? `p:${root}` : pane ? `q:${root}\t${tab.id}\t${pane.id}` : `t:${root}\t${tab.id}`;
  };
  // Selects a tab (and pane) of any project and moves the keyboard into it.
  const revealTab = (root: string, tabId: string, paneId?: string) => { setActiveRoot(root); handles.current.get(root)?.reveal(tabId, paneId); };
  const keyActions = useRef({ sidebar: () => {}, attention: (_step: 1 | -1) => {}, changelog: () => {} });
  keyActions.current = {
    sidebar: () => { if (mobile) setDrawer(true); focusTreeRow(currentRowKey()); },
    // Questions and approvals first, then finished answers, across every open project (attention-nav.ts).
    attention: step => {
      const projects = entriesRef.current.map(entry => ({ root: entry.root, tabs: (statusRef.current[entry.root]?.tabs ?? []).map(tab => ({ id: tab.id, asking: tab.asking, attention: tab.attention, panes: tab.panes.map(pane => ({ id: pane.id, asking: pane.asking, attention: pane.attention })) })) }));
      const root = activeRootRef.current, item = statusRef.current[root], tab = item?.tabs.find(entry => entry.id === item.activeTab);
      const target = nextAttention(attentionTargets(projects), tab ? { root, tabId: tab.id, paneId: tab.panes.find(pane => pane.focused)?.id } : undefined, step);
      if (target) revealTab(target.root, target.tabId, target.paneId); else toast('done_all', '확인이 필요한 탭이 없습니다');
    },
    changelog: () => setChangelogOpen(true)
  };
  // What the shell adds to each project's command palette (palette.ts): every project's tabs and chats, the projects, the settings sections.
  const paletteEntries = useRef<() => PaletteEntry[]>(() => []);
  // The plugins' own palette entries (API v6): their scheduler pages, and the commands a running plugin registered (sent back to it as an action).
  const pluginsNow = usePluginsState(), pluginsRef = useRef(pluginsNow); pluginsRef.current = pluginsNow;
  paletteEntries.current = () => {
    const state = (pane: { asking: boolean; attention: boolean; working: boolean }) => pane.asking ? '응답 필요' : pane.attention ? '확인 필요' : pane.working ? '작업 중' : '';
    const kind = (pane: { kind?: string; agent?: keyof typeof agentNames }) => pane.kind === 'chat' ? `${agentNames[pane.agent ?? 'claude']} 채팅` : pane.kind === 'editor' ? '편집기' : pane.kind === 'launcher' ? '새 창' : pane.kind === 'panel' ? '플러그인 패널' : pane.agent ? `${agentNames[pane.agent]} CLI` : '터미널';
    const icon = (pane: { kind?: string; agent?: keyof typeof agentNames }): IconName => pane.kind === 'launcher' ? 'plus' : pane.kind === 'panel' ? 'plugin' : pane.kind === 'editor' ? 'code' : pane.kind === 'chat' ? 'chat' : pane.agent ?? 'terminal';
    const list: PaletteEntry[] = [];
    for (const entry of entriesRef.current) {
      const item = statusRef.current[entry.root], project = item?.name || shortName(entry.root);
      for (const tab of item?.tabs ?? []) {
        if (!tab.panes.length) list.push({ id: `tab:${entry.root}\t${tab.id}`, kind: 'tab', label: tab.label, icon: icon(tab), detail: [project, kind(tab), state(tab)].filter(Boolean).join(' · '), search: project, run: () => revealTab(entry.root, tab.id) });
        else for (const pane of tab.panes) list.push({ id: `pane:${entry.root}\t${tab.id}\t${pane.id}`, kind: 'tab', label: pane.label, icon: icon(pane), detail: [project, `${tab.label} 분할`, kind(pane), state(pane)].filter(Boolean).join(' · '), search: `${project} ${tab.label}`, run: () => revealTab(entry.root, tab.id, pane.id) });
      }
      list.push({ id: `proj:${entry.root}`, kind: 'project', label: project, icon: 'folder', detail: entry.root, run: () => setActiveRoot(entry.root) });
    }
    if (deskShown) list.push({ id: 'desk', kind: 'project', label: '오케스트레이터 V2', icon: 'hub', run: () => setMode('desk') });
    list.push(...schedPaletteEntries(entriesRef.current.map(entry => entry.root)));
    for (const plugin of pluginsRef.current?.plugins ?? []) {
      if (!plugin.id) continue;
      const id = plugin.id;
      if (plugin.page && schedHere) list.push({ id: `page:${id}`, kind: 'command', label: `화면 열기: ${plugin.page.name}`, icon: 'plugin', detail: plugin.name, search: plugin.name, run: () => { selectSched(`pl:${id}`); setMode('scheduler'); } });
      for (const command of plugin.palette ?? []) list.push({ id: `plug:${id}:${command.id}`, kind: 'command', label: command.label, icon: 'plugin', detail: plugin.name, search: plugin.name,
        run: () => pluginsBridge()?.action(id, command.id, {}).catch((error: unknown) => pushError('plugins', `${plugin.name}: ${errorText(error)}`)) });
    }
    for (const section of visibleSections(remoteClient === 'phone', isRemote, orchSettingsHere || deskHere, orchShown || deskHere)) list.push({ id: `set:${section.id}`, kind: 'setting', label: `설정: ${section.label}`, icon: section.icon, run: () => openSettingsSection(section.id) });
    return list;
  };
  const paletteHost = useMemo<PaletteHost>(() => ({ entries: () => paletteEntries.current() }), []);
  // "(2) 무너에이드" and the taskbar while tabs need you (window-attention.ts).
  useEffect(() => setHapticEnabled(settings.hapticFeedback !== false), [settings.hapticFeedback]); // trackpad haptics (haptic.ts)
  // The window title and the Dock count what waits across ADE: chats and terminals, the orchestrators' questions and unread reports, the scheduler's results.
  useWindowAttention(Object.values(status).reduce((sum, item) => sum + item.attention, 0) + (orchShown ? orchNeeds : 0) + (schedHere ? schedNeeds : 0), settings.attentionBadge);
  // Stable, like the others: an inline arrow was new on every render and made every project's memo(Workspace) render again.
  const openUsage = useCallback(() => setUsageOpen(true), []), openRemotePc = useCallback(() => setRemotePcOpen(true), []);
  useEffect(() => onPluginsOpen(onOpenPlugins), [onOpenPlugins]);
  // A plugin's notice names the chat it is about: a click opens that chat (the project by its id first, else any project that has the pane),
  // and a warning-level one marks the chat in the sidebar when it arrives, until the person focuses it.
  const paneOwner = useCallback((notice: PluginChatNotice) => {
    const roots = entriesRef.current.map(entry => entry.root), own = roots.filter(root => notice.projectId && statusRef.current[root]?.id === notice.projectId);
    return [...own, ...roots.filter(root => !own.includes(root))];
  }, []);
  useEffect(() => onPluginChatOpen(notice => {
    for (const root of paneOwner(notice)) if (handles.current.get(root)?.openPane(notice.chat)) { setActiveRoot(root); setMode('ade'); return; }
  }), [paneOwner, setMode]);
  // A panel's `ade.open` (PluginPanelPane.tsx).
  useEffect(() => {
    const onOpen = (event: Event) => {
      const { kind, id } = (event as CustomEvent<{ kind: string; id: string }>).detail;
      if (kind === 'db' || kind === 'workflow') { selectSched(`${kind === 'db' ? 'db' : 'wf'}:${id}`); setMode('scheduler'); }
      else if (kind === 'chat') {
        for (const { root } of entriesRef.current) if (handles.current.get(root)?.openPane(id)) { setActiveRoot(root); setMode('ade'); return; }
        toast('info', '이 채팅은 열린 탭이 없습니다');
      } else if (kind === 'project') void api<Recent[]>('recent').then(list => { const root = list.find(item => item.id === id)?.root; if (root) return addProject(root); toast('info', '프로젝트를 찾지 못했습니다'); }).catch(report);
    };
    window.addEventListener('ade:plugin-open', onOpen);
    return () => window.removeEventListener('ade:plugin-open', onOpen);
  }, [setMode, addProject]);
  useEffect(() => onPluginNotice(notice => {
    for (const root of paneOwner(notice)) handles.current.get(root)?.flagPane(notice.chat);
  }), [paneOwner]);

  // Dragging only moves a CSS variable; the width is committed to the settings (and saved) once the pointer is released.
  const clampWidth = (value: number) => Math.max(160, Math.min(480, Math.round(value)));
  const setWidth = (value: number) => setSettings(previous => previous.sidebarWidth === value ? previous : { ...previous, sidebarWidth: value });
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault(); const handle = event.currentTarget, startX = event.clientX, startWidth = settings.sidebarWidth; let width = startWidth;
    handle.setPointerCapture(event.pointerId); handle.classList.add('dragging'); document.body.classList.add('resizing');
    const edge = edgeHaptic();
    const move = (e: PointerEvent) => { const wanted = Math.round(startWidth + e.clientX - startX); width = clampWidth(wanted); edge(wanted !== width); shell.current?.style.setProperty('--rail-w', `${width}px`); };
    const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); handle.classList.remove('dragging'); document.body.classList.remove('resizing'); setWidth(width); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  };

  const open = new Set(entries.map(entry => entry.root));
  const picking: PickerProps = { ready, recent, open, errorScope: current || 'shell', onOpen: addProject, onCreate: createProject, onClone: cloneProject, onPin: (root, pinned) => void api('recent/pin', { root, pinned }).then(refreshProjectLists).catch(report), onRemove: async root => { await api('recent/remove', { root }); await refreshProjectLists(); } };
  // Shown on first run (and again on request) as a full-screen practice copy of the app over the real screen, which stays inert until it
  // fades away onto it; finishing or skipping saves `onboarded` with the other settings.
  // A remote window never runs the tutorial.
  const touring = booted && !settings.onboarded && !isRemote;
  touringRef.current = touring;
  // Every card the app starts by itself waits its turn (notices.ts): the tour, then the changelog after an update, the Git card, the Chat card, this tip, the pointers. A card floats over the
  // window with a very light blur behind it (Spotlight) that leaves the element it is about sharp.
  useNotice('tour', touring || splash);
  useNotice('changelog', changelogPending || changelogOpen);
  const animCardLife = useExit(Boolean(useTipNotice('bg-anim', [['bganim', animTip && settings.tips && !settings.animateInBackground]])));
  const animCard = <BgAnimTip closing={animCardLife.closing} onOpenSettings={() => { setAnimTip(false); setSettingsOpen('default'); }} onDone={() => setAnimTip(false)} />;
  const animTipCard = animCardLife.mounted && <>{<Spotlight target='button[aria-label="설정"]' closing={animCardLife.closing} />}{createPortal(animCard, document.body)}</>;
  const settingsModal = settingsOpen && <Suspense fallback={null}><SettingsModal key={`${settingsOpen}:${settingsAt ?? ''}`} initialSection={settingsAt ? settingsAt : settingsOpen === 'plugins' ? 'plugins' : settingsOpen === 'default' ? undefined : 'ai'} initialAiTab={settingsOpen === 'claude' || settingsOpen === 'codex' || settingsOpen === 'accounts' ? settingsOpen : undefined} settings={settings} onChange={setSettings} onClose={() => { setSettingsOpen(false); setSettingsAt(undefined); }} /></Suspense>;
  const keyGuideModal = keyGuideOpen && <KeyGuide settings={settings} onClose={() => setKeyGuideOpen(false)} onSettings={() => { setKeyGuideOpen(false); openSettingsSection('keys'); }} />;
  // "다른 PC에 접속" is the desktop app's: a phone's window and a plain browser have no `adeDesktop.remote`.
  const canRemotePc = !isRemote && Boolean(remoteBridge());
  const remotePcModal = remotePcOpen && canRemotePc && <RemotePcDialog onClose={() => setRemotePcOpen(false)} />;
  const changelogModal = changelogOpen && <Suspense fallback={null}><Changelog onClose={() => { setChangelogOpen(false); setChangelogUnread(hasUnreadChangelog()); }} /></Suspense>;
  const usageModal = usageOpen && <Suspense fallback={null}><UsageReview onClose={() => setUsageOpen(false)} /></Suspense>;
  useEffect(() => bindUsageReview(() => setUsageOpen(true)), []);
  useEffect(() => {
    const run = () => { void syncUsageLedger().catch(() => {}); };
    const first = window.setTimeout(run, 5000);
    const timer = window.setInterval(run, 15 * 60 * 1000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, []);
  // A replay (book button, palette, settings) or a newer tutorial skips the theme and font screen; only a user who was never onboarded sees it.
  const onboardedOnce = useRef(false); if (settings.onboarded) onboardedOnce.current = true;
  // Ending the tour plays the launch animation over it; the tour is removed once the splash has covered it.
  const [skippedTour, setSkippedTour] = useState(false);
  const tourHintShown = useTipNotice('tour-hint', [['tourhint', skippedTour && settings.tips && entries.length > 0 && !touring && !splash]]);
  // After an update, open the notes once the tour and the launch splash are out of the way. Opening marks that version viewed, so the next launch stays quiet.
  useEffect(() => {
    if (!changelogPending || !booted || touring || splash) return;
    setChangelogPending(false); setChangelogDue(false);
    setChangelogOpen(true);
  }, [changelogPending, booted, touring, splash]);
  // Seeing the tour to its end means seeing its Git graph step, which is what the one-time Git card says; skipping it does not (the card stays for that person).
  const finishTour = (skipped?: boolean) => { if (skipped) setSkippedTour(true); setSplash(true); setTimeout(() => setSettings(previous => ({ ...previous, onboarded: true, tourVersion: TOUR_VERSION, ...(skipped ? {} : { gitTipPending: false }) })), 450); };
  const tutorial = <>{touring && <Suspense fallback={null}><Tutorial settings={settings} onSettings={setSettings} setup={!onboardedOnce.current} onDone={finishTour} /></Suspense>}{splash && <Splash onDone={() => setSplash(false)} />}</>;
  // Keys on the screen with no project: no Workspace is mounted to listen, so this one runs the keys that need no project (and its palette lists only those).
  const pluginUpdates = usePluginUpdateCount();
  const [orchFeedback, setOrchFeedback] = useState(false);
  const [welcomeFeedback, setWelcomeFeedback] = useState(false), [welcomeQuick, setWelcomeQuick] = useState<{ key: number; request: QuickRequest } | null>(null);
  const welcomeCommands = useRef<Command[]>([]);
  const openWelcomePalette = async () => {
    const items = welcomeCommands.current.filter(command => !command.hidden).map(command => ({ id: command.id, label: command.label, icon: command.icon!, keys: command.keys && showKeys(command.keys) }));
    const choice = await new Promise<string | null>(resolve => setWelcomeQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title: '명령 팔레트', items, resolve } }; }));
    if (choice) await welcomeCommands.current.find(command => command.id === choice)?.run();
  };
  const welcomeList: Command[] = [
    { id: 'addProject', label: '프로젝트 열기…', icon: 'folderOpen', run: async () => { const path = await chooseFolder('프로젝트 폴더 선택', ''); if (path) await addProject(path); } },
    ...(!sendTaskHere ? [] : [{ id: 'sendTask', label: '새 작업 보내기…', icon: 'send' as const, run: () => sendTask() }]),
    { id: 'settings', label: '설정 열기', icon: 'settings', run: () => setSettingsOpen('default') },
    { id: 'feedback', label: '피드백 요청', icon: 'feedback', run: () => setWelcomeFeedback(value => !value) },
    { id: 'feedbackCapture', label: '피드백: 화면 캡쳐', icon: 'captureWindow', run: () => { if (!canCapture()) throw new Error('이 브라우저는 화면 캡쳐를 지원하지 않습니다. 이미지를 붙여넣거나 파일로 추가하세요.'); requestCapture('element'); } },
    { id: 'tutorial', label: '둘러보기 다시 보기', icon: 'book', run: () => actions.current.tutorial() },
    { id: 'theme', label: `색 테마 전환 (${nextTheme(settings.theme).label})`, icon: 'palette', run: () => setSettings(previous => ({ ...previous, theme: nextTheme(previous.theme).id })) },
    ...(noKeyboard() ? [] : [{ id: 'keyGuide', label: '단축키 한눈에 보기', icon: 'keyboard' as const, run: openKeyGuide }]),
    { id: 'changelog', label: '변경 내역 보기', icon: 'sparkles', run: () => setChangelogOpen(true) },
    { id: 'palette', label: '명령 팔레트', hidden: true, run: openWelcomePalette },
    { id: 'palette2', label: '명령 팔레트(F1)', hidden: true, run: openWelcomePalette }
  ];
  welcomeCommands.current = welcomeList.map(command => ({ ...command, keys: appKey(appKeysOf(settings), command.id) }));
  const welcome = booted && !entries.length && !orchestrating && !scheduling && !atDesk;
  useEffect(() => {
    if (!welcome) return;
    // The same rules as the workspace's handler (Workspace.tsx): the tour and a capture keep the keys, a dialog too (except the capture key), and so does a field's own Ctrl+letter.
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || touringRef.current || document.querySelector('.tour, .feedback-capture')) return;
      const command = welcomeCommands.current.find(item => item.keys && matches(item.keys, event) && (!item.when || item.when(event)));
      if (!command) return;
      if ((document.querySelector('dialog[open]') || document.querySelector('.quick')) && command.id !== 'feedbackCapture') return;
      if (keyBelongsToField(event, keyPlace(event.target), isMac)) return;
      event.preventDefault(); event.stopPropagation(); void Promise.resolve().then(() => command.run()).catch(report);
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [welcome, report]);
  // The exit button of a remote window: ask first, then close the link (back to the PC list on a phone, closes the window on a PC).
  const confirmExit = async () => {
    const choice = await new Promise<string | null>(resolve => setWelcomeQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title: '정말 Remote를 끝내고 나갈까요?', items: [{ id: 'yes', label: '확인' }, { id: 'no', label: '취소' }], resolve } }; }));
    if (choice === 'yes') closeRemote?.();
  };
  const welcomeQuickDialog = welcomeQuick && createPortal(<QuickInput key={welcomeQuick.key} request={welcomeQuick.request} onClose={() => setWelcomeQuick(current => current?.key === welcomeQuick.key ? null : current)} />, document.body);
  if (!entries.length && !retained.length && !(booted && (orchestrating || scheduling || atDesk))) return booted ? <><main className="welcome" inert={touring}>{(mobile || remoteClient === 'phone') && <IconButton icon="settings" label="설정" className="welcome-settings" onClick={() => setSettingsOpen('default')} />}<PickerCard {...picking} /><WelcomeFeedback settings={settings} setSettings={setSettings} open={welcomeFeedback} setOpen={setWelcomeFeedback} /><div className="welcome-links">{canRemotePc && <button type="button" className="welcome-remote" onClick={() => setRemotePcOpen(true)}><Icon name="laptop" /> 다른 PC에 접속</button>}{orchShown && <button type="button" className="welcome-remote welcome-orch" title="할 일을 말하면 AI 에이전트 여러 개가 나눠 맡아 일합니다" onClick={() => setMode('orchestration')}><Icon name="hub" /> 오케스트레이션 모드{orchNeeds > 0 && <em className="mode-count">{orchNeeds}</em>}</button>}{schedHere && <button type="button" className="welcome-remote welcome-orch" title="스크립트와 AI 채팅을 버튼이나 정해 둔 때에 실행합니다" onClick={() => setMode('scheduler')}><Icon name="clock" /> 스케줄러</button>}</div><AppUpdate compact={false} /></main><WelcomeClipBar connection={connection} onOpen={() => setSettingsOpen('plugins')} /><ErrorCorner scope="shell" />{tutorial}{animTipCard}{settingsModal}{changelogModal}{remotePcModal}{welcomeQuickDialog}{keyGuideModal}</> : <div className="shell">{bootError ? <div role="alert" className="boot-error"><b>시작하지 못했습니다</b><p>{bootError}</p><button type="button" onClick={() => location.reload()}>다시 시도</button></div> : remoteClient === 'phone' && <p role="status" className="remote-boot">PC 화면을 불러오는 중…</p>}</div>;

  // The sidebar rows in screen order, for the arrow keys (tree-nav.ts) and the one row that is the Tab stop.
  const treeRows: (TreeRow & { key: string })[] = entries.flatMap(entry => {
    const item = status[entry.root] || idle, open = !folded.has(entry.root), head = { key: `p:${entry.root}`, level: 1, ...(compact ? {} : { expanded: open }) };
    if (compact || !open) return [head];
    return [head, ...item.tabs.flatMap(tab => tab.panes.length
      ? [{ key: `t:${entry.root}\t${tab.id}`, level: 2, expanded: true, fixed: true }, ...tab.panes.map(pane => ({ key: `q:${entry.root}\t${tab.id}\t${pane.id}`, level: 3 }))]
      : [{ key: `t:${entry.root}\t${tab.id}`, level: 2 }]), ...tasks.filter(task => task.root === entry.root).map(task => ({ key: `w:${task.id}`, level: 2 }))];
  });
  const rovingKey = treeRows.some(row => row.key === roving) ? roving : treeRows.some(row => row.key === currentRowKey()) ? currentRowKey() : treeRows[0]?.key;
  const treeItem = (key: string, level: number) => ({ 'data-tree-key': key, 'aria-level': level, tabIndex: key === rovingKey ? 0 : -1, onFocus: (event: React.FocusEvent) => { if (event.target === event.currentTarget) setRoving(key); } });
  const onTreeKey = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof HTMLElement) || !event.target.dataset.treeKey) return;
    const move = treeKey(treeRows, treeRows.findIndex(row => row.key === (event.target as HTMLElement).dataset.treeKey), event.key);
    if (!move) return;
    event.preventDefault();
    if ('focus' in move) { focusTreeRow(treeRows[move.focus].key); return; }
    const root = treeRows[move.toggle].key.slice(2);
    setFolded(previous => { const next = new Set(previous); if (move.expand) next.delete(root); else next.add(root); return next; });
  };

  // The phone app: leaving for the PC list is the first thing in the drawer, a labelled button apart from the small icons at the bottom.
  return <AppKeysContext.Provider value={appKeysOf(settings)}><div ref={shell} inert={touring} className={`shell ${compact ? 'compact' : ''} ${mobile ? 'mobile' : ''} ${mobile && drawer ? 'drawer-open' : ''}`} style={{ '--rail-w': mobile ? 'min(78vw, 288px)' : compact ? '52px' : `${settings.sidebarWidth}px` } as React.CSSProperties}>
    {mobile && drawer && <button type="button" className="drawer-scrim" aria-label="프로젝트 목록 닫기" onClick={() => setDrawer(false)} />}
    <nav className="projects" aria-label="프로젝트와 탭" data-feedback-region="사이드바" inert={mobile && !drawer}
      // Picking a tab or pane in the drawer takes you there; the drawer gets out of the way (buttons on a row, like close or fold, keep it open).
      onClickCapture={event => {
        if (!mobile) return;
        const target = event.target as Element;
        if (target.closest('.folder-tab, .group-head, .group-pane') && !target.closest('button')) setTimeout(() => setDrawer(false));
        // The orchestrators: one of its screens (a topic, the project or efficiency screen) or the orchestrator itself (its whole view) shows the
        // board, and the drawer gets out of the way.
        const pick = target.closest('.orch-nav') || (target.closest('.orch-list .folder-head:not(.orch-archived-row)') && !target.closest('.folder-actions, .folder-chevron')) ? 'board' : '';
        if (pick) { dispatchEvent(new CustomEvent('ade:orch-pane', { detail: pick })); setTimeout(() => setDrawer(false)); }
      }}>
      {/* The switch between the two screens sits above everything in the sidebar; what waits on the user in the orchestration mode shows on it from either side. */}
      {modes && (compact
        ? <div className="mode-switch mode-switch-compact">
          {!inAde && <IconButton icon="layers" label="ADE 모드로" onClick={() => setMode('ade')} />}
          {orchShown && !orchestrating && <IconButton icon="hub" label={orchNeeds ? `오케스트레이션 모드로, 확인 필요 ${orchNeeds}개` : '오케스트레이션 모드로'} count={orchNeeds} onClick={() => setMode('orchestration')} />}
          {schedHere && !scheduling && <IconButton icon="clock" label={schedNeeds ? `스케줄러로, 확인 필요 ${schedNeeds}개` : '스케줄러로'} count={schedNeeds} onClick={() => setMode('scheduler')} />}
        </div>
        : <div className="mode-switch" role="tablist" aria-label="모드">
          {/* Three screens do not fit as words in the sidebar: the one in front is named, the others are their icons (named on hover). */}
          <button type="button" role="tab" aria-selected={inAde} aria-label="ADE" data-tip="ADE" onClick={() => setMode('ade')}><span className="mode-ico"><Icon name="layers" size={14} /></span>{(inAde || !(orchShown && schedHere)) && <span className="mode-label">ADE</span>}</button>
          {orchShown && <button type="button" role="tab" aria-selected={orchestrating} aria-label="오케스트레이션" data-tip="오케스트레이션" onClick={() => setMode('orchestration')}><span className="mode-ico mode-ico-hub"><Icon name="hub" size={12} />{orchNeeds > 0 && <em className="mode-count" aria-label={`확인 필요 ${orchNeeds}개`}>{orchNeeds > 99 ? '99+' : orchNeeds}</em>}</span>{(orchestrating || !schedHere) && <span className="mode-label">오케스트레이션</span>}</button>}
          {schedHere && <button type="button" role="tab" aria-selected={scheduling} aria-label="스케줄러" data-tip="스케줄러" onClick={() => setMode('scheduler')}><span className="mode-ico"><Icon name="clock" size={14} />{schedNeeds > 0 && <em className="mode-count" aria-label={`확인 필요 ${schedNeeds}개`}>{schedNeeds > 99 ? '99+' : schedNeeds}</em>}</span>{(scheduling || !orchShown) && <span className="mode-label">스케줄러</span>}</button>}
        </div>)}
      {deskShown && inAde && (compact
        ? <div className="desk-row-compact"><IconButton icon="hub" label={desk.needs ? `오케스트레이터 V2, 확인 필요 ${desk.needs}개` : '오케스트레이터 V2'} count={desk.needs} pressed={atDesk} onClick={() => { setMode('desk'); if (mobile) setDrawer(false); }} /></div>
        : <button type="button" className="desk-row" aria-current={atDesk ? 'page' : undefined} onClick={() => { setMode('desk'); if (mobile) setDrawer(false); }}><Icon name="hub" size={15} /><span>오케스트레이터 <small>V2</small></span>{desk.needs > 0 ? <em aria-label={`확인 필요 ${desk.needs}개`}>{desk.needs > 99 ? '99+' : desk.needs}</em> : desk.news && !atDesk ? <i className="attn-dot" aria-label="새 결과" /> : null}</button>)}
      <div className={`projects-head${scheduling ? ' sched-head' : ''}`}>
        {!compact && <strong>{orchestrating ? '오케스트레이터' : scheduling ? '스케줄러' : '프로젝트'}</strong>}<span className="spacer" />
        {!compact && (scheduling ? schedEditable && <IconButton icon="plus" label="새 워크플로" onClick={newWorkflow} /> : orchestrating
          ? can('orch/create') && <IconButton icon="plus" label="새 오케스트레이터" onClick={newOrchestrator} />
          : <IconButton icon="folderPlus" label="프로젝트 열기" keys={showAppKey(appKeysOf(settings), 'addProject')} onClick={onAddProject} />)}
        <IconButton icon={compact ? 'chevronsRight' : 'chevronsLeft'} label={`사이드바 ${compact ? '펼치기' : '접기'}`} keys={showAppKey(appKeysOf(settings), 'toggleProjects')} onClick={() => setCompact(value => !value)} />
      </div>
      {orchestrating && <OrchestratorList state={orch.state} selected={orchSelected} compact={compact} onSelect={selectOrch} report={report} />}
      {scheduling && <SchedulerList state={sched.state} selected={schedSelected} compact={compact} onSelect={selectSched} />}
      <div className="folders" hidden={orchestrating || scheduling} role="tree" aria-label="프로젝트와 탭" onKeyDown={onTreeKey}
        onDragOver={event => { if (!projectDrag) return; const last = entries[entries.length - 1]; if (!last || last.root === projectDrag) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; hapticTarget(`p:${last.root}:true`); setProjectDrop(previous => previous?.root === last.root && previous.after ? previous : { root: last.root, after: true }); }}
        onDrop={event => { if (!projectDrag) return; event.preventDefault(); const last = entries[entries.length - 1]; if (last && last.root !== projectDrag) { moveProject(projectDrag, last.root, true); haptic('generic'); } setProjectDrag(''); setProjectDrop(null); }}
        onDragLeave={event => { if (projectDrag && !event.currentTarget.contains(event.relatedTarget as Node | null)) setProjectDrop(null); }}>
        {entries.map((entry, index) => {
          const item = status[entry.root] || idle, name = item.name || shortName(entry.root), selected = !atDesk && entry.root === current, open = !folded.has(entry.root);
          const asking = item.tabs.some(tab => tab.asking);
          const owner = () => handles.current.get(entry.root);
          const hint = [name, entry.root, showAppKey(appKeysOf(settings), `project${Math.min(index + 1, 9)}`)].filter(Boolean).join('\n');
          // The drag handle is the row itself; the drop target is the whole project block (its tab rows included), so a drop that lands a little
          // below the folder name still moves the project instead of being refused and flying back.
          const projectSource = {
            draggable: !readOnly,
            onPointerDownCapture: notePress,
            onDragStart: (event: React.DragEvent<HTMLElement>) => { if (dragStartsOnButton(event)) { event.preventDefault(); return; } event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', `project:${entry.root}`); setProjectDrag(entry.root); },
            onDragEnd: () => { setProjectDrag(''); setProjectDrop(null); }
          };
          const projectTarget = {
            onDragOver: (event: React.DragEvent<HTMLElement>) => {
              if (!projectDrag) return;
              event.stopPropagation();
              if (projectDrag === entry.root) { event.dataTransfer.dropEffect = 'none'; setProjectDrop(null); return; }
              event.preventDefault(); event.dataTransfer.dropEffect = 'move';
              const box = event.currentTarget.getBoundingClientRect(), after = event.clientY >= box.top + box.height / 2;
              hapticTarget(`p:${entry.root}:${after}`);
              setProjectDrop(previous => previous?.root === entry.root && previous.after === after ? previous : { root: entry.root, after });
            },
            onDrop: (event: React.DragEvent<HTMLElement>) => {
              if (!projectDrag) return;
              event.preventDefault(); event.stopPropagation();
              if (projectDrag !== entry.root) { const box = event.currentTarget.getBoundingClientRect(); moveProject(projectDrag, entry.root, event.clientY >= box.top + box.height / 2); haptic('generic'); }
              setProjectDrag(''); setProjectDrop(null);
            }
          };
          const openProjectMenu = (event: React.MouseEvent | React.KeyboardEvent) => {
            event.preventDefault(); event.stopPropagation(); setMenu(null);
            const box = (event.currentTarget as HTMLElement).getBoundingClientRect(), mouse = 'clientX' in event && event.clientX ? event : null;
            setProjectMenu({ x: mouse ? mouse.clientX : box.left + 24, y: mouse ? mouse.clientY : box.bottom, root: entry.root, id: entry.id });
          };
          if (compact) return <div key={entry.root} role="treeitem" aria-selected={selected} {...treeItem(`p:${entry.root}`, 1)} className={`rail-item ${selected ? 'active' : ''} ${projectDrag === entry.root ? 'project-dragging' : ''} ${projectDrop?.root === entry.root ? `project-drop-${projectDrop.after ? 'after' : 'before'}` : ''}`} title={hint} {...projectSource} {...projectTarget} onContextMenu={openProjectMenu}
            onClick={() => setActiveRoot(entry.root)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') setActiveRoot(entry.root); else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openProjectMenu(event); }} onAuxClick={event => { if (event.button === 1) void closeProject(entry.root); }}>
            <span className="rail-initial">{initials(name)}</span>
            {asking ? <span className="question-alert rail-alert" role="img" aria-label="응답 필요"><Icon name="alert" size={15} /></span> : item.attention > 0 ? <em className="attn-count" aria-label={`확인 필요 ${item.attention}개`}>{item.attention > 99 ? '99+' : item.attention}</em> : null}
          </div>;
          return <section key={entry.root} className={`folder ${selected ? 'active' : ''} ${projectDrag === entry.root ? 'project-dragging' : ''} ${projectDrop?.root === entry.root ? `project-drop-${projectDrop.after ? 'after' : 'before'}` : ''}`} {...projectTarget}>
            <div role="treeitem" aria-expanded={open} aria-selected={selected} {...treeItem(`p:${entry.root}`, 1)} className="folder-head" {...projectSource} onContextMenu={openProjectMenu}
              onClick={() => setActiveRoot(entry.root)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') setActiveRoot(entry.root); else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openProjectMenu(event); }} onAuxClick={event => { if (event.button === 1) void closeProject(entry.root); }}>
              <button className="folder-chevron" tabIndex={-1} aria-label={open ? `${name} 접기` : `${name} 펼치기`} onClick={event => { event.stopPropagation(); setFolded(previous => { const next = new Set(previous); if (!next.delete(entry.root)) next.add(entry.root); return next; }); }}><Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} /></button>
              <span className="folder-icon"><Icon name="folder" size={15} /></span>
              <span className="folder-name" data-tip-overflow="">{name}</span>
              {asking ? <span className="question-alert" role="img" aria-label="응답 필요" title="질문, 승인 대기"><Icon name="alert" size={15} /></span> : item.attention > 0 && <em className="attn-count" aria-label={`확인 필요 ${item.attention}개`} title={`확인이 필요한 탭 ${item.attention}개`}>{item.attention > 99 ? '99+' : item.attention}</em>}
              <span className="folder-actions">
                <button tabIndex={-1} aria-label={`${name}에 새 탭`} title={`새 터미널 탭 (${showAppKey(appKeysOf(settings), 'newTab')})`} onClick={event => { event.stopPropagation(); setActiveRoot(entry.root); owner()?.newTab(); }}><Icon name="plus" size={14} /></button>
                <button tabIndex={-1} aria-label={`${name} 프로젝트 닫기`} onClick={event => { event.stopPropagation(); void closeProject(entry.root, true); }}><Icon name="x" size={14} /></button>
              </span>
            </div>
            {open && <ul className="folder-tabs" role="group" data-dragging={drag?.root === entry.root ? '' : undefined}
              onDragOver={event => {
                if (drag?.root !== entry.root) return;
                const target = tabDropTarget(event.currentTarget, item.tabs, event.clientY, drag);
                if (target) {
                  event.preventDefault(); event.dataTransfer.dropEffect = 'move';
                  hapticTarget(`t:${target.id}:${target.mode}`);
                } else event.dataTransfer.dropEffect = 'none';
                setDropAt(previous => previous && target && previous.id === target.id && previous.mode === target.mode
                  && (previous.mode === 'merge' || (target.mode !== 'merge' && previous.y === target.y)) ? previous : target);
              }}
              onDragLeave={event => { if (drag?.root === entry.root && !event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null); }}
              onDrop={event => {
                if (drag?.root !== entry.root) return;
                event.preventDefault(); event.stopPropagation();
                const target = tabDropTarget(event.currentTarget, item.tabs, event.clientY, drag);
                if (target) {
                  if (drag.pane) owner()?.movePane(drag.id, drag.pane, target.id, target.mode);
                  else if (target.mode === 'merge') owner()?.mergeTabs(drag.id, target.id);
                  else owner()?.moveTab(drag.id, target.id, target.mode === 'after');
                  haptic('generic');
                }
                endTabDrag();
              }}>
              {item.tabs.map((tab, tabIndex) => {
                const on = selected && tab.id === item.activeTab;
                const select = () => { setActiveRoot(entry.root); owner()?.selectTab(tab.id); };
                const openMenu = (event: React.MouseEvent | React.KeyboardEvent, paneId?: string) => {
                  event.preventDefault(); event.stopPropagation();
                  const box = (event.currentTarget as HTMLElement).getBoundingClientRect(), mouse = 'clientX' in event && event.clientX ? event : null;
                  setMenu({ x: mouse ? mouse.clientX : box.left + 24, y: mouse ? mouse.clientY : box.bottom, root: entry.root, tabId: tab.id, paneId });
                };
                // Keys on a focused sidebar row: F2 rename, Delete close, Alt+↑/↓ move, Shift+F10 / menu key opens the menu.
                const rowKeys = (event: React.KeyboardEvent, onEnter: () => void, onDelete: () => void, paneId?: string) => {
                  const neighbour = item.tabs[tabIndex + (event.key === 'ArrowUp' ? -1 : 1)];
                  if (event.key === 'Enter' || event.key === ' ') onEnter();
                  else if (event.key === 'F2') owner()?.renameTab(tab.id);
                  else if (event.key === 'Delete') onDelete();
                  else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && neighbour) owner()?.moveTab(tab.id, neighbour.id, event.key === 'ArrowDown');
                  else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event, paneId);
                  else return;
                  event.preventDefault();
                };
                const closeTab = (event: { shiftKey: boolean }) => owner()?.closeTab(tab.id, event.shiftKey);
                const close = <button className="ptab-close" tabIndex={-1} aria-label={`${tab.label} 탭 닫기`} onClick={event => { event.stopPropagation(); closeTab(event); }}><Icon name="x" size={12} /></button>;
                const dragging = drag?.root === entry.root && drag.id === tab.id && !drag.pane;
                const merging = drag?.root === entry.root && dropAt?.mode === 'merge' && dropAt.id === tab.id;
                const dropHint = merging && <span className="drop-hint" aria-hidden="true">{drag?.pane ? '이 탭으로 옮기기' : '분할로 합치기'}</span>;
                const startDrag = (event: React.DragEvent, pane?: string) => {
                  if (dragStartsOnButton(event)) { event.preventDefault(); return; }
                  event.stopPropagation(); setMenu(null);
                  event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', pane || tab.id);
                  setDrag({ root: entry.root, id: tab.id, ...(pane ? { pane } : {}) });
                };
                const dnd = {
                  draggable: true,
                  onPointerDownCapture: notePress,
                  onDragStart: (event: React.DragEvent) => startDrag(event),
                  onDragEnd: endTabDrag
                };
                const state = (pane: { asking: boolean; attention: boolean; working: boolean }) => pane.asking ? 'attention' : pane.attention ? 'done' : pane.working ? 'working' : undefined;
                const trail = (pane: { id: string; asking: boolean; attention: boolean; working: boolean }) => { if (state(pane) !== 'working') return null; const h = [...pane.id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0); /* per-row lap time and phase, stable across renders */ return <span className="agent-trail" aria-hidden="true" style={{ '--lap': `${3.8 + (h % 5) * .35}s`, '--phase': `${-(h % 7) * .7}s` } as React.CSSProperties}><i /><i /><i /><i /></span>; };
                const alert = (pane: { asking: boolean; attention: boolean }) => pane.asking ? <span className="question-alert" role="img" aria-label="응답 필요"><Icon name="alert" size={15} /></span> : pane.attention && <i className="attn-dot" aria-label="확인 필요" />;
                if (!tab.panes.length) return <li key={tab.id} role="none" className={`${dragging ? 'dragging' : ''} ${merging ? 'drop-merge' : ''}`} {...dnd}>
                  <div role="treeitem" aria-selected={on} {...treeItem(`t:${entry.root}\t${tab.id}`, 2)} className={`folder-tab ${on ? 'active' : ''}`} data-kind={tab.kind} data-agent={tab.agent} data-agent-state={state(tab)}
                    onClick={select} onKeyDown={event => rowKeys(event, select, () => { if (!event.repeat) closeTab(event); })} onContextMenu={event => openMenu(event)}
                    onDoubleClick={() => owner()?.renameTab(tab.id)} onAuxClick={event => { if (event.button === 1) closeTab(event); }}>
                    <span className="folder-tab-mark" aria-hidden="true"><Icon name={tab.kind === 'launcher' ? 'plus' : tab.kind === 'panel' ? 'plugin' : tab.agent || (tab.kind === 'chat' ? 'claude' : 'terminal')} size={13} />{tab.kind === 'chat' && <span className="mark-chat"><Icon name="chat" size={9} /></span>}</span><span className="folder-tab-label" data-tip-overflow="">{tab.label}</span>{on && trail(tab)}{tab.worktree && <WorktreeRowMark mark={tab.worktree} />}
                    {!on && settings.cacheTimer && tab.cache && <CacheTimer cache={tab.cache} working={tab.working} warn={settings.cacheWarn} quiet />}
                    {alert(tab)}{close}
                  </div>{dropHint}</li>;
                // A split tab: a header that drags the whole tab, and one row per terminal that drags just that terminal.
                return <li key={tab.id} role="none" className={`folder-group ${on ? 'active' : ''} ${dragging ? 'dragging' : ''} ${merging ? 'drop-merge' : ''}`} {...dnd}
                  onAuxClick={event => { if (event.button === 1) closeTab(event); }}>
                  <div role="treeitem" aria-selected={on} aria-expanded {...treeItem(`t:${entry.root}\t${tab.id}`, 2)} className="group-head"
                    onClick={select} onKeyDown={event => rowKeys(event, select, () => { if (!event.repeat) closeTab(event); })} onContextMenu={event => openMenu(event)} onDoubleClick={() => owner()?.renameTab(tab.id)}>
                    <span className="folder-tab-mark" aria-hidden="true"><Icon name="layers" size={13} /></span><span className="folder-tab-label" data-tip-overflow="">{tab.label}</span><small className="group-count">{tab.panes.length}</small>{close}
                  </div>
                  <ul className="group-panes" role="group" aria-label={`분할 ${tab.panes.length}개`}>
                    {tab.panes.map(pane => { const focus = () => { setActiveRoot(entry.root); owner()?.selectPane(tab.id, pane.id); }; return <li key={pane.id} role="treeitem" aria-selected={on && pane.focused} {...treeItem(`q:${entry.root}\t${tab.id}\t${pane.id}`, 3)} className={`group-pane ${on && pane.focused ? 'focused' : ''} ${drag?.pane === pane.id ? 'dragging' : ''}`} data-kind={pane.kind === 'chat' ? 'chat' : undefined} data-agent={pane.agent} data-agent-state={state(pane)} data-pane-id={pane.id}
                      draggable onPointerDownCapture={notePress} onDragStart={event => startDrag(event, pane.id)} onDragEnd={endTabDrag}
                      onClick={focus} onKeyDown={event => rowKeys(event, focus, () => owner()?.closePane(pane.id, true), pane.id)} onContextMenu={event => openMenu(event, pane.id)}>
                      <span className="folder-tab-mark" aria-hidden="true"><Icon name={pane.kind === 'launcher' ? 'plus' : pane.kind === 'panel' ? 'plugin' : pane.kind === 'editor' ? 'code' : pane.agent || (pane.kind === 'chat' ? 'claude' : 'terminal')} size={13} />{pane.kind === 'chat' && <span className="mark-chat"><Icon name="chat" size={9} /></span>}</span><span className="folder-tab-label" data-tip-overflow="">{pane.label}</span>{on && pane.focused && trail(pane)}{pane.worktree && <WorktreeRowMark mark={pane.worktree} />}
                      {!(on && pane.focused) && pane.cache && <CacheTimer cache={pane.cache} working={pane.working} quiet />}
                      {alert(pane)}
                      <button className="ptab-close" tabIndex={-1} aria-label={`${pane.label} 닫기`} onClick={event => { event.stopPropagation(); owner()?.closePane(pane.id, true); }}><Icon name="x" size={12} /></button>
                    </li>; })}
                  </ul>{dropHint}
                </li>;
              })}
              {drag?.root === entry.root && drag.pane && <li className="pane-drop-zone" role="presentation"
                onDragOver={event => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropAt(null); }}
                onDrop={event => { event.preventDefault(); event.stopPropagation(); owner()?.movePane(drag.id, drag.pane!, undefined, 'after'); haptic('generic'); endTabDrag(); }}>
                <Icon name="plus" size={13} />여기에 놓으면 새 탭으로 분리
              </li>}
              {tasks.filter(task => task.root === entry.root).map(task => <TaskRow key={task.id} task={task} tree={treeItem(`w:${task.id}`, 2)} onOpen={() => void openQueued(task)} onCancel={() => cancelQueued(task)} />)}
              {item.loaded && !item.tabs.length && !tasks.some(task => task.root === entry.root) && <li className="folder-empty">탭 없음 — <button onClick={() => owner()?.newTab()}>새 터미널</button></li>}
              {drag?.root === entry.root && dropAt && dropAt.mode !== 'merge' && <li className="tab-drop-line" role="presentation" aria-hidden="true" style={{ top: dropAt.y }} />}
            </ul>}
          </section>;
        })}
      </div>
      {!orchestrating && !scheduling && !mobile && <QuickBar state={sched.state} where="sidebar" roots={entries.map(entry => entry.root)} iconOnly={compact} />}
      <AppUpdate compact={compact} />
      <div className="projects-foot">
        {compact && (scheduling ? schedEditable && <IconButton icon="plus" label="새 워크플로" onClick={newWorkflow} /> : orchestrating ? can('orch/create') && <IconButton icon="plus" label="새 오케스트레이터" onClick={newOrchestrator} /> : <IconButton icon="folderPlus" label="프로젝트 열기" keys={showAppKey(appKeysOf(settings), 'addProject')} onClick={onAddProject} />)}
        <IconButton icon="sparkles" label={changelogUnread ? '변경 내역 (읽지 않은 버전 있음)' : '변경 내역'} dot={changelogUnread} onClick={() => setChangelogOpen(true)} />
        <span className="spacer" /><AppVersion /><span className="spacer" />
        {closeRemote ? <IconButton icon="exit" label="나가기" onClick={() => void confirmExit()} />
          : <>
            {scheduling && <IconButton icon="settings" label="스케줄러 설정" onClick={() => openSettingsSection('scheduler')} />}
            <IconButton icon="book" label={scheduling || orchestrating ? 'ADE 둘러보기 다시 보기' : '둘러보기 다시 보기'} className={tourHintShown ? 'hint-anchor' : ''} onClick={() => { setSkippedTour(false); actions.current.tutorial(); }} />
          </>}
        {tourHintShown && <Hint title="둘러보기는 언제든 다시 볼 수 있어요" text="이 버튼을 누르면 처음부터 다시 시작해요." onDone={() => setSkippedTour(false)} />}
      </div>
      {!compact && <div className="projects-resizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="사이드바 너비 조절 (더블클릭: 기본값)" aria-valuemin={160} aria-valuemax={480} aria-valuenow={settings.sidebarWidth}
        data-tip={'끌기: 너비 조절\n더블클릭: 기본 너비 (Enter)'}
        onPointerDown={startResize} onDoubleClick={() => { setWidth(252); haptic('alignment'); }}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setWidth(clampWidth(settings.sidebarWidth + (event.key === 'ArrowLeft' ? -16 : 16))); }
          else if (event.key === 'Enter' || event.key === 'Home') { event.preventDefault(); setWidth(252); }
        }} />}
    </nav>
    <div className="ws-stack">
      {[...entries, ...retained.filter(entry => !entries.some(item => item.root === entry.root))].map(entry => <Workspace key={entry.root} ref={handleRef(entry.root)}
        root={entry.root} projectId={entry.id} active={mode === 'ade' && entry.root === current} hub={hub} connection={connection} settings={settings} setSettings={setSettings} projectCommands={projectCommands} onActivate={setActiveRoot}
        requestedFile={requestedFile?.root === entry.root ? requestedFile : undefined} onOpenExternalFile={openExternalFile}
        onFileOpened={clearFileRequest} requestedChat={requestedChat?.root === entry.root ? requestedChat : undefined} onChatOpened={clearChatRequest}
        onLegacySettings={onLegacySettings} onStatus={onStatus} onFailed={onFailed} onOpenSettings={onOpenSettings} onOpenUsage={openUsage} onOpenRemotePc={canRemotePc ? openRemotePc : undefined} onOpenPlugins={onOpenPlugins} onAgentAlert={onAgentAlert} paletteHost={paletteHost} />)}
      {orchKept && (orchestrating || orchSeen.current) && <Suspense fallback={orchestrating ? <>{mobile && <button type="button" className="icon-btn bar-icon m-project m-project-loading" aria-label="오케스트레이터 목록과 모드 전환" onClick={() => setDrawer(true)}><Icon name="panelLeft" /></button>}<p role="status" className="remote-boot">오케스트레이션 화면을 불러오는 중…</p></> : null}><OrchestrationView active={orchestrating} hub={hub} state={orch.state} error={orch.error} selected={orchSelected} onSelect={selectOrch} settings={settings} setSettings={setSettings} onOpenSettings={onOpenSettings} report={orchReport} projects={orchProjects} onOpenRunner={onOpenRunner} onOpenFile={openFileFromOrch} headerTools={orchestrating && <div className="bar-tools" role="group" aria-label="패널과 설정">
          <WelcomeFeedback settings={settings} setSettings={setSettings} open={orchFeedback} setOpen={setOrchFeedback} inHeader />
          {canRemotePc && <IconButton icon="laptop" tip="header" label="다른 PC에 접속" className="bar-icon" onClick={openRemotePc} />}
          <ErrorCorner scope="orchestration" inHeader />
          <IconButton icon="chart" tip="header" label="사용 기록" className="bar-icon" onClick={openUsage} />
          <IconButton icon="settings" tip="header" label={pluginUpdates ? `설정 (플러그인 업데이트 ${pluginUpdates}개)` : '설정'} count={pluginUpdates} keys={showAppKey(appKeysOf(settings), 'settings')} className="bar-icon" onClick={onOpenSettings} />
        </div>} /></Suspense>}
      {schedHere && (scheduling || schedSeen.current) && <SchedulerView active={scheduling} state={sched.state} error={sched.error} selected={schedSelected} onSelect={selectSched} projects={entries.map(entry => entry.root)} settings={settings} hub={hub} setSettings={setSettings} onOpenSettings={onOpenSettings} onOpenFile={openFileFromOrch} headerTools={scheduling && <div className="bar-tools" role="group" aria-label="패널과 설정">
          <WelcomeFeedback settings={settings} setSettings={setSettings} open={orchFeedback} setOpen={setOrchFeedback} inHeader />
          {canRemotePc && <IconButton icon="laptop" tip="header" label="다른 PC에 접속" className="bar-icon" onClick={openRemotePc} />}
          <ErrorCorner scope="scheduler" inHeader />
          <IconButton icon="chart" tip="header" label="사용 기록" className="bar-icon" onClick={openUsage} />
          <IconButton icon="settings" tip="header" label={pluginUpdates ? `설정 (플러그인 업데이트 ${pluginUpdates}개)` : '설정'} count={pluginUpdates} keys={showAppKey(appKeysOf(settings), 'settings')} className="bar-icon" onClick={onOpenSettings} />
        </div>} />}
      {deskShown && (atDesk || deskSeen.current) && <DeskView active={atDesk} state={desk.state} error={desk.error} settings={settings} setSettings={setSettings} hub={hub} onOpenSettings={onOpenSettings} onOpenFile={openFileFromOrch} report={report} onOpen={onOpenRunner} onDiff={onDeskDiff} onRead={onDeskRead} onMenu={() => setDrawer(open => !open)} headerTools={atDesk && <div className="bar-tools" role="group" aria-label="패널과 설정">
          {canRemotePc && <IconButton icon="laptop" tip="header" label="다른 PC에 접속" className="bar-icon" onClick={openRemotePc} />}
          <ErrorCorner scope="desk" inHeader />
          <IconButton icon="chart" tip="header" label="사용 기록" className="bar-icon" onClick={openUsage} />
          <IconButton icon="settings" tip="header" label={pluginUpdates ? `설정 (플러그인 업데이트 ${pluginUpdates}개)` : '설정'} count={pluginUpdates} keys={showAppKey(appKeysOf(settings), 'settings')} className="bar-icon" onClick={onOpenSettings} />
        </div>} />}
      <div id="worktree-merge-notices" className="wt-merge-notices" />
    </div>
    {projectMenu && <ProjectMenu target={projectMenu} tabs={status[projectMenu.root]?.tabs ?? []} handle={handles.current.get(projectMenu.root)} onPickFile={() => { setActiveRoot(projectMenu.root); handles.current.get(projectMenu.root)?.pickFile(); }} onClose={() => setProjectMenu(null)} />}
    {menu && <TabMenu target={menu} tabs={status[menu.root]?.tabs ?? []} handle={handles.current.get(menu.root)} onClose={() => setMenu(null)} />}
    {settingsModal}
    <ConfirmHost />{isRemote && <RemotePluginAsks />}
    {/* Not over the scheduler screen: its button board shows the same, and its pages are where widgets are placed from. */}
    {!mobile && schedHere && !scheduling && <WidgetLayer state={sched.state} roots={entries.map(entry => entry.root)} />}
    {keyGuideModal}
    {welcomeQuickDialog}
    {animTipCard}
    {changelogModal}
    {usageModal}
    {remotePcModal}
    {picker && <Modal className="project-modal" labelledBy="picker-title" onClose={() => setPicker(false)}><PickerCard {...picking} onClose={() => setPicker(false)} /></Modal>}
  </div>{tutorial}</AppKeysContext.Provider>;
}
// xterm and Monaco measure glyphs once when they are created, so the bundled fonts are loaded (local files, so quick) before the first render.
// The phone app skips the Korean web font: it would come over the slow link, and the system font is the same Noto Sans (mobile.css).
// The phone starts rendering while the fonts load so a relay download cannot hold up the first screen.
const fontsReady = Promise.all([['Inter Variable', 'Aa'], ...(remoteClient === 'phone' ? [] : [['Noto Sans KR Variable', '가']]), ['JetBrains Mono Variable', 'Aa']].map(([font, sample]) => document.fonts.load(`13px "${font}"`, sample).catch(() => [])));
installTooltips();
startFocusReturn();
const render = () => createRoot(document.getElementById('root')!).render(<ErrorBoundary><Shell /><RemoteUpdateLayer /></ErrorBoundary>);
if (remoteClient === 'phone') render();
else void Promise.race([fontsReady, new Promise(resolve => setTimeout(resolve, 1500))]).then(render);
