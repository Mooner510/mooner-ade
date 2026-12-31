#!/usr/bin/env node
// The steps of a chat's current work (docs/ARCHITECTURE.md "채팅 진행 표시"): the agent says them with the `todo_write` tool of the MCP server `ade_todo`, and the
// chat shows which one runs now. The tool itself keeps nothing: chat.js reads the list from the call in the conversation, so a subagent's own list (it has a
// parent call) never replaces the chat's, and no chat can write another's. Claude's own TodoWrite, Codex's plan and an ACP agent's plan end up as the same list.
// Usage (an agent that cannot use HTTP): node chat-todos.js
import { pathToFileURL } from 'node:url';
import { mcpReply } from '../../desktop/builtin-plugins/mcp-shared.mjs';

export const TODO_SERVER = 'ade_todo';
const MAX_ITEMS = 30, MAX_TEXT = 160;
const STATES = { pending: 'todo', todo: 'todo', in_progress: 'doing', inprogress: 'doing', doing: 'doing', completed: 'done', done: 'done' };

// `mcp__ade_todo__todo_write` (Claude), `todo_write` (Codex names only the tool), `ade_todo: todo_write` (an ACP title), Claude's own `TodoWrite`.
export const isTodoTool = name => typeof name === 'string' && /(?:^|[^A-Za-z])todo_?write$/i.test(name.trim());

// A list as the chat keeps it: [{ text, state: 'todo' | 'doing' | 'done' }]. Null when the input is no list at all; an empty list clears it.
export function cleanTodos(list) {
  if (!Array.isArray(list)) return null;
  let doing = false;
  return list.flatMap(item => {
    const raw = item?.content ?? item?.step ?? item?.text, text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
    if (!text) return [];
    // Codex writes inProgress. Only one step is "now": a second one marked so waits like the rest.
    let state = STATES[String(item.status ?? item.state ?? '').toLowerCase()] ?? 'todo';
    if (state === 'doing') { if (doing) state = 'todo'; doing = true; }
    return [{ text, state }];
  }).slice(0, MAX_ITEMS);
}
export const todosDone = list => Array.isArray(list) && list.length > 0 && list.every(item => item.state === 'done');

export const TODO_TOOL = {
  name: 'todo_write',
  description: 'Show the user the steps of the work in hand and which one is running. The app keeps the list on screen while you work, so the user sees how far you are. '
    + 'Send the whole list every time. While you work exactly one step is in_progress; a step is completed only when it is really finished. '
    + "Steps are short labels in the user's language (about 20 characters).",
  inputSchema: {
    type: 'object',
    properties: { todos: { type: 'array', maxItems: MAX_ITEMS, description: 'The whole list, in order', items: {
      type: 'object',
      properties: { content: { type: 'string', description: 'The step, a few words' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } },
      required: ['content', 'status'], additionalProperties: false
    } } },
    required: ['todos'], additionalProperties: false
  },
  // Loaded with the session: a tool the agent has to search for first is a tool it does not think of.
  _meta: { 'anthropic/alwaysLoad': true }
};
// The rules of use go where the agent reads them before it plans (the server's instructions are part of its system prompt), not only in the tool's description.
const INSTRUCTIONS = `todo_write shows the user your progress in the chat; without it a long piece of work looks like nothing but tool names going by.
- When a request takes three or more steps (such as look, change, test, write up), or names several things to do, call todo_write with the steps BEFORE the first of them. Skip it for a question, a lookup or a single small change.
- Call it again whenever a step starts or ends, in the same message as the next tool call so it costs no extra round. Before your final answer, send it once more with every finished step completed; drop a step that is no longer needed.
- If you must end the turn with a blocker or while waiting for the user, mark the unfinished steps pending. Mark the last step completed explicitly when you finish it.
- Do not repeat the list in your reply. Only the main conversation uses it, never a subagent.`;
export const TODO_PROMPT = `# Showing your progress\n${INSTRUCTIONS}`;
export const todoMcpDefinition = {
  name: TODO_SERVER, version: '1.0.0', instructions: INSTRUCTIONS, tools: [TODO_TOOL],
  async call(name, args) {
    if (name !== TODO_TOOL.name) throw Object.assign(new Error(`Unknown tool: ${name}`), { rpc: -32602 });
    if (!cleanTodos(args?.todos)) return { isError: true, content: [{ type: 'text', text: 'todos must be a list of { content, status }.' }] };
    return { content: [{ type: 'text', text: 'Shown.' }] };
  }
};

// Newline-delimited JSON-RPC over stdio, for an agent that cannot use HTTP.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1);
      if (!line) continue;
      let message; try { message = JSON.parse(line); } catch { continue; }
      void mcpReply(todoMcpDefinition, message, async () => null).then(reply => { if (reply) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...reply })}\n`); });
    }
  });
  process.stdin.on('end', () => process.exit(0));
}
