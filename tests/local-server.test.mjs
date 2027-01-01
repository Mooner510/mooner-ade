import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, realpath, stat, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The Windows terminal shell is PowerShell, which only runs a quoted path through its call operator.
const runNode = `${process.platform === 'win32' ? '& ' : ''}"${process.execPath}"`;
const WebSocket = createRequire(new URL('../apps/local-server/package.json', import.meta.url))('ws');
const git = (cwd, ...args) => new Promise((resolve, reject) => spawn('git', args, { cwd, stdio: 'ignore' }).on('exit', code => code ? reject(new Error(`git ${args}`)) : resolve()));

async function boot(t, extraEnv = {}, { ipc = false, execArgs = [], seed = null } = {}) {
  const data = await mkdtemp(join(tmpdir(), 'ade-data-')), repo = await realpath(await mkdtemp(join(tmpdir(), 'ade-repo-')));
  await seed?.(data);
  // The CLIs' folders are its own: a server follows who is signed in there, and never the developer's.
  const child = spawn(process.execPath, [...execArgs, 'apps/local-server/src/index.js'], { env: { ...process.env, CLAUDE_CONFIG_DIR: join(data, 'cli-claude'), CODEX_HOME: join(data, 'cli-codex'), GROK_HOME: join(data, 'cli-grok'), ...extraEnv, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '' }, stdio: ['ignore', 'pipe', 'inherit', ...(ipc ? ['ipc'] : [])] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM'); await exited;
    }
    // Windows keeps a folder locked until the server's terminal shells have fully exited.
    const removal = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
    await rm(data, removal); await rm(repo, removal);
  });
  const line = await new Promise((resolve, reject) => { child.stdout.once('data', chunk => resolve(String(chunk))); child.once('exit', () => reject(new Error('server exited'))); });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line);
  const auth = await fetch(`${origin}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const api = async (action, body = {}, expected = 200) => {
    const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value;
  };
  await git(repo, 'init', '-q', '-b', 'main');
  // A global core.autocrlf (Windows default) would check files out with CRLF and make content assertions machine-dependent.
  await git(repo, 'config', 'core.autocrlf', 'false');
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  await writeFile(join(repo, 'a.txt'), 'hello world\nHello again\n');
  await mkdir(join(repo, 'src'));
  await writeFile(join(repo, 'src', 'b.ts'), 'export const x = 1;\n');
  await git(repo, 'add', '.');
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'files');
  const project = await api('project/open', { path: repo });
  return { origin, cookie, api, repo, data, child, projectId: project.id, call: (action, body, expected) => api(action, { projectId: project.id, ...body }, expected) };
}

test('WakaTime accepts explicit local and remote activity, while file reads never enqueue it', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'ade-wakatime-api-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const log = join(fixture, 'cli.jsonl');
  const preload = `
    import fs from 'node:fs';
    import childProcess from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename } from 'node:path';
    import { PassThrough } from 'node:stream';
    const isWakaTime = file => /^wakatime-cli(?:\\.exe)?$/.test(basename(file));
    const { existsSync } = fs, { execFile } = childProcess;
    fs.existsSync = file => (typeof file === 'string' && isWakaTime(file)) || existsSync(file);
    childProcess.execFile = (file, ...params) => {
      if (!isWakaTime(file)) return execFile(file, ...params);
      const [args, , callback] = params;
      const stdin = new PassThrough();
      let input = '';
      stdin.setEncoding('utf8');
      stdin.on('data', chunk => { input += chunk; });
      stdin.on('end', () => {
        fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input }) + '\\n');
        callback(null, '');
      });
      return { stdin };
    };
    syncBuiltinESMExports();
  `;
  const url = `data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`;
  const { api, call, child, repo, projectId } = await boot(t, {}, { ipc: true, execArgs: ['--import', url] });
  await api('app/state', { state: { version: 1, openProjects: [{ id: projectId, root: repo }], activeProjectId: projectId, settings: { wakatime: true } } });
  await call('files/read', { path: 'src/b.ts' });
  await writeFile(join(repo, 'src', 'b.ts'), 'updated externally');
  await call('files/read', { path: 'src/b.ts' });
  await call('wakatime/activity', { kind: 'save', path: 'src/../a.txt' }, 400);
  await call('wakatime/activity', { kind: 'save', path: 'a.txt' });

  const address = { type: 'plugin/workspace', plugin: 'phone-link', device: true, apiVersion: 3, generation: 'test', session: 'test' };
  const response = new Promise(resolve => {
    const receive = message => {
      if (message.op !== 'api-result' || message.id !== 42) return;
      child.off('message', receive);
      resolve(message);
    };
    child.on('message', receive);
    child.send({ ...address, op: 'open' });
    child.send({ ...address, op: 'api', id: 42, action: 'wakatime/activity', input: { projectId, kind: 'file', path: 'src/b.ts' } });
  });
  assert.equal((await response).ok, true);

  const exited = new Promise(resolve => child.once('exit', resolve));
  child.send({ type: 'shutdown' });
  await exited;
  const cli = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(cli.length, 1);
  assert.equal(cli[0].args[1], join(repo, 'src', 'b.ts'));
  assert.ok(!cli[0].args.includes('--write'));
  const [saved] = JSON.parse(cli[0].input);
  assert.equal(saved.entity, join(repo, 'a.txt'));
  assert.equal(saved.is_write, true);
});

test('chat/send passes a large pasted log to the CLI by temporary file, then deletes it at shutdown', { skip: process.platform === 'win32' }, async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'ade-chat-text-api-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const bin = join(tmp, 'bin'), log = join(tmp, 'prompt');
  const fake = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
  const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
  await mkdir(bin);
  await writeFile(join(bin, 'codex'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fake)} "$@"\n`, { mode: 0o700 });
  const { call, child } = await boot(t, { PATH: `${bin}${delimiter}${process.env.PATH}`, CODEX_HOME: join(tmp, 'config'), FAKE_CHAT_PROMPT_LOG: log }, { ipc: true });
  const id = 'pasted-log', text = `\n${'[console-api] 요청 "본문"\n'.repeat(12_000)}\n`;
  await call('chat/open', { id, agent: 'codex' });
  await call('chat/send', { id, text });
  const prompt = await readFile(log, 'utf8');
  const [, file] = /\[\[file:([^\]]+)\]\]/.exec(prompt);
  assert.ok(prompt.length < 1000);
  assert.equal(await readFile(file, 'utf8'), text);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const replay = await call('chat/open', { id, agent: 'codex' });
  assert.equal(replay.events.find(event => event.kind === 'user').text, prompt);
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.send({ type: 'shutdown', keep: false, clearChatText: true }); await exited;
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test('the app is told to keep the PC awake only while an agent works; a chat the plan limit stopped is resumed and found by its words', { skip: process.platform === 'win32' }, async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'ade-keep-awake-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const bin = join(tmp, 'bin'), fake = fileURLToPath(new URL('./fixtures/fake-claude-plan-limit.mjs', import.meta.url));
  const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
  await mkdir(bin);
  await writeFile(join(bin, 'claude'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fake)} "$@"\n`, { mode: 0o700 });
  const { api, call, child, repo, projectId } = await boot(t, { PATH: `${bin}${delimiter}${process.env.PATH}` }, { ipc: true });
  const told = []; child.on('message', message => { if (message?.type === 'keep-awake') told.push(message.on); });
  // Saving the settings makes the server look at once, instead of at its next 10 s tick.
  const look = settings => api('app/state', { state: { version: 1, openProjects: [{ id: projectId, root: repo }], activeProjectId: projectId, settings } });
  const until = async (check, what) => { for (let i = 0; i < 300; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 20)); } assert.fail(what); };
  const status = async () => (await call('chat/open', { id: 'awake', agent: 'claude' })).state;
  await call('chat/open', { id: 'awake', agent: 'claude' });
  await look({}); assert.deepEqual(told, []);
  await call('chat/send', { id: 'awake', text: 'hang 잠자기 이야기' });
  await look({}); await until(() => told.length === 1, 'not told'); assert.deepEqual(told, [true]);
  await look({ keepAwake: false }); await until(() => told.length === 2, 'the setting did not let go'); assert.equal(told[1], false);
  await look({}); await until(() => told.length === 3, 'not told again');
  await until(async () => (await status()).status === 'idle', 'the turn did not end');
  await look({}); await until(() => told.length === 4, 'still awake after the turn'); assert.equal(told[3], false);

  await call('chat/send', { id: 'awake', text: 'limit now' });
  await until(async () => (await status()).limitWait, 'no wait');
  assert.deepEqual(await call('chat/limit-resume', { id: 'awake', on: true }), { ok: true });
  assert.equal((await status()).limitWait.on, true);
  await call('chat/limit-resume', { id: 'awake' }, 400); await call('chat/limit-resume', { id: 'none', on: true }, 404);
  await call('chat/limit-resume', { id: 'awake', now: true });
  await until(async () => (await status()).status === 'idle', 'not resumed'); assert.equal((await status()).limitWait, null);
  const { results, partial } = await call('chat/search', { agent: 'claude', query: '잠자기 이야기' });
  assert.equal(partial, false); assert.deepEqual(results.map(item => [item.id, item.by, item.snippet]), [['awake', 'user', 'hang 잠자기 이야기']]);
  assert.deepEqual((await call('chat/search', { agent: 'claude', query: '잠자기 이야기', exclude: 'awake' })).results, []);
});

test('chat API preserves agent identity and rejects unsupported Grok Build settings and a new Cursor chat', async t => {
  const { call } = await boot(t);
  await call('chat/sessions', { agent: 'invalid' }, 400);
  await call('chat/open', { id: 'chat-cursor-new', agent: 'cursor' }, 400);
  await call('chat/sessions', { agent: 'cursor' }, 400);
  for (const agent of ['claude', 'codex', 'grok']) {
    const opened = await call('chat/open', { id: `chat-${agent}`, agent });
    assert.equal(opened.agent, agent); assert.equal(opened.state.agent, agent);
    if (agent !== 'claude') {
      const stats = await call('chat/stats', { id: `chat-${agent}` });
      assert.equal(stats.source, 'ade'); assert.equal(stats.tokensAvailable, false); assert.equal(stats.cost, null);
    }
    assert.deepEqual(await call('chat/sessions', { agent }), []);
    assert.equal(opened.state.capabilities.branch, agent !== 'grok');
    await call('chat/open', { id: `chat-${agent}`, agent: agent === 'claude' ? 'codex' : 'claude' }, 400);
    if (agent === 'grok') {
      await call('chat/set', { id: `chat-${agent}`, addDirs: [] }, 409);
      await call('chat/set', { id: `chat-${agent}`, permissionMode: 'bypassPermissions' }, 400);
    }
    await call('chat/close', { id: `chat-${agent}` });
    const restored = await call('chat/open', { id: `chat-${agent}`, agent });
    assert.equal(restored.agent, agent);
    await call('chat/close', { id: `chat-${agent}`, forget: true });
  }
});

test('chat media serves files from the chat workspace with authentication and byte ranges', async t => {
  const { call, cookie, origin, projectId, repo, data } = await boot(t);
  const chatId = 'media', image = '미리보기 #1.PNG', bytes = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);
  await call('chat/open', { id: chatId, path: 'src' });
  await writeFile(join(repo, 'src', image), bytes);
  await writeFile(join(repo, 'src', 'movie.webm'), bytes);
  await writeFile(join(repo, 'private.png'), bytes);
  const url = (path, chat = chatId) => `${origin}/chat-media?${new URLSearchParams({ projectId, chatId: chat, path })}`;
  const get = (path, options = {}) => fetch(url(path), { ...options, headers: { Cookie: cookie, ...options.headers } });

  assert.equal((await fetch(url(image))).status, 401);
  assert.equal((await fetch(url(image, 'unknown'), { headers: { Cookie: cookie } })).status, 404);
  const preview = await get(image);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.equal(preview.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), bytes);
  assert.equal((await get(join(repo, 'src', image), { method: 'HEAD' })).headers.get('content-length'), String(bytes.length));

  for (const [range, start, end] of [['bytes=2-4', 2, 4], ['bytes=5-', 5, 7], ['bytes=-3', 5, 7], ['bytes=6-99', 6, 7]]) {
    const result = await get('movie.webm', { headers: { Range: range } });
    assert.equal(result.status, 206);
    assert.equal(result.headers.get('content-type'), 'video/webm');
    assert.equal(result.headers.get('content-range'), `bytes ${start}-${end}/${bytes.length}`);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes.subarray(start, end + 1));
  }
  const invalidRange = await get('movie.webm', { headers: { Range: 'bytes=100-' } });
  assert.equal(invalidRange.status, 416);
  assert.equal(invalidRange.headers.get('content-range'), 'bytes */8');
  assert.equal((await get('b.ts')).status, 415);
  // The chat's own capture folder (ADE_MEDIA_DIR) is readable by absolute path; nothing else outside the work folder is.
  const captures = join(data, (await readdir(data, { recursive: true })).find(entry => entry.endsWith(join('chat', chatId, 'media'))));
  await writeFile(join(captures, 'shot.png'), bytes);
  await writeFile(join(captures, 'notes.txt'), bytes);
  assert.deepEqual(Buffer.from(await (await get(join(captures, 'shot.png'))).arrayBuffer()), bytes);
  assert.equal((await get(join(captures, 'notes.txt'))).status, 415);
  assert.equal((await get(join(captures, '..', 'media', 'shot.png'))).status, 200, 'a normalised path inside the folder is the same file');
  assert.equal((await get(`${captures}/../x.png`)).status, 400, 'no way out of the folder with ..');
  assert.equal((await get(join(captures, '..', '..', 'other', 'media', 'shot.png'))).status, 400, 'another chat\'s folder is outside');
  // A chat that is not open: its captures only, by its own id.
  await call('chat/close', { id: chatId });
  assert.deepEqual(Buffer.from(await (await get(join(captures, 'shot.png'))).arrayBuffer()), bytes, 'a closed chat still shows its captures');
  assert.equal((await get(join(captures, 'notes.txt'))).status, 415);
  for (const [path, chat = chatId] of [[image], [join(repo, 'src', image)], [join(captures, '..', 'meta.json')], [join(captures, 'shot.png'), 'unknown']]) {
    assert.equal((await fetch(url(path, chat), { headers: { Cookie: cookie } })).status, 404, `a closed chat reads nothing else: ${path}`);
  }
  assert.equal((await fetch(url(join(captures, 'shot.png'), '../media'), { headers: { Cookie: cookie } })).status, 400);
  assert.equal((await fetch(`${origin}/chat-media?${new URLSearchParams({ projectId: '../x', chatId, path: join(captures, 'shot.png') })}`, { headers: { Cookie: cookie } })).status, 404);
  await call('chat/open', { id: chatId, path: 'src' });
  const missing = await get('missing.png');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.message, '미디어 파일이 없습니다.', 'the reason shown in the chat must not carry the ENOENT path');
  for (const outside of ['../private.png', join(repo, 'private.png'), '/tmp/shot.png']) {
    const result = await get(outside);
    assert.equal(result.status, 400);
    assert.match((await result.json()).error.message, /작업 폴더 밖/);
  }
  if (process.platform !== 'win32') {
    await writeFile(join(data, 'outside.png'), bytes);
    await symlink(join(data, 'outside.png'), join(repo, 'src', 'link.png'));
    assert.equal((await get('link.png')).status, 400);
  }
});

test('project media serves picture files of the project to the editor viewer, and only those', async t => {
  const { cookie, origin, projectId, repo, data } = await boot(t);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>');
  await writeFile(join(repo, 'src', 'logo.SVG'), svg);
  await writeFile(join(repo, 'photo.jpeg'), Buffer.from([255, 216, 255]));
  const get = (path, id = projectId, headers = { Cookie: cookie }) => fetch(`${origin}/project-media?${new URLSearchParams({ projectId: id, path })}`, { headers });
  assert.equal((await get('photo.jpeg', projectId, {})).status, 401);
  assert.equal((await get('photo.jpeg', 'unknown')).status, 404);
  const photo = await get('photo.jpeg');
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  const logo = await get('src/logo.SVG');
  assert.equal(logo.headers.get('content-type'), 'image/svg+xml');
  assert.match(logo.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(Buffer.from(await logo.arrayBuffer()), svg);
  assert.equal((await get('src/b.ts')).status, 415);
  assert.equal((await get('missing.png')).status, 404);
  assert.equal((await get('../outside.png')).status, 400);
  if (process.platform !== 'win32') {
    await writeFile(join(data, 'outside.png'), svg);
    await symlink(join(data, 'outside.png'), join(repo, 'link.png'));
    assert.equal((await get('link.png')).status, 400);
  }
});

test('a new chat starts with the mode last picked in the project, and with the default model and effort whatever was picked in other chats', async t => {
  const { call } = await boot(t);
  const defaults = { permissionMode: 'plan' }, opened = async id => { let { state } = await call('chat/open', { id, agent: 'claude', defaults }); for (let left = 50; left && !state.model; left--) { await new Promise(resolve => setTimeout(resolve, 50)); ({ state } = await call('chat/open', { id, agent: 'claude' })); } return state; };
  assert.equal((await call('chat/open', { id: 'a', agent: 'claude', defaults })).state.permissionMode, 'plan');
  await call('agent-settings/set', { agent: 'claude', values: { model: 'haiku', effort: 'low' } });
  await call('chat/set', { id: 'a', permissionMode: 'auto' });
  await call('chat/set', { id: 'a', model: 'opus' });
  await call('chat/set', { id: 'a', effort: 'high' });
  const b = await opened('b');
  assert.deepEqual([b.permissionMode, b.model, b.effort], ['auto', 'haiku', 'low']);
  await call('chat/set', { id: 'b', model: 'sonnet' }); // an effort belongs to its model: this one has none saved
  let effort; for (let left = 50; left && effort !== null; left--) { ({ effort } = (await call('chat/open', { id: 'b', agent: 'claude' })).state); await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.equal(effort, null);
  const c = await opened('c');
  assert.deepEqual([c.permissionMode, c.model, c.effort], ['auto', 'haiku', 'low']);
  assert.deepEqual([(await opened('a')).model, (await opened('b')).model], ['opus', 'sonnet'], 'each chat keeps its own');
  assert.equal((await call('chat/open', { id: 'd', agent: 'codex', defaults })).state.permissionMode, 'plan', 'per agent');
});

test('a new chat also starts in the bypass mode, sandbox and network last set in the project, and Bypass defaults require a saved setting', async t => {
  const { call } = await boot(t);
  const bypass = { permissionMode: 'bypassPermissions' };
  assert.notEqual((await call('chat/open', { id: 'x', agent: 'claude', defaults: bypass })).state.permissionMode, 'bypassPermissions', 'a request alone cannot select Bypass');
  const appState = await call('app/state');
  await call('app/state', { state: { ...appState, settings: { ...appState.settings, chatDefaultPermission: 'bypassPermissions' } } });
  for (const agent of ['claude', 'codex']) {
    assert.equal((await call('chat/open', { id: `saved-${agent}`, agent, defaults: bypass })).state.permissionMode, 'bypassPermissions');
  }
  assert.notEqual((await call('chat/open', { id: 'x', agent: 'claude', defaults: bypass })).state.permissionMode, 'bypassPermissions', 'an open chat keeps its mode');
  await call('app/state', { state: appState });
  await call('chat/set', { id: 'x', permissionMode: 'bypassPermissions' });
  assert.equal((await call('chat/open', { id: 'y', agent: 'claude', defaults: { permissionMode: 'auto' } })).state.permissionMode, 'bypassPermissions', 'the last pick was bypass');
  assert.equal((await call('chat/open', { id: 'y2', agent: 'codex', defaults: { permissionMode: 'auto' } })).state.permissionMode, 'auto', 'per agent');
  await call('chat/set', { id: 'y', permissionMode: 'auto' });
  assert.equal((await call('chat/open', { id: 'z', agent: 'claude', defaults: { permissionMode: 'plan' } })).state.permissionMode, 'auto', 'a later pick replaces bypass');
  await call('chat/set', { id: 'y2', permissionMode: 'bypassPermissions' });
  await call('chat/set', { id: 'y2', sandbox: 'workspace-write', network: true });
  const codex = (await call('chat/open', { id: 'w', agent: 'codex', defaults: { permissionMode: 'auto' } })).state;
  assert.deepEqual([codex.permissionMode, codex.sandbox, codex.network], ['bypassPermissions', 'workspace-write', true]);
  await call('chat/set', { id: 'w', sandbox: null, network: false });
  const follow = (await call('chat/open', { id: 'v', agent: 'codex', defaults: {} })).state;
  assert.deepEqual([follow.sandbox, follow.network], [null, false], 'following the mode clears the remembered sandbox');
});

test('terminal restore keeps concurrent provider sessions separate and sends legacy terminals to the picker', async t => {
  const { call, data, projectId } = await boot(t);
  if (!(await call('readiness')).pty.installed) return t.skip('node-pty unavailable');
  const sessions = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  for (const agent of ['claude', 'codex']) {
    for (const sessionId of sessions) {
      const original = await call('terminal/open', { agent });
      const directory = join(data, projectId, 'terminal-sessions', original.id);
      if (agent === 'claude') await writeFile(join(directory, 'session.json'), JSON.stringify({ agent, sessionId }));
      else await writeFile(join(directory, 'codex-tui.log'), `2026-10-20T00:00:00Z  INFO session_loop{thread_id=${sessionId}}: codex_core::session: new\n`);
      await call('terminal/close', { id: original.id });
      const restored = await call('terminal/open', { agent, restoreId: original.id });
      assert.match(restored.command, new RegExp(agent === 'claude' ? `^claude --resume ${sessionId}(?: |$)` : `^codex resume ${sessionId}(?: |$)`));
      await call('terminal/close', { id: restored.id });
    }
    const legacy = await call('terminal/open', { agent, restoreId: 'old-terminal' });
    assert.match(legacy.command, agent === 'claude' ? /^claude --resume(?: |$)/ : /^codex resume(?: |$)/);
    assert.doesNotMatch(legacy.command, /--continue|--last/);
    await call('terminal/close', { id: legacy.id });
  }
  await call('terminal/open', { agent: 'other' }, 400);
  await call('terminal/open', { agent: 'claude', restoreId: '../escape' }, 400);
  await call('terminal/open', { restoreId: 'old-terminal' }, 400);
});

test('manually typed CLIs record separate sessions through the real PTY startup functions', { skip: process.platform === 'win32' }, async t => {
  const { call, repo, origin, cookie, projectId } = await boot(t);
  if (!(await call('readiness')).pty.installed) return t.skip('node-pty unavailable');
  const bin = join(repo, 'bin'), fixture = join(repo, 'session-cli.mjs');
  await mkdir(bin);
  await writeFile(fixture, `import {readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
const [agent, sessionId, ...args] = process.argv.slice(2);
if (agent === 'claude') {
  const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'));
  const result = spawnSync(settings.hooks.SessionStart[0].hooks[0].command, {shell:true,input:JSON.stringify({hook_event_name:'SessionStart',session_id:sessionId})});
  if(result.status) throw new Error(String(result.stderr));
} else {
  const root = args[args.indexOf('-c') + 1].slice('log_dir='.length);
  writeFileSync(path.join(root, 'codex-tui.log'), '2026-10-20T00:00:00Z  INFO session_loop{thread_id='+sessionId+'}: codex_core::session: new\\n');
}
console.log('session-ready-'+sessionId);
setInterval(()=>{}, 1000);
`);
  const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
  for (const agent of ['claude', 'codex']) await writeFile(join(bin, agent), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} ${agent} "$ADE_TEST_SESSION" "$@"\n`, { mode: 0o700 });
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } }), messages = [];
  t.after(() => ws.close());
  ws.on('message', raw => messages.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'subscribe', projectId }));
  const until = async predicate => {
    const end = Date.now() + 10000;
    while (Date.now() < end) {
      if (messages.some(predicate)) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error('manual CLI session timeout');
  };
  for (const agent of ['claude', 'codex']) for (const sessionId of ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']) {
    const terminal = await call('terminal/open');
    await until(message => message.type === 'terminal' && message.id === terminal.id);
    ws.send(JSON.stringify({ type: 'terminal/input', projectId, id: terminal.id, data: `export PATH=${quote(bin)}:"$PATH" ADE_TEST_SESSION=${sessionId}; ${agent}\r` }));
    await until(message => message.type === 'terminal' && message.id === terminal.id && message.data.includes(`session-ready-${sessionId}`));
    await call('terminal/close', { id: terminal.id });
    const restored = await call('terminal/open', { agent, restoreId: terminal.id });
    assert.match(restored.command, new RegExp(`${agent === 'claude' ? '--resume' : 'resume'} ${sessionId}(?: |$)`));
    await call('terminal/close', { id: restored.id });
  }
});

