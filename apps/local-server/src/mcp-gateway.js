import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { listenMcpHttp } from '../../desktop/builtin-plugins/mcp-shared.mjs';
import { killAgentTree, stopAgentsOnExit, trackAgent } from './agent-tree.js';

// One process per plugin MCP server and project folder, shared by every chat there, instead of one per chat and agent session.
// A stdio MCP server is started by whoever uses it, so every chat used to start (and keep) its own copy of every plugin's server: a dozen chats meant dozens of
// idle Node processes. The gateway starts a server once, on the first call, speaks to it over stdio, and serves the chats over HTTP (/mcp/<name>); a server nobody
// has called for a while is stopped and starts again on the next call. The folder is part of the key because a stdio server runs in the folder of the agent that
// starts it, and servers do read it. The server has no chat of its own (no chat environment); it learns which chat a call comes from only through `_meta["ade/chat"]` of that call (see withChat).
//
// Every plugin stdio server goes through it, so chats share the server's memory (there is no per-server switch: one MCP process per folder is the rule). Not shared:
// a `chatOnly` server (it needs to know its chat, and a plugin that keeps per-chat state must say so with it) and terminals (they outlive the app).
// What the chats do not get through it, compared with their own stdio server: the server's progress notifications and requests to the client (sampling, roots),
// and a cancel (the call runs on); a call that stays silent for 30 minutes is ended with an error.
const IDLE_MS = 10 * 60_000, START_TIMEOUT_MS = 20_000, CALL_TIMEOUT_MS = 30 * 60_000, MAX_LINE = 8 * 1024 * 1024, MAX_RUNNERS = 32;
const NAME = /^[a-z][a-z0-9_]{1,39}$/;
const reply = (message, outcome) => message?.id === undefined ? null : { id: message.id, ...outcome };
const failure = (code, text) => ({ error: { code, message: text } });

