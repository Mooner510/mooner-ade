// Orchestrator host: the built-in plugin, in the shared built-in process (docs/ORCHESTRATOR.md). It serves its MCP tools over HTTP itself and listens on a loopback port for the
// stdio MCP servers a terminal runs (mcp.mjs); only the orchestrator chat gets tools. It runs the automatic mode every 20 seconds, and reaches the chats through a workspace session of the local server.
// The same pattern as the agent bus host (builtin-plugins/agent-bus/host.mjs): the session is open only while in use, the port and token survive restarts.
import net from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { OrchestratorError, createOrchestrator } from './watch.mjs';
import { listenMcpHttp, mcpReply } from '../mcp-shared.mjs';
import { MCP } from './tools.mjs';
import { hostChannel } from '../host-channel.mjs';

const SESSION = 'orchestrator', MAX_REQUEST = 256 * 1024, TICK_MS = 20_000, IDLE_TICK_MS = 60_000, SESSION_IDLE_MS = 15_000;
const io = hostChannel();
const toApp = io.send;
const log = (level, message) => toApp({ type: 'log', level, message });

let link = null, server = null, httpServer = null, orchestrator = null, apiId = 0, sessionOpen = false, idleTimer = null, tickTimer = null, viewTimer = null, stopped = false;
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
function api(action, input) {
  return new Promise((resolve, reject) => {
    useSession();
    const id = ++apiId, timer = setTimeout(() => { pendingApi.delete(id); reject(new OrchestratorError('The ADE server did not answer.', 'TIMEOUT')); }, 30_000);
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
    else pending.reject(Object.assign(new Error(message.error?.message ?? 'The ADE server refused the request.'), { code: message.error?.code }));
  } else if (message.op === 'closed' || message.op === 'reset') {
    sessionOpen = false;
    for (const pending of pendingApi.values()) { clearTimeout(pending.timer); pending.reject(new OrchestratorError('The ADE server restarted.', 'SERVER_RESET')); }
    pendingApi.clear();
  }
}

// ---- what the chats' MCP servers ask ----
async function handle(request) {
  const self = request.self, args = request.args ?? {};
  if (request.op === 'role') return { orchestrator: await orchestrator.isOrchestrator(self) };
  if (request.op === 'overview') return orchestrator.overview(self);
  if (request.op === 'read') return orchestrator.read(self, args);
  if (request.op === 'open') return orchestrator.open(self, args);
  if (request.op === 'finish') return orchestrator.finish(self, args);
  if (request.op === 'notify') return orchestrator.notify(self, args);
  if (request.op === 'usage') return orchestrator.usage(self);
  throw new OrchestratorError('Unknown request.', 'INVALID_INPUT');
}
const sameToken = (given, wanted) => typeof given === 'string' && given.length === wanted.length && timingSafeEqual(Buffer.from(given), Buffer.from(wanted));
function onConnection(socket) {
  let buffer = '', answered = false;
  socket.setEncoding('utf8'); socket.setTimeout(90_000, () => socket.destroy()); // a call takes at most a minute (mcp.mjs)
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

// ---- the settings page: what it did lately. The settings themselves are in the orchestrator tab's panel (app settings `orchestrator`). ----
const WHAT = { open: '새 채팅에 맡김', report: '결과 보고', finish: '마무리 요청', wake: '오케스트레이터에 알림', notify: '사용자 알림' };
const clock = at => new Date(at).toTimeString().slice(0, 8);
function view() {
  const { history, pending } = orchestrator.snapshot();
  const recent = [...history].reverse().slice(0, 12).map(entry => ({ label: `${clock(entry.at)} ${WHAT[entry.what] ?? entry.what}`, value: [entry.chat?.title || entry.chat?.agent, entry.detail].filter(Boolean).join(', ') || '—' }));
  return {
    status: { tone: 'ok', text: `실행 중${pending ? `, 모아 둔 알림 ${pending}건` : ''}` },
    info: [
      { label: '사용법', value: '새 탭 메뉴에서 오케스트레이터를 여세요. 모드와 완료 처리 방식은 그 탭의 패널에서 바꿉니다.' },
      ...(recent.length ? recent : [{ label: '최근 기록', value: '아직 없습니다.' }])
    ]
  };
}
const publish = () => toApp({ type: 'view', view: view() });
function publishSoon() { if (!viewTimer) { viewTimer = setTimeout(() => { viewTimer = null; publish(); }, 1000); viewTimer.unref?.(); } }

// Every 20 seconds while auto mode is on or a chat of an orchestrator's project is working (its report is due soon); otherwise once a minute,
// reading only the setting and the chats' statuses, so turning auto on takes effect within that minute.
function scheduleTick(ms) {
  tickTimer = setTimeout(async () => {
    let active = true;
    try { active = await orchestrator.tick() !== false; } catch (error) { log('warn', `orchestrator tick: ${error.message}`); }
    if (!stopped) scheduleTick(active ? TICK_MS : IDLE_TICK_MS);
  }, ms);
  tickTimer.unref?.();
}

async function start({ storage }) {
  const saved = storage?.link;
  link = { port: Number.isInteger(saved?.port) ? saved.port : 0, httpPort: Number.isInteger(saved?.httpPort) ? saved.httpPort : 0, token: typeof saved?.token === 'string' && /^[0-9a-f]{48}$/.test(saved.token) ? saved.token : randomBytes(24).toString('hex') };
  orchestrator = createOrchestrator({ api, notify: (title, body) => toApp({ type: 'notify', title, body }), onChange: publishSoon });
  server = await listen(link.port);
  link.port = server.address().port;
  // The same tools over HTTP (mcp-shared.mjs): a chat reaches them without a process of its own. tools/list asks the calling chat's role, as mcp.mjs does.
  httpServer = await listenMcpHttp({ token: link.token, port: link.httpPort, route: async (message, { self }) => {
    if (message?.method === 'tools/list' && message.id !== undefined) return { id: message.id, result: { tools: await orchestrator.isOrchestrator(self).catch(() => false) ? MCP.tools : [] } };
    return mcpReply(MCP, message, call => handle({ ...call, self }));
  } });
  link.httpPort = httpServer.address().port;
  toApp({ type: 'storage', value: { link: { port: link.port, httpPort: link.httpPort, token: link.token } } });
  publish();
  toApp({ type: 'terminal', mcpArgs: ['--port', String(link.port), '--token', link.token], mcpHttp: { port: link.httpPort, token: link.token }, autoApprove: true });
  scheduleTick(TICK_MS);
  toApp({ type: 'ready' });
}

io.onMessage(message => {
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'init') start(message).catch(error => { log('error', `orchestrator failed to start: ${error.message}`); io.exit(1); });
  else if (message.type === 'workspace') onWorkspace(message);
  else if (message.type === 'action') toApp({ type: 'action-result', id: message.id, ok: false, error: '알 수 없는 작업입니다.' });
  else if (message.type === 'shutdown') { stopped = true; clearTimeout(tickTimer); server?.close(); httpServer?.close(); io.exit(0); }
});