test('terminal to Codex chat can move an idle conversation and asks for confirmation if its status is unknown', { skip: process.platform === 'win32' }, async t => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'ade-codex-switch-')), bin = join(fixtureRoot, 'bin'), cli = join(fixtureRoot, '@openai/codex/bin/codex.js');
  await mkdir(bin); await mkdir(join(fixtureRoot, '@openai/codex/bin'), { recursive: true });
  const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
  await writeFile(cli, `import {writeFileSync} from 'node:fs';
import path from 'node:path'; import {randomUUID} from 'node:crypto'; import readline from 'node:readline';
const args=process.argv.slice(2);
if(args.includes('app-server')) readline.createInterface({input:process.stdin}).on('line',line=>{
 const raw=JSON.parse(line), p=raw.params??{}; if(raw.id===undefined)return;
 const result=raw.method==='initialize'?{}:raw.method==='thread/read'?{thread:{id:p.threadId,cwd:process.cwd(),turns:[{id:'native-turn',status:'completed',items:[{type:'userMessage',content:[{type:'text',text:'native question'}]},{type:'agentMessage',id:'native-answer',text:'native answer'}]}]}}:null;
 if(result===null)throw new Error('unexpected model or session write'); process.stdout.write(JSON.stringify({id:raw.id,result})+'\\n');
});
else {const root=args[args.indexOf('-c')+1].slice('log_dir='.length),id=randomUUID();
writeFileSync(path.join(root,'codex-tui.log'),'2026-11-17T00:00:00Z INFO session_loop{thread_id='+id+'}: codex_core::session: new\\n');
writeFileSync(path.join(root,'pid'),String(process.pid));
if(process.env.ADE_TEST_CODEX_IDLE==='1') process.stdout.write(${JSON.stringify('\x1b]7501;state=idle:app=codex\x1b\\')});
console.log('switch-ready'); setInterval(()=>{},1000);}
`);
  await writeFile(join(bin, 'codex'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(cli)} "$@"\n`, { mode: 0o700 });
  const ctx = await boot(t, { PATH: `${bin}:${process.env.PATH}`, CODEX_HOME: join(fixtureRoot, 'config') });
  t.after(() => rm(fixtureRoot, { recursive: true, force: true }));
  if (!(await ctx.call('readiness')).pty.installed) return t.skip('node-pty unavailable');
  const ws = new WebSocket(`${ctx.origin.replace('http', 'ws')}/ws`, { headers: { Origin: ctx.origin, Cookie: ctx.cookie } }), messages = [];
  t.after(() => ws.close());
  ws.on('message', raw => messages.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'subscribe', projectId: ctx.projectId }));
  const terminals = [];
  for (let n = 0; n < 2; n++) {
    const terminal = await ctx.call('terminal/open', { agent: 'codex' }); terminals.push(terminal);
    ws.send(JSON.stringify({ type: 'terminal/input', projectId: ctx.projectId, id: terminal.id, data: `export PATH=${quote(bin)}:"$PATH" ADE_TEST_CODEX_IDLE=${n === 0 ? 1 : 0}; ${terminal.command}\r` }));
    let ready = false;
    for (let i = 0; i < 400; i++) { if (messages.some(item => item.type === 'terminal' && item.id === terminal.id && item.data.includes('switch-ready'))) { ready = true; break; } await new Promise(resolve => setTimeout(resolve, 25)); }
    assert.equal(ready, true);
  }
  const before = await ctx.call('terminal/session', { id: terminals[0].id, agent: 'codex' });
  assert.ok(before.sessionId);
  const refused = await ctx.call('terminal/to-chat', { id: terminals[0].id, newId: 'continued' }, 409);
  assert.equal(refused.error.code, 'CHAT_SWITCH_UNSAFE');
  const switched = await ctx.call('terminal/to-chat', { id: terminals[0].id, newId: 'continued', tryIdle: true });
  assert.equal(switched.agent, 'codex');
  const chat = await ctx.call('chat/open', { id: 'continued', agent: 'codex' });
  assert.equal(chat.state.sessionId, before.sessionId);
  assert.ok(chat.events.some(event => event.kind === 'user' && event.text === 'native question'));
  assert.ok(chat.events.some(event => event.uuid === 'native-answer' && event.turnId === 'native-turn'));
  const sibling = await ctx.call('terminal/session', { id: terminals[1].id, agent: 'codex' });
  assert.ok(sibling.sessionId); assert.notEqual(sibling.sessionId, before.sessionId);
  const confirmation = await ctx.call('terminal/to-chat', { id: terminals[1].id, newId: 'second', tryIdle: true }, 409);
  assert.equal(confirmation.error.code, 'CHAT_SWITCH_CONFIRM_STOP');
  const state = await ctx.call('snapshot');
  assert.equal(state.terminals.some(item => item.id === terminals[1].id && !item.exited), true);
  await ctx.call('terminal/close', { id: terminals[1].id });
});

test('server requires auth and rejects foreign origins', async t => {
  const { origin } = await boot(t);
  const noAuth = await fetch(`${origin}/api/recent`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: '{}' });
  assert.equal(noAuth.status, 401);
  const foreign = await fetch(`${origin}/api/recent`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' });
  assert.equal(foreign.status, 403);
});

test('recent: removal persists without deleting files or closing projects', async t => {
  const { api, call, repo, projectId } = await boot(t);
  const other = await api('project/open', { path: join(repo, 'src') });
  const state = { openProjects: [{ id: projectId, root: repo }], activeProjectId: projectId, settings: null };
  await api('app/state', { state });
  await api('recent/pin', { root: repo, pinned: true });
  const before = await api('recent');
  for (const root of [undefined, '', 42]) await api('recent/remove', { root }, 400);
  assert.deepEqual(await api('recent'), before);
  const remaining = before.filter(item => item.root !== repo);
  assert.deepEqual(await api('recent/remove', { root: repo }), remaining);
  assert.deepEqual(await api('recent'), remaining);
  assert.ok(remaining.some(item => item.id === other.id));
  assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'hello world\nHello again\n');
  assert.deepEqual(await api('app/state'), { version: 1, ...state });
  assert.deepEqual(await api('recent/remove', { root: repo }), remaining);
  await api('project/close', { projectId });
  await api('project/open', { path: repo });
  assert.ok((await api('recent')).some(item => item.root === repo));
});

test('project/create makes an empty folder, optionally a git repository, and opens it', async t => {
  const { api } = await boot(t);
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'ade-new-')));
  t.after(() => rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}));
  for (const name of [undefined, '', '..', 'a/b', 'bad name']) await api('project/create', { name, parent }, 400);
  await api('project/create', { name: 'x' }, 400);
  const plain = await api('project/create', { name: 'plain', parent });
  assert.equal(plain.root, join(parent, 'plain'));
  await assert.rejects(stat(join(parent, 'plain', '.git')));
  const repo = await api('project/create', { name: 'with-git', parent, git: true });
  assert.equal(repo.root, join(parent, 'with-git'));
  assert.ok((await stat(join(parent, 'with-git', '.git'))).isDirectory());
  // An existing empty folder is reused; one with content is never touched.
  await mkdir(join(parent, 'empty'));
  assert.equal((await api('project/create', { name: 'empty', parent })).root, join(parent, 'empty'));
  await mkdir(join(parent, 'taken')); await writeFile(join(parent, 'taken', 'keep.txt'), 'keep');
  assert.equal((await api('project/create', { name: 'taken', parent, git: true }, 400)).error.code, 'TARGET_EXISTS');
  assert.equal(await readFile(join(parent, 'taken', 'keep.txt'), 'utf8'), 'keep');
  await assert.rejects(stat(join(parent, 'taken', '.git')));
  const recent = await api('recent');
  for (const root of [plain.root, repo.root]) assert.ok(recent.some(item => item.root === root));
});

test('endpoints of removed features stay gone', async t => {
  const { call } = await boot(t);
  for (const action of ['files/save', 'files/search', 'git/discard', 'git/stage', 'git/commit', 'run/start', 'conversation/create', 'approval', 'agents/catalog']) await call(action, {}, 404);
});

test('project file editor endpoints compare the revision before writing', async t => {
  const { call, repo } = await boot(t);
  const path = 'src/b.ts';
  assert.deepEqual(await call('files/directory', { path: 'src' }), { entries: [{ name: 'b.ts', folder: false }] });
  const { file } = await call('files/read', { path });
  assert.equal(file.content, 'export const x = 1;\n');
  await writeFile(join(repo, path), 'external\n');
  const result = await call('files/write', { path, revision: file.revision, content: 'ADE\n' });
  assert.equal(result.conflict, true);
  assert.equal(result.file.content, 'external\n');
  assert.equal(await readFile(join(repo, path), 'utf8'), 'external\n');
  assert.equal((await call('files/write', { path, revision: result.file.revision, content: 'ADE\n' })).conflict, false);
  assert.equal(await readFile(join(repo, path), 'utf8'), 'ADE\n');
  const projectTreeExpanded = ['.', 'src'];
  await call('ui', { ui: { gitRepositoryId: '', activeTab: '', focus: '', rightVisible: false, paneTabs: [], projectTreeExpanded } });
  assert.deepEqual((await call('snapshot')).ui.projectTreeExpanded, projectTreeExpanded);
});

test('the editor HTTP endpoints can round-trip a document above the former size limits', async t => {
  const { call, repo } = await boot(t);
  const path = 'large.txt', original = 'A'.repeat(14 * 1024 * 1024);
  await writeFile(join(repo, path), original);
  const { file } = await call('files/read', { path });
  assert.ok(file.content === original);
  const edited = `edited\n${original}`;
  const result = await call('files/write', { path, content: edited, revision: file.revision });
  assert.equal(result.conflict, false);
  assert.ok(result.file.content === edited);
  assert.ok(await readFile(join(repo, path), 'utf8') === edited);
});

test('git: a repository-configured core.fsmonitor command never runs during status', async t => {
  const { call, repo } = await boot(t);
  const marker = join(repo, '..', `fsmonitor-ran-${process.pid}`);
  await git(repo, 'config', 'core.fsmonitor', `touch ${marker}`);
  await call('git/status');
  await assert.rejects(stat(marker));
});

test('git: a repository hook never runs during ADE checkout', async t => {
  const { call, repo } = await boot(t);
  const marker = join(repo, '..', `hook-ran-${process.pid}`);
  await git(repo, 'branch', 'other');
  await writeFile(join(repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  await call('git/checkout', { branch: 'other' });
  await assert.rejects(stat(marker));
});

test('git: repository-configured filter and diff commands never run during status, log, commit diffs or checkout', async t => {
  const { call, repo } = await boot(t);
  const marker = join(repo, '..', `filter-ran-${process.pid}`);
  for (const key of ['filter.y.clean', 'filter.y.smudge', 'filter.y.process', 'diff.y.textconv', 'diff.y.command']) await git(repo, 'config', key, `touch ${marker}`);
  await writeFile(join(repo, '.gitattributes'), '* filter=y diff=y\n');
  await git(repo, 'branch', 'other');
  await writeFile(join(repo, 'a.txt'), 'changed\n');
  await call('git/status');
  const log = await call('git/log');
  await call('git/commit-details', { sha: log.head.sha });
  await call('git/commit-file', { sha: log.head.sha, path: 'a.txt' });
  await call('git/commit-file', { working: true, parent: log.head.sha, path: 'a.txt' });
  await writeFile(join(repo, 'a.txt'), 'hello world\nHello again\n');
  await call('git/checkout', { branch: 'other' });
  await assert.rejects(stat(marker));
});

test('git: status, log, commit diffs, operations, branches, checkout', async t => {
  const { call, repo } = await boot(t);
  await writeFile(join(repo, 'a.txt'), 'changed\n');
  await writeFile(join(repo, 'new.txt'), 'brand new\n');
  const status = await call('git/status');
  assert.deepEqual(status.changes.map(change => change.status).sort(), [' M', '??']);
  assert.equal(status.additions, 2);
  const log = await call('git/log');
  assert.deepEqual(log.commits.map(commit => commit.s), ['files', 'init']);
  assert.equal(log.head.branch, 'main');
  assert.deepEqual((await call('git/log', { signature: log.signature })).unchanged, true);
  const working = await call('git/commit-file', { working: true, parent: log.head.sha, path: 'a.txt' });
  assert.equal(working.original, 'hello world\nHello again\n'); assert.equal(working.modified, 'changed\n');
  // Against the working tree, a file git does not track yet is an added file too.
  assert.deepEqual((await call('git/compare', { from: log.head.sha })).files, [{ status: 'M', path: 'a.txt' }, { status: 'A', path: 'new.txt', untracked: true }]);
  assert.deepEqual((await call('git/commit-details', { sha: log.head.sha })).files.map(file => file.path).sort(), ['a.txt', 'src/b.ts']);
  assert.match((await call('git/patch', { shas: [log.head.sha] })).patch, /Subject: \[PATCH\] files/);
  await call('git/op', { op: 'branch-create', name: 'topic', from: log.head.sha, checkout: false });
  await call('git/op', { op: 'nope' }, 400);
  await call('git/op', { op: 'checkout', ref: 'refs/heads/../x' }, 400);
  await call('git/commit-details', { sha: '--output=/tmp/x' }, 400);
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-am', 'change');
  await git(repo, 'branch', 'feature');
  assert.deepEqual((await call('git/branches')).branches.sort(), ['feature', 'main', 'topic']);
  await call('git/checkout', { branch: 'feature' });
  assert.equal((await call('git/status')).branch, 'feature');
  await call('git/checkout', { branch: '--orphan' }, 400);
});

test('git: a reused status still follows git commands run outside ADE (they only touch .git, which the watcher ignores)', async t => {
  const { call, repo } = await boot(t);
  await writeFile(join(repo, 'a.txt'), 'changed\n');
  const end = Date.now() + 5000;
  let status;
  do { await new Promise(resolve => setTimeout(resolve, 200)); status = await call('git/status'); } while (status.clean && Date.now() < end);
  assert.deepEqual(status.changes.map(change => change.status), [' M']);
  assert.deepEqual((await call('git/status')).changes.map(change => change.status), [' M'], 'an unchanged project answers the same');
  await git(repo, 'add', 'a.txt');
  assert.deepEqual((await call('git/status')).changes.map(change => change.status), ['M '], 'staging is seen at once');
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'change');
  assert.equal((await call('git/status')).clean, true, 'a commit is seen at once');
  await git(repo, 'switch', '-q', '-c', 'other');
  assert.equal((await call('git/status')).branch, 'other', 'a branch switch is seen at once');
});

test('git: line counts follow further edits to a file that is already modified', async t => {
  const { call, repo } = await boot(t);
  await writeFile(join(repo, 'a.txt'), 'changed\n');
  assert.equal((await call('git/status')).additions, 1);
  // Same porcelain status (" M a.txt"); only the file watcher tells the server the counts are stale.
  await writeFile(join(repo, 'a.txt'), 'changed\nmore\nlines\n');
  const end = Date.now() + 5000;
  let status;
  do { await new Promise(resolve => setTimeout(resolve, 200)); status = await call('git/status'); } while (status.additions !== 3 && Date.now() < end);
  assert.equal(status.additions, 3);
});

test('websocket: terminal echo and resize validation', async t => {
  const { origin, cookie, call, projectId } = await boot(t);
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } });
  t.after(() => ws.close());
  const messages = [];
  ws.on('message', raw => messages.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'subscribe', projectId }));
  const until = async (predicate, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const found = messages.find(predicate); if (found) return found; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error('timeout'); };
  await until(message => message.type === 'snapshot');

  const readiness = await call('readiness');
  if (readiness.pty.installed) {
    const { id } = await call('terminal/open');
    ws.send(JSON.stringify({ type: 'terminal/resize', projectId, id, cols: 0, rows: 5 }));
    assert.equal((await until(message => message.type === 'error')).error.code, 'INVALID_INPUT');
    ws.send(JSON.stringify({ type: 'terminal/resize', projectId, id, cols: 100, rows: 30 }));
    ws.send(JSON.stringify({ type: 'terminal/input', projectId, id, data: process.platform === 'win32' ? 'echo ade-$(20+22)\r' : 'echo ade-$((20+22))\n' }));
    await until(message => message.type === 'terminal' && message.data.includes('ade-42'));
    ws.send(JSON.stringify({ type: 'terminal/input', projectId, id, data: 'exit\r' }));
    await until(message => message.type === 'terminal/exit' && message.id === id);
    assert.ok(!(await call('snapshot')).terminals.some(terminal => terminal.id === id));
    await call('terminal/close', { id });
    const closed = await call('terminal/open');
    await call('terminal/close', { id: closed.id });
    await until(message => message.type === 'terminal/exit' && message.id === closed.id);
    for (const terminalId of [id, closed.id]) {
      ws.send(JSON.stringify({ type: 'terminal/input', projectId, id: terminalId, data: 'late input' }));
      ws.send(JSON.stringify({ type: 'terminal/resize', projectId, id: terminalId, cols: 100, rows: 30 }));
    }
  } else t.diagnostic('node-pty unavailable; terminal checks skipped');

  assert.deepEqual(messages.filter(message => message.type === 'error').map(message => message.error.code), readiness.pty.installed ? ['INVALID_INPUT'] : []);
});

test('websocket: terminal agent processes survive replay, switch providers and clear on exit', async t => {
  const { origin, cookie, call, projectId, repo } = await boot(t);
  if (!(await call('readiness')).pty.installed) return t.skip('node-pty unavailable');
  const connect = async () => {
    const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } }), messages = [];
    t.after(() => ws.close());
    ws.on('message', raw => messages.push(JSON.parse(String(raw))));
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ type: 'subscribe', projectId }));
    const until = async predicate => {
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        const found = messages.find(predicate); if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('terminal agent event timeout');
    };
    return { ws, messages, until };
  };
  const { ws, messages, until } = await connect();
  const { id } = await call('terminal/open');
  await until(message => message.type === 'terminal' && message.id === id);
  const run = async (folder, name) => {
    const directory = join(repo, 'node_modules', folder);
    await mkdir(directory, { recursive: true });
    const script = join(directory, name);
    const app = folder.includes('claude-code') ? 'claude-code' : 'codex';
    await writeFile(script, `process.stdin.setRawMode(true); process.stdin.resume();
      process.stdout.write('\\x1b]7501;?\\x1b\\\\');
      let started = false, input = '';
      process.stdin.on('data', data => {
        input += data;
        if (input.includes('\\x03')) process.exit();
        if (!started && input.includes('\\x1b]7501;?\\x1b\\\\')) {
          started = true;
          process.stdout.write('\\x1b]7501;state=working:app=${app}\\x1b\\\\');
          process.stdout.write('redraw\\n'.repeat(40000));
        }
      });`);
    messages.length = 0;
    ws.send(JSON.stringify({ type: 'terminal/input', projectId, id, data: `${runNode} "${script}"\r` }));
  };
  await run('@anthropic-ai/claude-code', 'cli.js');
  await until(message => message.type === 'terminal/agent' && message.id === id && message.agent === 'claude');
  await until(message => message.type === 'terminal' && message.id === id && message.status?.state === 'working');
  const replay = await connect();
  await replay.until(message => message.type === 'terminal/agent' && message.id === id && message.agent === 'claude');
  const restored = await replay.until(message => message.type === 'terminal/replay' && message.id === id);
  assert.deepEqual(restored.status, { agent: 'claude', state: 'working' });
  assert.ok(!restored.data.includes('7501;state=working'), 'state survives even when its report has scrolled out of the replay buffer');
  messages.length = 0;
  ws.send(JSON.stringify({ type: 'terminal/input', projectId, id, data: '\x03' }));
  await until(message => message.type === 'terminal/agent' && message.id === id && message.agent === null);
  await until(message => message.type === 'terminal/status' && message.id === id && message.status === null);
  await run('@openai/codex/bin', 'codex.js');
  await until(message => message.type === 'terminal/agent' && message.id === id && message.agent === 'codex');
  await until(message => message.type === 'terminal' && message.id === id && message.status?.agent === 'codex' && message.status.state === 'working');
  await call('terminal/close', { id });
});

test('websocket: a client that names the output it holds gets only what came after, and terminals say when they were used', async t => {
  const { origin, cookie, call, api, projectId, repo } = await boot(t);
  if (!(await call('readiness')).pty.installed) return t.skip('node-pty unavailable');
  const connect = async since => {
    const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } }), messages = [];
    t.after(() => ws.close());
    ws.on('message', raw => messages.push(JSON.parse(String(raw))));
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ type: 'subscribe', projectId, ...(since && { since }) }));
    const until = async predicate => {
      const end = Date.now() + 15000;
      while (Date.now() < end) { const found = messages.find(predicate); if (found) return found; await new Promise(resolve => setTimeout(resolve, 30)); }
      throw new Error('delta replay timeout');
    };
    return { ws, messages, until };
  };
  const before = Date.now();
  const early = await connect();
  await early.until(message => message.type === 'snapshot');
  const { id } = await call('terminal/open');
  // Subscribed before the terminal existed: no replay, but the buffer is named so its output can be counted from 0.
  const named = await early.until(message => message.type === 'terminal/stream' && message.id === id);
  assert.equal(named.offset, 0);
  const first = await connect();
  await first.until(message => message.type === 'terminal' && message.id === id);
  first.ws.send(JSON.stringify({ type: 'terminal/input', projectId, id, data: 'echo first-marker\r' }));
  await first.until(message => message.type === 'terminal' && message.id === id && message.data.includes('first-marker'));
  await new Promise(resolve => setTimeout(resolve, 300));
  // What this client holds: the replay it got, then every chunk after it.
  const replay = first.messages.find(message => message.type === 'terminal/replay' && message.id === id);
  assert.equal(typeof replay.stream, 'string');
  assert.equal(replay.append, undefined);
  const held = { stream: replay.stream, offset: replay.offset + first.messages.filter(message => message.type === 'terminal' && message.id === id && message.sequence > replay.sequence).reduce((sum, message) => sum + message.data.length, 0) };
  const counted = early.messages.filter(message => message.type === 'terminal' && message.id === id).reduce((sum, message) => sum + message.data.length, 0);
  assert.deepEqual({ stream: named.stream, offset: counted }, held, 'counting from terminal/stream reaches the same offset');
  early.ws.close();
  const unchanged = await connect({ [id]: held });
  const same = await unchanged.until(message => message.type === 'terminal/replay' && message.id === id);
  assert.deepEqual([same.append, same.data, same.offset, same.stream], [true, '', held.offset, held.stream]);
  unchanged.ws.close();
  first.ws.send(JSON.stringify({ type: 'terminal/input', projectId, id, data: 'echo second-marker\r' }));
  await first.until(message => message.type === 'terminal' && message.id === id && message.data.includes('second-marker'));
  await new Promise(resolve => setTimeout(resolve, 300));
  const later = await connect({ [id]: held });
  const delta = await later.until(message => message.type === 'terminal/replay' && message.id === id);
  assert.equal(delta.append, true);
  assert.match(delta.data, /second-marker/);
  assert.equal(delta.offset, held.offset + delta.data.length);
  // Another buffer's offset, or one ahead of this buffer, gets the whole screen again; the delta is exactly its end.
  for (const since of [{ [id]: { ...held, stream: 'other' } }, { [id]: { ...held, offset: delta.offset + 10 } }, { [id]: 'junk' }]) {
    const full = await (await connect(since)).until(message => message.type === 'terminal/replay' && message.id === id);
    assert.equal(full.append, undefined);
    assert.match(full.data, /first-marker/);
    assert.ok(full.data.endsWith(delta.data) && full.data.length > delta.data.length);
  }
  const terminal = (await call('snapshot')).terminals.find(item => item.id === id);
  assert.ok(terminal.startedAt >= before && terminal.activeAt >= terminal.startedAt && terminal.inputAt >= terminal.startedAt, JSON.stringify(terminal));
  const recent = (await api('recent')).find(item => item.root === repo);
  assert.ok(recent.openedAt >= before - 60_000, JSON.stringify(recent));
  await call('terminal/close', { id });
});

test('terminal follow-up validates the live Claude process and output sequence, and acknowledges retries once', async t => {
  const { origin, cookie, call, projectId, repo } = await boot(t);
  if (!(await call('readiness')).pty.installed) return t.skip('node-pty unavailable');
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } }), messages = [];
  t.after(() => ws.close());
  ws.on('message', raw => messages.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'subscribe', projectId }));
  const until = async predicate => {
    const end = Date.now() + 10000;
    while (Date.now() < end) { if (messages.some(predicate)) return; await new Promise(resolve => setTimeout(resolve, 25)); }
    throw new Error('follow-up timeout');
  };
  const { id } = await call('terminal/open');
  await until(message => message.type === 'terminal' && message.id === id);
  const sequence = () => messages.filter(message => message.type === 'terminal' && message.id === id).at(-1).sequence;
  const request = { id, prompt: '후속 요청\nsecond line', requestId: 'follow-up-test', sequence: sequence() };
  assert.deepEqual(await call('terminal/follow-up', request), { accepted: false }); // Never type a queued command into the shell.
  await call('terminal/follow-up', { ...request, prompt: '\x1b[201~\rcommand' }, 400);
  const directory = join(repo, 'node_modules', '@anthropic-ai', 'claude-code');
  await mkdir(directory, { recursive: true });
  const script = join(directory, 'cli.js');
  await writeFile(script, `process.stdin.setRawMode(true);
    process.stdin.on('data', data => process.stdout.write('received:' + JSON.stringify(data.toString()) + '\\n'));
    console.log('fake-claude-ready');`);
  ws.send(JSON.stringify({ type: 'terminal/input', projectId, id, data: `${runNode} "${script}"\r` }));
  await until(message => message.type === 'terminal' && message.data.includes('fake-claude-ready'));
  assert.deepEqual(await call('terminal/follow-up', request), { accepted: false }); // Stale screen.
  request.sequence = sequence();
  assert.deepEqual(await call('terminal/follow-up', request), { accepted: true });
  await until(message => message.type === 'terminal' && message.data.includes('received:'));
  assert.deepEqual(await call('terminal/follow-up', request), { accepted: true }); // A lost HTTP reply must not submit twice.
  const output = messages.filter(message => message.type === 'terminal').map(message => message.data).join('');
  assert.equal(output.split('후속 요청').length - 1, 1);
  assert.ok(output.includes('\\u001b[200~후속 요청\\nsecond line\\u001b[201~\\r'));
  await call('terminal/close', { id });
});

test('multi-project: tagged fan-out, unsubscribe, close, app state', async t => {
  const { origin, cookie, api, call, projectId, repo, data } = await boot(t);
  const second = await realpath(await mkdtemp(join(tmpdir(), 'ade-repo2-')));
  // The server's directory watcher can still hold the folder on Windows; a leftover temp dir is harmless.
  t.after(() => rm(second, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}));
  await git(second, 'init', '-q', '-b', 'main');
  await git(second, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const other = await api('project/open', { path: second });
  assert.notEqual(other.id, projectId);
  assert.equal((await api('project/open', { path: repo })).id, projectId);

  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } });
  t.after(() => ws.close());
  const messages = [];
  ws.on('message', raw => messages.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const until = async (predicate, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const found = messages.find(predicate); if (found) return found; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error('timeout'); };
  for (const id of [projectId, other.id]) ws.send(JSON.stringify({ type: 'subscribe', projectId: id }));
  await until(m => m.type === 'snapshot' && m.projectId === projectId);
  await until(m => m.type === 'snapshot' && m.projectId === other.id);

  // Messages are tagged with their own project and never leak across projects.
  await writeFile(join(repo, 'n.txt'), 'x');
  await until(m => m.type === 'fs' && m.projectId === projectId && m.paths.includes('n.txt'));
  assert.ok(!messages.some(m => m.type === 'fs' && m.projectId === other.id));

  ws.send(JSON.stringify({ type: 'unsubscribe', projectId }));
  await new Promise(resolve => setTimeout(resolve, 200));
  messages.length = 0;
  await writeFile(join(repo, 'm.txt'), 'y');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.ok(!messages.some(m => m.type === 'fs'));

  const readiness = await api('readiness', { projectId: other.id });
  if (readiness.pty.installed) {
    await api('terminal/open', { projectId: other.id });
    assert.equal((await api('project/close', { projectId: other.id }, 409)).error.code, 'PROJECT_BUSY');
  }
  await api('project/close', { projectId: other.id, force: true });
  await api('snapshot', { projectId: other.id }, 404);
  await call('snapshot'); // the other project is unaffected
  assert.equal((await api('project/open', { path: second })).id, other.id); // lock was released, so it reopens
  await api('project/close', { projectId: other.id, force: true });
  // A crashed server's lock whose pid now belongs to an unrelated live process (Windows reuses pids) must not block reopening.
  const staleLock = join(data, other.id, 'server.lock'), old = new Date(Date.now() - 10 * 60 * 1000);
  await writeFile(staleLock, String(process.pid)); await utimes(staleLock, old, old);
  assert.equal((await api('project/open', { path: second })).id, other.id);

  const state = { openProjects: [{ id: projectId, root: repo }, { id: other.id, root: second }], activeProjectId: other.id, settings: { theme: 'light' } };
  await api('app/state', { state });
  assert.deepEqual(await api('app/state'), { version: 1, ...state });
  await api('app/state', { state: { ...state, activeProjectId: 'missing' } }, 400);

  // The status bar reads host load; it needs no open project.
  const system = await api('system/info');
  assert.ok(system.cpu >= 0 && system.cpu <= 100 && system.cores > 0);
  assert.ok(system.memory.total > 0 && system.memory.used > 0 && system.memory.used <= system.memory.total);
});

test('remote clone, sidebar changes and recent edits reach idle windows and survive a stale settings save', { timeout: 30_000 }, async t => {
  const seed = await realpath(await mkdtemp(join(tmpdir(), 'ade-clone-seed-')));
  t.after(() => rm(seed, { recursive: true, force: true }));
  await git(seed, 'init', '-q', '-b', 'main');
  await git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'fixture');
  const { origin, cookie, api, child, repo, projectId } = await boot(t, {
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${pathToFileURL(seed).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/fixture/sidebar.git'
  }, { ipc: true });
  const saved = { openProjects: [{ id: projectId, root: repo }], activeProjectId: projectId, settings: { theme: 'light' } };
  await api('app/state', { state: saved });

  const local = new WebSocket(origin.replace('http', 'ws') + '/ws', { headers: { Origin: origin, Cookie: cookie } });
  t.after(() => local.close());
  await new Promise((resolve, reject) => { local.once('open', resolve); local.once('error', reject); });
  const remote = session => ({ type: 'plugin/workspace', plugin: 'phone-link', device: true, apiVersion: 1, generation: 'sidebar-test', session });
  const writer = remote('writer'), viewer = remote('viewer');
  child.send({ ...writer, op: 'open' });
  child.send({ ...viewer, op: 'open', lazyOutput: true });
  let nextId = 0;
  const call = (address, action, input = {}) => new Promise(resolve => {
    const id = ++nextId;
    const receive = message => {
      if (message.op !== 'api-result' || message.id !== id) return;
      child.off('message', receive);
      resolve(message);
    };
    child.on('message', receive);
    child.send({ ...address, op: 'api', id, action, input });
  });
  const change = async run => {
    const localEvent = new Promise(resolve => {
      const receive = raw => {
        if (JSON.parse(String(raw)).type !== 'projects/changed') return;
        local.off('message', receive); resolve();
      };
      local.on('message', receive);
    });
    const remoteEvent = new Promise(resolve => {
      const receive = message => {
        if (message.session !== viewer.session || message.op !== 'message' || JSON.parse(message.text).type !== 'projects/changed') return;
        child.off('message', receive); resolve();
      };
      child.on('message', receive);
    });
    const result = await run();
    assert.equal(result.ok, true, JSON.stringify(result.error));
    await Promise.all([localEvent, remoteEvent]);
    return result.value;
  };
  await call(viewer, 'session/lazy', { on: true });
  const cloned = await change(() => call(writer, 'project/clone', { url: 'fixture/sidebar', parent: repo, name: 'cloned' }));
  const ids = async () => (await api('app/state')).openProjects.map(entry => entry.id);
  assert.deepEqual(await ids(), [projectId, cloned.id]);
  assert.ok((await api('recent')).some(entry => entry.id === cloned.id));

  await api('app/state', { preserveProjects: true, state: saved });
  assert.deepEqual(await ids(), [projectId, cloned.id]);
  await change(() => call(writer, 'project/sidebar', { projectId: cloned.id, op: 'move', targetId: projectId, after: false }));
  assert.deepEqual((await call(viewer, 'app/state')).value.openProjects.map(entry => entry.id), [cloned.id, projectId]);
  await change(() => call(writer, 'recent/pin', { root: cloned.root, pinned: true }));
  assert.equal((await call(viewer, 'recent')).value.find(entry => entry.id === cloned.id).pinned, true);
  await change(() => call(writer, 'project/sidebar', { projectId: cloned.id, op: 'hide' }));
  assert.deepEqual(await ids(), [projectId]);
  assert.equal((await call(writer, 'snapshot', { projectId: cloned.id })).ok, true, 'hiding keeps the workspace open on the server');
  assert.equal((await call(writer, 'project/open', { path: cloned.root, projectId: cloned.id, attach: true })).ok, true);
  assert.deepEqual(await ids(), [projectId], 'mounting a stale sidebar must not reopen a removed project');
  await change(() => call(writer, 'recent/remove', { root: cloned.root }));
  assert.ok(!(await call(viewer, 'recent')).value.some(entry => entry.id === cloned.id));
  await change(() => call(writer, 'project/open', { path: cloned.root }));
  assert.deepEqual(await ids(), [projectId, cloned.id]);
  assert.equal((await call(writer, 'app/state', { state: saved })).error.code, 'FORBIDDEN');
  assert.equal((await call(writer, 'project/close', { projectId: cloned.id, force: true })).error.code, 'FORBIDDEN');
});

test('access token is per process, never stored, and can be exchanged again', async t => {
  const data = await mkdtemp(join(tmpdir(), 'ade-token-'));
  t.after(() => rm(data, { recursive: true, force: true }));
  await writeFile(join(data, 'token'), 'a'.repeat(64)); // left by an older version
  const start = async () => {
    const child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
    const line = await new Promise((resolve, reject) => { child.stdout.once('data', chunk => resolve(String(chunk))); child.once('exit', () => reject(new Error('server exited'))); });
    const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line);
    const exchange = (value = token) => fetch(`${origin}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token: value }) });
    return { token, exchange, stop: async () => { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); } };
  };
  const first = await start();
  assert.equal((await first.exchange()).status, 200);
  assert.equal((await first.exchange()).status, 200); // a window reload exchanges it again
  await first.stop();
  const second = await start();
  t.after(second.stop);
  assert.notEqual(second.token, first.token);
  assert.equal((await second.exchange(first.token)).status, 401);
  assert.equal((await second.exchange()).status, 200);
  await assert.rejects(stat(join(data, 'token')));
});

