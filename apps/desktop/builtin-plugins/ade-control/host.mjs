// ADE control host: the built-in plugin (it runs in the shared built-in process, shared-host.mjs). The MCP server each chat's agent runs (mcp.mjs) asks it over loopback; it checks that the
// caller is an open chat and does the work through a workspace session of the local server: the window's own commands (`ui/command`),
// settings (`settings/get`, `settings/patch`, app-internal for this plugin only), update checks, and feedback that MoonerADE shows the
// person before it is sent (`feedback/propose`, plugin API v3).
import net from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { COMMANDS, OPEN, TARGETS } from './commands.mjs';
import { chatOptions } from '../agent-options.mjs';
import { listenMcpHttp } from '../mcp-shared.mjs';
import { MCP } from './tools.mjs';
import { hostChannel } from '../host-channel.mjs';

const SESSION = 'control', MAX_REQUEST = 256 * 1024, SESSION_IDLE_MS = 15_000;
const io = hostChannel();
const toApp = io.send;
const log = (level, message) => toApp({ type: 'log', level, message });
const fail = (message, code = 'INVALID_INPUT') => Object.assign(new Error(message), { code });

const AGENTS = ['claude', 'codex'];

let link = null, server = null, httpServer = null, appVersion = '', apiId = 0, sessionOpen = false, idleTimer = null;
const pendingApi = new Map(), recent = [], notified = new Map();
const NOTIFY_MAX = 200, NOTIFY_PER_MINUTE = 3;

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
  // A step of a scheduler Command (docs/SCHEDULER.md) runs these tools without a chat: the local server confirms it signed that caller.
  if (self?.agent === 'scheduler' && typeof self.chatId === 'string' && typeof self.projectId === 'string') return api('sched/caller', { projectId: self.projectId, chatId: self.chatId, key: self.key });
  if (!self || !AGENTS.includes(self.agent) || typeof self.chatId !== 'string' || !self.chatId || typeof self.projectId !== 'string' || !self.projectId) throw fail('These tools only work inside an ADE chat tab.', 'NOT_A_CHAT');
  const peers = await api('chat/peers', { projectId: self.projectId, scope: 'project' });
  const me = Array.isArray(peers) ? peers.find(peer => peer.id === self.chatId && peer.projectId === self.projectId) : null;
  if (!me) throw fail('This chat is not open in ADE.', 'NOT_A_CHAT');
  return me;
}
const remember = (what, ok) => { recent.unshift({ at: Date.now(), what: what.slice(0, 80), ok }); recent.length = Math.min(recent.length, 10); publish(); };