// One stdio MCP server's process, started by the first call and stopped when idle (artifact-account.js runs its own with it).
export function createRunner({ name, spec, cwd, env, spawnProcess, idleMs, startTimeoutMs, callTimeoutMs, onEnd }) {
  let child = null, starting = null, init = null, next = 0, idle = null, stderr = '';
  const pending = new Map();
  const runner = { dead: false, lastUsed: Date.now() };
  const write = value => { try { child?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`); } catch { /* the exit handler ends the calls */ } };
  const endAll = text => { for (const item of pending.values()) { clearTimeout(item.timer); item.resolve(failure(-32603, text)); } pending.clear(); };
  // A stopped runner is never used again: the next call makes a new one (the gateway drops this one from its map in onEnd).
  const stop = () => {
    runner.dead = true;
    clearTimeout(idle); idle = null;
    const proc = child; child = null; starting = null; init = null;
    if (proc) killAgentTree(proc);
    endAll(`${name}: MCP 서버가 멈췄습니다.`);
    onEnd();
  };
  const armIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => { if (pending.size) armIdle(); else stop(); }, idleMs); idle.unref?.();
  };
  function onLine(line) {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object' || message.id === undefined) return; // its notifications (progress, list changes) have no chat to go to
    if (message.method === undefined) {
      const item = pending.get(message.id);
      if (item) { pending.delete(message.id); clearTimeout(item.timer); item.resolve(message.error ? { error: message.error } : { result: message.result }); }
    } else write({ id: message.id, error: { code: -32601, message: 'Not supported through the ADE gateway.' } }); // a request from the server (sampling, roots)
  }
  const send = (message, timeoutMs) => new Promise(resolve => {
    if (!child) { resolve(failure(-32603, `${name}: MCP 서버가 멈췄습니다.`)); return; }
    const id = ++next;
    // A call the server never answers must not hold its slot (and the idle stop) for good.
    const timer = setTimeout(() => { if (pending.delete(id)) resolve(failure(-32603, `${name}: MCP 서버가 ${Math.round(timeoutMs / 60_000)}분 동안 답하지 않았습니다.`)); }, timeoutMs); timer.unref?.();
    pending.set(id, { resolve, timer });
    write({ id, method: message.method, ...(message.params !== undefined && { params: message.params }) });
  });
  function begin() {
    const proc = spawnProcess(spec.command, spec.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    trackAgent(proc); stopAgentsOnExit();
    child = proc; stderr = '';
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    proc.stdout.on('data', chunk => {
      buffer += decoder.write(chunk);
      if (buffer.length > MAX_LINE) { stop(); return; }
      let at; while ((at = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1); if (line) onLine(line); }
    });
    proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1500); });
    proc.stdin.on('error', () => {});
    proc.on('error', () => { if (child === proc) stop(); });
    proc.on('exit', () => { if (child === proc) stop(); });
    return new Promise(resolve => {
      send({ method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mooner-ade-gateway', version: '1' } } }, startTimeoutMs).then(answer => {
        if (answer.error || child !== proc) { const text = answer.error?.message ?? 'stopped'; stop(); resolve(failure(-32603, `${name}: ${text}${stderr ? ` (${stderr.trim().slice(-300)})` : ''}`)); return; }
        init = answer.result; write({ method: 'notifications/initialized' }); runner.lastUsed = Date.now();
        armIdle(); // a session that initializes and never calls anything must not keep the process for good
        resolve(null);
      });
    });
  }
  // null when the server is up, else the error answer.
  async function ensure() {
    if (runner.dead) return failure(-32603, `${name}: MCP 서버가 멈췄습니다. 다시 시도하세요.`);
    if (init && child) return null;
    starting ??= begin().then(problem => { if (problem) starting = null; return problem; });
    return starting;
  }
  // Getters, not values: Object.assign would read them once.
  Object.defineProperties(runner, { init: { get: () => init }, busy: { get: () => pending.size > 0 } });
  return Object.assign(runner, {
    ensure,
    async call(message) {
      runner.lastUsed = Date.now();
      const problem = await ensure();
      if (problem) return reply(message, problem);
      clearTimeout(idle);
      const answer = await send(message, callTimeoutMs);
      runner.lastUsed = Date.now();
      if (!runner.dead) armIdle();
      return reply(message, answer);
    },
    stop
  });
}

export function createMcpGateway({ env = () => process.env, spawnProcess = spawn, idleMs = IDLE_MS, startTimeoutMs = START_TIMEOUT_MS, callTimeoutMs = CALL_TIMEOUT_MS, maxRunners = MAX_RUNNERS } = {}) {
  const specs = new Map(), runners = new Map();
  let server = null, link = null;
  const keyOf = (name, cwd) => `${name}\0${cwd}`;
  const specKey = spec => JSON.stringify([spec.command, spec.args]);
  async function workingFolder(cwd) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return '';
    return (await fs.stat(cwd).catch(() => null))?.isDirectory() ? cwd : '';
  }
  // The runner for a server and folder: a living one, or a new one. At the limit the one that has been idle the longest makes room.
  function runnerFor(name, spec, folder) {
    const key = keyOf(name, folder), existing = runners.get(key);
    if (existing && !existing.dead) return existing;
    if (runners.size >= maxRunners) {
      const oldest = [...runners.values()].filter(run => !run.busy).sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!oldest) return null;
      oldest.stop();
    }
    const run = createRunner({ name, spec, cwd: folder || undefined, env: env(), spawnProcess, idleMs, startTimeoutMs, callTimeoutMs, onEnd: () => { if (runners.get(key) === run) runners.delete(key); } });
    runners.set(key, run);
    return run;
  }
  // Which chat asked, as the server may read it from a tools/call: `params._meta["ade/chat"] = { id, projectId, agent }` (from the headers ADE wrote into that
  // chat's own MCP config). Whatever the caller put under that key is dropped first, so only ADE's value arrives.
  function withChat(message, self) {
    if (message.method !== 'tools/call' || !message.params || typeof message.params !== 'object') return message;
    const { 'ade/chat': _claimed, ...meta } = message.params._meta && typeof message.params._meta === 'object' ? message.params._meta : {};
    const chat = self?.chatId && self?.projectId ? { 'ade/chat': { id: self.chatId, projectId: self.projectId, ...(self.agent && { agent: self.agent }) } } : {};
    const merged = { ...meta, ...chat };
    const { _meta: _old, ...params } = message.params;
    return { ...message, params: Object.keys(merged).length ? { ...params, _meta: merged } : params };
  }
  async function route(message, { path: urlPath, cwd, self }) {
    const name = urlPath.split('/')[2] ?? '', spec = specs.get(name);
    if (message.id === undefined) return null;
    if (!spec) return reply(message, failure(-32601, 'Unknown MCP server.'));
    if (message.method === 'ping') return reply(message, { result: {} });
    const run = runnerFor(name, spec, await workingFolder(cwd));
    if (!run) return reply(message, failure(-32603, 'Too many MCP servers are running.'));
    if (message.method === 'initialize') {
      const problem = await run.ensure();
      return reply(message, problem ?? (run.init ? { result: run.init } : failure(-32603, `${name}: MCP 서버가 멈췄습니다. 다시 시도하세요.`)));
    }
    return run.call(withChat(message, self));
  }
  return {
    // Listens on the port and token of the last start (kept in `linkFile`) when they are free, so a chat that outlived the server still reaches it.
    async start({ linkFile = null } = {}) {
      let saved = null;
      if (linkFile) try { saved = JSON.parse(await fs.readFile(linkFile, 'utf8')); } catch { /* first start */ }
      const token = /^[0-9a-f]{48}$/.test(saved?.token ?? '') ? saved.token : randomBytes(24).toString('hex');
      server = await listenMcpHttp({ token, port: Number.isInteger(saved?.port) ? saved.port : 0, route });
      server.unref();
      const port = server.address().port;
      link = { port, token };
      if (linkFile && (saved?.token !== token || saved?.port !== port)) await fs.writeFile(linkFile, JSON.stringify(link), { mode: 0o600 });
      return link;
    },
    // The servers that may be shared: [{ name, command, args }]. One whose command changed (a plugin update) stops; the next call starts the new one.
    sync(servers) {
      const next = new Map(servers.filter(item => NAME.test(item?.name ?? '') && typeof item.command === 'string' && Array.isArray(item.args)).map(item => [item.name, { command: item.command, args: [...item.args] }]));
      for (const [key, run] of [...runners]) {
        const name = key.split('\0')[0];
        if (!next.has(name) || specKey(next.get(name)) !== specKey(specs.get(name))) { runners.delete(key); run.stop(); }
      }
      specs.clear(); for (const [name, spec] of next) specs.set(name, spec);
    },
    // Every server is shared except a chat-only one and one that already speaks HTTP itself.
    shares: server => Boolean(link) && !server.chatOnly && !server.http && specs.has(server.name),
    http: name => link && { url: `http://127.0.0.1:${link.port}/mcp/${name}`, token: link.token },
    running: () => runners.size,
    close() { for (const run of [...runners.values()]) run.stop(); runners.clear(); server?.close(); server = null; link = null; }
  };
}
