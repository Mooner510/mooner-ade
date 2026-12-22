import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { claudeHomeFor, createClaudeHomeHolds, ensureClaudeHome } from '../apps/local-server/src/claude-home.js';

const removeDir = dir => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
const until = async (predicate, what = 'chat did not settle') => { for (let i = 0; i < 400; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(what); };

// Two chats on different history folders use one signed-in account. The stand-in CLI writes down which account folder it runs in and where that folder's
// `projects` link points while it answers; a message containing "slow" takes 700 ms.
async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-acct-switch-'));
  const [a, b] = [path.join(root, 'hist-a'), path.join(root, 'hist-b')], home = path.join(root, 'homes', 'l_acct'), log = path.join(root, 'log.jsonl');
  for (const dir of [a, b]) await fs.mkdir(path.join(dir, 'projects'), { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(home, '.credentials.json'), '{}'); // the account's sign-in lives in its folder
  const script = path.join(root, 'claude.mjs');
  await fs.writeFile(script, `
    import readline from 'node:readline';
    import fs from 'node:fs';
    import path from 'node:path';
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
    send({ type: 'system', subtype: 'init', session_id: 'sess-' + process.pid, model: 'm', cwd: process.cwd(), tools: [], slash_commands: [], mcp_servers: [] });
    readline.createInterface({ input: process.stdin }).on('line', line => {
      let message = null; try { message = JSON.parse(line); } catch {}
      if (message?.type !== 'user') return;
      const dir = process.env.CLAUDE_CONFIG_DIR;
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, dir, link: fs.readlinkSync(path.join(dir, 'projects')) }) + '\\n');
      setTimeout(() => send({ type: 'result', is_error: false, result: 'ok', session_id: 'sess-' + process.pid, total_cost_usd: 0, duration_ms: 1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } }), line.includes('slow') ? 700 : 5);
    });
  `);
  const holds = createClaudeHomeHolds();
  let queue = Promise.resolve();
  // What index.js chatAccounts.prepare/hold do for a signed-in Claude account.
  const adapter = {
    get: id => ({ id, kind: 'claude-login', label: 'acct' }), legacyId: () => 'acct', authOf: () => 'login', keyId: () => null, identity: () => null, homeOf: () => home,
    async prepare(id, { configDir }) {
      const work = async () => {
        const picked = await claudeHomeFor({ home, source: configDir, busy: holds.busy });
        await ensureClaudeHome({ home: picked.home, source: configDir });
        if (picked.derived) return { loginNeeded: { home: picked.home, source: configDir } };
        const until = Date.now() + 30_000;
        return { claudeHome: picked.home, reserved: holds.hold(picked.home, configDir, () => Date.now() < until) };
      };
      const run = queue.then(work, work); queue = run.catch(() => {});
      return run;
    },
    hold(h, source, proc, stopIdle) { const release = holds.hold(h, source, () => proc.exitCode === null && !proc.signalCode, stopIdle); proc.once('close', release); }
  };
  const open = (name, configDir, extra = {}) => openChatSession({ accountWaitMs: 0, accountPollMs: 20, ...extra, directory: path.join(root, name), id: name, cwd: root, agent: 'claude', executable: process.execPath, executableArgs: [script], accounts: adapter, defaults: { account: 'acct' },
    env: () => ({ CLAUDE_CONFIG_DIR: configDir }), spawnProcess: (file, args, options) => spawn(file, args, options) });
  const lines = async () => (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { root, a, b, home, open, lines };
}
const done = (chat, users) => () => chat.state().status === 'idle' && chat.replay().events.filter(event => event.kind === 'user').length === users;

test('an account moves between chats on different history folders without a new sign-in once the other chat is idle', async () => {
  const { root, a, b, home, open, lines } = await setup();
  await fs.mkdir(path.join(root, 'one'), { recursive: true }); await fs.mkdir(path.join(root, 'two'), { recursive: true });
  const one = await open('one', a), two = await open('two', b);
  try {
    await one.send('first'); await until(done(one, 1));
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(a, 'projects'));
    // The chat on the other history folder takes the account over: the idle process of the first is stopped, no sign-in is asked for.
    await two.send('second'); await until(done(two, 1));
    assert.equal(two.state().error ?? null, null);
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(b, 'projects'));
    // And back: the first chat is started again on its own history folder.
    await one.send('third'); await until(done(one, 2));
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(a, 'projects'));
    const seen = await lines();
    assert.deepEqual(seen.map(line => [line.dir, path.dirname(line.link)]), [[home, a], [home, b], [home, a]]);
    assert.deepEqual((await fs.readdir(path.join(root, 'homes'))).sort(), ['l_acct'], 'no extra account folder, so no extra sign-in');
  } finally { await one.close().catch(() => {}); await two.close().catch(() => {}); await removeDir(root); }
});

