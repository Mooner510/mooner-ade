// The tools of the orchestration mode (docs/ORCHESTRATOR.md), as the built-in orchestrator plugin offers them over MCP. Which tools a chat gets follows
// from its role, which index.js reads from the chat's own record: an orchestrator's, a runner's, or none.
import { fault } from '../files.js';

// name -> { name, roles: ['orchestrator' | 'runner'], description, inputSchema, annotations?, run(caller, args) }
const registry = new Map();
export function defineTool(tool) { registry.set(tool.name, tool); }
// The tools a chat uses on nearly every turn are loaded with the session (`_meta` "anthropic/alwaysLoad", read by Claude Code), not searched for first:
// the search was one more model round trip, about 8 seconds, at the start of every orchestrator turn before anything was started.
// runner_close, runner_stop and queue_add too: left to a search, they went unused and runners that were done kept their places.
// Per role: what a runner loads is part of its cached start (a change busts it), and what an orchestrator loads is paid again at every new session.
// The orchestrator's list is what its real turns call (954 turns, 2026-12): runner_amend and runner_set were searched for 21 times, so they are loaded;
// report_publish (4 turns: reports are the runners'), board_cards, notes_read, topic_detail and projects_find (1 to 6 turns each) are searched for when needed.
export const ALWAYS_LOAD = {
  orchestrator: new Set(['overview', 'task_upsert', 'decision_log', 'runner_start', 'runner_send', 'runner_amend', 'runner_set', 'runner_read', 'runner_close', 'runner_stop', 'queue_add', 'usage', 'ask_user', 'report_read']),
  runner: new Set(['task_step', 'task_done', 'report_block', 'ask_user', 'notes_read', 'claim', 'release', 'topic_detail', 'board_cards'])
};
export const toolsFor = role => role ? [...registry.values()].filter(tool => tool.roles.includes(role)).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations && { annotations }), ...(ALWAYS_LOAD[role]?.has(name) && { _meta: { 'anthropic/alwaysLoad': true } }) })) : [];
export async function callTool(caller, name, args) {
  const tool = registry.get(name);
  if (!tool || !tool.roles.includes(caller.role)) throw fault('FORBIDDEN', 'This chat has no such tool.', 403);
  return { value: await tool.run(caller, args) };
}
