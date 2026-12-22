// Agent bus host: the built-in plugin (it runs in the shared built-in process, shared-host.mjs). It listens on a loopback port for the MCP servers the chats' agents run (mcp.mjs), applies
// the bus rules (bus.mjs) and reaches the chats through a workspace session of the local server (chat/peers, chat/send).
import net from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { BusError, createBus } from './bus.mjs';
import { listenMcpHttp } from '../mcp-shared.mjs';
import { MCP } from './tools.mjs';
import { AGENT_NAMES, MAX_PCS, PEER_ID, cleanSettings, fieldsFor, parseValues, pcEnabled } from './settings.mjs';
import { groupPcs, pcRow, rowId } from './pcs.mjs';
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
function remoteAsk(message, ms = 30_000) {
  return new Promise((resolve, reject) => {
    const id = ++remoteId, timer = setTimeout(() => { pendingRemote.delete(id); reject(new BusError('The other PC did not answer.', 'TIMEOUT')); }, ms);
    timer.unref?.();
    pendingRemote.set(id, { resolve, reject, timer });
    toApp({ type: 'peerbus', id, ...message });
  });
}
// Room for a new PC when the list is full: the first one that is not connected and that the person never decided on.
function makeRoom() {
  if (Object.keys(pcs).length < MAX_PCS) return true;
  const old = Object.keys(pcs).find(id => !connected.has(id) && !(id in settings.remotePcs));
  if (old === undefined) return false;
  delete pcs[old]; delete pcScopes[old];
  return true;
}
// A PC that is on the list gets a row in the settings; the list is kept so a PC that is offline now can still be turned on or off.
function learn(list) {
  let changed = false;
  for (const item of Array.isArray(list) ? list : []) {
    if (!PEER_ID.test(String(item?.id))) continue;
    const name = String(item.name ?? '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 60);
    if (pcs[item.id] === undefined && !makeRoom()) continue;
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
// The ids connected now, and how the message links this PC keeps are doing (null: an app from before `links`, which also does not answer `retry` and `keep`).
let connected = new Set(), links = null;
const groups = () => groupPcs(Object.entries(pcs).map(([id, name]) => ({ id, name, scope: pcScopes[id] })));
// A PC that has just connected is asked once by itself, so its row says whether messages pass both ways before anyone needs it. Several pushes in a row
// (a window and a message link come up together) make one check.
const CHECK_SOON_MS = 1500;
const toCheck = new Set();
let checkTimer = null;
function checkSoon(ids) {
  for (const id of ids) toCheck.add(id);
  if (checkTimer || !toCheck.size) return;
  checkTimer = setTimeout(() => {
    checkTimer = null;
    const ids = new Set(toCheck); toCheck.clear();
    for (const { members } of groups()) if (members.some(item => ids.has(item.id) && connected.has(item.id) && pcEnabled(settings, item.id, item.scope))) bus?.checkPc(members.map(item => item.id)).then(publishSoon, () => {});
  }, CHECK_SOON_MS);
  checkTimer.unref?.();
}
function onPcs(message) {
  pushedPcs = Array.isArray(message.pcs) ? message.pcs : [];
  const before = connected;
  connected = new Set(pushedPcs.map(pc => pc?.id).filter(id => PEER_ID.test(String(id))));
  learn(pushedPcs);
  if (Array.isArray(message.links)) {
    links = new Map(message.links.filter(link => PEER_ID.test(String(link?.id))).map(link => [link.id, { state: link.state, reason: String(link.reason ?? '') }]));
    // A PC paired for messages whose link never came up yet has a row too, with the reason.
    learn(message.links.map(link => ({ id: link?.id, name: link?.name, scope: 'peer' })));
  }
  for (const id of before) if (!connected.has(id)) bus?.forgetPc(id);
  checkSoon([...connected].filter(id => !before.has(id)));
  publishSoon();
}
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
  } else if (message.op === 'pcs') onPcs(message);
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
  const rows = groups().map(group => pcRow(group, { settings, connected, links, health: bus.health, refused: bus.refusedAt, clock: at => clock(at).slice(0, 5) }));
  return {
    status: { tone: 'ok', text: `실행 중, 전달 ${stats.delivered}건, 대기 ${stats.queued}건, 실패 ${stats.failed}건, 거부 ${stats.rejected}건` },
    info: [
      { label: '사용법', value: '채팅의 에이전트에게 "Codex 채팅에 이 내용을 전달해"처럼 말하세요. 받는 쪽은 자기 권한 모드에 따라 바로 하거나 사용자에게 먼저 묻습니다.' },
      ...(recent.length ? recent : [{ label: '최근 메시지', value: '아직 없습니다.' }])
    ],
    fields: fieldsFor(settings),
    ...(rows.length && { lists: [{ id: 'pcs', title: '다른 PC', items: rows }] }),
    actions: [{ id: 'save', label: '저장', primary: true }, { id: 'reset', label: '기본값으로' }, { id: 'clear-log', label: '기록 지우기' }]
  };
}
const publish = () => toApp({ type: 'view', view: view() });
// Messages can come in bursts: the page is drawn again at most once a second.
function publishSoon() { if (!viewTimer) { viewTimer = setTimeout(() => { viewTimer = null; publish(); }, 1000); viewTimer.unref?.(); } }
const persist = () => toApp({ type: 'storage', value: { settings, pcs, pcScopes, link: { port: link.port, httpPort: link.httpPort, token: link.token } } });
const offer = () => toApp({ type: 'terminal', mcpArgs: ['--port', String(link.port), '--token', link.token], mcpHttp: { port: link.httpPort, token: link.token }, autoApprove: settings.autoApprove });

// A button of a PC's row. It acts at once (no 저장), on exactly the connections the row stood for.
async function onPcAction(action, item) {
  const group = groups().find(entry => rowId(entry) === item);
  if (!group) throw new Error('PC 목록이 바뀌었습니다. 다시 눌러 주세요.');
  const ids = group.members.map(member => member.id), host = ids.find(id => id.startsWith('h:'));
  const apply = remotePcs => { settings = cleanSettings({ ...settings, remotePcs }); bus.setSettings(settings); persist(); };
  if (action === 'pc-on' || action === 'pc-off') {
    const on = action === 'pc-on';
    apply({ ...settings.remotePcs, ...Object.fromEntries(ids.map(id => [id, on])) });
    if (on) checkSoon(ids);
    return on ? '켰습니다. 그 PC에서도 이 PC가 켜져 있어야 합니다.' : '껐습니다.';
  }
  if (action === 'pc-forget') {
    if (ids.some(id => connected.has(id))) throw new Error('연결되어 있는 PC는 지울 수 없습니다. 쓰지 않으려면 끄세요.');
    for (const id of ids) { delete pcs[id]; delete pcScopes[id]; bus.forgetPc(id); }
    // An "off" is kept: a PC that was turned off must not come back switched on by itself when it connects again.
    apply(Object.fromEntries(Object.entries(settings.remotePcs).filter(([id, on]) => !ids.includes(id) || on === false)));
    return '목록에서 지웠습니다. 다시 연결되면 또 나옵니다.';
  }
  if (action === 'pc-check') {
    const result = await bus.checkPc(ids);
    if (result.state === 'not_connected') throw new Error('그 PC와 연결되어 있지 않습니다.');
    if (result.state === 'off') throw new Error('지금 이어진 연결에서는 꺼져 있습니다.');
    if (result.state === 'failed') throw new Error('그 PC로 보낼 수 없습니다. 목록에 적힌 방법을 확인하세요.');
    return result.back === 'ok' ? '두 PC 모두 서로에게 메시지를 보낼 수 있습니다.' : result.back === 'old' ? '이 PC에서 그 PC로 보낼 수 있습니다. 반대 방향은 확인하지 못했습니다.' : '이 PC에서는 보낼 수 있지만 그 PC에서는 보내지 못했습니다.';
  }
  if ((action === 'pc-retry' || action === 'pc-keep') && links && host) {
    await remoteAsk({ op: action === 'pc-retry' ? 'retry' : 'keep', peer: host }, 60_000);
    // Turning the link on is asking for messages with this PC: an earlier "off" is over.
    if (action === 'pc-keep') apply({ ...settings.remotePcs, ...Object.fromEntries(ids.map(id => [id, true])) });
    return action === 'pc-retry' ? '다시 연결하고 있습니다.' : '메시지 연결을 켰습니다. 원격 창을 닫아도 이어집니다.';
  }
  throw new Error('알 수 없는 작업입니다.');
}
function onAction({ id, action, values, item }) {
  const done = (ok, text) => toApp({ type: 'action-result', id, ok, ...(ok ? { message: text } : { error: text }) });
  if (/^pc-/.test(action)) { onPcAction(action, item).then(text => { publish(); done(true, text); }, error => { publish(); done(false, String(error?.message ?? error).slice(0, 300)); }); return; }
  try {
    if (action === 'save' || action === 'reset') {
      const before = settings.autoApprove;
      // The PCs are not part of the form: a reset must not turn a PC back on that the person turned off.
      settings = action === 'reset' ? cleanSettings({ remotePcs: settings.remotePcs }) : parseValues(values, settings);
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
  bus = createBus({ api, remote, files: inbox, settings, onChange: publishSoon, onHeard: id => checkSoon([id]) });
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
