// What the built-in plugins' MCP servers (ade-control, agent-bus, orchestrator) share: the JSON-RPC side of an MCP server, and a loopback HTTP endpoint for it.
// A chat's agent reaches a built-in plugin in one of two ways. Over HTTP (the host serves `mcpHttp` itself), the chat needs no process of its
// own. Over stdio (mcp.mjs, one small process per agent session) it still works for the agents that cannot use HTTP. Both run the same definition:
// `{ name, version, instructions, tools, call(name, args, ask) }`.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';

export const MCP_PATH = '/mcp';
// The protocol versions answered as asked; a client asking for another gets the newest one here and decides whether it can work with it.
const PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const MAX_BODY = 256 * 1024;

// The answer to one JSON-RPC message, or null when it needs none (notifications and stray replies). `ask` is how a tool reaches the plugin.
export async function mcpReply(definition, message, ask) {
  const { id, method, params } = message ?? {};
  if (method === undefined || id === undefined) return null;
  try {
    if (method === 'initialize') return { id, result: { protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS.at(-1), capabilities: { tools: {} }, serverInfo: { name: definition.name, version: definition.version }, instructions: definition.instructions } };
    if (method === 'ping') return { id, result: {} };
    if (method === 'tools/list') return { id, result: { tools: definition.tools } };
    if (method === 'tools/call') {
      try { return { id, result: await definition.call(params?.name, params?.arguments, ask) }; }
      catch (error) { if (error.rpc) throw error; return { id, result: { isError: true, content: [{ type: 'text', text: String(error.message).slice(0, 600) }] } }; }
    }
    return { id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (error) { return { id, error: { code: error.rpc ?? -32603, message: String(error.message).slice(0, 600) } }; }
}

// The tools the user turned off for this server arrive in X-Ade-Hide (percent-encoded names, one per line): they stay out of tools/list and cannot be called.
// Claude and Codex get the same list as their own rules.
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const toolNames = (request, name) => {
  try { return new Set(decodeURIComponent(String(request.headers[name] ?? '')).split('\n').filter(item => TOOL_NAME.test(item))); } catch { return new Set(); }
};
// The tools ADE knows this chat uses on every turn arrive in X-Ade-Preload (the same encoding): they are listed with `_meta` "anthropic/alwaysLoad",
// so Claude Code loads them with the session instead of searching for them first (ToolSearch, one more model round trip: 3.3 s at the median, measured
// on real chats). A scheduler run's AI session gets the issue tools this way (local-server/src/scheduler/executor.js SESSION_PRELOAD).
const ALWAYS_LOAD = { 'anthropic/alwaysLoad': true };
// `start` runs the call; a hidden tool is refused before it is started, never run and then denied.
async function hide(message, hidden, start, preload = new Set()) {
  if (hidden.size && message.method === 'tools/call' && hidden.has(message.params?.name)) return message.id === undefined ? null : { id: message.id, error: { code: -32602, message: `Unknown tool: ${message.params.name}` } };
  const reply = await start();
  if ((hidden.size || preload.size) && Array.isArray(reply?.result?.tools) && message.method === 'tools/list') {
    const tools = reply.result.tools.filter(tool => !hidden.has(tool?.name)).map(tool => preload.has(tool?.name) ? { ...tool, _meta: { ...tool._meta, ...ALWAYS_LOAD } } : tool);
    return { ...reply, result: { ...reply.result, tools } };
  }
  return reply;
}
const sameToken = (given, wanted) => typeof given === 'string' && given.length === wanted.length && timingSafeEqual(Buffer.from(given), Buffer.from(wanted));
const IDENT = /^[A-Za-z0-9._:-]{0,200}$/;
// ADE percent-encodes the ids it writes into the headers, so any id survives the trip.
const header = (request, name) => {
  const value = request.headers[name];
  if (typeof value !== 'string') return '';
  try { const decoded = decodeURIComponent(value); return IDENT.test(decoded) ? decoded : ''; } catch { return ''; }
};

// An MCP server over HTTP on 127.0.0.1 (streamable HTTP, plain JSON replies, no session): POST /mcp. A caller must send `Authorization: Bearer <token>`
// and its Host must be a loopback name, so a web page cannot reach it (a browser cannot set that header across origins, and a rebound DNS name has
// the wrong Host). The chat it serves comes from the X-Ade-Chat, X-Ade-Project and X-Ade-Agent headers ADE writes into the chat's own MCP file.
// `port` is tried first so chats started earlier keep reaching the host after a restart; if something else holds it, a free port is used.
// `route(message, { self, path, cwd, gone })` (instead of `definition` and `ask`) answers the messages itself: the gateway of the plugins' stdio servers
// (local-server/src/mcp-gateway.js) serves many servers on /mcp/<name>, and the folder a chat works in comes in the X-Ade-Cwd header.
// `gone(listener)`: told when the caller hangs up before it has its answer.
// `maxBody`: the longest message taken, for a server whose calls carry more than words.
export function listenMcpHttp({ definition, token, port = 0, ask, route: answer, maxBody = MAX_BODY }) {
  const handle = (request, response) => {
    // `connection: close`: one request per connection. A client that reuses a keep-alive connection the server has just closed fails that call; here nothing is reused.
    const reply = (status, body, headers = {}) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close', ...headers }); response.end(body === undefined ? undefined : JSON.stringify(body)); };
    const host = String(request.headers.host ?? '');
    if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) return reply(403, { error: 'Not allowed.' });
    // A browser page sends Origin; this is for programs on this PC, never for a page.
    if (request.headers.origin !== undefined && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(request.headers.origin))) return reply(403, { error: 'Not allowed.' });
    // There is no sign-in to discover: an agent that finds a 401 here starts looking for an OAuth server and then marks the server as needing a login.
    if (String(request.url ?? '').startsWith('/.well-known/')) return reply(404, { error: 'Not found.' });
    const bearer = /^Bearer (.+)$/.exec(String(request.headers.authorization ?? ''));
    if (!bearer || !sameToken(bearer[1], token)) return reply(403, { error: 'Not allowed.' });
    const path = request.url?.split('?')[0] ?? '';
    if (answer ? path !== MCP_PATH && !path.startsWith(`${MCP_PATH}/`) : path !== MCP_PATH) return reply(404, { error: 'Not found.' });
    // No server-initiated stream and no session to end: the client falls back to plain requests.
    if (request.method !== 'POST') return reply(405, { error: 'Use POST.' }, { allow: 'POST' });
    const chunks = []; let size = 0, tooBig = false;
    request.on('data', chunk => { size += chunk.length; if (size > maxBody) { tooBig = true; request.destroy(); } else chunks.push(chunk); });
    request.on('error', () => {});
    request.on('end', () => {
      if (tooBig) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      if (!body || typeof body !== 'object') return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
      const self = { chatId: header(request, 'x-ade-chat'), projectId: header(request, 'x-ade-project'), agent: header(request, 'x-ade-agent'), key: header(request, 'x-ade-key') };
      let cwd = '';
      try { cwd = decodeURIComponent(String(request.headers['x-ade-cwd'] ?? '')); } catch { /* not ours */ }
      if (cwd.length > 4096 || cwd.includes('\0')) cwd = '';
      const hidden = toolNames(request, 'x-ade-hide'), preload = toolNames(request, 'x-ade-preload');
      const gone = listener => response.once('close', () => { if (!response.writableEnded) listener(); });
      const one = message => message && typeof message === 'object' && !Array.isArray(message)
        ? hide(message, hidden, () => answer ? answer(message, { self, path, cwd, gone }) : mcpReply(definition, message, call => ask({ ...call, self })), preload) : Promise.resolve(null);
      Promise.all((Array.isArray(body) ? body : [body]).map(one)).then(answers => {
        const given = answers.filter(Boolean).map(answer => ({ jsonrpc: '2.0', ...answer }));
        if (!given.length) return reply(202);
        reply(200, Array.isArray(body) ? given : given[0]);
      }, () => reply(500, { error: 'Failed.' }));
    });
  };
  const open = candidate => new Promise((resolve, reject) => {
    const server = http.createServer(handle);
    server.requestTimeout = 60_000; server.keepAliveTimeout = 30_000; // a reply can take long (a dialog waits for a person); the request itself must not
    server.once('error', error => { if (candidate && error.code === 'EADDRINUSE') resolve(open(0)); else reject(error); });
    server.listen(candidate, '127.0.0.1', () => { server.removeAllListeners('error'); server.on('error', () => {}); resolve(server); });
  });
  return open(port);
}
