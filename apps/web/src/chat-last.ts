// The last thing said in a conversation, as one line: what the orchestration screen's dock shows above its status line (OrchDock.tsx `DockLine`).
import { parseAdeNotice, parseBusMessages } from './bus-message';
import { parseChatSlashCommand, type Item } from './chat-model';

export type OrchLast = { from: 'me' | 'orch'; text: string };

// The newest of the user's own words or the main agent's text, spaces collapsed. A message from another agent, an ADE notice, a slash command or
// a sub-agent's text is not what was said in this conversation.
export function lastSaid(items: Item[]): OrchLast | null {
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at];
    if (item.kind === 'user') {
      if (parseBusMessages(item.text) || parseAdeNotice(item.text) || parseChatSlashCommand(item.text)) continue;
      const text = item.text.replace(/\s+/g, ' ').trim();
      if (text) return { from: 'me', text };
    }
    if (item.kind === 'assistant' && !item.sub) {
      const block = [...item.blocks].reverse().find(entry => entry.type === 'text' && entry.text.trim());
      if (block && block.type === 'text') return { from: 'orch', text: block.text.replace(/\s+/g, ' ').trim() };
    }
  }
  return null;
}