test('a plugin chat may run in a git worktree of the project', async t => {
  const { call, repo } = await boot(t);
  const worktree = await realpath(await mkdtemp(join(tmpdir(), 'ade-wt-'))); await rm(worktree, { recursive: true });
  t.after(() => rm(worktree, { recursive: true, force: true }));
  await git(repo, 'worktree', 'add', '-q', '-b', 'feedback/t', worktree);
  const stranger = await realpath(await mkdtemp(join(tmpdir(), 'ade-other-'))); t.after(() => rm(stranger, { recursive: true, force: true }));
  await call('chat/open', { id: 'wt', agent: 'claude', path: worktree, show: true });
  assert.equal((await call('chat/peers')).find(chat => chat.id === 'wt').cwd, worktree);
  await call('ui', { ui: { gitRepositoryId: '', focus: '', activeTab: 'tab-1', rightVisible: false, paneTabs: [{ id: 'tab-1', title: 'Main', pane: { id: 'wt', kind: 'chat', agent: 'claude' } }] } });
  const peer = (await call('chat/peers')).find(chat => chat.id === 'wt');
  assert.deepEqual([peer.tabId, peer.tabTitle], ['tab-1', 'Main'], 'a chat tells which sidebar tab holds it');
  await call('chat/open', { id: 'out', agent: 'claude', path: stranger }, 400);
});

