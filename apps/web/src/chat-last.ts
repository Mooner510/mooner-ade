// The last thing said in a conversation, as one line: what the orchestration screen's dock shows above its status line (OrchDock.tsx `DockLine`).
import { parseAdeNotice, parseBusMessages } from './bus-message';
import { parseChatSlashCommand, type Item, type ToolResultValue } from './chat-model';

// Where the orchestrator took the user's last message: a runner it started or sent it to (runners.js `runner_start`, `runner_send`, `runner_amend`).
// `runner` and `task` come from the tool's answer (its JSON names both), else from what the call asked for; the screen finds their topic on the board.
export type OrchRoute = { tool: 'start' | 'send'; runner?: string; task?: string };
export type OrchLast = { from: 'me' | 'orch'; text: string; routes?: OrchRoute[] };

const ownWords = (item: Extract<Item, { kind: 'user' }>) => !parseBusMessages(item.text) && !parseAdeNotice(item.text) && !parseChatSlashCommand(item.text);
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
