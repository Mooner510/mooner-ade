// A stdio MCP server like a plugin's: newline-delimited JSON-RPC. tools/call answers with its own pid and folder, so a test can tell which process served a call.
// `crash` as a tool argument ends the process in the middle of the call. A request it makes itself (sampling) is sent first, to see how the gateway answers.
import readline from 'node:readline';

const output = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  if (message.method === 'initialize') output({ id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' }, instructions: 'fake instructions' } });
  else if (message.method === 'tools/list') output({ id: message.id, result: { tools: [{ name: 'where', inputSchema: { type: 'object' } }] } });
  else if (message.method === 'tools/call') {
    if (message.params?.arguments?.crash) process.exit(3);
    if (message.params?.arguments?.hang) return;
    output({ id: message.id, result: { content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, cwd: process.cwd(), env: process.env.FAKE_MCP_ENV ?? null, meta: message.params?._meta ?? null }) }] } });
  } else output({ id: message.id, error: { code: -32601, message: `no ${message.method}` } });
});
