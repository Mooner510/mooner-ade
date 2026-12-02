// What the orchestrator tells an agent: its tools, and how a call is carried out. The two ways to reach it share this file: mcp.mjs (a stdio
// server a terminal can run, which asks the host over loopback) and the host itself (an HTTP MCP endpoint, so a chat needs no process of its own).
// Only the chat the user appointed as the project's orchestrator gets tools: both transports ask the host for the calling chat's role first.

import { OPTION_PROPERTIES, MODEL_HELP } from '../agent-options.mjs';

export const VERSION = '0.1.0';

const chat = { type: 'string', description: 'Chat id, title or agent name from agents_overview.' };
export const TOOLS = [
  { name: 'agents_overview', description: 'Read-only. Every open agent chat of this project: status, what the user last asked it, its last answer, its git state (branch, uncommitted files, unpushed commits) and flags for what looks wrong (approval, question, stalled, limit, error, uncommitted, unpushed); plus what waits on the user and the user\'s recent requests in all chats.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { title: 'Overview of the agent chats', readOnlyHint: true, openWorldHint: false } },
  { name: 'read_agent', description: 'Read-only. The last messages of a chat as text (requests and answers, no tool calls).',
    inputSchema: { type: 'object', properties: { chat, limit: { type: 'integer', minimum: 1, maximum: 40, description: 'How many messages (default 8).' } }, required: ['chat'], additionalProperties: false }, annotations: { title: 'Read a chat', readOnlyHint: true, openWorldHint: false } },
  { name: 'open_agent', description: 'Open a new agent chat as a tab in the user\'s window and give it a task (its first message). Use it only when no open chat in agents_overview fits the work (otherwise send it there with agent_bus send_message). Pick agent, model and effort for the task and the agents\' usage (agents_usage): a cheap model and low effort for simple work. The task must stand on its own: the new agent has none of your context. The chat opens in the background: the focus stays where it is (the chat is not shown); use ade_focus from ade_control to show it. Optional model and effort pick what the new chat runs on (' + MODEL_HELP + ').',
    inputSchema: { type: 'object', properties: { agent: { type: 'string', enum: ['claude', 'codex', 'cursor'], description: 'Default claude.' }, ...OPTION_PROPERTIES, task: { type: 'string', description: 'The work itself, written to the new chat as the one who does it ("Create notes.txt with ..."), never the user\'s request to you ("open a chat that ..."). It has none of your context.' } }, required: ['task'], additionalProperties: false }, annotations: { title: 'Open a chat for a task', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'wait_for_agent', description: 'Wait until a chat has worked on what it was given and is idle again (or needs the user), then return its last messages. Use after open_agent or after sending a task with agent_bus send_message.',
    inputSchema: { type: 'object', properties: { chat, timeout_seconds: { type: 'integer', minimum: 5, maximum: 600, description: 'Default 300.' } }, required: ['chat'], additionalProperties: false }, annotations: { title: 'Wait for a chat', readOnlyHint: true, openWorldHint: false } },
  { name: 'agents_usage', description: 'Read-only. Each agent\'s (claude, codex, cursor) subscription usage: every plan window\'s percent used and when it resets, or why there is none (not signed in, an API key); how many of this project\'s chats run on it; and the user\'s rule for new chats (`rule`, follow it first). Call it before open_agent to pick an agent with room left.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { title: 'Agents\' usage', readOnlyHint: true, openWorldHint: false } },
  { name: 'finish_agent', description: 'Send a chat that finished without committing or pushing the user\'s "finish your work" request from the orchestrator settings (commit, push its own branch, open a pull request, or report).',
    inputSchema: { type: 'object', properties: { chat }, required: ['chat'], additionalProperties: false }, annotations: { title: 'Ask a chat to finish its work', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'notify_user', description: 'Show the user a desktop notification, for something that needs them now (a question or approval only they can answer, a chat that is stuck).',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title'], additionalProperties: false }, annotations: { title: 'Notify the user', readOnlyHint: false, destructiveHint: false, openWorldHint: false } }
];
export const OPS = { agents_overview: 'overview', agents_usage: 'usage', read_agent: 'read', open_agent: 'open', wait_for_agent: 'wait', finish_agent: 'finish', notify_user: 'notify' };

// How long a call may take: wait_for_agent waits up to its own timeout (at most 10 minutes), everything else a minute.
export const callTimeout = (op, args) => op === 'wait' ? (Math.min(600, Number(args?.timeout_seconds) || 300) + 30) * 1000 : 60_000;

async function call(name, args, ask) {
  const op = OPS[name];
  if (!op) throw Object.assign(new Error(`Unknown tool: ${name}`), { rpc: -32602 });
  return { content: [{ type: 'text', text: JSON.stringify(await ask({ op, args: args ?? {} })) }] };
}

export const MCP = { name: 'orchestrator', version: VERSION, tools: TOOLS, call };
