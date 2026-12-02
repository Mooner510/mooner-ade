import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import { join, dirname, delimiter, resolve } from 'node:path';
import { mkdirSync, existsSync, rmSync } from 'node:fs';
import { agentDirs } from './agent-dirs.mjs';
import { createHubRoutes } from './hub-fake.mjs';
import { HERE, ROOT, MARKER, tmpRoot, mainDir, ensureSession } from './session-dirs.mjs';
export { HERE, ROOT };
// S: the session folder (env.json, screenshots, results). VERIFY_OUT picks an isolated one (tmp/ade-*); without it everything goes to the shared
// tmp/main, the one session every agent uses (`node scripts/verify/session.mjs status` shows which sessions run and who started them).
export const S = process.env.VERIFY_OUT ? resolve(process.env.VERIFY_OUT) : mainDir();
mkdirSync(join(S, 'shots'), { recursive: true });
export const WebSocket = createRequire(join(ROOT, 'apps/local-server/package.json'))('ws');
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export const bigPng = bytes => Buffer.concat([PNG1.subarray(0, PNG1.length - 12), Buffer.alloc(bytes), PNG1.subarray(PNG1.length - 12)]); // valid header, padded body

// The Hub as the app sees it: anonymous feedback (`mode`) and, on the same address, the plugin market (hub.plugins, scripts/verify/hub-fake.mjs;
// a script in another process drives it through /__test/*).
export async function fakeHub() {
  const requests = [], hub = { requests, mode: 'ok', retryAfter: undefined, plugins: createHubRoutes(), feedbackStatus: { on: false, all: null, items: {}, latestStable: undefined, asked: [] } };
  const server = http.createServer(async (req, res) => {
    // Feedback progress (docs/FEEDBACK_STATUS.md): off (404, like a Hub without the endpoint) until a script turns it on with POST /__test/feedback-status
    // { on, all?: {state, version?}, items?: { key: {state, version?} }, latestStable? }; `all` answers every key asked about.
    const status = hub.feedbackStatus, path = req.url.split('?')[0];
    if (req.method === 'POST' && path === '/__test/feedback-status') {
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      // Only the documented fields are taken over: never `asked` (the record of what the app asked) and never a prototype key.
      for (const name of ['on', 'all', 'items', 'latestStable']) if (Object.hasOwn(body, name)) status[name] = body[name];
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, asked: status.asked.length })); return;
    }
    if (req.method === 'GET' && path === '/v1/feedback/status') {
      const keys = (new URL(req.url, 'http://x').searchParams.get('keys') ?? '').split(',').filter(Boolean);
      status.asked.push({ keys, device: req.headers['x-ade-device'], at: Date.now() });
      if (!status.on) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'not_found' } })); return; }
      const items = {}; for (const key of keys) { const value = status.items[key] ?? status.all; if (value) items[key] = value; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ items, ...(status.latestStable && { latestStable: status.latestStable }) })); return;
    }
    if (await hub.plugins.handle(req, res)) return;
    const chunks = []; for await (const c of req) chunks.push(c);
    let meta = null, images = 0;
    try { const form = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: Buffer.concat(chunks) }).formData(); meta = JSON.parse(form.get('meta')); images = form.getAll('image').length; } catch {}
    requests.push({ url: req.url, device: req.headers['x-ade-device'], meta, images, at: Date.now() });
    const n = requests.length, answer = { ok: [201, { issueNumber: n, issueUrl: `https://github.com/o/r/issues/${n}` }], 429: [429, { error: { code: 'rate_limited', message: '천천히' } }], 503: [503, { error: { code: 'auth-unavailable' } }], 400: [400, { error: { code: 'bad-request', message: 'no' } }], 413: [413, {}], 502: [502, {}] }[hub.mode];
    res.writeHead(answer[0], { 'content-type': 'application/json', ...(hub.mode === '429' && hub.retryAfter && { 'retry-after': String(hub.retryAfter) }) }); res.end(JSON.stringify(answer[1]));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  hub.url = hub.plugins.url = `http://127.0.0.1:${server.address().port}`; hub.close = () => new Promise(r => server.close(r));
  return hub;
}

