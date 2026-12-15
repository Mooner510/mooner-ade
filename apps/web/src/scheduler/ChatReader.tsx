// An AI node's conversation, read inside the scheduler (docs/SCHEDULER.md): the real chat pane in its reader form, bound to the chat's own project, with
// nothing to type into. It is never a tab of the project: closing a tab ends the AI that works in it, and a run's AI must go on whatever the reader does.
import { createContext, useContext, useEffect, useState } from 'react';
import { api, type ChatAgent } from '../api';
import { ChatPane } from '../ChatPane';
import type { Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import { useChatCtx } from '../orchestration/chat-ctx';
import type { QuickItem } from '../QuickInput';
import type { Hub } from '../Workspace';
import { schedReport } from './RunControl';
import type { ChatRef } from './store';

// What the chat pane needs from the app, put in once by the scheduler screen (SchedulerView) instead of passed down through every page.
export type ReaderEnv = {
  hub: Hub; settings: Settings; onSettingsChange(next: Settings): void; onOpenSettings(agent?: ChatAgent): void;
  pick(title: string, items: QuickItem[]): Promise<string | null>;
};
export const ReaderEnvContext = createContext<ReaderEnv | null>(null);
const noop = () => {};

// `at`: which run and node the chat belongs to (the server finds the chat from them, so only a run's own chats can be read).
// `talk`: the composer is there (an issue's conversation: the person goes on with the AI that worked on it); `title` and `onClose` are the head's.
export type ReaderAt = { id: string; runId: string; node: string };
export function ChatReader({ at, chat, agent, folder, onClose, talk = false, title = '대화', note }: { at: ReaderAt; chat: ChatRef; agent: ChatAgent; folder?: string; onClose?(): void; talk?: boolean; title?: string; note?: string }) {
  const env = useContext(ReaderEnvContext)!;
  const [projectId, setProjectId] = useState('');
  // The chat's project is opened on the server before the pane asks for the chat (a finished run's project is closed), and let go after.
  useEffect(() => {
    let live = true;
    setProjectId('');
    void api<{ projectId: string }>('sched/chat/view', at).then(value => { if (live) setProjectId(value.projectId); }, cause => { if (live) { schedReport(cause); onClose?.(); } });
    return () => { live = false; void api('sched/chat/rest', at).catch(noop); };
  }, [at.id, at.runId, at.node]);
  const ctx = useChatCtx({ hub: env.hub, projectId, root: chat.root, settings: env.settings, onSettingsChange: env.onSettingsChange, onOpenSettings: env.onOpenSettings, pick: env.pick, report: schedReport });
  return <div className="sched-chat-reader" data-talk={talk || undefined} role="region" aria-label="AI 대화">
    <header className="sched-chat-head"><Icon name={agent} size={14} /><b>{title}</b><small>{note ?? (talk ? '' : '읽기 전용')}</small><span className="spacer" />{onClose && <IconButton icon="x" label="대화 닫기" onClick={onClose} />}</header>
    <div className="sched-chat-body">
      {!projectId && <p className="sched-empty" role="status">대화를 불러오는 중…</p>}
      {projectId && <ChatPane embed={talk ? 'issue' : 'reader'} leaf={{ id: chat.chatId, kind: 'chat', agent, ...(folder && { cwd: folder }) }} focused={false} zoomed={false} visible ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} />}
    </div>
  </div>;
}
