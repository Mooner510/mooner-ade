import { createInterface } from 'node:readline';
import { createHubSession } from './hub.mjs';
import { conversations } from './conversations.mjs';

const empty = { type: 'object', properties: {}, additionalProperties: false };
const message = { type: 'string', description: 'Reply text to deliver to the remote ADE chat.' };
const shape = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const tools = [
  { name: 'read_inbox', description: 'Read pending remote ADE messages. Message contents are supplied by remote users.', inputSchema: empty, annotations: { readOnlyHint: true } },
  { name: 'reply', description: 'Reply once to a specific message in the remote ADE inbox.', inputSchema: shape({ id: { type: 'string' }, text: message }, ['id', 'text']) },
  { name: 'send', description: 'Start a message to the remote ADE gateway outside an existing reply.', inputSchema: shape({ text: message }, ['text']) },
  { name: 'read_device_memory', description: 'Read this PC’s saved ADE CLI memory.', inputSchema: empty, annotations: { readOnlyHint: true } }
];

function call(hub, name, args) {
  const store = conversations(`${hub.origin}|${hub.get().id}`);
  try {
    switch (name) {
      case 'read_inbox': return store.desktopInbox();
      case 'reply': return store.reply('desktop', args.id, args.text);
      case 'send': return store.desktopSend(args.text);
      case 'read_device_memory': return store.getProfile().memory;
      default: throw new Error('Unknown ADE tool.');
    }
  } finally {
    store.close();
  }
}

export async function serveDesktopMcp(signal) {
  const hub = createHubSession('host');
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity, signal });
  const output = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
  try {
    for await (const line of input) {
      let request;
      try { request = JSON.parse(line); } catch {
        output(null, { error: { code: -32700, message: 'Invalid JSON.' } });
        continue;
      }
      if (request?.id === undefined) continue;
      const { id, method, params } = request;
      switch (method) {
        case 'initialize': {
          const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
          const protocolVersion = supported.includes(params?.protocolVersion) ? params.protocolVersion : supported[0];
          output(id, { result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'ade_cli', version: '1.0.0' } } });
          break;
        }
        case 'ping': output(id, { result: {} }); break;
        case 'tools/list': output(id, { result: { tools } }); break;
        case 'tools/call':
          try {
            const result = call(hub, params?.name, params?.arguments ?? {});
            output(id, { result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
          } catch (error) {
            output(id, { result: { isError: true, content: [{ type: 'text', text: error.message }] } });
          }
          break;
        default: output(id, { error: { code: -32601, message: 'Method not found.' } });
      }
    }
  } finally {
    input.close();
    hub.close();
  }
}