// A server of a checkout (`root`, default this one) in its own HOME/data dir; `claude` on PATH is the fake. Never touches the installed app.
// `dir`: a session folder to boot in and keep (start-ui: tmp/main or tmp/ade-*; its data, home and repo survive a restart, so saved keys and chats stay).
// Without it the server gets a tmp/run-* folder of its own, removed when this process exits.
// ponytail: an 'exit' hook, so a SIGKILL or an unhandled Ctrl-C still leaves the folder; `session.mjs prune` removes those.
const made = new Set(); process.on('exit', () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
export async function boot({ env = {}, data, home, repoFiles = true, minimalPath = false, dir, root = ROOT, port } = {}) {
  let temp;
  if (dir) temp = ensureSession(dir);
  else { await mkdir(tmpRoot(), { recursive: true }); temp = await realpath(await mkdtemp(join(tmpRoot(), 'run-'))); made.add(temp); await writeFile(join(temp, MARKER), JSON.stringify({ kind: 'run', pid: process.pid, createdAt: Date.now() })); }
  data ??= join(temp, 'data'); home ??= join(temp, 'home'); const repo = join(temp, 'repo');
  for (const d of [data, home, repo]) await mkdir(d, { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=v', '-c', 'user.email=v@example.invalid', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: repo, stdio: 'ignore' });
  if (repoFiles && !existsSync(join(repo, '.git'))) {
    git('init', '-q', '-b', 'main'); await mkdir(join(repo, 'src')); await writeFile(join(repo, 'a.txt'), 'hello\n'); await writeFile(join(repo, 'src/b.ts'), 'export const x = 1;\n'); await writeFile(join(repo, '.gitignore'), 'ignored.log\n');
    git('add', '.'); git('commit', '-q', '-m', 'init'); await writeFile(join(repo, 'untracked.md'), 'u\n'); await writeFile(join(repo, 'ignored.log'), 'i\n');
  }
  const log = join(temp, 'fake-claude.jsonl'), ctlFile = join(temp, 'ctl.json'); if (!dir || !existsSync(log)) await writeFile(log, ''); if (!dir || !existsSync(ctlFile)) await writeFile(ctlFile, '{}');
  // REAL_AGENTS=1: the real CLIs on PATH instead of the fake (still the temp HOME, so only an API key saved in Settings > AI 툴 can sign them in).
  const agents = process.env.AGENT_DIRS ? await agentDirs(temp) : null;
  // The fake comes from the checkout that is served when it has one: a session outlives the worktree that started it (`session.mjs use`), and a
  // PATH into a folder that is gone would quietly put the real CLI in the fake's place.
  const fakeBin = existsSync(join(root, 'scripts/verify/bin')) ? join(root, 'scripts/verify/bin') : join(HERE, 'bin');
  const PATH = minimalPath ? `${dirname(process.execPath)}:/usr/bin:/bin` : process.env.REAL_AGENTS || agents ? process.env.PATH : `${fakeBin}${delimiter}${process.env.PATH}`;
  const child = spawn(process.execPath, [join(root, 'apps/local-server/src/index.js')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    env: { ...process.env, HOME: agents ? process.env.HOME : home, USERPROFILE: agents ? process.env.USERPROFILE ?? process.env.HOME : home, ...agents?.dirs, PATH, FAKE_LOG: log, FAKE_CTL: ctlFile, ADE_DEV: '0', ADE_PORT: String(port ?? 0), ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '', ADE_HUB_URL: 'http://127.0.0.1:9', VERIFY_OUT: S, ...env } });
  let stderr = ''; child.stderr.on('data', c => { stderr += c; if (process.env.VERIFY_STDERR) process.stderr.write(c); }); // VERIFY_STDERR=1: pass the server's stderr through (debug logs)
  const line = await new Promise((resolve, reject) => { let out = ''; child.stdout.on('data', c => { out += c; if (/#token=\w+/.test(out)) resolve(out); }); child.once('exit', () => reject(new Error('server exited: ' + stderr))); setTimeout(() => reject(new Error('startup timeout')), 20000); });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line);
  const auth = await fetch(`${origin}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const rawOnce = (action, body = {}) => fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  // a server that refuses an oversized body closes that socket; the next request on the pooled socket may fail once, so retry once
  const raw = async (action, body = {}) => { try { return await rawOnce(action, body); } catch (e) { if (e.message === 'fetch failed') return rawOnce(action, body); throw e; } };
  const api = async (action, body = {}, expected = 200) => { const r = await raw(action, body); const v = await r.json().catch(() => null); if (r.status !== expected) throw new Error(`${action} -> ${r.status} (want ${expected}) ${JSON.stringify(v)}`); return v; };
  const status = async (action, body = {}) => { const r = await raw(action, body); return { status: r.status, body: await r.json().catch(() => null) }; };
  const project = await api('project/open', { path: repo });
  const call = (action, body = {}, expected) => api(action, { projectId: project.id, ...body }, expected);
  const callStatus = (action, body = {}) => status(action, { projectId: project.id, ...body });
  // On Windows kill('SIGTERM') ends only the server itself: the agent-bus host and anything else it started keep running, hold the temp folder
  // open (EPERM on removal) and keep the runner's pipes, so a `node --test` that booted one never exits. Take the whole tree down there.
  const killTree = () => {
    if (process.platform === 'win32') { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); return; } catch { /* already gone */ } }
    child.kill('SIGTERM');
  };
  const stop = async () => { if (child.exitCode === null) { const ex = new Promise(r => child.once('exit', r)); killTree(); await ex; } };
  const calls = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const setCtl = obj => writeFile(ctlFile, JSON.stringify(obj));
  return { temp, data, home, repo, agents, origin, token, cookie, api, raw, status, call, callStatus, projectId: project.id, stop, calls, setCtl, child, get stderr() { return stderr; }, chatDir: id => join(data, project.id, 'chat', id), feedbackDir: join(data, 'feedback') };
}
export async function until(fn, ms = 15000, step = 100) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(step); } throw new Error('until timeout' + (last instanceof Error ? ': ' + last.message : '')); }

const results = [];
export async function check(id, title, fn) {
  if (process.env.ONLY && !id.startsWith(process.env.ONLY)) return;
  const t0 = Date.now();
  try { const note = await fn(); results.push({ id, title, ok: true, note: note ?? '' }); console.log(`PASS ${id} ${title}${note ? ' — ' + note : ''}`); }
  catch (e) { results.push({ id, title, ok: false, note: String(e.message ?? e).slice(0, 600) }); console.log(`FAIL ${id} ${title}\n     ${String(e.message ?? e).slice(0, 600)}`); }
}
export const getResults = () => results;
export const eq = (a, b, msg = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
export const ok = (v, msg = 'assertion') => { if (!v) throw new Error(msg); };