test('IDE paths resolve from the chat worktree or project and can be copied as absolute paths', async t => {
  const { call, repo } = await boot(t);
  const sibling = await realpath(await mkdtemp(join(tmpdir(), 'ade-ide-')));
  t.after(() => rm(sibling, { recursive: true, force: true }));
  const worktree = join(sibling, '.worktrees', 'feature');
  await git(repo, 'worktree', 'add', '-q', '-b', 'ide/feature', worktree);
  await call('chat/open', { id: 'feature', path: worktree });

  const inWorktree = join('src', 'b.ts');
  const target = join(worktree, inWorktree);
  const projectRelative = relative(repo, target);
  const chatId = 'feature';
  const opens = { browser: false, program: true }; // a source file: no browser, the system's own program for it
  assert.deepEqual(await call('ide/resolve', { path: inWorktree, chatId }), { path: target, open: opens });
  assert.deepEqual(await call('ide/resolve', { path: projectRelative, chatId }), { path: target, open: opens });
  assert.deepEqual(await call('ide/resolve', { path: target, chatId }), { path: target, open: opens });
  assert.deepEqual(await call('ide/resolve', { path: inWorktree }), { path: join(repo, inWorktree), open: opens });
  assert.deepEqual(await call('ide/resolve', { path: join(repo, inWorktree), editor: true }), {
    path: join(repo, inWorktree), open: opens, base: repo, editor: { file: 'src/b.ts' }
  });
  assert.deepEqual(await call('ide/resolve', { path: inWorktree, chatId, editor: true }), {
    path: target, open: opens, base: repo, editor: { folder: join(worktree, 'src'), file: 'b.ts', external: target }
  });
  // The window opens that outside file as a tab of this project: it reads and saves it by its absolute path; a path that is not the window's is still refused.
  const outside = await call('files/read', { path: target });
  assert.equal(typeof outside.file?.content, 'string', 'the window reads a file outside the project by its absolute path');
  const saved = await call('files/write', { path: target, revision: outside.file.revision, content: `${outside.file.content}// edited\n` });
  assert.equal(saved.conflict, false);
  assert.match(await readFile(target, 'utf8'), /\/\/ edited\n$/);
  await call('files/write', { path: target, revision: saved.file.revision, content: outside.file.content });
  await call('files/read', { path: join(worktree, '.git') }, 400);
  assert.deepEqual(await call('ide/resolve', { path: '.' }), { path: repo, open: { browser: false, program: false } }, 'a folder has no browser or default program entry');
  assert.deepEqual(await call('ide/resolve', { path: 'gone.html' }), { path: join(repo, 'gone.html'), open: { browser: false, program: false }, missing: true }, 'a file that is not there offers nothing and is marked missing');
  assert.deepEqual(await call('ide/resolve', { path: 'gone.html', editor: true }), { path: join(repo, 'gone.html'), open: { browser: false, program: false }, missing: true }, 'no "open in ADE" for it either');
  await call('ide/resolve', { path: '//server/share/file.txt', chatId }, 400);

  // Lookup of the editor happens after the file is found. Use an unavailable editor to avoid launching a GUI.
  const open = path => call('ide/open', { ide: 'test-missing-editor', path, chatId }, 404);
  for (const path of [projectRelative, target]) assert.match((await open(path)).error.message, /해당 편집기를 찾을 수 없습니다/);
  const missing = join(worktree, 'missing.sql');
  assert.equal((await open('missing.sql')).error.message, `파일을 찾을 수 없습니다: ${missing}`);
});

