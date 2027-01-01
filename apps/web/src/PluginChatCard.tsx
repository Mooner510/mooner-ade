// A card a plugin draws in the chat while the agent's call of one of its own tools runs (plugin API v8 `ui.cards`, docs/PLUGINS.md "플러그인 카드"). ADE knows
// nothing of what it says: the plugin's script draws it in the sandboxed frame of its panels and its process answers it. The tool's ordinary row stands
// in when no plugin has a card for the call, when the plugin is off and once the call is over.
import { useContext, useMemo, type ReactNode } from 'react';
import { ChatUiContext } from './UiFrame';
import { PluginFrame } from './PluginFrame';
import { usePlayedEntrance } from './QuestionCard';
import { toolArgs } from './chat-model';
import { usePluginCards, type PluginCardEntry } from './plugin-screens';

const open = (kind: string, id: string) => { window.dispatchEvent(new CustomEvent('ade:plugin-open', { detail: { kind, id } })); };

export function PluginChatCard({ tool, input, live, fallback }: { tool: string; input: Record<string, unknown>; live: boolean; fallback: ReactNode }) {
  const screen = usePluginCards().find(card => card.tool === tool), projectId = useContext(ChatUiContext)?.projectId;
  if (!screen || !projectId || !live) return <>{fallback}</>;
  return <Shown screen={screen} projectId={projectId} input={input} />;
}
function Shown({ screen, projectId, input }: { screen: PluginCardEntry; projectId: string; input: Record<string, unknown> }) {
  // By value: the chat's records are made anew as it goes on, and another object would mean nothing new to the card.
  const key = JSON.stringify(toolArgs(input)), card = useMemo(() => ({ input: JSON.parse(key) as Record<string, unknown> }), [key]), played = usePlayedEntrance();
  return <div className="plugin-card-frame" {...played} role="group" aria-label={screen.name}>
    <PluginFrame key={key} screen={screen} projectId={projectId} card={card} active onOpen={open} />
  </div>;
}
