// ADE control host: the built-in plugin process. The MCP server each chat's agent runs (mcp.mjs) asks it over loopback; it checks that the
// caller is an open chat and does the work through a workspace session of the local server: the window's own commands (`ui/command`),
// settings (`settings/get`, `settings/patch`, app-internal for this plugin only), update checks, and feedback that MoonerADE shows the
// person before it is sent (`feedback/propose`, plugin API v3).
import net from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { COMMANDS, OPEN, TARGETS } from './commands.mjs';

const SESSION = 'control', MAX_REQUEST = 256 * 1024, SESSION_IDLE_MS = 15_000;
const toApp = message => { if (process.send) process.send(message); };
const log = (level, message) => toApp({ type: 'log', level, message });
const fail = (message, code = 'INVALID_INPUT') => Object.assign(new Error(message), { code });

const AGENTS = ['claude', 'codex', 'cursor'];

let link = null, server = null, appVersion = '', apiId = 0, sessionOpen = false, idleTimer = null;
const pendingApi = new Map(), recent = [];

// ---- the local server ---------------------------------------------------------------------------------------------------
// Open only while in use (and a few seconds after): an open session counts as work in progress for the auto-updater.
function useSession() {
  if (!sessionOpen) { toApp({ type: 'workspace', op: 'open', session: SESSION, quiet: true }); sessionOpen = true; }
  clearTimeout(idleTimer);
  idleTimer = setTimeout(function close() {
    if (pendingApi.size) { idleTimer = setTimeout(close, 1000); idleTimer.unref?.(); return; }
    if (sessionOpen) { toApp({ type: 'workspace', op: 'close', session: SESSION }); sessionOpen = false; }
  }, SESSION_IDLE_MS);
  idleTimer.unref?.();
}
function api(action, input = {}, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    useSession();
    const id = ++apiId, timer = setTimeout(() => { pendingApi.delete(id); reject(fail('MoonerADE did not answer in time.', 'TIMEOUT')); }, timeoutMs);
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
    else pending.reject(fail(message.error?.message ?? 'MoonerADE refused the request.', message.error?.code ?? 'FAILED'));
  } else if (message.op === 'closed' || message.op === 'reset') {
    sessionOpen = false;
    for (const pending of pendingApi.values()) { clearTimeout(pending.timer); pending.reject(fail('MoonerADE restarted. Try again.', 'SERVER_RESET')); }
    pendingApi.clear();
  }
}

// ---- what the agents' MCP servers ask --------------------------------------------------------------------------------
// The MCP server says which chat it serves (ADE_CHAT_* in its environment); it must be an open chat, and its project is where commands go.
async function chatOf(self) {
  if (!self || !AGENTS.includes(self.agent) || typeof self.chatId !== 'string' || !self.chatId || typeof self.projectId !== 'string' || !self.projectId) throw fail('These tools only work inside an ADE chat tab.', 'NOT_A_CHAT');
  const peers = await api('chat/peers', { projectId: self.projectId, scope: 'project' });
  const me = Array.isArray(peers) ? peers.find(peer => peer.id === self.chatId && peer.projectId === self.projectId) : null;
  if (!me) throw fail('This chat is not open in ADE.', 'NOT_A_CHAT');
  return me;
}
const remember = (what, ok) => { recent.unshift({ at: Date.now(), what: what.slice(0, 80), ok }); recent.length = Math.min(recent.length, 10); publish(); };

// A short picture of the project's window: tabs and what each pane holds.
function layoutOf(snapshot) {
  const leaves = (pane, out = []) => { if (!pane) return out; if (Array.isArray(pane.children)) pane.children.forEach(child => leaves(child, out)); else out.push({ id: pane.id, kind: pane.kind ?? 'terminal', ...(pane.agent && { agent: pane.agent }), ...(pane.kind === 'editor' && { files: pane.tabs ?? [] }) }); return out; };
  const ui = snapshot?.ui ?? {};
  return { activeTab: ui.activeTab ?? '', tabs: (ui.paneTabs ?? []).map(tab => ({ id: tab.id, title: tab.title ?? '', panes: leaves(tab.pane) })) };
}
async function updates() {
  const settle = promise => promise.then(value => value, error => ({ error: error.message }));
  const [app, plugins, ...agents] = await Promise.all([settle(api('app/update-status')), settle(api('plugins/update-status')), ...AGENTS.map(agent => settle(api('agent/update-check', { agent })))]);
  return { app, agents: Object.fromEntries(AGENTS.map((agent, index) => [agent, agents[index]])), plugins };
}

