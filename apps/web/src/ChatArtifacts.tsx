// The files a finished turn named on `ADE_ARTIFACT:` lines, listed under it with the scheduler's previews. The server reads the lines from the chat's own
// record, so a screen can only ask for what the chat said. No answer from it (a device that may not ask) leaves the text as it was.
import { useContext, useEffect, useState } from 'react';
import { api } from './api';
import { FileList } from './scheduler/Artifacts';
import type { Artifact, FileSource } from './scheduler/store';
import { ChatUiContext } from './UiFrame';

export type TurnArtifacts = { found: ReadonlySet<string>; files: Artifact[]; source: FileSource };

// `messages`: the ids of the turn's answer messages that carry a mark, joined by a newline (empty while the turn runs).
export function useTurnArtifacts(messages: string): TurnArtifacts | null {
  const chat = useContext(ChatUiContext), projectId = chat?.projectId, chatId = chat?.chatId;
  const [value, setValue] = useState<(TurnArtifacts & { key: string }) | null>(null);
  const key = projectId && chatId && messages ? `${projectId}\n${chatId}\n${messages}` : '';
  useEffect(() => {
    if (!key || !projectId || !chatId) return;
    let live = true;
    const source = { projectId, chat: chatId, messages: messages.split('\n') };
    api<{ artifacts: Artifact[]; found: string[] }>('sched/artifact/chat', source).then(answer => {
      if (live && answer.artifacts.length) setValue({ key, found: new Set(answer.found), files: answer.artifacts, source: { ...source, paths: answer.artifacts.map(file => file.path) } });
    }, () => {});
    return () => { live = false; };
  }, [key]);
  return value?.key === key ? value : null;
}

export function ChatArtifacts({ value }: { value: TurnArtifacts }) {
  return <div className="chat-row chat-artifacts"><FileList source={value.source} files={value.files} openOne={false} /></div>;
}
