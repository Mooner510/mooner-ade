// Agent bus host: the built-in plugin (it runs in the shared built-in process, shared-host.mjs). It listens on a loopback port for the MCP servers the chats' agents run (mcp.mjs), applies
// the bus rules (bus.mjs) and reaches the chats through a workspace session of the local server (chat/peers, chat/send).
import net from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { BusError, createBus } from './bus.mjs';
import { listenMcpHttp } from '../mcp-shared.mjs';
import { MCP } from './tools.mjs';
import { AGENT_NAMES, DEFAULTS, MAX_PCS, PEER_ID, cleanSettings, fieldsFor, parseValues } from './settings.mjs';
import { createInbox } from './inbox.mjs';
import { hostChannel } from '../host-channel.mjs';

const SESSION = 'bus', MAX_REQUEST = 256 * 1024;
const io = hostChannel();
const toApp = io.send;
const log = (level, message) => toApp({ type: 'log', level, message });

let settings = cleanSettings(), pcs = {}, pcScopes = {}, inbox = null, link = null, server = null, httpServer = null, bus = null, stopping = false, viewTimer = null;
let apiId = 0, sessionOpen = false, idleTimer = null;
const pendingApi = new Map();

// ---- the local server ---------------------------------------------------------------------------------------------------
// The workspace session is open only while the bus talks to the server (and for a few seconds after). An open session counts as work in
// progress for the auto-updater, so one kept open all day would keep the app from ever updating.
const SESSION_IDLE_MS = 15_000;
function useSession() {
  if (!sessionOpen) { toApp({ type: 'workspace', op: 'open', session: SESSION }); sessionOpen = true; }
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
    const id = ++apiId, timer = setTimeout(() => { pendingApi.delete(id); reject(new BusError('The ADE server did not answer.', 'TIMEOUT')); }, 30_000);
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
    // The server restarted (or refused the session): every call in flight is lost, and the next call opens the session again.
    sessionOpen = false;
    for (const pending of pendingApi.values()) { clearTimeout(pending.timer); pending.reject(new BusError('The ADE server restarted.', 'SERVER_RESET')); }
    pendingApi.clear();
  }
}