test('a chat keeps the account it started on; Settings only decides where new chats start; each chat switches on its own', async t => {
  const { call, api } = await boot(t, { ANTHROPIC_API_KEY: '' });
  const open = (id, extra = {}) => call('chat/open', { id, agent: 'claude', ...extra });
  const accountOf = async id => (await open(id)).state.account;
  await call('chat/open', { id: 'no-key', agent: 'claude', auth: 'key' }, 409); // no key is registered yet
  await call('chat/open', { id: 'bad', agent: 'claude', auth: 'nope' }, 400);
  await call('chat/open', { id: 'ghost', agent: 'claude', account: 'k_nothere' }, 404);
  const before = (await open('before')).state;
  assert.deepEqual([before.auth, before.apiKey, before.account], ['login', false, null], 'nobody is signed in and nothing is registered: no account to name');
  const a = await api('agent-accounts/add-key', { agent: 'claude', key: 'sk-ant-test-aaaaaaaaaaaaaaaaaaaa', label: '회사 키', makeDefault: true });
  const b = await api('agent-accounts/add-key', { agent: 'claude', key: 'sk-ant-test-bbbbbbbbbbbbbbbbbbbb' });
  await api('agent-accounts/add-key', { agent: 'claude', key: 'sk-ant-test-bbbbbbbbbbbbbbbbbbbb' }, 409); // the same key twice
  assert.equal(a.hint, '••••••••aaaa'); // only the last four characters ever reach the page
  const first = (await open('first')).state;
  assert.deepEqual([first.auth, first.apiKey, first.account.id, first.account.label], ['key', true, a.id, '회사 키']);
  // The setting for new chats moves to B: the open chats keep theirs, only the next new chat starts on B.
  await api('agent-accounts/default', { agent: 'claude', id: b.id });
  assert.equal((await accountOf('first')).id, a.id);
  assert.equal(await accountOf('before'), null, 'a paid key never takes over a chat that ran without one');
  assert.equal((await accountOf('second')).id, b.id);
  // A rename shows in the chat at once; nothing else changes.
  await api('agent-accounts/update', { agent: 'claude', id: a.id, label: '팀 키' });
  assert.deepEqual([(await accountOf('first')).id, (await accountOf('first')).label], [a.id, '팀 키']);
  // Each chat switches on its own; the older 'login' | 'key' names still work.
  await call('chat/set', { id: 'first', account: b.id });
  assert.equal((await accountOf('first')).id, b.id);
  assert.equal((await accountOf('second')).id, b.id);
  await call('chat/set', { id: 'first', auth: 'login' });
  assert.deepEqual([(await open('first')).state.auth, (await open('first')).state.apiKey, await accountOf('first')], ['login', false, null]);
  await call('chat/set', { id: 'first', account: a.id, model: 'haiku' }, 400); // alone, like the model
  await call('chat/set', { id: 'first', account: 'k_nothere' }, 404);
  await call('chat/set', { id: 'first', auth: 'nope' }, 400);
  await call('chat/open', { id: 'cx', agent: 'codex' });
  await call('chat/set', { id: 'cx', auth: 'key' }, 409); // no Codex key
  // Removing an account an open chat uses is refused unless forced; the chat then says so and never moves to another account by itself.
  await call('chat/set', { id: 'first', account: a.id });
  await api('agent-accounts/remove', { agent: 'claude', id: a.id }, 409);
  await api('agent-accounts/remove', { agent: 'claude', id: a.id, force: true });
  assert.deepEqual([(await accountOf('first')).id, (await accountOf('first')).kind], [a.id, 'missing']);
  const status = await api('agent-accounts/status');
  assert.deepEqual(status.agents.claude.accounts.map(item => item.id), [b.id]);
  assert.equal(status.agents.claude.defaultId, b.id);
  assert.equal(JSON.stringify(status).includes('bbbbbbbbbbbbbbbb'), false);
});

