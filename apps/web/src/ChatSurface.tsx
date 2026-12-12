// What a chat's text needs around it to work outside the chat that wrote it: the chat itself (ChatPane) and every other screen that draws a chat's or
// a runner's words (the orchestration screen's stream over the composer, project notes, cards, reports). Pictures and videos (ChatMedia), file chips
// (Markdown FileChip) and ```ui / ```ade-ui fences read the chat from ChatUiContext; without it a picture vanished, a relative path did not open and a
// fence stayed code, silently. Each screen used to build that value by hand, and two forgot. They now name only whose words these are.
import { useMemo, type ReactNode } from 'react';
import type { Settings } from './Editor';
import { ImageGallery } from './ImageGallery';
import { ChatUiContext } from './UiFrame';

// The chat whose files and pictures the text names: its project and its id. `sendTo`: the chat a form in the text answers to, when it is not that one
// (a runner's report answers to the orchestrator).
export type ChatSource = { projectId: string; chatId: string };
type UiSettings = Pick<Settings, 'interactiveUi' | 'chatFileChipLabel'>;

export function useChatUi(source: ChatSource | null, settings: UiSettings, sendTo?: string) {
  const projectId = source?.projectId, chatId = source?.chatId, { interactiveUi, chatFileChipLabel } = settings;
  return useMemo(() => projectId === undefined || chatId === undefined ? null
    : { projectId, chatId, enabled: interactiveUi, fileChipLabel: chatFileChipLabel, ...(sendTo && { sendTo }) }, [projectId, chatId, interactiveUi, chatFileChipLabel, sendTo]);
}

// The context and a picture viewer for the pictures inside (one gallery: previous and next go through them). `source: null` (no chat known) says so
// on purpose rather than leaving a parent's chat in place.
export function ChatSurface({ source, settings, sendTo, children }: { source: ChatSource | null; settings: UiSettings; sendTo?: string; children: ReactNode }) {
  const value = useChatUi(source, settings, sendTo);
  return <ChatUiContext.Provider value={value}><ImageGallery>{children}</ImageGallery></ChatUiContext.Provider>;
}