// ---- the other PCs (원격 접속) ---------------------------------------------------------------------------------------------
// MoonerADE's own process holds the links to them (remote-bus.js). Calls go out as `peerbus` messages and come back with the same id; what another
// PC asks of this one comes in as `incoming`, with the peer taken from the link it arrived on, and is answered with `reply`.
let remoteId = 0;
const pendingRemote = new Map();
function remoteAsk(message) {
  return new Promise((resolve, reject) => {
    const id = ++remoteId, timer = setTimeout(() => { pendingRemote.delete(id); reject(new BusError('The other PC did not answer.', 'TIMEOUT')); }, 30_000);
    timer.unref?.();
    pendingRemote.set(id, { resolve, reject, timer });
    toApp({ type: 'peerbus', id, ...message });
  });
}
// A PC that is on the list gets a switch in the settings; the list is kept so a PC that is offline now can still be turned on or off.
function learn(list) {
  let changed = false;
  for (const item of Array.isArray(list) ? list : []) {
    if (!PEER_ID.test(String(item?.id))) continue;
    const name = String(item.name ?? '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 60);
    if (pcs[item.id] === undefined && Object.keys(pcs).length >= MAX_PCS) continue;
    if (pcs[item.id] !== name) { pcs[item.id] = name; changed = true; }
    // What the connection says about it: a PC connected for messages only is on until the person turns it off (settings.mjs pcEnabled).
    const scope = item.scope === 'peer' ? 'peer' : 'control';
    if (pcScopes[item.id] !== scope) { pcScopes[item.id] = scope; changed = true; }
  }
  if (changed) { persist(); publishSoon(); }
}
// The latest list the app pushed (it does at start and whenever the PCs change). Asking the app again is worth it only when a PC could take part:
// one is switched on, or one is connected for messages only (on by itself). Otherwise a list_peers call would wait on a question whose answer is "none".
let pushedPcs = null;
const remote = {
  async list() {
    if (!Object.keys(settings.remotePcs).length && !(pushedPcs ?? []).some(pc => pc?.scope === 'peer')) return [];
    const list = await remoteAsk({ op: 'list' }); learn(list); return list;
  },
  call: (peer, action, input) => remoteAsk({ op: 'call', peer, action, input }),
  // The PCs seen before (kept in storage), connected or not: list_peers tells the agent which of them is off, not connected or failing.
  known: () => Object.entries(pcs).map(([id, name]) => ({ id, name, scope: pcScopes[id] }))
};
function onPeerBus(message) {
  if (message.op === 'result') {
    const pending = pendingRemote.get(message.id);
    if (!pending) return;
    pendingRemote.delete(message.id); clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(Object.assign(new Error(message.error?.message ?? 'The other PC refused the request.'), { code: message.error?.code }));
  } else if (message.op === 'pcs') { pushedPcs = Array.isArray(message.pcs) ? message.pcs : []; learn(message.pcs); }
  else if (message.op === 'incoming' && Number.isSafeInteger(message.id)) {
    learn([message.peer]);
    const answer = (ok, rest) => toApp({ type: 'peerbus', op: 'reply', id: message.id, ok, ...rest });
    // Only what the bus says is sent back, never the error object itself.
    bus.incoming(message.peer, message.action, message.input).then(value => answer(true, { value: value ?? null }), error => answer(false, { error: { message: String(error?.message ?? error).slice(0, 300), code: typeof error?.code === 'string' ? error.code : 'ERROR' } }));
  }
}

// ---- what the agents' MCP servers ask --------------------------------------------------------------------------------
async function handle(request) {
  // A step of a scheduler Command (docs/SCHEDULER.md) has no chat of its own: the local server confirms it signed that caller, and such a step
  // may only list the chats and message them (the worktree tools act on the caller's own worktree, which a step does not have).
  if (request.self?.agent === 'scheduler') {
    if (request.op !== 'peers' && request.op !== 'send') throw new BusError('A scheduler step can only list chats and send messages.', 'INVALID_INPUT');
    const step = await api('sched/caller', { projectId: request.self.projectId, chatId: request.self.chatId, key: request.self.key });
    request = { ...request, self: { chatId: step.id, projectId: step.projectId, agent: 'scheduler', scheduler: true, title: step.title } };
  }
  if (request.op === 'peers') return bus.peers(request.self);
  if (request.op === 'send') return bus.send(request.self, { to: request.to, message: request.message, files: request.files });
  if (request.op === 'worktree-status') return bus.worktreeStatus(request.self, { chat: request.chat });
  if (request.op === 'worktree-diff') return bus.worktreeDiff(request.self, { chat: request.chat, file: request.file });
  if (request.op === 'merge-check') return bus.mergeCheck(request.self, { chats: request.chats });
  if (request.op === 'merge-mine') return bus.mergeMine(request.self, { commitMessage: request.commitMessage });
  if (request.op === 'integrate') return bus.integrate(request.self, { from: request.from });
  if (request.op === 'request-peer') return bus.requestPeer(request.self, { to: request.to, request: request.request, note: request.note });
  throw new BusError('Unknown request.', 'INVALID_INPUT');
}
const sameToken = (given, wanted) => typeof given === 'string' && given.length === wanted.length && timingSafeEqual(Buffer.from(given), Buffer.from(wanted));
function onConnection(socket) {
  let buffer = '', answered = false;
  socket.setEncoding('utf8'); socket.setTimeout(120_000, () => socket.destroy());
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
// The port and token stay the same across restarts, so chats started earlier keep reaching the bus; another program on the port makes a new one.
function listen(port) {
  return new Promise((resolve, reject) => {
    const candidate = net.createServer(onConnection);
    candidate.once('error', error => { if (port && error.code === 'EADDRINUSE') resolve(listen(0)); else reject(error); });
    candidate.listen(port, '127.0.0.1', () => { candidate.removeAllListeners('error'); candidate.on('error', () => {}); resolve(candidate); });
  });
}

// ---- the settings page ---------------------------------------------------------------------------------------------------
const STATUS = { delivered: '전달함', queued: '대기 중', failed: '실패', rejected: '거부함', merged: '원본에 합침', integrated: 'worktree 통합', blocked: '합치기 멈춤' };
const REASON = { rate: '전송 한도', cache: '캐시 만료, 사용자 확인 대기', 'cache expired': '캐시 만료', timeout: '시간 초과', closed: '채팅이 닫힘', conflict: '충돌', MERGE_CONFLICT: '충돌', ORIGIN_DIRTY: '원본에 미커밋 변경', WORKTREE_DIRTY: '미커밋 변경' };
const clock = at => new Date(at).toTimeString().slice(0, 8);
function view() {
  const { stats, history } = bus.snapshot();
  const recent = [...history].reverse().slice(0, 12).map(entry => ({
    label: `${clock(entry.at)} ${AGENT_NAMES[entry.from.agent] ?? entry.from.agent} → ${entry.to ? AGENT_NAMES[entry.to.agent] ?? entry.to.agent : '—'}`.slice(0, 60),
    value: [STATUS[entry.status] ?? entry.status, REASON[entry.reason] ?? entry.reason, entry.length ? `${entry.length}자` : '', entry.preview].filter(Boolean).join(', ')
  }));
  return {
    status: { tone: 'ok', text: `실행 중, 전달 ${stats.delivered}건, 대기 ${stats.queued}건, 실패 ${stats.failed}건, 거부 ${stats.rejected}건` },
    info: [
      { label: '사용법', value: '채팅의 에이전트에게 "Codex 채팅에 이 내용을 전달해"처럼 말하세요. 받는 쪽은 자기 권한 모드에 따라 바로 하거나 사용자에게 먼저 묻습니다.' },
      ...(recent.length ? recent : [{ label: '최근 메시지', value: '아직 없습니다.' }])
    ],
    fields: fieldsFor(settings, pcs, pcScopes),
    actions: [{ id: 'save', label: '저장', primary: true }, { id: 'reset', label: '기본값으로' }, { id: 'clear-log', label: '기록 지우기' }]
  };
}
const publish = () => toApp({ type: 'view', view: view() });
// Messages can come in bursts: the page is drawn again at most once a second.
function publishSoon() { if (!viewTimer) { viewTimer = setTimeout(() => { viewTimer = null; publish(); }, 1000); viewTimer.unref?.(); } }
const persist = () => toApp({ type: 'storage', value: { settings, pcs, pcScopes, link: { port: link.port, httpPort: link.httpPort, token: link.token } } });
const offer = () => toApp({ type: 'terminal', mcpArgs: ['--port', String(link.port), '--token', link.token], mcpHttp: { port: link.httpPort, token: link.token }, autoApprove: settings.autoApprove });

function onAction({ id, action, values }) {
  const done = (ok, text) => toApp({ type: 'action-result', id, ok, ...(ok ? { message: text } : { error: text }) });
  try {
    if (action === 'save' || action === 'reset') {
      const before = settings.autoApprove;
      settings = action === 'reset' ? cleanSettings() : parseValues(values, settings);
      bus.setSettings(settings); persist();
      if (settings.autoApprove !== before) offer();
      publish(); done(true, action === 'reset' ? '기본값으로 되돌렸습니다.' : '저장했습니다.');
    } else if (action === 'clear-log') { bus.clearLog(); publish(); done(true, '기록을 지웠습니다.'); }
    else done(false, '알 수 없는 작업입니다.');
  } catch (error) { done(false, error.message); }
}

async function start({ storage, dataDir }) {
  settings = cleanSettings(storage?.settings);
  inbox = typeof dataDir === 'string' && dataDir ? createInbox({ dir: dataDir }) : null;
  try { inbox?.prune(); } catch { /* a folder that cannot be listed is left alone */ }
  const saved = storage?.link;
  link = { port: Number.isInteger(saved?.port) ? saved.port : 0, httpPort: Number.isInteger(saved?.httpPort) ? saved.httpPort : 0, token: typeof saved?.token === 'string' && /^[0-9a-f]{48}$/.test(saved.token) ? saved.token : randomBytes(24).toString('hex') };
  pcs = {}; pcScopes = {};
  const savedScopes = storage?.pcScopes && typeof storage.pcScopes === 'object' ? storage.pcScopes : {};
  learn(Object.entries(storage?.pcs && typeof storage.pcs === 'object' ? storage.pcs : {}).map(([id, name]) => ({ id, name, scope: savedScopes[id] })));
  bus = createBus({ api, remote, files: inbox, settings, onChange: publishSoon });
  server = await listen(link.port);
  link.port = server.address().port;
  httpServer = await listenMcpHttp({ definition: MCP, token: link.token, port: link.httpPort, ask: handle });
  link.httpPort = httpServer.address().port;
  persist(); publish(); offer();
  toApp({ type: 'ready' });
}

io.onMessage(message => {
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'init') start(message).catch(error => { log('error', `agent bus failed to start: ${error.message}`); io.exit(1); });
  else if (message.type === 'action') onAction(message);
  else if (message.type === 'workspace') onWorkspace(message);
  else if (message.type === 'peerbus') onPeerBus(message);
  else if (message.type === 'shutdown') { stopping = true; bus?.stop(); server?.close(); httpServer?.close(); io.exit(0); }
});
