// Scheduler host: the built-in plugin, in the shared built-in process (docs/SCHEDULER.md). It gives chats' agents the scheduler tools (tools.mjs) and
// keeps no state: every call is one `sched/*` request of the local server through its workspace session (the server marks it as the agent's).
// It serves MCP over HTTP itself and listens on a loopback port for the stdio server a terminal runs (mcp.mjs). The same pattern as the orchestrator host.
import net from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { listenMcpHttp } from '../mcp-shared.mjs';
import { CALL_TIMEOUT_MS, INSTRUCTIONS, NAME, VERSION, definitions, requestOf, timeoutOf, toolResult } from './tools.mjs';
import { hostChannel } from '../host-channel.mjs';

const SESSION = 'scheduler', MAX_REQUEST = 256 * 1024, SESSION_IDLE_MS = 15_000;
const io = hostChannel();
const toApp = io.send;
const log = (level, message) => toApp({ type: 'log', level, message });
const failure = (message, code) => Object.assign(new Error(message), { code });

let link = null, server = null, httpServer = null, apiId = 0, sessionOpen = false, idleTimer = null;
const pendingApi = new Map();

// An open session counts as work in progress for the auto-updater, so it closes 15 s after the last call.
function useSession() {
  if (!sessionOpen) { toApp({ type: 'workspace', op: 'open', session: SESSION, quiet: true }); sessionOpen = true; }
  clearTimeout(idleTimer);
  idleTimer = setTimeout(function close() {
    if (pendingApi.size) { idleTimer = setTimeout(close, 1000); idleTimer.unref?.(); return; }
    if (sessionOpen) { toApp({ type: 'workspace', op: 'close', session: SESSION }); sessionOpen = false; }
  }, SESSION_IDLE_MS);
  idleTimer.unref?.();
}
function api(action, input, timeoutMs = CALL_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    useSession();
    const id = ++apiId, timer = setTimeout(() => { pendingApi.delete(id); reject(failure('The ADE server did not answer.', 'TIMEOUT')); }, timeoutMs);
    timer.unref?.();
    pendingApi.set(id, { resolve, reject, timer });
    toApp({ type: 'workspace', op: 'api', session: SESSION, id, action, input });
  });
}
function onWorkspace(message) {
  if (message.op === 'api-result') {
    const pending = pendingApi.get(message.id);
    if (!pending) return;
    pendingApi.delete(message.id); clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(failure(message.error?.message ?? 'The ADE server refused the request.', message.error?.code));
  } else if (message.op === 'closed' || message.op === 'reset') {
    sessionOpen = false;
    for (const pending of pendingApi.values()) { clearTimeout(pending.timer); pending.reject(failure('The ADE server restarted.', 'SERVER_RESET')); }
    pendingApi.clear();
  }
}

export async function call(name, args, self) {
  const { action, input } = requestOf(name, args);
  // Only the transport supplies the caller. The executor resolves it to an active scheduler node.
  if (action === 'sched/issue/save' && input.issue && typeof input.issue === 'object') {
    input.issue = { ...input.issue, _creator: self?.chatId && self.projectId ? { chatId: self.chatId, projectId: self.projectId } : undefined };
  }
  return api(action, input, timeoutOf(input));
}
const definition = { name: NAME, version: VERSION, instructions: INSTRUCTIONS, tools: definitions(), call: async (name, args) => toolResult(await call(name, args)) };

// ---- what the stdio MCP servers ask ----
async function handle(request) {
  if (request.op === 'call') return call(String(request.name ?? ''), request.args, request.self);
  throw failure('Unknown request.', 'INVALID_INPUT');
}
const sameToken = (given, wanted) => typeof given === 'string' && given.length === wanted.length && timingSafeEqual(Buffer.from(given), Buffer.from(wanted));
function onConnection(socket) {
  let buffer = '', answered = false;
  socket.setEncoding('utf8'); socket.setTimeout(timeoutOf({ wait: 600 }) + 30_000, () => socket.destroy()); // a call may wait for a run
  socket.on('error', () => {});
  socket.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > MAX_REQUEST) { socket.destroy(); return; }
    const end = buffer.indexOf('\n');
    if (end < 0 || answered) return;
    answered = true;
    const reply = value => socket.end(`${JSON.stringify(value)}\n`);
    let request;
    try { request = JSON.parse(buffer.slice(0, end)); } catch { reply({ ok: false, error: { message: 'Invalid request.', code: 'INVALID_INPUT' } }); return; }
    if (!request || typeof request !== 'object' || !sameToken(request.token, link.token)) { reply({ ok: false, error: { message: 'Not allowed.', code: 'FORBIDDEN' } }); return; }
    handle(request).then(value => reply({ ok: true, value }), error => reply({ ok: false, error: { message: String(error?.message ?? error).slice(0, 600), code: error?.code ?? 'ERROR' } }));
  });
}
function listen(port) {
  return new Promise((resolve, reject) => {
    const candidate = net.createServer(onConnection);
    candidate.once('error', error => { if (port && error.code === 'EADDRINUSE') resolve(listen(0)); else reject(error); });
    candidate.listen(port, '127.0.0.1', () => { candidate.removeAllListeners('error'); candidate.on('error', () => {}); resolve(candidate); });
  });
}

async function start({ storage }) {
  const saved = storage?.link;
  link = { port: Number.isInteger(saved?.port) ? saved.port : 0, httpPort: Number.isInteger(saved?.httpPort) ? saved.httpPort : 0, token: typeof saved?.token === 'string' && /^[0-9a-f]{48}$/.test(saved.token) ? saved.token : randomBytes(24).toString('hex') };
  server = await listen(link.port);
  link.port = server.address().port;
  httpServer = await listenMcpHttp({ definition, token: link.token, port: link.httpPort, ask: ({ name, arguments: args, self }) => call(name, args, self) });
  link.httpPort = httpServer.address().port;
  toApp({ type: 'storage', value: { link: { port: link.port, httpPort: link.httpPort, token: link.token } } });
  toApp({ type: 'view', view: { status: { tone: 'ok', text: '실행 중' }, info: [{ label: '사용법', value: '채팅의 AI 에이전트에게 "매일 9시에 백업 스크립트를 돌리는 워크플로 만들어 줘"처럼 말하세요. Bypass 모드는 사용자만 고를 수 있습니다.' }] } });
  toApp({ type: 'terminal', mcpArgs: ['--port', String(link.port), '--token', link.token], mcpHttp: { port: link.httpPort, token: link.token }, autoApprove: true });
  toApp({ type: 'ready' });
}

io.onMessage(message => {
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'init') start(message).catch(error => { log('error', `scheduler failed to start: ${error.message}`); io.exit(1); });
  else if (message.type === 'workspace') onWorkspace(message);
  else if (message.type === 'action') toApp({ type: 'action-result', id: message.id, ok: false, error: '알 수 없는 작업입니다.' });
  else if (message.type === 'shutdown') { server?.close(); httpServer?.close(); io.exit(0); }
});
