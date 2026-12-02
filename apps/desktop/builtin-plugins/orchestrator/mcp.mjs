// The MCP server (stdio) the orchestrator plugin gives each chat's agent. Only the chat the user appointed as the project's orchestrator gets tools:
// any other chat lists none. It does nothing itself: every call goes to the plugin host over loopback (--port, --token), and the host checks the
// calling chat's role again on every call. Which chat it serves comes from ADE_CHAT_* in its environment.
import net from 'node:net';
import readline from 'node:readline';
import { OPS, TOOLS, VERSION, callTimeout } from './tools.mjs';

const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const port = Number(flag('--port')), token = flag('--token');
const self = { chatId: process.env.ADE_CHAT_ID || '', projectId: process.env.ADE_PROJECT_ID || '', agent: process.env.ADE_CHAT_AGENT || '' };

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
      const wait = callTimeout(op, params?.arguments);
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