test('while a chat is answering, the account stays on its history folder and the other chat is told why', async () => {
  const { root, a, b, home, open, lines } = await setup();
  await fs.mkdir(path.join(root, 'one'), { recursive: true }); await fs.mkdir(path.join(root, 'two'), { recursive: true });
  const one = await open('one', a), two = await open('two', b);
  try {
    await one.send('slow please'); await until(async () => (await lines()).length === 1, 'the first chat did not start');
    const refused = await two.send('second').then(() => null, error => error);
    assert.equal(refused?.code, 'ACCOUNT_LOGIN_NEEDED');
    assert.match(refused.message, /다른 기록 폴더의 채팅이나 터미널이 지금 쓰는 중/);
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(a, 'projects'), 'the running chat keeps seeing its sessions');
    assert.equal((await lines()).length, 1);
    await until(done(one, 1), 'first chat did not finish');
    // Once the first chat has answered and idles, the second one can take the account.
    await two.send('again'); await until(() => two.state().status === 'idle' && two.replay().events.some(event => event.kind === 'user' && /again/.test(JSON.stringify(event))), 'second chat did not take over');
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(b, 'projects'));
  } finally { await one.close().catch(() => {}); await two.close().catch(() => {}); await removeDir(root); }
});

test('a chat whose account is busy for another history folder waits for that answer and then takes the account without a sign-in', async () => {
  const { root, a, b, home, open, lines } = await setup();
  await fs.mkdir(path.join(root, 'one'), { recursive: true }); await fs.mkdir(path.join(root, 'two'), { recursive: true });
  const one = await open('one', a), two = await open('two', b, { accountWaitMs: 10_000 });
  try {
    await one.send('slow please'); await until(async () => (await lines()).length === 1, 'the first chat did not start');
    await two.send('second'); // not refused: it waits for the first answer (700 ms) to end
    await until(done(two, 1), 'second chat did not take over');
    assert.equal(two.state().error ?? null, null);
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(b, 'projects'));
    assert.equal((await lines()).at(-1).dir, home, 'it runs in the account folder that is signed in');
  } finally { await one.close().catch(() => {}); await two.close().catch(() => {}); await removeDir(root); }
});

test('chats that start at the same moment never leave the account folder linked to the wrong history folder under a running CLI', async () => {
  const { root, a, b, home, open, lines } = await setup();
  await fs.mkdir(path.join(root, 'one'), { recursive: true }); await fs.mkdir(path.join(root, 'two'), { recursive: true });
  const one = await open('one', a), two = await open('two', b);
  try {
    const results = await Promise.all([one.send('slow one').then(() => null, error => error), two.send('slow two').then(() => null, error => error)]);
    // One of them got the account; the other was told to wait (or both ran one after the other). A CLI never saw another folder's sessions.
    assert.ok(results.some(result => result === null), 'one chat started');
    for (const result of results) if (result) assert.equal(result.code, 'ACCOUNT_LOGIN_NEEDED');
    await until(async () => (await lines()).length >= 1);
    for (const line of await lines()) assert.ok([a, b].includes(path.dirname(line.link)));
    const winner = (await lines())[0];
    assert.equal(await fs.readlink(path.join(home, 'projects')), winner.link, 'the running CLI keeps its own history folder');
  } finally { await one.close().catch(() => {}); await two.close().catch(() => {}); await removeDir(root); }
});

test('a chat that answers keeps its account; once it is idle it lets go of it and starts again at the next message', async () => {
  const { root, a, open, lines } = await setup();
  await fs.mkdir(path.join(root, 'one'), { recursive: true });
  const one = await open('one', a);
  try {
    await one.send('slow please'); await until(async () => (await lines()).length === 1, 'the chat did not start');
    assert.equal(one.accountBusy(), true);
    assert.equal(await one.releaseAccount(), false, 'an answer is never cut off');
    await until(done(one, 1));
    assert.equal(one.accountBusy(), false);
    assert.equal(await one.releaseAccount(), true);
    await one.send('again'); await until(done(one, 2));
    const seen = await lines();
    assert.notEqual(seen[0].pid, seen[1].pid, 'a new CLI, on the login that is there now');
  } finally { await one.close().catch(() => {}); await removeDir(root); }
});
