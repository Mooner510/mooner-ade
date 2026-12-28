// A stand-in for `claude mcp serve`: every tool of the CLI over stdio, the artifact ones only with CLAUDE_CODE_ARTIFACT=1, and an update refused for a page
// this process has not read. FAKE_NO_ARTIFACT=1: a build that does not know the variable. FAKE_STARTS: a file that gets a line per start.
import { appendFileSync } from 'node:fs';
import readline from 'node:readline';
if (process.argv.slice(2).join(' ') !== 'mcp serve') { console.error(`unknown command: ${process.argv.slice(2)}`); process.exit(2); }
if (process.env.FAKE_STARTS) appendFileSync(process.env.FAKE_STARTS, `${process.pid}\n`);
const on = process.env.CLAUDE_CODE_ARTIFACT === '1' && process.env.FAKE_NO_ARTIFACT !== '1', read = new Set();
const tool = name => ({ name, description: `${name} `.repeat(3000), searchHint: 'x', inputSchema: { type: 'object', properties: { action: { type: 'string' }, url: { type: 'string' } } } });
const tools = ['Bash', 'Read', 'Write', ...(on ? ['Artifact', 'ArtifactComments', 'ArtifactData'] : [])].map(tool);
const text = (value, isError) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], ...(isError && { isError }) });
function call({ name, arguments: input = {} }) {
  if (input.action === 'crash') process.exit(1);
  if (input.action === 'read') { read.add(input.url); return text('<html></html>'); }
  if (input.action === 'publish' && input.url && !read.has(input.url)) return text('You haven\'t viewed the latest version of this artifact', true);
  return text({ url: 'https://claude.ai/artifact/PageOfTheChosenOne', name, input, pid: process.pid, cwd: process.cwd(), dir: process.env.CLAUDE_CONFIG_DIR ?? null, key: process.env.ANTHROPIC_API_KEY ?? null, plugin: process.env.FROM_PLUGIN ?? null });
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'claude/tengu', version: '2.1.358' } } : method === 'tools/list' ? { tools } : method === 'tools/call' ? call(params) : null;
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }) })}\n`);
}).on('close', () => process.exit(0));
