// The stdio MCP server of the agent bus, for an agent that cannot reach the host over HTTP (the host serves the same tools itself, see host.mjs).
// It does nothing itself: every call goes to the plugin host over loopback (--port, --token). Which chat it serves comes from ADE_CHAT_* in its environment.
import net from 'node:net';
import readline from 'node:readline';
import { mcpReply } from '../mcp-shared.mjs';
import { MCP } from './tools.mjs';

const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const port = Number(flag('--port')), token = flag('--token');
const self = { chatId: process.env.ADE_CHAT_ID || '', projectId: process.env.ADE_PROJECT_ID || '', agent: process.env.ADE_CHAT_AGENT || '' };

function ask(request) {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(port) || !token) return reject(new Error('The agent bus is not set up for this chat.'));
    const socket = net.connect({ host: '127.0.0.1', port }), chunks = [];
    const fail = () => reject(new Error('The ADE agent bus is not running. It may be turned off in ADE settings, plugins; turn it on and start a new message.'));
    socket.setTimeout(60_000, () => { socket.destroy(); reject(new Error('The ADE agent bus did not answer in time.')); });
    socket.on('error', fail);
    socket.on('connect', () => socket.write(`${JSON.stringify({ token, ...request, self })}\n`));
    socket.on('data', chunk => chunks.push(chunk));
    socket.on('close', () => {
      try {
        const answer = JSON.parse(Buffer.concat(chunks).toString('utf8').trim());
        answer.ok ? resolve(answer.value) : reject(new Error(answer.error?.message ?? 'The agent bus refused the request.'));
      } catch { fail(); }
    });
  });
}

const output = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
readline.createInterface({ input: process.stdin }).on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message && typeof message === 'object') void mcpReply(MCP, message, ask).then(answer => { if (answer) output(answer); });
}).on('close', () => process.exit(0));