// A short picture of the project's window: tabs, the focused pane, editor files, and chats that are working or waiting.
function layoutOf(snapshot) {
  const chats = new Map((snapshot?.chats ?? []).filter(chat => chat?.id).map(chat => [chat.id, chat.state ?? {}]));
  const leaves = (pane, out = []) => {
    if (!pane) return out;
    if (Array.isArray(pane.children)) pane.children.forEach(child => leaves(child, out));
    else {
      const chat = chats.get(pane.id);
      const status = chat?.status;
      const activeFile = pane.kind === 'editor' && typeof pane.active === 'string' && pane.active.startsWith('file:') ? pane.active.slice(5) : '';
      out.push({
        id: pane.id, kind: pane.kind ?? 'terminal', ...(pane.agent && { agent: pane.agent }),
        ...(pane.kind === 'editor' && { files: pane.tabs ?? [] }),
        ...(activeFile && { activeFile }),
        ...((status === 'attention' || (status === 'working' && chat.handoff === true)) && { asking: true }),
        ...((status === 'working' || (Array.isArray(chat?.liveTasks) && chat.liveTasks.length > 0)) && { working: true })
      });
    }
    return out;
  };
  const ui = snapshot?.ui ?? {};
  const focus = typeof ui.focus === 'string' ? ui.focus : '';
  const tabs = (ui.paneTabs ?? []).map(tab => ({ id: tab.id, title: tab.title ?? '', panes: leaves(tab.pane).map(pane => pane.id === focus ? { ...pane, focused: true } : pane) }));
  const focused = tabs.flatMap(tab => tab.panes).find(pane => pane.focused);
  return { activeTab: ui.activeTab ?? '', ...(focused && { focus: focused.id }), ...(focused?.activeFile && { activeFile: focused.activeFile }), tabs };
}
function containsTarget(snapshot, id) {
  const walk = pane => pane && (pane.id === id || (Array.isArray(pane.children) && pane.children.some(walk)));
  return (snapshot?.ui?.paneTabs ?? []).some(tab => tab?.id === id || walk(tab?.pane));
}
// A project-relative path. The server checks that the file exists; this only refuses a path that cannot be one.
function projectPath(value) {
  if (typeof value !== 'string') throw fail('Give a file path inside the project, like src/app.ts.');
  let file = value.trim();
  if (file.startsWith('file:')) file = file.slice(5);
  file = file.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!file || file.length > 8192 || file.includes('\0') || file.includes(':') || file.startsWith('/') || file.split('/').includes('..')) throw fail('Give a path inside the project, like src/app.ts.');
  return file;
}
function optionalCount(value, name) {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000) throw fail(`${name} must be a whole number from 1.`);
  return value;
}
function optionalTarget(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(value)) throw fail('target must be a tab or pane id from ade_state.');
  return value;
}
async function assertTarget(projectId, target) {
  if (!containsTarget(await api('snapshot', { projectId }), target)) throw fail('No tab or pane with that id. Call ade_state.');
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
      const extra = {};
      if (request.op === 'command') {
        const target = optionalTarget(args.target);
        if (args.title !== undefined && command !== 'renameTab') throw fail('title is only for renameTab.');
        if (args.title !== undefined && (typeof args.title !== 'string' || args.title.length > 200 || /[\u0000-\u001f]/.test(args.title))) throw fail('title must be at most 200 characters.');
        if (target) { await assertTarget(projectId, target); extra.target = target; }
        if (typeof args.title === 'string') extra.title = args.title;
        // A chat opened for the agent stays in the background, and may name its model and effort.
        const opening = /^(?:new|split)(claude|codex)$/.exec(command);
        if ((args.model !== undefined || args.effort !== undefined) && !opening) throw fail('model and effort are only for new<agent> and split<agent>.');
        if (opening) {
          const picked = chatOptions(opening[1], args);
          if (picked.error) throw fail(picked.error);
          Object.assign(extra, picked, { background: true });
        }
      }
      try { await api('ui/command', { projectId, command, ...extra }); remember(command, true); }
      catch (error) { remember(command, false); throw error; }
      return { done: command, note: 'Sent to the ADE window. Call ade_state to see the result.' };
    }
    case 'focus': {
      const target = optionalTarget(args.target);
      if (!target) throw fail('target is required: a tab id or a pane or chat id from ade_state.');
      await assertTarget(projectId, target);
      try { await api('ui/command', { projectId, command: 'focus', target }); remember('focus', true); }
      catch (error) { remember('focus', false); throw error; }
      return { done: 'focus', target, note: 'The tab is now shown to the user.' };
    }
    case 'open-file': {
      const file = projectPath(args.path);
      const line = optionalCount(args.line, 'line'), column = optionalCount(args.column, 'column');
      const target = optionalTarget(args.target);
      if (target) await assertTarget(projectId, target);
      try {
        const value = await api('ui/command', { projectId, command: 'openPath', path: file, ...(line && { line }), ...(column && { column }), ...(target && { target }) });
        remember(`파일 ${value?.path || file}`, true);
        return { done: 'openPath', path: value?.path || file, ...(line && { line }), ...(column && { column }), note: 'Opened in the ADE editor. A read-only window asks how to open it instead. Call ade_state to see it.' };
      } catch (error) { remember(`파일 ${file}`, false); throw error; }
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
    case 'restart': {
      // Installs the downloaded (or newest) release and restarts, or just restarts when there is nothing newer. No dialog: nobody may be at the PC.
      // The app refuses, and says why, when a restart would cut work off; terminals and chats are kept through it like an update restart.
      if (args.update !== undefined && typeof args.update !== 'boolean') throw fail('update must be true or false.');
      const from = appVersion;
      let result = null;
      try {
        if (args.update !== false) result = await api('app/update', { force: false }, 5 * 60_000);
      } catch (error) {
        if (error.code !== 'LATEST') { remember('재시작', false); throw error; }
      }
      try { result ??= await api('app/restart', {}); }
      catch (error) { remember('재시작', false); throw error; }
      if (result?.busy) {
        remember('재시작 보류', false);
        return { restarting: false, busy: true, reasons: result.reasons ?? '', note: 'Nothing was restarted: the work listed would be cut off. Wait for it to end and call again.' };
      }
      remember('재시작', true);
      return { restarting: true, from, to: result?.version ?? from, note: 'The app restarts in a few seconds; terminals and chats keep running. This tool server goes away briefly: call ade_state after about a minute, and appVersion shows the version that came up.' };
    }
    case 'feedback': {
      // MoonerADE shows it in a dialog and waits for the person, so this call may take a while.
      const value = await api('feedback/propose', { title: args.title, body: args.body, types: args.types }, 15 * 60_000);
      remember('피드백 제출', true);
      return { submitted: true, ...value };
    }
    case 'notify': {
      // An OS notification for something the agent needs the person to do or see now. The title is fixed (which chat asks), so the text cannot pose as the app.
      if (typeof args.message !== 'string') throw fail('message must be text.');
      const message = args.message.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
      if (!message || message.length > NOTIFY_MAX) throw fail(`message must be 1 to ${NOTIFY_MAX} characters.`);
      if (args.level !== undefined && args.level !== 'info' && args.level !== 'attention') throw fail("level must be 'info' or 'attention'.");
      const now = Date.now(), times = (notified.get(me.id) ?? []).filter(at => now - at < 60_000);
      if (times.length >= NOTIFY_PER_MINUTE) throw fail('Too many notifications from this chat. Say it in the chat instead.', 'RATE_LIMITED');
      notified.set(me.id, [...times, now]);
      const chat = (typeof me.title === 'string' && me.title.trim() ? me.title.trim() : me.agent).slice(0, 40);
      toApp({ type: 'notify', title: me.agent === 'scheduler' ? `스케줄러: ${chat}` : `${chat} 채팅이 기다립니다`, body: message, chat: me.id, projectId: me.projectId, ...args.level === 'attention' && { level: 'attention' } });
      remember('알림', true);
      return { done: 'notify', note: 'Shown as an OS notification on this PC. Keep going or wait; the person was told.' };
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
      { label: '사용법', value: '채팅의 에이전트에게 "오른쪽에 Codex 채팅 열어 줘", "테마를 바꿔 줘"처럼 말하세요. 보안에 관한 설정은 새 채팅의 권한 모드만 바꿀 수 있고, 피드백은 확인 창에서 제출을 눌러야 보내집니다.' },
      ...(recent.length ? recent.map(entry => ({ label: clock(entry.at), value: `${entry.what}${entry.ok ? '' : ' (실패)'}` })) : [{ label: '최근 작업', value: '아직 없습니다.' }])
    ]
  } });
}