test('signing in with the CLI itself shows up as an account while the server runs, and chats start on it by name', { skip: process.platform === 'darwin' && 'Claude keeps its login in the keychain there' }, async t => {
  const cli = await mkdtemp(join(tmpdir(), 'ade-cli-')); t.after(() => rm(cli, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const signIn = async name => {
    await writeFile(join(cli, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `at-${name}`, refreshToken: `rt-${name}` } }));
    await writeFile(join(cli, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: `u-${name}`, organizationUuid: 'o', emailAddress: `${name}@example.com` } }));
  };
  const { call, api } = await boot(t, { CLAUDE_CONFIG_DIR: cli, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '' });
  const listed = async () => (await api('agent-accounts/status')).agents.claude;
  const early = (await call('chat/open', { id: 'early', agent: 'claude' })).state;
  assert.equal(early.account, null, 'nobody is signed in yet');
  await signIn('a');
  const first = await listed();
  assert.deepEqual(first.accounts.map(item => [item.kind, item.label]), [['claude-login', 'a@example.com']]);
  assert.equal(first.defaultId, first.accounts[0].id);
  assert.equal((await call('chat/open', { id: 'one', agent: 'claude' })).state.account.label, 'a@example.com');
  assert.equal((await call('chat/open', { id: 'early', agent: 'claude' })).state.account.id, first.accounts[0].id, 'the chat that waited for a sign-in is on it');
  // Another login in the CLI is another account; the chat keeps its own and says that it needs a sign-in (this server has no keychain to keep the login in).
  await signIn('b');
  const both = await listed();
  assert.deepEqual(both.accounts.map(item => [item.label, Boolean(item.signedOut)]), [['a@example.com', true], ['b@example.com', false]]);
  assert.equal(both.defaultId, both.accounts[1].id);
  const one = (await call('chat/open', { id: 'one', agent: 'claude' })).state.account;
  assert.deepEqual([one.id, one.signedOut], [first.accounts[0].id, true]);
  assert.equal(JSON.stringify(both).includes('rt-'), false);
  // Removed from the list, it is not added again, and the CLI stays signed in.
  await api('agent-accounts/remove', { agent: 'claude', id: both.accounts[1].id, force: true });
  assert.deepEqual((await listed()).accounts.map(item => item.label), ['a@example.com']);
  assert.match(await readFile(join(cli, '.credentials.json'), 'utf8'), /rt-b/);
});

