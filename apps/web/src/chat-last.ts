// The last thing said in a conversation, as one line: what the orchestration screen's dock shows above its status line (OrchDock.tsx `DockLine`).
import { parseAdeNotice, parseBusMessages } from './bus-message';
import { parseRoleResult } from './role-result';
import { parseChatSlashCommand, type Item, type ToolResultValue } from './chat-model';

// Where the orchestrator took the user's last message: a runner it started or sent it to (runners.js `runner_start`, `runner_send`, `runner_amend`).
// `runner` and `task` come from the tool's answer (its JSON names both), else from what the call asked for; the screen finds their topic on the board.
export type OrchRoute = { tool: 'start' | 'send'; runner?: string; task?: string };
// `hud` and `working` are added by the chat pane for the screen's stream (orchestration/hud.ts): the last exchange and whether the turn still runs.
export type OrchLast = { from: 'me' | 'orch'; text: string; routes?: OrchRoute[]; hud?: HudSaid | null; working?: boolean };

const ownWords = (item: Extract<Item, { kind: 'user' }>) => !parseBusMessages(item.text) && !parseAdeNotice(item.text) && !parseRoleResult(item.text) && !parseChatSlashCommand(item.text);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const ROUTE_TOOL = /(?:^|__)runner_(start|send|amend)$/;
const field = (value: unknown, key: string) => { const found = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined; return typeof found === 'string' && found ? found : undefined; };
function answerOf(result: ToolResultValue | undefined) {
  if (!result || result.isError) return null;
  try { const parsed = JSON.parse(result.content); return parsed && typeof parsed === 'object' ? parsed : null; } catch { return null; }
}

// The newest of the user's own words or the main agent's text, spaces collapsed. A message from another agent, an ADE notice, a slash command or
// a sub-agent's text is not what was said in this conversation. With `results`: the routes of the user's last message (every call after it).
export function lastSaid(items: Item[], results?: Record<string, ToolResultValue>): OrchLast | null {
  let said: OrchLast | null = null, mine = -1;
  for (let at = items.length - 1; at >= 0 && mine < 0; at--) {
    const item = items[at];
    if (item.kind === 'user' && ownWords(item)) {
      const text = flat(item.text);
      if (text) { mine = at; said ??= { from: 'me', text }; }
    }
    if (!said && item.kind === 'assistant' && !item.sub) {
      const block = [...item.blocks].reverse().find(entry => entry.type === 'text' && entry.text.trim());
      if (block && block.type === 'text') said = { from: 'orch', text: flat(block.text) };
    }
  }
  if (!said || !results || mine < 0) return said;
  const routes: OrchRoute[] = [];
  for (const item of items.slice(mine + 1)) {
    if (item.kind !== 'assistant' || item.sub) continue;
    for (const block of item.blocks) {
      if (block.type !== 'tool_use') continue;
      const kind = ROUTE_TOOL.exec(block.name)?.[1];
      if (!kind) continue;
      const answer = answerOf(results[block.id]);
      if (results[block.id]?.isError) continue;
      const runner = field(answer, 'runner') ?? (kind === 'start' ? undefined : field(block.input, 'runner')), task = field(answer, 'task') ?? field(block.input, 'task_id');
      if (runner || task) routes.push({ tool: kind === 'start' ? 'start' : 'send', ...(runner && { runner }), ...(task && { task }) });
    }
  }
  return routes.length ? { ...said, routes } : said;
}

// What the orchestration screen's stream (orchestration/hud.ts) shows: the user's last own message, as written, and every piece of text the main agent wrote
// after it (no tools, no sub-agents), as markdown. `key` is the message's own key, so the same message is recognised while the answer grows.
export type HudSaid = { key: string; mine: string; answer: string };
export function hudSaid(items: Item[]): HudSaid | null {
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at];
    if (item.kind !== 'user' || !item.text.trim()) continue;
    // A message another chat sent over the agent bus (an orchestrator talking to this one) is an exchange of its own: the user reads this stream, not the
    // conversation, so who wrote and what the orchestrator did with it must show here.
    const bus = ownWords(item) ? null : parseBusMessages(item.text);
    if (!bus && !ownWords(item)) continue;
    const mine = bus ? bus.map(message => `${message.title ? `「${message.title}」` : `${message.agent} 채팅`}의 메시지: ${flat(message.text).slice(0, 160)}`).join(' / ') : item.text.trim();
    const answer = items.slice(at + 1).flatMap(entry => entry.kind === 'assistant' && !entry.sub ? entry.blocks.flatMap(block => block.type === 'text' && block.text.trim() ? [block.text.trim()] : []) : []).join('\n\n');
    return { key: item.key, mine, answer };
  }
  return null;
}
