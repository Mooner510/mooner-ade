// stdio MCP stub that answers like one of ADE's own servers (names, descriptions, schemas and instructions copied by dump-mcp.mjs from this chat's real servers). Calls fail.
// node stub-mcp.mjs <dump.json> <server name>
import fs from 'node:fs';
import readline from 'node:readline';
const [,, dump, name] = process.argv;
const spec = JSON.parse(fs.readFileSync(dump, 'utf8'))[name];
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: spec.serverInfo ?? { name, version: '0' }, ...(spec.instructions && { instructions: spec.instructions }) } });
  else if (m.method === 'tools/list') send({ id: m.id, result: { tools: spec.tools } });
  else if (m.method === 'tools/call') send({ id: m.id, result: { content: [{ type: 'text', text: 'stub' }], isError: true } });
  else if (m.id !== undefined) send({ id: m.id, result: {} });
});