test('choosing an account signs the CLI in as it, and the login that was there keeps its place among the accounts', { skip: process.platform === 'darwin' && 'Claude keeps its login in the keychain there' }, async t => {
  const cli = await mkdtemp(join(tmpdir(), 'ade-cli-')); t.after(() => rm(cli, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const login = async (dir, name) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `at-${name}`, refreshToken: `rt-${name}` } }));
    await writeFile(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: `u-${name}`, organizationUuid: 'o', emailAddress: `${name}@example.com` } }));
  };
  await login(cli, 'a');
  const { api, data } = await boot(t, { CLAUDE_CONFIG_DIR: cli, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '' }, { seed: async folder => {
    await login(join(folder, 'claude-homes', 'l_b'), 'b');
    await writeFile(join(folder, 'agent-accounts.json'), JSON.stringify({ version: 4, cacheTtl: 'auto', agents: { claude: { defaultId: null, accounts: [{ id: 'l_b', kind: 'claude-login', label: 'b@example.com', home: join(folder, 'claude-homes', 'l_b'), identity: { email: 'b@example.com', accountKey: 'u-b:o' } }] } }, plain: {} }));
  } });
  const refresh = async dir => JSON.parse(await readFile(join(dir, '.credentials.json'), 'utf8')).claudeAiOauth.refreshToken || null;
  const before = (await api('agent-accounts/status')).agents.claude, a = before.accounts.find(account => account.label === 'a@example.com');
  assert.equal(before.terminal.id, a.id);
  const chosen = (await api('agent-accounts/default', { agent: 'claude', id: 'l_b' })).agents.claude;
  assert.deepEqual([chosen.defaultId, chosen.terminal.id, chosen.terminal.note ?? null], ['l_b', 'l_b', null]);
  assert.equal(await refresh(cli), 'rt-b');
  assert.equal(JSON.parse(await readFile(join(cli, '.claude.json'), 'utf8')).oauthAccount.emailAddress, 'b@example.com');
  assert.equal(await refresh(join(data, 'claude-homes', a.id)), 'rt-a');
  assert.equal(await refresh(join(data, 'claude-homes', 'l_b')), null, 'one place renews a login');
  // An API key is for chats only: the CLI keeps its login, and the page is told why.
  const key = await api('agent-accounts/add-key', { agent: 'claude', key: 'sk-ant-test-aaaaaaaaaaaaaaaaaaaa' });
  const keyed = (await api('agent-accounts/default', { agent: 'claude', id: key.id })).agents.claude;
  assert.deepEqual([keyed.defaultId, keyed.terminal.id, keyed.terminal.code], [key.id, 'l_b', 'key']);
  // And back.
  const back = (await api('agent-accounts/default', { agent: 'claude', id: a.id })).agents.claude;
  assert.equal(back.terminal.id, a.id);
  assert.deepEqual([await refresh(cli), await refresh(join(data, 'claude-homes', 'l_b'))], ['rt-a', 'rt-b']);
  assert.equal(JSON.stringify(back).includes('rt-'), false);
});

test('the first start after the update: the default and the saved jobs that named the CLI login name its account', { skip: process.platform === 'darwin' && 'Claude keeps its login in the keychain there' }, async t => {
  const cli = await mkdtemp(join(tmpdir(), 'ade-cli-')); t.after(() => rm(cli, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  await writeFile(join(cli, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'at', refreshToken: 'rt' } }));
  await writeFile(join(cli, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u', organizationUuid: 'o', emailAddress: 'a@example.com' } }));
  const { api, data } = await boot(t, { CLAUDE_CONFIG_DIR: cli, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '' }, { seed: async folder => {
    await writeFile(join(folder, 'agent-accounts.json'), JSON.stringify({ version: 2, cacheTtl: 'auto', agents: { claude: { defaultId: 'cli', accounts: [{ id: 'k_one', kind: 'key', label: '키', hint: '1111' }] } }, plain: { 'k_one:claude': 'sk-ant-api03-aaaaaaaa1111' } }));
    await mkdir(join(folder, 'scheduler'), { recursive: true });
    await writeFile(join(folder, 'scheduler', 'schedules.json'), JSON.stringify([{ agent: 'claude', account: 'cli' }]));
  } });
  const moved = await readFile(join(data, 'scheduler', 'schedules.json'), 'utf8');
  const { accounts, defaultId } = (await api('agent-accounts/status')).agents.claude;
  const own = accounts.find(account => account.kind === 'claude-login');
  assert.equal(defaultId, own.id);
  assert.match(moved, new RegExp(`"account": ?"${own.id}"`));
});

// The migration itself is covered in agent-accounts.test.mjs; here the older single-key API still answers (plugins, an older page).
test('the older agent-keys API still answers and adds a key that new chats start on', async t => {
  const { api } = await boot(t, { ANTHROPIC_API_KEY: '' });
  const legacy = await api('agent-keys/status');
  assert.deepEqual(legacy.claude, { use: false, key: '' });
  await api('agent-keys/config', { agent: 'claude', key: 'sk-ant-test-cccccccccccccccccccc' });
  assert.deepEqual((await api('agent-keys/status')).claude, { use: true, key: '••••••••cccc' });
  await api('agent-keys/config', { agent: 'claude', cacheTtl: '1h' });
  assert.equal((await api('agent-accounts/status')).cacheTtl, '1h');
});

test('settings shared with the CLIs: new chats start on them, an open one follows, and a pick in a chat is only that chat\'s', async t => {
  const { api, data, repo } = await boot(t, {}, { seed: async folder => {
    await mkdir(join(folder, 'cli-claude'));
    await writeFile(join(folder, 'cli-claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' }, model: 'claude-sonnet-5-5', modelSettings: { 'claude-sonnet-5-5': { effortLevel: 'low' } } }));
    await writeFile(join(folder, 'app-state.json'), JSON.stringify({ version: 1, openProjects: [], activeProjectId: '', settings: { chatDefaultPermission: 'auto', chatPermissionAutoSet: true, claudeAiConnectors: false } }));
  } });
  const file = join(data, 'cli-claude', 'settings.json'), saved = async () => JSON.parse(await readFile(file, 'utf8'));
  assert.equal((await saved()).disableClaudeAiConnectors, true, 'moved at the first start');
  const first = (await api('agent-settings/status')).claude;
  assert.deepEqual([first.permissionMode, first.startMode, first.connectors], ['plan', 'auto', false], 'the mode ADE had goes on until one side is changed');
  const project = await api('project/open', { path: repo }), call = (action, input) => api(action, { ...input, projectId: project.id });
  const until = async check => { for (let left = 100; left; left--) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); } assert.fail('not in time'); };
  const state = async id => (await call('chat/open', { id, agent: 'claude' })).state;
  assert.equal((await state('one')).permissionMode, 'auto');
  await until(async () => { const now = await state('one'); return now.model === 'claude-sonnet-5-5' && now.effort === 'low'; });
  // Changed with the CLI: the chat that waits for its first message starts with it.
  await writeFile(file, JSON.stringify({ ...await saved(), model: 'claude-haiku-5-5', permissions: { defaultMode: 'acceptEdits' } }));
  await until(async () => { const now = await state('one'); return now.permissionMode === 'acceptEdits' && now.model === 'claude-haiku-5-5' && now.effort === null; });
  // Picked in a chat: that chat's alone. The default stays what was set, for the next new chat and for a plain CLI; only the mode is the project's from then on.
  await call('chat/set', { id: 'one', model: 'claude-opus-5-5', effort: null });
  await call('chat/set', { id: 'one', effort: 'high' });
  await call('chat/set', { id: 'one', permissionMode: 'default' });
  const now = await saved();
  assert.deepEqual([now.model, now.modelSettings, now.permissions.defaultMode], ['claude-haiku-5-5', { 'claude-sonnet-5-5': { effortLevel: 'low' } }, 'acceptEdits']);
  await until(async () => { const two = await state('two'); return two.model === 'claude-haiku-5-5' && two.effort === null && two.permissionMode === 'default'; });
  assert.deepEqual((await api('task/picks', { root: repo })).picks.claude, { model: 'claude-haiku-5-5', effort: null }, '새 작업 보내기 names the same model');
  // Codex: the same, with its config.toml. Its one saved effort goes for whatever model a chat is put on.
  await mkdir(join(data, 'cli-codex'), { recursive: true });
  const config = join(data, 'cli-codex', 'config.toml'), toml = 'model = "gpt-6"\nmodel_reasoning_effort = "high"\n';
  await writeFile(config, toml);
  const codex = async id => (await call('chat/open', { id, agent: 'codex' })).state, shows = async (id, ...want) => { const now = await codex(id); return now.model === want[0] && now.effort === want[1]; };
  await until(() => shows('codex-one', 'gpt-6', 'high'));
  await call('chat/set', { id: 'codex-one', model: 'gpt-6-luna' });
  await until(() => shows('codex-one', 'gpt-6-luna', 'high'));
  await until(() => shows('codex-two', 'gpt-6', 'high'));
  assert.equal(await readFile(config, 'utf8'), toml);
  // The default set in Settings holds for every new chat after it, whatever is picked in a chat meanwhile; the chat that has a pick keeps it.
  await api('agent-settings/set', { agent: 'claude', values: { model: 'claude-sonnet-5-5' } });
  await call('chat/set', { id: 'two', model: 'claude-fable-5-2' });
  await until(async () => { const next = await state('next'); return next.model === 'claude-sonnet-5-5' && next.effort === 'low'; });
  assert.deepEqual([(await saved()).model, (await state('one')).model, (await state('two')).model], ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2']);
  // An effort is kept per model: a chat on a model of its own shows (and starts with) the one saved for that model, not the default model's.
  assert.equal((await state('two')).effort, null);
  await api('agent-settings/set', { agent: 'claude', values: { effort: 'medium', effortModel: 'claude-fable-5-2' } });
  await until(async () => (await state('two')).effort === 'medium');
  assert.deepEqual([(await state('one')).effort, (await state('next')).effort], ['high', 'low']);
  // Changed in Settings: also over what was last picked in the project.
  await api('agent-settings/set', { agent: 'claude', values: { permissionMode: 'plan' } });
  assert.deepEqual([(await state('three')).permissionMode, (await saved()).permissions.defaultMode], ['plan', 'plan']);
  assert.equal((await state('one')).permissionMode, 'default', 'a chat keeps what was picked in it');
  await api('agent-settings/set', { agent: 'claude', values: { permissionMode: 'dontAsk' } }, 400);
  // Bypass as Claude's default mode: saved to the CLI's file, and a new chat starts in it.
  await api('agent-settings/set', { agent: 'claude', values: { permissionMode: 'bypassPermissions' } });
  assert.deepEqual([(await state('four')).permissionMode, (await saved()).permissions.defaultMode], ['bypassPermissions', 'bypassPermissions']);
});