async function start(init) {
  appVersion = typeof init.appVersion === 'string' ? init.appVersion : '';
  const saved = init.storage?.link;
  link = { port: Number.isInteger(saved?.port) ? saved.port : 0, httpPort: Number.isInteger(saved?.httpPort) ? saved.httpPort : 0, token: typeof saved?.token === 'string' && /^[0-9a-f]{48}$/.test(saved.token) ? saved.token : randomBytes(24).toString('hex') };
  server = await listen(link.port);
  link.port = server.address().port;
  httpServer = await listenMcpHttp({ definition: MCP, token: link.token, port: link.httpPort, ask: handle });
  link.httpPort = httpServer.address().port;
  toApp({ type: 'storage', value: { link } });
  publish();
  // Built in, so its tools run without a permission prompt; a person still confirms every feedback in MoonerADE's dialog.
  toApp({ type: 'terminal', mcpArgs: ['--port', String(link.port), '--token', link.token], mcpHttp: { port: link.httpPort, token: link.token }, autoApprove: true });
  toApp({ type: 'ready' });
}

io.onMessage(message => {
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'init') start(message).catch(error => { log('error', `ADE control failed to start: ${error.message}`); io.exit(1); });
  else if (message.type === 'workspace') onWorkspace(message);
  else if (message.type === 'shutdown') { server?.close(); httpServer?.close(); io.exit(0); }
});
