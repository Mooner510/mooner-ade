// The MCP server (stdio) the orchestrator plugin gives each chat's agent. Only the chat the user appointed as the project's orchestrator gets tools:
// any other chat lists none. It does nothing itself: every call goes to the plugin host over loopback (--port, --token), and the host checks the
// calling chat's role again on every call. Which chat it serves comes from ADE_CHAT_* in its environment.
import net from 'node:net';
import readline from 'node:readline';

const VERSION = '0.1.0';
const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const port = Number(flag('--port')), token = flag('--token');
const self = { chatId: process.env.ADE_CHAT_ID || '', projectId: process.env.ADE_PROJECT_ID || '', agent: process.env.ADE_CHAT_AGENT || '' };
const chat = { type: 'string', description: 'Chat id, title or agent name from agents_overview.' };
const TOOLS = [
  { name: 'agents_overview', description: 'Read-only. Every open agent chat of this project: status, what the user last asked it, its last answer, its git state (branch, uncommitted files, unpushed commits) and flags for what looks wrong (approval, question, stalled, limit, error, uncommitted, unpushed); plus what waits on the user and the user\'s recent requests in all chats.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { title: 'Overview of the agent chats', readOnlyHint: true, openWorldHint: false } },
  { name: 'read_agent', description: 'Read-only. The last messages of a chat as text (requests and answers, no tool calls).',
    inputSchema: { type: 'object', properties: { chat, limit: { type: 'integer', minimum: 1, maximum: 40, description: 'How many messages (default 8).' } }, required: ['chat'], additionalProperties: false }, annotations: { title: 'Read a chat', readOnlyHint: true, openWorldHint: false } },
  { name: 'open_agent', description: 'Open a new agent chat as a tab in the user\'s window and give it a task (its first message). Use it when no open chat fits the work. The task must stand on its own: the new agent has none of your context.',
    inputSchema: { type: 'object', properties: { agent: { type: 'string', enum: ['claude', 'codex', 'cursor'], description: 'Default claude.' }, task: { type: 'string', description: 'The work itself, written to the new chat as the one who does it ("Create notes.txt with ..."), never the user\'s request to you ("open a chat that ..."). It has none of your context.' } }, required: ['task'], additionalProperties: false }, annotations: { title: 'Open a chat for a task', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'wait_for_agent', description: 'Wait until a chat has worked on what it was given and is idle again (or needs the user), then return its last messages. Use after open_agent or after sending a task with agent_bus send_message.',
    inputSchema: { type: 'object', properties: { chat, timeout_seconds: { type: 'integer', minimum: 5, maximum: 600, description: 'Default 300.' } }, required: ['chat'], additionalProperties: false }, annotations: { title: 'Wait for a chat', readOnlyHint: true, openWorldHint: false } },
  { name: 'finish_agent', description: 'Send a chat that finished without committing or pushing the user\'s "finish your work" request from the orchestrator settings (commit, push its own branch, open a pull request, or report).',
    inputSchema: { type: 'object', properties: { chat }, required: ['chat'], additionalProperties: false }, annotations: { title: 'Ask a chat to finish its work', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'notify_user', description: 'Show the user a desktop notification, for something that needs them now (a question or approval only they can answer, a chat that is stuck).',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title'], additionalProperties: false }, annotations: { title: 'Notify the user', readOnlyHint: false, destructiveHint: false, openWorldHint: false } }
];
const OPS = { agents_overview: 'overview', read_agent: 'read', open_agent: 'open', wait_for_agent: 'wait', finish_agent: 'finish', notify_user: 'notify' };

function ask(request, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(port) || !token) return reject(new Error('The orchestrator is not set up for this chat.'));
    const socket = net.connect({ host: '127.0.0.1', port }), chunks = [];
    const fail = () => reject(new Error('The ADE orchestrator plugin is not running. It may be turned off in ADE settings, plugins.'));
    socket.setTimeout(timeoutMs, () => { socket.destroy(); reject(new Error('The ADE orchestrator did not answer in time.')); });
    socket.on('error', fail);
    socket.on('connect', () => socket.write(`${JSON.stringify({ token, ...request, self })}\n`));
    socket.on('data', part => chunks.push(part));
    socket.on('close', () => {
      try {
        const answer = JSON.parse(Buffer.concat(chunks).toString('utf8').trim());
        answer.ok ? resolve(answer.value) : reject(new Error(answer.error?.message ?? 'The orchestrator refused the request.'));
      } catch { fail(); }
    });
  });
}
// Asked once: a chat that is not the orchestrator sees no tools (the host refuses their calls anyway).
let mine = null;
const isMine = () => mine ??= ask({ op: 'role' }, 10_000).then(value => value?.orchestrator === true, () => false);

const output = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
async function onMessage(message) {
  const { id, method, params } = message;
  if (method === undefined || id === undefined) return;
  try {
    if (method === 'initialize') output({ id, result: { protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'orchestrator', version: VERSION } } });
    else if (method === 'ping') output({ id, result: {} });
    else if (method === 'tools/list') output({ id, result: { tools: await isMine() ? TOOLS : [] } });
    else if (method === 'tools/call') {
      const op = OPS[params?.name];
      if (!op) throw Object.assign(new Error(`Unknown tool: ${params?.name}`), { rpc: -32602 });
      const wait = op === 'wait' ? (Math.min(600, Number(params?.arguments?.timeout_seconds) || 300) + 30) * 1000 : 60_000;
      try { const value = await ask({ op, args: params?.arguments ?? {} }, wait); output({ id, result: { content: [{ type: 'text', text: JSON.stringify(value) }] } }); }
      catch (error) { output({ id, result: { isError: true, content: [{ type: 'text', text: error.message }] } }); }
    } else output({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (error) { output({ id, error: { code: error.rpc ?? -32603, message: error.message } }); }
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message && typeof message === 'object') void onMessage(message);
}).on('close', () => process.exit(0));