test('the settings pages get the model list of a new chat without naming a project', async t => {
  const { api, call } = await boot(t, {}, { seed: async folder => {
    const lists = join(folder, 'cli-claude', 'cache', 'model-catalog');
    await mkdir(lists, { recursive: true });
    await writeFile(join(folder, 'cli-claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
    await writeFile(join(lists, 'one-cc.json'), JSON.stringify({ version: 1, fetchedAt: Date.now(), staleAt: Date.now() + 86_400_000, catalog: { config: { models: [{ id: 'claude-opus-5-6', name: 'Opus 5.6', section: 'main' }, { id: 'claude-opus-5-5', name: 'Opus 5.5', section: 'overflow' }] } } }));
  } });
  const own = await call('chat/models', { agent: 'claude' }), settings = await api('chat/models', { agent: 'claude' });
  assert.ok(own.catalog.length > 1); // the newest list there is: this one, or the developer's own
  assert.deepEqual(settings, own);
  // A project that is not open, and everything else, still gets no answer.
  await api('chat/models', { agent: 'claude', projectId: 'closed' }, 404);
  await api('chat/commands', {}, 404);
});

test('Codex opens before model discovery finishes and the next chat opens with its Effort options', { skip: process.platform === 'win32', timeout: 90_000 }, async t => {
  const bin = await mkdtemp(join(tmpdir(), 'ade-codex-preview-'));
  const started = join(bin, 'started'), ready = join(bin, 'ready');
  t.after(async () => { await writeFile(ready, ''); });
  const fake = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  await writeFile(join(bin, 'codex'), `#!/bin/sh\nprintf 'start\\n' >> ${quote(started)}\nwhile [ ! -f ${quote(ready)} ]; do sleep 0.05; done\nexec ${quote(process.execPath)} ${quote(fake)} "$@"\n`, { mode: 0o700 });
  const { call } = await boot(t, { PATH: `${bin}${delimiter}${process.env.PATH}` });
  t.after(() => rm(bin, { recursive: true, force: true }));
  const cold = await call('chat/open', { id: 'cold', agent: 'codex', modelPreview: true });
  assert.deepEqual(cold.state.capabilities.efforts, []);
  let launches = '';
  for (const deadline = Date.now() + 30_000; Date.now() < deadline && !launches;) {
    launches = await readFile(started, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return ''; });
    if (!launches) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(launches, 'start\n', 'opening the pane starts the lookup in the background');
  const lookup = call('chat/models', { id: 'cold', agent: 'codex' });
  await writeFile(ready, '');
  const models = await lookup;
  assert.deepEqual(models.catalog[0].efforts, ['low', 'high']);
  const warm = await call('chat/open', { id: 'warm', agent: 'codex', modelPreview: true });
  assert.deepEqual(warm.state.capabilities.efforts, ['low', 'high']);
  await call('chat/set', { id: 'warm', effort: 'high' });
  assert.equal(await readFile(started, 'utf8'), 'start\n', 'the picker and both chats use the same discovery process');
});

test('Codex CLI history, Auto Compact and MCP use the same chat surfaces as Claude', { skip: process.platform === 'win32', timeout: 90_000 }, async t => {
  const bin = await mkdtemp(join(tmpdir(), 'ade-codex-conversations-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const fake = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  await writeFile(join(bin, 'codex'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fake)} "$@"\n`, { mode: 0o700 });
  const logout = join(bin, 'logged-out');
  const { call, repo } = await boot(t, { PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_CODEX_HISTORY: '1', FAKE_CODEX_MCP_LOGOUT_FILE: logout });

  const rows = await call('chat/cli-sessions', { agent: 'codex' });
  assert.deepEqual(rows.map(row => row.title), ['Codex CLI 대화']);
  const [{ sessionId }] = rows;
  const matches = await call('chat/search', { agent: 'codex', query: 'answer' });
  assert.equal(matches.results[0].snippet, 'terminal answer');
  await call('chat/import-cli', { agent: 'codex', sessionId: '12345678-1234-4234-8234-123456789002', newId: 'outside' }, 404);
  assert.deepEqual(await call('chat/import-cli', { agent: 'codex', sessionId, newId: 'imported' }), { id: 'imported', cwd: repo });
  assert.deepEqual(await call('chat/import-cli', { agent: 'codex', sessionId, newId: 'duplicate' }), { id: 'imported' });
  const { state, events } = await call('chat/open', { agent: 'codex', id: 'imported' });
  assert.equal(state.sessionId, sessionId);
  assert.ok(events.some(event => event.kind === 'user' && event.text === 'terminal question'));
  assert.deepEqual(await call('chat/cli-sessions', { agent: 'codex' }), []);

  const compact = await call('chat/autocompact', { id: 'imported', value: '350k' });
  assert.equal(compact.autoCompact.window, 350_000);
  const status = await call('chat/mcp', { id: 'imported', action: 'status' });
  assert.deepEqual(status.servers[0].tools, [{ name: 'lookup', description: 'Find a record' }]);
  assert.doesNotMatch(JSON.stringify(status), /must-not-leave/);
  await call('chat/mcp', { id: 'imported', server: 'example', action: 'toggle', enabled: false });
  const disabled = await call('chat/mcp', { id: 'imported', action: 'status' });
  assert.deepEqual(disabled.servers, [{ name: 'example', status: 'disabled', tools: [], actions: ['toggle'] }]);
  await call('chat/mcp', { id: 'imported', server: 'example', action: 'toggle', enabled: true });
  assert.equal((await call('chat/mcp', { id: 'imported', action: 'status' })).servers[0].status, 'connected');
  await call('chat/mcp', { id: 'imported', server: 'example', action: 'clearAuth' });
  assert.equal(await readFile(logout, 'utf8'), 'example');
  assert.equal((await call('chat/mcp', { id: 'imported', action: 'status' })).servers[0].status, 'needs-auth');
  assert.equal((await call('chat/autocompact', { id: 'imported', value: 'auto' })).autoCompact, null);
});

test('a streaming chat reaches a window as joined text pieces and state patches', { skip: process.platform === 'win32' }, async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'ade-chat-stream-ws-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  await writeFile(join(tmp, 'ctl.json'), '{}');
  const bin = fileURLToPath(new URL('../scripts/verify/bin', import.meta.url));
  const { origin, cookie, projectId, call } = await boot(t, { PATH: `${bin}${delimiter}${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(tmp, 'claude'), FAKE_LOG: join(tmp, 'log.jsonl'), FAKE_CTL: join(tmp, 'ctl.json') });
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } }), messages = [];
  t.after(() => ws.close());
  ws.on('message', raw => messages.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'subscribe', projectId }));
  const id = 'stream-ws';
  await call('chat/open', { id, agent: 'claude' });
  await call('chat/send', { id, text: 'e2e-deltas 60 10' });
  const end = Date.now() + 20_000;
  while (Date.now() < end && !messages.some(message => message.type === 'chat/event' && message.id === id && message.event?.kind === 'result')) await new Promise(resolve => setTimeout(resolve, 50));
  const pieces = messages.filter(message => message.type === 'chat/event' && message.id === id && message.event?.kind === 'delta' && message.event.phase === 'text');
  assert.equal(pieces.map(message => message.event.text).join(''), Array.from({ length: 60 }, (_, at) => `단어${at + 1} `).join(''));
  assert.ok(pieces.length < 60, `${pieces.length} messages for 60 pieces`);
  const states = messages.filter(message => message.type === 'chat/state' && message.id === id);
  assert.ok(states.length > 1 && states.every(message => message.patch === true));
  assert.ok(states.slice(1).every(message => !('capabilities' in message.state)), 'unchanged keys are not sent again');
});

test('git: a git command run outside ADE tells the windows (git/changed) so they need not poll', async t => {
  const { origin, cookie, projectId, repo } = await boot(t);
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } }), messages = [];
  t.after(() => ws.close());
  ws.on('message', raw => messages.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'subscribe', projectId }));
  await new Promise(resolve => setTimeout(resolve, 800));
  messages.length = 0;
  await writeFile(join(repo, 'a.txt'), 'staged\n');
  await git(repo, 'add', 'a.txt');
  const end = Date.now() + 8000;
  while (Date.now() < end && !messages.some(message => message.type === 'git/changed')) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(messages.some(message => message.type === 'git/changed' && message.projectId === projectId));
});

test('git: the history answers unchanged while nothing moved, and a commit made outside ADE comes through at once', async t => {
  const { call, repo } = await boot(t);
  const first = await call('git/log', { limit: 100 });
  assert.equal((await call('git/log', { limit: 100, signature: first.signature })).unchanged, true);
  await writeFile(join(repo, 'a.txt'), 'next\n');
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'next');
  const after = await call('git/log', { limit: 100, signature: first.signature });
  assert.notEqual(after.unchanged, true);
  assert.equal(after.commits.length, first.commits.length + 1);
});
