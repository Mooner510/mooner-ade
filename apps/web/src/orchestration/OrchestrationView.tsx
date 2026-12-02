// The orchestration mode's screen (docs/ORCHESTRATOR.md): the user talks to one orchestrator and reads what its runners produced. The conversation
// is the real chat pane (ChatPane, `embed`), bound to ADE's internal project where the orchestrators' chats live, so everything a chat can do
// (attachments, the model, approvals, questions) works here as it does in a tab.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import { ChatPane, type ChatCtx } from '../ChatPane';
import type { ChatState } from '../chat-model';
import type { Settings } from '../Editor';
import { QuickInput, type QuickItem, type QuickRequest } from '../QuickInput';
import type { Hub } from '../Workspace';
import { DevFolders } from './DevFolders';
import { NewOrchestrator } from './NewOrchestrator';
import { Inbox } from './Inbox';
import { refreshOrchestration, type OrchState } from './store';
import './orchestration.css';

type Props = {
  active: boolean; hub: Hub; state: OrchState | null; error: string; selected: string; onSelect(id: string): void;
  settings: Settings; setSettings: Dispatch<SetStateAction<Settings>>; onOpenSettings(agent?: 'claude' | 'codex' | 'cursor'): void; report(cause: unknown): void;
  // The folders the user's projects are in (the open and recent ones), offered when an orchestrator is made.
  projects: { root: string; name: string }[];
};

export const OrchestrationView = memo(function OrchestrationView({ active, hub, state, error, selected, onSelect, settings, setSettings, onOpenSettings, report, projects }: Props) {
  const homeId = state?.homeId ?? '', list = useMemo(() => (state?.orchestrators ?? []).filter(item => !item.archivedAt), [state]);
  const current = list.find(item => item.id === selected) ?? list[0];
  // Chat panes listen here for their own messages, as they do in a project's workspace (Workspace.tsx): a state patch is laid over what is known first.
  const chatBus = useRef(new Map<string, (message: any) => void>()), chatStates = useRef(new Map<string, ChatState>()), statuses = useRef(new Map<string, string>());
  useEffect(() => {
    if (!homeId) return;
    return hub.subscribe(homeId, message => {
      if (message.type === 'snapshot') {
        for (const chat of message.snapshot?.chats ?? []) if (chat.state) chatStates.current.set(chat.id, { ...chatStates.current.get(chat.id), ...chat.state });
        for (const listener of chatBus.current.values()) listener({ type: 'reconnect' });
      } else if (message.type === 'chat/state') {
        const state = message.patch ? { ...chatStates.current.get(message.id), ...message.state } : message.state;
        chatStates.current.set(message.id, state);
        chatBus.current.get(message.id)?.({ ...message, state, ...(message.patch && { delta: message.state }) });
      } else if (message.type === 'chat/event') chatBus.current.get(message.id)?.(message);
      else if (message.type === 'error' && message.error?.message) report(new Error(message.error.message));
    });
  }, [hub, homeId, report]);

  const [quick, setQuick] = useState<{ key: number; request: QuickRequest } | null>(null);
  const pick = useCallback((title: string, items: QuickItem[]) => new Promise<string | null>(resolve => setQuick(previous => { previous?.request.resolve(null); return { key: (previous?.key ?? 0) + 1, request: { kind: 'pick', title, items, resolve } }; })), []);
  const setAll = useCallback((next: Settings) => setSettings(next), [setSettings]);
  const ctx = useMemo<ChatCtx>(() => ({
    // The internal project answers its chats only; the file list a mention asks for is simply empty here.
    call: (action, input = {}) => action.startsWith('files/') ? Promise.resolve([] as any) : api(action, { projectId: homeId, ...input }),
    subscribe: (id, handler) => { chatBus.current.set(id, handler); return () => { if (chatBus.current.get(id) === handler) chatBus.current.delete(id); }; },
    settings, root: '', projectId: homeId,
    // The list shows which orchestrator is working or waiting: it is read again when one of them changes between those.
    onState: (id, next) => { if (statuses.current.get(id) !== next.status) { statuses.current.set(id, next.status); void refreshOrchestration(); } },
    onTitle: () => {}, onClose: () => {}, onOpenSettings, onSettingsChange: setAll, pick, fail: report,
    branchChat: async () => {}, toTerminal: () => {}, isOpen: () => false, resumeChat: async () => {}, importCliChat: async () => {}, switchAgent: async () => false
  }), [homeId, settings, onOpenSettings, setAll, pick, report]);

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

  const folders = !settings.orchestration.devFoldersSet && Boolean(state);
  return <section className="orch" hidden={!active} aria-label="오케스트레이션" data-feedback-region="오케스트레이션" data-layout={settings.orchestrationLayout}>
    {error && !state && <div className="orch-fail" role="alert"><span>{error}</span><button type="button" className="secondary" onClick={() => void refreshOrchestration()}>다시 시도</button></div>}
    {folders && <DevFolders active={active} onConfirm={devFolders => setSettings(all => ({ ...all, orchestration: { ...all.orchestration, devFolders, devFoldersSet: true } }))} report={report} />}
    {state && !folders && !list.length && <NewOrchestrator first projects={projects} settings={settings} onDone={onSelect} report={report} />}
    {state && !folders && list.length > 0 && <div className="orch-talk">
      {current && <Inbox orch={current} state={state} settings={settings} report={report} />}
      {list.filter(item => shown.includes(item.id)).map(item => <div key={item.id} className="orch-chat" hidden={item.id !== current?.id}>
        <ChatPane embed="orchestrator" leaf={{ id: item.chatId, kind: 'chat', agent: item.agent }} focused={active && item.id === current?.id} zoomed={false} visible={active && item.id === current?.id} ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} />
      </div>)}
    </div>}
    {creating && state && list.length > 0 && <NewOrchestrator projects={projects} settings={settings} onDone={id => { setCreating(false); if (id) onSelect(id); }} onCancel={() => setCreating(false)} report={report} />}
    {quick && createPortal(<QuickInput key={quick.key} request={quick.request} onClose={() => setQuick(now => now?.key === quick.key ? null : now)} />, document.body)}
  </section>;
});
