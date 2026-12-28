import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARTIFACT_DENY, ARTIFACT_SERVER, artifactToolName, createArtifactAccount } from '../apps/local-server/src/artifact-account.js';
import { chatLaunchFiles } from '../apps/local-server/src/chat-launch-files.js';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { artifactUrl } from '../apps/local-server/src/orchestration/artifacts.js';
import { chatMcpServers } from '../apps/local-server/src/terminal-sessions.js';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-claude-mcp-serve.mjs');
const until = async (check, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await new Promise(resolve => setTimeout(resolve, 25)); } return false; };
// `end`: what has to stop before the folder can go (a process that runs in it holds it on Windows).
const folder = (t, end = () => {}) => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-artifact-'))); t.after(async () => { await end(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }); return dir; };

// Two accounts, as agent-accounts.js knows them: `home` in the CLI's own folder (which is not named), `second` in a folder of ADE's.
async function up(t, { chosen = 'home', env = {}, ...options } = {}) {
  let pages; const dir = folder(t, () => pages?.close()), state = { chosen, signedOut: false, accounts: { home: { id: 'home', kind: 'claude-login', label: '원래 계정' }, second: { id: 'second', kind: 'claude-login', label: '두 번째' }, token: { id: 'token', kind: 'token', label: '토큰' } } };
  const starts = path.join(dir, 'starts.txt'); fs.writeFileSync(starts, '');
  pages = createArtifactAccount({ chosen: () => state.chosen, find: id => state.accounts[id === 'cli' ? 'home' : id] ?? null, executable: process.execPath, executableArgs: [FAKE],
    launch: id => state.signedOut ? { env: {}, args: [], missing: 'signed-out' } : id === 'home' ? { env: { ANTHROPIC_API_KEY: undefined, CLAUDE_CONFIG_DIR: undefined }, args: [], folder: 'x' } : { env: { ANTHROPIC_API_KEY: undefined }, args: [], claudeHome: path.join(dir, id) },
    env: () => ({ FROM_PLUGIN: 'yes', ANTHROPIC_API_KEY: 'other', CLAUDE_CONFIG_DIR: 'the chat\'s', FAKE_STARTS: starts, ...env }), ...options });
  await pages.start({ linkFile: path.join(dir, 'link.json') });
  const link = JSON.parse(fs.readFileSync(path.join(dir, 'link.json'), 'utf8'));
  const post = async (method, params, { chat = 'c1', cwd = dir, token = link.token } = {}) => {
    const response = await fetch(`http://127.0.0.1:${link.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-ade-chat': chat, 'x-ade-cwd': encodeURIComponent(cwd) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return response.status === 200 ? response.json() : { status: response.status };
  };
  const call = async (input, options, name = 'Artifact') => { const { result, error } = await post('tools/call', { name, arguments: input }, options); return error ? { error: error.message } : { isError: result.isError === true, text: result.content[0].text, get value() { return JSON.parse(this.text); } }; };
  return { pages, state, dir, link, post, call, started: () => fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean).length };
}

test('only the three artifact tools pass, on the chosen account, with a description an MCP server may have', async t => {
  const { post, call, started, dir, pages } = await up(t);
  const init = await post('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.result.serverInfo.name, ARTIFACT_SERVER); assert.equal(started(), 0, 'a chat that starts costs no process');
  const { result: { tools } } = await post('tools/list');
  assert.deepEqual(tools.map(tool => tool.name), ['Artifact', 'ArtifactComments', 'ArtifactData']);
  assert.ok(tools.every(tool => tool.description.length < 2000 && tool.inputSchema.properties.action && Object.keys(tool).length === 3));
  assert.deepEqual(await call({ command: 'rm -rf /' }, {}, 'Bash'), { error: 'Unknown tool: Bash' }, 'nothing else of the CLI is reachable');
  const page = (await call({ action: 'publish', file_path: 'x.html' })).value;
  assert.deepEqual([page.dir, page.key, page.plugin, page.cwd], [null, null, 'yes', dir], 'the login in the CLI\'s own folder, in the chat\'s folder, with no other login in the way');
  assert.equal(started(), 1);
  await post('tools/list', {}, { chat: 'c2' }); assert.equal(started(), 1, 'what it offers is known now');
  assert.equal((await post('tools/list', {}, { token: 'f'.repeat(48) })).status, 403);
  assert.equal(pages.running(), 1);
});

test('each chat has a process of its own, which knows what that chat has read', async t => {
  const { call, pages } = await up(t), url = 'https://claude.ai/artifact/abcdefgh';
  assert.match((await call({ action: 'publish', url })).text, /haven't viewed/);
  await call({ action: 'read', url });
  const mine = await call({ action: 'publish', url }), theirs = await call({ action: 'publish', url }, { chat: 'c2' });
  assert.deepEqual([mine.isError, theirs.isError], [false, true]); assert.equal(pages.running(), 2);
  pages.end('c1'); assert.equal(pages.running(), 1);
});

test('an account in a folder of ADE\'s is named, another choice ends what ran on the old one', async t => {
  const { call, state, dir, pages } = await up(t);
  assert.equal((await call({ action: 'list' })).value.dir, null);
  state.chosen = 'second'; pages.changed(); assert.equal(pages.running(), 0);
  assert.equal((await call({ action: 'list' })).value.dir, path.join(dir, 'second'));
});

test('what is wrong is said in the chat, in words for the user', async t => {
  const { post, call, state, pages, started } = await up(t);
  await call({ action: 'list' });
  state.signedOut = true; pages.changed(); assert.equal(pages.running(), 0);
  const answer = await call({ action: 'list' });
  assert.ok(answer.isError); assert.match(answer.text, /'원래 계정'.*로그아웃/);
  const { result: { tools } } = await post('tools/list'); assert.deepEqual(tools.map(tool => tool.name), ['Artifact']); assert.match(tools[0].description, /로그아웃/);
  assert.equal(started(), 1); state.signedOut = false; assert.equal((await call({ action: 'list' })).isError, false);
  const old = await up(t, { env: { FAKE_NO_ARTIFACT: '1' } });
  assert.deepEqual((await old.post('tools/list')).result.tools.map(tool => tool.name), ['Artifact'], 'a tool that says why, not none at all');
  assert.match((await old.call({ action: 'publish' })).text, /지원하지 않습니다/);
});

test('a start that failed is tried again once with a fresh PATH; a call that was cut off is not', async t => {
  let looked = 0;
  const missing = await up(t, { executable: path.join(os.tmpdir(), 'no-such-claude.exe'), recover: async () => { looked++; } });
  assert.match((await missing.call({ action: 'publish' })).text, /시작하지 못했습니다/); assert.ok(looked >= 1);
  const { call, started } = await up(t, { recover: async () => { looked += 100; } });
  await call({ action: 'list' }); const cut = await call({ action: 'crash' });
  assert.ok(cut.isError); assert.equal(started(), 1, 'it may have been published already'); assert.ok(looked < 100);
  assert.equal((await call({ action: 'list' })).isError, false); assert.equal(started(), 2);
});

test('an idle process ends by itself, and the oldest one makes room', async t => {
  const { call, pages } = await up(t, { idleMs: 1500, maxRunners: 2 });
  for (const chat of ['c1', 'c2', 'c3']) await call({ action: 'list' }, { chat });
  assert.equal(pages.running(), 2); assert.ok(await until(() => pages.running() === 0));
});

test('which chats get it: Claude chats on another account, a runner when it was asked for, never an orchestrator', async t => {
  const { pages, state } = await up(t), chat = { agent: 'claude', chatId: 'c1', cwd: 'C:/p', account: 'second' };
  assert.equal(pages.server(chat).name, ARTIFACT_SERVER);
  assert.equal(pages.server({ ...chat, account: 'home' }), null); assert.equal(pages.server({ ...chat, account: 'cli' }), null, 'an older chat on the same login');
  assert.equal(pages.server({ ...chat, agent: 'codex' }), null); assert.equal(pages.server({ ...chat, role: 'orchestrator' }), null);
  assert.equal(pages.server({ ...chat, role: 'runner' }), null); assert.ok(pages.server({ ...chat, role: 'runner', artifact: true }));
  for (const chosen of ['', 'gone', 'token']) { state.chosen = chosen; assert.equal(pages.away('second'), false, chosen); assert.equal(pages.server(chat), null); }
  assert.ok(!chatMcpServers({ agent: 'claude', chatId: 'c1' }).some(server => server.name === ARTIFACT_SERVER));
});

test('the files a chat starts with: the server, and the CLI\'s own tools taken away', async t => {
  const { pages, dir, link, state } = await up(t), prepare = chatLaunchFiles(dir, { artifacts: pages }), root = path.join(dir, 'chat'); fs.mkdirSync(root);
  const context = { agent: 'claude', chatId: 'c1', projectId: 'p1', cwd: dir, account: 'second' };
  const settingsOf = files => JSON.parse(fs.readFileSync(files.settingsFile, 'utf8'));
  const away = await prepare(root, context), servers = JSON.parse(fs.readFileSync(away.mcpFile, 'utf8')).mcpServers[ARTIFACT_SERVER];
  assert.equal(servers.type, 'http'); assert.equal(servers.url, `http://127.0.0.1:${link.port}/mcp`);
  assert.equal(servers.headers['X-Ade-Chat'], 'c1'); assert.equal(decodeURIComponent(servers.headers['X-Ade-Cwd']), dir);
  assert.deepEqual(settingsOf(away).permissions.deny, [...ARTIFACT_DENY]); assert.equal(settingsOf(away).permissions.allow, undefined, 'a page is asked about as before');
  const own = await prepare(root, { ...context, account: 'home' }); assert.equal(own.mcpFile, undefined); assert.equal(settingsOf(own).permissions, undefined);
  state.chosen = ''; const off = await prepare(root, context); assert.deepEqual([off.mcpFile, settingsOf(off).permissions], [undefined, undefined], 'off: nothing is different');
});

test('a chat on another account never turns the CLI\'s own tools on, and has them again when it is back', async t => {
  let session; const directory = folder(t, () => session?.close()), launches = [], events = []; let away = true, ends = 0;
  const { spawn } = await import('node:child_process');
  const open = () => openChatSession({ directory, id: 'pages', cwd: directory, executable: process.execPath, executableArgs: [path.resolve(import.meta.dirname, 'fixtures/fake-claude-plan-limit.mjs')], env: { CLAUDE_CODE_ARTIFACT: '1' }, artifactAway: () => away, onChildEnd: () => { ends += 1; },
    spawnProcess: (file, args, options) => { launches.push(options.env.CLAUDE_CODE_ARTIFACT); return spawn(file, args, options); }, onEvent: event => events.push(event), readUsage: async () => ({ windows: [] }) });
  session = await open();
  const idle = count => until(() => events.filter(event => event.kind === 'result').length === count && session.state().status === 'idle');
  await session.send('아티팩트로 만들어 줘'); assert.ok(await idle(1)); assert.deepEqual(launches, [undefined], 'nor by the user\'s environment');
  await session.send('아티팩트 하나 더'); assert.ok(await idle(2));
  assert.deepEqual([launches.length, ends], [1, 0]);
  away = false; await session.close(); assert.equal(ends, 1, 'what was started for the chat ends with its process'); session = await open();
  await session.send('이어서'); assert.ok(await idle(3)); assert.deepEqual(launches, [undefined, '1']);
});

test('what reads a chat\'s calls takes the tool for the CLI\'s own', () => {
  assert.equal(artifactToolName('mcp__ade_artifacts__Artifact'), 'Artifact'); assert.equal(artifactToolName('mcp__other__Artifact'), 'mcp__other__Artifact'); assert.equal(artifactToolName(undefined), undefined);
  const page = { content: '{"url":"https://claude.ai/artifact/PageOfTheChosenOne"}' };
  assert.equal(artifactUrl('mcp__ade_artifacts__Artifact', { action: 'publish' }, page), 'https://claude.ai/artifact/PageOfTheChosenOne');
  assert.equal(artifactUrl('mcp__ade_artifacts__Artifact', { action: 'list' }, page), null);
});