async function handle(request) {
  const me = await chatOf(request.self), projectId = me.projectId;
  const args = request.args && typeof request.args === 'object' ? request.args : {};
  switch (request.op) {
    case 'state': {
      const [snapshot, app] = await Promise.all([api('snapshot', { projectId }), api('app/state').catch(() => null)]);
      const layout = layoutOf(snapshot);
      return { appVersion, project: { id: projectId, root: snapshot?.root ?? '' }, openProjects: (app?.openProjects ?? []).map(item => item.root), window: layout, you: { chat: me.id, tab: layout.tabs.find(tab => tab.panes.some(pane => pane.id === me.id))?.id, agent: me.agent, title: me.title } };
    }
    case 'command': case 'open': {
      const command = request.op === 'open' ? (OPEN[args.target] ?? (TARGETS.includes(args.target) ? args.target : null)) : (COMMANDS.includes(args.command) ? args.command : null);
      if (!command) throw fail(`Unknown ${request.op === 'open' ? 'target' : 'command'}. Use one from the tool's list.`);
      try { await api('ui/command', { projectId, command }); remember(command, true); }
      catch (error) { remember(command, false); throw error; }
      return { done: command, note: 'Sent to the ADE window. Call ade_state to see the result.' };
    }
    case 'settings-get': {
      const { settings, locked } = await api('settings/get');
      const keys = Array.isArray(args.keys) && args.keys.length ? args.keys.filter(key => typeof key === 'string') : null;
      return { settings: keys ? Object.fromEntries(keys.filter(key => Object.hasOwn(settings, key)).map(key => [key, settings[key]])) : settings, locked };
    }
    case 'settings-set': {
      const result = await api('settings/patch', { settings: args.settings }).catch(error => { remember(`설정 ${Object.keys(args.settings ?? {}).join(', ')}`, false); throw error; });
      remember(`설정 ${Object.keys(result.changed).join(', ')}`, true);
      return result;
    }
    case 'updates': return updates();
    case 'feedback': {
      // MoonerADE shows it in a dialog and waits for the person, so this call may take a while.
      const value = await api('feedback/propose', { title: args.title, body: args.body, types: args.types }, 15 * 60_000);
      remember('피드백 제출', true);
      return { submitted: true, ...value };
    }
    default: throw fail('Unknown request.');
  }
}
const sameToken = (given, wanted) => typeof given === 'string' && given.length === wanted.length && timingSafeEqual(Buffer.from(given), Buffer.from(wanted));
function onConnection(socket) {
  let buffer = '', answered = false;
  socket.setEncoding('utf8'); socket.setTimeout(20 * 60_000, () => socket.destroy());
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
// The port and token stay the same across restarts, so chats started earlier keep reaching the host; another program on the port makes a new one.
function listen(port) {
  return new Promise((resolve, reject) => {
    const candidate = net.createServer(onConnection);
    candidate.once('error', error => { if (port && error.code === 'EADDRINUSE') resolve(listen(0)); else reject(error); });
    candidate.listen(port, '127.0.0.1', () => { candidate.removeAllListeners('error'); candidate.on('error', () => {}); resolve(candidate); });
  });
}

// ---- the settings page ---------------------------------------------------------------------------------------------------
const clock = at => new Date(at).toTimeString().slice(0, 8);
function publish() {
  toApp({ type: 'view', view: {
    status: { tone: 'ok', text: '실행 중' },
    info: [
      { label: '사용법', value: '채팅의 에이전트에게 "오른쪽에 Codex 채팅 열어 줘", "테마를 바꿔 줘"처럼 말하세요. 권한과 보안에 관한 설정은 바꾸지 못하고, 피드백은 확인 창에서 제출을 눌러야 보내집니다.' },
      ...(recent.length ? recent.map(entry => ({ label: clock(entry.at), value: `${entry.what}${entry.ok ? '' : ' (실패)'}` })) : [{ label: '최근 작업', value: '아직 없습니다.' }])
    ]
  } });
}

async function start(init) {
  appVersion = typeof init.appVersion === 'string' ? init.appVersion : '';
  const saved = init.storage?.link;
  link = { port: Number.isInteger(saved?.port) ? saved.port : 0, token: typeof saved?.token === 'string' && /^[0-9a-f]{48}$/.test(saved.token) ? saved.token : randomBytes(24).toString('hex') };
  server = await listen(link.port);
  link.port = server.address().port;
  toApp({ type: 'storage', value: { link } });
  publish();
  // Built in, so its tools run without a permission prompt; a person still confirms every feedback in MoonerADE's dialog.
  toApp({ type: 'terminal', mcpArgs: ['--port', String(link.port), '--token', link.token], autoApprove: true });
  toApp({ type: 'ready' });
}

process.on('message', message => {
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'init') start(message).catch(error => { log('error', `ADE control failed to start: ${error.message}`); process.exit(1); });
  else if (message.type === 'workspace') onWorkspace(message);
  else if (message.type === 'shutdown') { server?.close(); process.exit(0); }
});
