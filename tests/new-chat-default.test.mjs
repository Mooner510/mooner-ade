import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openChatSession } from '../apps/local-server/src/chat.js';

// What a new chat starts on: the default of ADE's Settings, on whichever account and in whichever CLI folder it runs.
const until = async (predicate, what) => { for (let i = 0; i < 400; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(what); };
const put = async (file, value) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value)); };

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-new-default-')), main = path.join(root, 'main'), team = path.join(root, 'team'), log = path.join(root, 'log.jsonl');
  for (const dir of [main, team]) await fs.mkdir(path.join(dir, 'projects'), { recursive: true });
  // Both CLIs in one: it notes what it was started with (Claude's arguments, Codex's thread/start) and answers a message with an empty turn.
  const script = path.join(root, 'cli.mjs');
  await fs.writeFile(script, `
    import fs from 'node:fs'; import readline from 'node:readline';
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n'), note = value => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n');
    const arg = name => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; }, claude = process.argv.includes('stream-json');
    if (claude) { note({ model: arg('--model'), effort: arg('--effort'), dir: process.env.CLAUDE_CONFIG_DIR }); send({ type: 'system', subtype: 'init', session_id: 's1', model: arg('--model') ?? 'claude-fable-5-2', cwd: process.cwd(), tools: [], slash_commands: [], mcp_servers: [] }); }
    readline.createInterface({ input: process.stdin }).on('line', line => {
      const message = JSON.parse(line);
      if (claude) { if (message.type === 'user') send({ type: 'result', is_error: false, result: 'ok', session_id: 's1', total_cost_usd: 0, duration_ms: 1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } }); return; }
      if (message.id === undefined || !message.method) return;
      if (message.method === 'thread/start') note({ model: message.params.model ?? null, dir: process.env.CODEX_HOME });
      send({ jsonrpc: '2.0', id: message.id, result: { 'model/list': { data: [] }, 'skills/list': { data: [] }, 'thread/start': { thread: { id: 't1' }, model: 'm' }, 'turn/start': { turn: { id: 'u1' } } }[message.method] ?? {} });
    });
  `);
  // Accounts kept in a CLI folder: \`main\` is the one Settings read and write, \`team\` was signed in with CLAUDE_CONFIG_DIR (CODEX_HOME) set to its own.
  const folders = { main, team };
  const accounts = { get: id => ({ id, kind: 'login', label: id }), legacyId: () => 'main', authOf: () => 'login', keyId: () => null, identity: () => null, homeOf: () => null, prepare: async id => ({ folder: folders[id], named: id === 'team' }), hold() {} };
  const chats = [];
  const open = async (id, account, extra = {}) => {
    const agent = extra.agent ?? 'claude', name = agent === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
    const chat = await openChatSession({ directory: path.join(root, 'data'), id, cwd: root, agent, executable: process.execPath, executableArgs: [script], accounts, defaults: { account }, settingsDir: () => main,
      env: now => ({ [name]: folders[now] }), spawnProcess: (file, args, options) => spawn(file, args, options), ...extra });
    chats.push(chat); return chat;
  };
  t.after(async () => { for (const chat of chats) await chat.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
  const runs = async () => (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { root, main, team, open, runs };
}
const starts = chat => { const { model, effort } = chat.replay().state; return { model, effort }; };
const OPUS = { model: 'claude-opus-5-6', modelSettings: { 'claude-opus-5-6': { effortLevel: 'xhigh' } } };

test('the answer that opens a new chat already has the model and effort of the default', async t => {
  const { main, open } = await setup(t);
  await put(path.join(main, 'settings.json'), OPUS);
  assert.deepEqual(starts(await open('first', 'main')), { model: 'claude-opus-5-6', effort: 'xhigh' });
});

test('an account signed in in another CLI folder starts on the default of Settings, and its CLI is told so', async t => {
  const { main, team, open, runs } = await setup(t);
  await put(path.join(main, 'settings.json'), OPUS);
  const chat = await open('other', 'team');
  assert.deepEqual(starts(chat), { model: 'claude-opus-5-6', effort: 'xhigh' });
  await chat.send('안녕');
  await until(async () => (await runs()).length, 'the CLI never started');
  assert.deepEqual(await runs(), [{ model: 'claude-opus-5-6', effort: 'xhigh', dir: team }]);
});

test('a chat in the home folder starts on the default of Settings, not on a model left in ~/.claude while another CLI folder is in use', async t => {
  const { root, main, open, runs } = await setup(t), name = process.platform === 'win32' ? 'USERPROFILE' : 'HOME', was = process.env[name];
  process.env[name] = root; t.after(() => { if (was === undefined) delete process.env[name]; else process.env[name] = was; });
  await put(path.join(root, '.claude', 'settings.json'), { model: 'fable' });
  await put(path.join(main, 'settings.json'), OPUS);
  const chat = await open('home', 'main');
  assert.deepEqual(starts(chat), { model: 'claude-opus-5-6', effort: 'xhigh' });
  await chat.send('안녕');
  await until(async () => (await runs()).length, 'the CLI never started');
  assert.deepEqual(await runs(), [{ model: 'claude-opus-5-6', effort: 'xhigh', dir: main }]);
});

test('that folder answers only for what Settings leave open', async t => {
  const { main, team, open } = await setup(t);
  await put(path.join(team, 'settings.json'), { model: 'claude-fable-5-2', modelSettings: { 'claude-fable-5-2': { effortLevel: 'low' } } });
  await put(path.join(main, 'settings.json'), {});
  assert.deepEqual(starts(await open('own', 'team')), { model: 'claude-fable-5-2', effort: 'low' });
  await put(path.join(main, 'settings.json'), OPUS);
  assert.deepEqual(starts(await open('set', 'team')), { model: 'claude-opus-5-6', effort: 'xhigh' });
});

test('an empty chat moved to another account starts on what a new chat of that account does', async t => {
  const { main, team, open } = await setup(t);
  await put(path.join(main, 'settings.json'), {});
  await put(path.join(team, 'settings.json'), { model: 'claude-sonnet-5-6', modelSettings: { 'claude-sonnet-5-6': { effortLevel: 'high' } } });
  const chat = await open('moved', 'main');
  assert.deepEqual(starts(chat), { model: null, effort: null });
  await chat.set({ account: 'team' });
  assert.deepEqual(starts(chat), { model: 'claude-sonnet-5-6', effort: 'high' });
});

test('a new Codex chat names the model only on an account with a folder of its own', async t => {
  const { main, team, open, runs } = await setup(t), codex = { agent: 'codex', cliValues: () => ({ model: 'gpt-6.1-sol', effort: 'high' }) };
  for (const [id, account] of [['same', 'main'], ['apart', 'team']]) {
    const chat = await open(id, account, codex), before = (await runs()).length;
    assert.equal(starts(chat).model, 'gpt-6.1-sol');
    await chat.send('안녕');
    await until(async () => (await runs()).length > before, 'Codex never started');
  }
  assert.deepEqual(await runs(), [{ model: null, dir: main }, { model: 'gpt-6.1-sol', dir: team }]);
});
