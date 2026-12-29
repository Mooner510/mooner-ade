// What a chat pane needs from the screen it sits in (ChatPane's ChatCtx), for the orchestration mode: the chats of one project on the server
// (ADE's internal project for the orchestrators' own conversations, a real project for a runner's), heard over the window's one event stream.
import { useEffect, useMemo, useRef } from 'react';
import { api } from '../api';
import type { ChatCtx } from '../ChatPane';
import type { ChatState } from '../chat-model';
import type { Settings } from '../Editor';
import type { QuickItem } from '../QuickInput';
import type { Hub } from '../Workspace';
import type { ChatAgent } from '../api';

type Options = {
  hub: Hub; projectId: string; root?: string; settings: Settings; onSettingsChange(settings: Settings): void; onOpenSettings(tab?: ChatAgent | 'accounts'): void;
  pick(title: string, items: QuickItem[]): Promise<string | null>; report(cause: unknown): void; onStatus?(id: string, status: string): void;
};

export function useChatCtx({ hub, projectId, root = '', settings, onSettingsChange, onOpenSettings, pick, report, onStatus }: Options): ChatCtx {
  // Chat panes listen here for their own messages, as they do in a project's workspace (Workspace.tsx): a state patch is laid over what is known first.
  const chatBus = useRef(new Map<string, (message: any) => void>()), chatStates = useRef(new Map<string, ChatState>()), statuses = useRef(new Map<string, string>());
  const status = useRef(onStatus); status.current = onStatus;
  useEffect(() => {
    if (!projectId) return;
    return hub.subscribe(projectId, message => {
      if (message.type === 'snapshot') {
        for (const chat of message.snapshot?.chats ?? []) if (chat.state) chatStates.current.set(chat.id, { ...chatStates.current.get(chat.id), ...chat.state });
        for (const listener of chatBus.current.values()) listener({ type: 'reconnect' });
      } else if (message.type === 'chat/state') {
        const state = message.patch ? { ...chatStates.current.get(message.id), ...message.state } : message.state;
        chatStates.current.set(message.id, state);
        chatBus.current.get(message.id)?.({ ...message, state, ...(message.patch && { delta: message.state }) });
      } else if (message.type === 'chat/agent') { // the chat goes on with another tool (server chat-cross.js)
        if (message.state) chatStates.current.set(message.id, message.state);
        chatBus.current.get(message.id)?.(message);
      } else if (message.type === 'chat/event') chatBus.current.get(message.id)?.(message);
      else if (message.type === 'error' && message.error?.message && !root) report(new Error(message.error.message)); // a real project's errors are its workspace's to show
    });
  }, [hub, projectId, root, report]);
  return useMemo<ChatCtx>(() => ({
    // The internal project answers its chats only; the file list a mention asks for is simply empty here.
    call: (action, input = {}) => action.startsWith('files/') && !root ? Promise.resolve([] as any) : api(action, { projectId, ...input }),
    subscribe: (id, handler) => { chatBus.current.set(id, handler); return () => { if (chatBus.current.get(id) === handler) chatBus.current.delete(id); }; },
    settings, root, projectId,
    onState: (id, next) => { if (statuses.current.get(id) !== next.status) { statuses.current.set(id, next.status); status.current?.(id, next.status); } },
    onTitle: () => {}, onClose: () => {}, onOpenSettings, onSettingsChange, pick, fail: report,
    branchChat: async () => {}, toTerminal: () => {}, isOpen: () => false, resumeChat: async () => {}, importCliChat: async () => {}, switchAgent: async () => false, newChat: () => {}
  }), [projectId, root, settings, onOpenSettings, onSettingsChange, pick, report]);
}
