import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentAccounts } from '../apps/local-server/src/agent-accounts.js';
import { discoverAccounts } from '../apps/local-server/src/account-discovery.js';
import { moveAccountRefs, withMovedAccounts } from '../apps/local-server/src/account-refs.js';
import { carrySession } from '../apps/local-server/src/claude-home.js';
import { createLoginSync, plantLogin, readEnvLogin, readFolderLogin } from '../apps/local-server/src/login-folders.js';

const write = async (file, data) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, typeof data === 'string' ? data : JSON.stringify(data)); };
const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const exists = file => fs.access(file).then(() => true, () => false);
const claudeWho = name => ({ accountUuid: `u-${name}`, organizationUuid: `o-${name}`, emailAddress: `${name}@example.com`, planDisplayName: 'Max' });
const idToken = claims => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;

// Stands in for the app's keychain.
const sealer = { seal: async text => Buffer.from(text).toString('base64'), open: async value => Buffer.from(value, 'base64').toString('utf8') };

// A home folder with the CLIs' own folders in it, and ADE's data beside them. What the CLI does when someone signs in, switches or signs out is written by hand.
async function rig(t, { env = {}, saved = null, app = true, platform = 'linux', busy, mayWrite } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-login-folders-')), home = path.join(root, 'home'), data = path.join(root, 'data');
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  await fs.mkdir(home, { recursive: true }); await fs.mkdir(data, { recursive: true });
  const file = path.join(data, 'agent-accounts.json');
  if (saved) await write(file, saved);
  const changes = [];
  const start = async () => {
    const accounts = createAgentAccounts({ file, plant: plantLogin, sealer: app ? sealer : null });
    await accounts.load();
    const sync = createLoginSync({ accounts, env: () => env, home, confirmMs: 5, platform, ...(busy && { busy }), ...(mayWrite && { mayWrite }), onChange: agent => changes.push(agent) });
    await sync.checkAll();
    return { accounts, sync };
  };
  const claude = {
    folder: path.join(home, '.claude'),
    async signIn(name, token = `rt-${name}`) { await write(path.join(home, '.claude', '.credentials.json'), { claudeAiOauth: { accessToken: `at-${name}`, refreshToken: token } }); await write(path.join(home, '.claude.json'), { projects: {}, oauthAccount: claudeWho(name) }); },
    async signOut() { await fs.rm(path.join(home, '.claude', '.credentials.json'), { force: true }); await write(path.join(home, '.claude.json'), { projects: {} }); }
  };
  const codex = {
    folder: path.join(home, '.codex'),
    signIn: name => write(path.join(home, '.codex', 'auth.json'), { tokens: { access_token: `at-${name}`, refresh_token: `rt-${name}`, account_id: name, id_token: idToken({ email: `${name}@example.com`, 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }) } })
  };
  // Every folder that holds this refresh token: two would sign each other out.
  const holders = async token => (await fs.readdir(root, { recursive: true })).sort().filter(name => /(\.credentials|auth)\.json$/.test(name)).reduce(async (before, name) => { const all = await before; return (await fs.readFile(path.join(root, name), 'utf8')).includes(`"${token}"`) ? [...all, name] : all; }, Promise.resolve([]));
  return { root, home, data, file, env, start, claude, codex, holders, changes };
}
const listOf = (accounts, agent = 'claude') => accounts.status().agents[agent].accounts;

test('signing in with the CLI is an ordinary account: named, the default, launched in the folder the CLI uses, kept across a restart', async t => {
  const r = await rig(t);
  const { accounts, sync } = await r.start();
  assert.deepEqual(listOf(accounts), []);
  assert.equal(accounts.status().agents.claude.defaultId, null);
  assert.ok(accounts.unnamed('claude', 'cli'), 'nobody is signed in: the CLI runs as it is and asks for a sign-in itself');
  assert.deepEqual(accounts.launch('claude', 'cli'), { env: {}, args: [] });

  await r.claude.signIn('a'); await r.codex.signIn('a');
  await sync.checkAll();
  const [a] = listOf(accounts), [c] = listOf(accounts, 'codex');
  assert.deepEqual([a.kind, a.label, a.home, a.inPlace, a.identity.plan], ['claude-login', 'a@example.com', r.claude.folder, true, 'Max']);
  assert.deepEqual([c.kind, c.label, c.home], ['codex-login', 'a@example.com', r.codex.folder]);
  assert.equal(accounts.defaultId('claude'), a.id);
  assert.deepEqual([...r.changes].sort(), ['claude', 'codex']);
  const launch = accounts.launch('claude', a.id);
  assert.equal(launch.folder, r.claude.folder);
  assert.ok('CLAUDE_CONFIG_DIR' in launch.env && launch.env.CLAUDE_CONFIG_DIR === undefined, 'the default folder is not named: Claude would look for its login elsewhere');
  assert.ok('ANTHROPIC_API_KEY' in launch.env && launch.env.ANTHROPIC_API_KEY === undefined);
  assert.equal(accounts.launch('codex', c.id).env.CODEX_HOME, r.codex.folder);
  assert.deepEqual(await r.holders('rt-a'), [path.join('home', '.claude', '.credentials.json'), path.join('home', '.codex', 'auth.json')], 'nothing was copied');
  assert.ok(!JSON.stringify(accounts.status()).includes('rt-a'), 'no token reaches the page');

  const again = await r.start();
  assert.deepEqual(listOf(again.accounts).map(item => item.id), [a.id]);
});

test('a login that is already an account is recognised, by either route', async t => {
  const r = await rig(t);
  const { accounts, sync } = await r.start();
  await accounts.addClaudeLogin({ id: 'l_settings', home: path.join(r.data, 'claude-homes', 'l_settings'), identity: { accountKey: 'claude:u-a/o-a', email: 'a@example.com' } });
  await r.claude.signIn('a');
  await sync.checkAll();
  assert.deepEqual(listOf(accounts).map(item => item.id), ['l_settings']);
  await r.claude.signIn('b');
  await sync.checkAll();
  assert.deepEqual(listOf(accounts).map(item => item.label), ['a@example.com', 'b@example.com']);
  assert.equal(accounts.defaultId('claude'), listOf(accounts)[1].id, 'who the CLI is signed in as and where new chats start is one choice');
  await assert.rejects(accounts.addClaudeLogin({ id: 'l_two', home: path.join(r.data, 'x'), identity: { accountKey: 'claude:u-b/o-b' } }), { code: 'ACCOUNT_EXISTS' });
});

test('the CLI signs in as somebody else: both stay usable accounts, and only one folder holds each login', async t => {
  const r = await rig(t);
  await r.claude.signIn('a'); await r.codex.signIn('a');
  const { accounts, sync } = await r.start();
  const [a] = listOf(accounts), [ca] = listOf(accounts, 'codex');
  // A renews its token while it is used: the newest one is what it goes on with.
  await r.claude.signIn('a', 'rt-a-renewed');
  await sync.checkAll();
  await r.claude.signIn('b'); await r.codex.signIn('b');
  await sync.checkAll();
  const [first, second] = listOf(accounts);
  assert.deepEqual([first.id, first.label, first.inPlace, first.unusable], [a.id, 'a@example.com', undefined, undefined]);
  assert.deepEqual([second.label, second.inPlace, second.home], ['b@example.com', true, r.claude.folder]);
  assert.equal(first.home, path.join(r.data, 'claude-homes', a.id));
  assert.equal((await json(path.join(first.home, '.credentials.json'))).claudeAiOauth.refreshToken, 'rt-a-renewed');
  assert.equal((await json(path.join(first.home, '.claude.json'))).oauthAccount.emailAddress, 'a@example.com');
  assert.equal(accounts.launch('claude', a.id).claudeHome, first.home);
  assert.equal((await r.holders('rt-a-renewed')).length, 1);
  assert.equal((await r.holders('rt-b')).length, 2, 'one for Claude, one for Codex');
  assert.equal((await r.holders('rt-a')).length, 1, 'the Codex login of A, in its own folder');
  assert.equal(accounts.launch('codex', ca.id).codexHome, path.join(r.data, 'codex-homes', ca.id));
  assert.equal(accounts.defaultId('claude'), second.id, 'new chats start on B too');
  // And back: A is the account it was, not a third one.
  await r.claude.signIn('a', 'rt-a-new');
  await sync.checkAll();
  assert.deepEqual(listOf(accounts).map(item => item.label), ['a@example.com', 'b@example.com']);
  assert.equal(listOf(accounts)[1].unusable, undefined);
});

test('a server without the app never keeps the login: the account the CLI left asks for a sign-in', async t => {
  const r = await rig(t, { app: false });
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start();
  assert.ok(!(await fs.readFile(r.file, 'utf8')).includes('rt-a'));
  await r.claude.signIn('b');
  await sync.checkAll();
  assert.deepEqual(listOf(accounts).map(item => [item.label, Boolean(item.signedOut)]), [['a@example.com', true], ['b@example.com', false]]);
  assert.deepEqual(await r.holders('rt-a'), []);
});

test('the CLI signs out: the account stays and says so; signing in again brings the same account back', async t => {
  const r = await rig(t);
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start();
  const [a] = listOf(accounts);
  await r.claude.signOut();
  await sync.checkAll();
  assert.match(listOf(accounts)[0].unusable, /로그아웃/);
  assert.equal(accounts.launch('claude', a.id).missing, 'signed-out');
  assert.deepEqual(await r.holders('rt-a'), [], 'a sign-out is not undone');
  await r.claude.signIn('a', 'rt-a2');
  await sync.checkAll();
  assert.deepEqual(listOf(accounts).map(item => [item.id, item.unusable]), [[a.id, undefined]]);
  // The other route: signed out again, then signed in from Settings.
  await r.claude.signOut(); await sync.checkAll();
  const back = await accounts.addClaudeLogin({ id: 'l_new', home: path.join(r.data, 'claude-homes', 'l_new'), identity: { accountKey: 'claude:u-a/o-a', email: 'a@example.com' } });
  assert.deepEqual([back.id, back.home, back.signedOut], [a.id, path.join(r.data, 'claude-homes', 'l_new'), undefined]);
});

test('a sign-in half written changes nothing', async t => {
  const r = await rig(t);
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start();
  const before = JSON.stringify(accounts.status());
  await write(path.join(r.claude.folder, '.credentials.json'), '{"claudeAiOauth":{"acc');
  await sync.checkAll();
  await write(path.join(r.claude.folder, '.credentials.json'), { claudeAiOauth: { accessToken: 'at-b', refreshToken: 'rt-b' } });
  await fs.writeFile(path.join(r.home, '.claude.json'), '{');
  await sync.checkAll();
  assert.equal(JSON.stringify(accounts.status()), before);
});

test('a removed account is only forgotten: the CLI stays signed in, and the same login comes back only when it is asked for', async t => {
  const r = await rig(t);
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start();
  await accounts.remove('claude', listOf(accounts)[0].id);
  await r.claude.signIn('a', 'rt-a2');
  await sync.checkAll();
  assert.deepEqual(listOf(accounts), []);
  assert.equal((await r.holders('rt-a2')).length, 1);
  assert.equal(accounts.launch('claude', 'cli').missing, 'removed', 'a chat does not go on with the login the user removed');
  const again = await r.start();
  assert.deepEqual(listOf(again.accounts), []);
  const added = await again.sync.folder('claude', r.claude.folder, { force: true });
  assert.equal(added.label, 'a@example.com');
  assert.equal(listOf(again.accounts).length, 1);
});

test('accounts saved with a CLI login: what pointed at it points at the account it became', async t => {
  const saved = { version: 2, cacheTtl: 'auto', agents: { claude: { defaultId: 'cli', accounts: [{ id: 'l_other', kind: 'claude-login', label: '회사', home: 'X', identity: { accountKey: 'claude:u-z/o-z', email: 'z@example.com' } }] } }, plain: {} };
  const r = await rig(t, { saved });
  await r.claude.signIn('a');
  const { accounts } = await r.start();
  const a = listOf(accounts).find(item => item.label === 'a@example.com');
  assert.equal(accounts.defaultId('claude'), a.id, 'the default was the CLI login and still is that login');
  assert.equal(accounts.movedId('claude', { sure: true }), a.id);
  assert.equal(accounts.get('claude', 'cli').id, a.id);
  assert.equal(accounts.launch('claude', 'cli').folder, r.claude.folder);
});

test('accounts saved with a CLI login that was signed out: the account new chats start on takes its place, and it is not called the same login', async t => {
  const saved = { version: 2, cacheTtl: 'auto', agents: { claude: { defaultId: 'l_two', accounts: [{ id: 'l_one', kind: 'claude-login', label: '하나', home: 'X' }, { id: 'l_two', kind: 'claude-login', label: '둘', home: 'Y' }] } }, plain: {} };
  const r = await rig(t, { saved });
  const { accounts, sync } = await r.start();
  assert.deepEqual([accounts.movedId('claude'), accounts.movedId('claude', { sure: true })], ['l_two', null]);
  await r.claude.signIn('a');
  await sync.checkAll();
  assert.equal(accounts.movedId('claude'), 'l_two', 'settled once');
});

test('a key is never what a chat without one falls on', async t => {
  const r = await rig(t);
  const { accounts, sync } = await r.start();
  const key = await accounts.addKey('claude', { key: 'sk-ant-api03-aaaaaaaa1111' });
  await sync.checkAll();
  assert.equal(accounts.defaultId('claude'), key.id, 'the only account is where new chats start');
  assert.ok(accounts.unnamed('claude', 'cli'));
  assert.deepEqual(accounts.launch('claude', 'cli'), { env: {}, args: [] });
});

test('a CLI set up without a sign-in is an account too, and runs with the environment as it is', async t => {
  const env = { ANTHROPIC_API_KEY: 'sk-ant-api03-environment9999' }, r = await rig(t, { env });
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start();
  const own = listOf(accounts).find(item => item.kind === 'env');
  assert.equal(own.label, '환경 변수 API 키 ••••9999');
  assert.equal(accounts.get('claude', 'cli').id, own.id, 'the CLI prefers the key to the sign-in');
  assert.ok(!('ANTHROPIC_API_KEY' in accounts.launch('claude', own.id).env));
  assert.ok(!JSON.stringify(accounts.status()).includes('environment9999'));
  delete env.ANTHROPIC_API_KEY;
  await sync.checkAll();
  assert.match(listOf(accounts).find(item => item.kind === 'env').unusable, /로그아웃/);
  await write(path.join(r.codex.folder, 'config.toml'), 'model_provider = "azure"\n[profiles.x]\nmodel_provider = "other"\n');
  assert.deepEqual(await readEnvLogin('codex', { env: {}, folder: r.codex.folder, home: r.home }), { key: 'env:model_provider', label: 'Codex azure', first: true });
});

test('a folder the environment names is one account of its own, launched with its name', async t => {
  const r = await rig(t);
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start(), work = path.join(r.home, '.claude-work');
  await write(path.join(work, '.credentials.json'), { claudeAiOauth: { accessToken: 'at-w', refreshToken: 'rt-w' } });
  await write(path.join(work, '.claude.json'), { oauthAccount: claudeWho('w') });
  const found = await discoverAccounts('claude', { env: {}, home: r.home, registered: { identities: new Set(['claude:u-a/o-a']), keys: new Set(), links: new Set() },
    readClaude: async () => ({ token: 't', plan: 'Max' }), profile: async token => token && null });
  assert.ok(found.every(item => item.kind === 'login-dir'), 'the CLI\'s own folder is a login folder like the others');
  const account = await sync.folder('claude', work, { force: true });
  assert.deepEqual([account.label, account.viaVariable], ['w@example.com', true]);
  assert.equal(accounts.launch('claude', account.id).env.CLAUDE_CONFIG_DIR, work);
  assert.equal(listOf(accounts).length, 2);
});

test('macOS: Claude keeps its login in the keychain, so the account the CLI left asks for a sign-in', async t => {
  const r = await rig(t);
  await r.claude.signIn('a'); await fs.rm(path.join(r.claude.folder, '.credentials.json'));
  const read = await readFolderLogin('claude', { folder: r.claude.folder, home: r.home, platform: 'darwin', readClaude: async () => ({ token: 't' }) });
  assert.deepEqual([read.state, read.key, read.keep], ['in', 'claude:u-a/o-a', null]);
  const accounts = createAgentAccounts({ file: r.file, plant: plantLogin }); await accounts.load();
  const sync = createLoginSync({ accounts, env: () => ({}), home: r.home, confirmMs: 5, platform: 'darwin', readClaude: async () => ({ token: 't' }), agents: ['claude'] });
  await sync.checkAll();
  await write(path.join(r.home, '.claude.json'), { oauthAccount: claudeWho('longer-name') });
  await sync.checkAll();
  assert.deepEqual(listOf(accounts).map(item => [item.label, Boolean(item.signedOut)]), [['a@example.com', true], ['longer-name@example.com', false]]);
  assert.equal(accounts.defaultId('claude'), listOf(accounts)[1].id);
});

test('saved settings and records: every "cli" that names an account becomes its id, other uses of the word stay', async t => {
  const idOf = agent => ({ claude: 'l_a', codex: null, grok: null })[agent];
  assert.deepEqual(withMovedAccounts({ accounts: { claude: ['cli', 'k_1'], codex: ['cli'] }, credit: { claude: { cli: { cap: 1 } } }, credits: { 'claude:cli': 2, 'codex:cli': 3 }, runners: [{ agent: 'claude', account: 'cli', mode: 'cli' }, { agent: 'codex', account: 'cli' }] }, idOf),
    { accounts: { claude: ['l_a', 'k_1'], codex: ['cli'] }, credit: { claude: { l_a: { cap: 1 } } }, credits: { 'claude:l_a': 2, 'codex:cli': 3 }, runners: [{ agent: 'claude', account: 'l_a', mode: 'cli' }, { agent: 'codex', account: 'cli' }] });
  const r = await rig(t), app = path.join(r.data, 'app-state.json'), ledger = path.join(r.data, 'orchestration', 'o', 'x', 'ledger.json');
  await write(app, { settings: { defaultMode: 'cli', orchestration: { accounts: { claude: ['cli'] } } } });
  await write(ledger, { runners: [{ agent: 'claude', account: 'cli' }] });
  assert.equal((await moveAccountRefs(r.data, idOf)).length, 2);
  assert.deepEqual((await json(app)).settings, { defaultMode: 'cli', orchestration: { accounts: { claude: ['l_a'] } } });
  assert.equal((await json(ledger)).runners[0].account, 'l_a');
  assert.deepEqual(await moveAccountRefs(r.data, idOf), [], 'a second start writes nothing');
});

test('a conversation goes on in the folder its account moved to; the longer record wins', async t => {
  const r = await rig(t), from = path.join(r.root, 'one'), to = path.join(r.root, 'two'), id = '01234567-89ab-cdef-0123-456789abcdef', name = path.join('projects', 'p', `${id}.jsonl`);
  await write(path.join(from, name), 'a\nb\n');
  assert.equal(await carrySession({ from, to, sessionId: id }), path.join(to, name));
  await write(path.join(to, name), 'a\nb\nc\n');
  assert.equal(await carrySession({ from, to, sessionId: id }), null);
  assert.equal(await fs.readFile(path.join(to, name), 'utf8'), 'a\nb\nc\n');
  assert.equal(await exists(path.join(from, name)), true);
});

// An account signed in from Settings: its login is in a folder of ADE's.
async function added(r, accounts, name, { id = `l_${name}`, agent = 'claude' } = {}) {
  const home = path.join(r.data, `${agent}-homes`, id);
  if (agent === 'codex') {
    await write(path.join(home, 'auth.json'), { tokens: { access_token: `at-${name}`, refresh_token: `rt-${name}`, account_id: name, id_token: idToken({ email: `${name}@example.com` }) } });
    return accounts.addCodexLogin({ id, home, identity: { accountKey: `codex:${name}`, email: `${name}@example.com` } });
  }
  await write(path.join(home, '.credentials.json'), { claudeAiOauth: { accessToken: `at-${name}`, refreshToken: `rt-${name}`, expiresAt: 5 } });
  await write(path.join(home, '.claude.json'), { oauthAccount: claudeWho(name) });
  return accounts.addClaudeLogin({ id, home, identity: { accountKey: `claude:u-${name}/o-${name}`, email: `${name}@example.com` } });
}
const cliLogin = async r => ({ token: (await json(path.join(r.claude.folder, '.credentials.json'))).claudeAiOauth.refreshToken, email: (await json(path.join(r.home, '.claude.json'))).oauthAccount.emailAddress });

test('the account chosen for new chats is who the CLI is signed in as: the logins change places and nothing else changes', async t => {
  const r = await rig(t);
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start(), [a] = listOf(accounts);
  await added(r, accounts, 'b');
  assert.equal(accounts.defaultId('claude'), a.id);
  // What else is in the CLI's files: its projects, an MCP server's sign-in, and what the server handed A's organization.
  await write(path.join(r.home, '.claude.json'), { projects: { x: 1 }, mcpServers: { m: {} }, oauthAccount: claudeWho('a') });
  await write(path.join(r.claude.folder, '.credentials.json'), { claudeAiOauth: { accessToken: 'at-a', refreshToken: 'rt-a' }, mcpOAuth: { m: 'main' } });
  await write(path.join(r.claude.folder, 'remote-settings.json'), { of: 'a' });
  const bHome = path.join(r.data, 'claude-homes', 'l_b'), aHome = path.join(r.data, 'claude-homes', a.id);
  await write(path.join(bHome, '.credentials.json'), { claudeAiOauth: { accessToken: 'at-b', refreshToken: 'rt-b' }, mcpOAuth: { m: 'b', n: 'b' } });

  await accounts.setDefault('claude', 'l_b');
  await sync.check('claude');
  assert.deepEqual(await cliLogin(r), { token: 'rt-b', email: 'b@example.com' });
  const state = await json(path.join(r.home, '.claude.json'));
  assert.deepEqual([state.projects, state.mcpServers], [{ x: 1 }, { m: {} }]);
  assert.deepEqual((await json(path.join(r.claude.folder, '.credentials.json'))).mcpOAuth, { m: 'main', n: 'b' }, 'the servers signed in to stay so');
  assert.deepEqual([await r.holders('rt-a'), await r.holders('rt-b')], [[path.join('data', 'claude-homes', a.id, '.credentials.json')], [path.join('home', '.claude', '.credentials.json')]], 'each login can be renewed in one folder only');
  assert.deepEqual([await exists(path.join(r.claude.folder, 'remote-settings.json')), (await json(path.join(aHome, 'remote-settings.json'))).of], [false, 'a'], 'an organization\'s settings never meet another account');
  assert.deepEqual([accounts.launch('claude', 'l_b').folder, accounts.launch('claude', a.id).claudeHome], [r.claude.folder, aHome]);
  assert.deepEqual(sync.terminal('claude'), { id: 'l_b' });
  assert.deepEqual((await fs.readdir(r.claude.folder)).filter(name => name.includes('lock')), []);

  // B is renewed by the CLI: a chat that was answering in B's old folder keeps an access token that works, never one that renews.
  await r.claude.signIn('b', 'rt-b2'); await sync.check('claude');
  assert.equal((await json(path.join(bHome, '.credentials.json'))).claudeAiOauth.refreshToken, '');
  assert.equal((await r.holders('rt-b2')).length, 1);
  // And back, also after a restart.
  await accounts.setDefault('claude', a.id);
  const again = await r.start();
  assert.deepEqual(await cliLogin(r), { token: 'rt-a', email: 'a@example.com' });
  assert.deepEqual([(await r.holders('rt-a')).length, await r.holders('rt-b2')], [1, [path.join('data', 'claude-homes', 'l_b', '.credentials.json')]]);
  assert.deepEqual(listOf(again.accounts).map(item => [item.id, Boolean(item.signedOut), Boolean(item.inPlace)]), [[a.id, false, true], ['l_b', false, false]]);
});

test('Codex too, and a CLI nobody had signed in to', async t => {
  const r = await rig(t);
  const { accounts, sync } = await r.start();
  await added(r, accounts, 'a', { agent: 'codex', id: 'c_a' }); await added(r, accounts, 'b', { agent: 'codex', id: 'c_b' }); await added(r, accounts, 'a');
  await sync.checkAll();
  assert.equal((await json(path.join(r.codex.folder, 'auth.json'))).tokens.refresh_token, 'rt-a', 'the first account is the terminal\'s as well');
  assert.deepEqual(await cliLogin(r), { token: 'rt-a', email: 'a@example.com' });
  assert.equal((await json(path.join(r.home, '.claude.json'))).hasCompletedOnboarding, true, 'the CLI does not open with its sign-in screen');
  await accounts.setDefault('codex', 'c_b'); await sync.check('codex');
  assert.equal((await json(path.join(r.codex.folder, 'auth.json'))).tokens.refresh_token, 'rt-b');
  assert.equal((await json(path.join(r.data, 'codex-homes', 'c_a', 'auth.json'))).tokens.refresh_token, 'rt-a');
  assert.deepEqual([(await r.holders('rt-b')).length, sync.terminal('codex')], [1, { id: 'c_b' }]);
});

test('signing in or out with the CLI is a choice too: the last one stands', async t => {
  const r = await rig(t);
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start(), [a] = listOf(accounts);
  await added(r, accounts, 'b');
  // Signed in as an account that had a folder of its own: that one is the default, and the new login is the only one.
  await r.claude.signIn('b', 'rt-b-new'); await sync.check('claude');
  assert.deepEqual([accounts.defaultId('claude'), sync.terminal('claude'), accounts.launch('claude', 'l_b').folder], ['l_b', { id: 'l_b' }, r.claude.folder]);
  assert.deepEqual([(await r.holders('rt-b')).length, (await r.holders('rt-b-new')).length, (await r.holders('rt-a')).length], [0, 1, 1]);
  // Signed out there: ADE does not sign it in again by itself, only when an account is chosen.
  await r.claude.signOut(); await sync.check('claude'); await sync.check('claude');
  assert.equal(accounts.defaultId('claude'), a.id);
  assert.deepEqual([sync.terminal('claude'), await exists(path.join(r.claude.folder, '.credentials.json'))], [{ id: null }, false]);
  await accounts.setDefault('claude', a.id); await sync.check('claude');
  assert.deepEqual(await cliLogin(r), { token: 'rt-a', email: 'a@example.com' });
});

test('a chat that is answering on the terminal\'s account is waited for; a token renewed at that moment is the one that moves', async t => {
  let working = 1;
  const asked = [], r = await rig(t, { busy: async (agent, id) => { asked.push(id); return working; } });
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start(), [a] = listOf(accounts);
  await added(r, accounts, 'b');
  await accounts.setDefault('claude', 'l_b'); await sync.check('claude');
  assert.deepEqual([(await cliLogin(r)).token, sync.terminal('claude').code, asked], ['rt-a', 'busy', [a.id]]);
  assert.match(sync.terminal('claude').note, /채팅 1개/);
  // The CLI is renewing A (it holds its lock) while ADE wants to move it.
  working = 0;
  const lock = path.join(r.claude.folder, '.oauth_refresh.lock');
  await fs.mkdir(lock);
  const moving = sync.check('claude');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await cliLogin(r)).token, 'rt-a');
  await r.claude.signIn('a', 'rt-a2'); await fs.rmdir(lock);
  await moving;
  assert.equal((await cliLogin(r)).token, 'rt-b');
  assert.deepEqual([(await r.holders('rt-a2')).length, (await r.holders('rt-a')).length], [1, 0]);
});

test('a running CLI that saves its state with the name it knew does not change who is signed in', async t => {
  const r = await rig(t);
  await r.claude.signIn('a');
  const { accounts, sync } = await r.start();
  await added(r, accounts, 'b');
  await accounts.setDefault('claude', 'l_b'); await sync.check('claude');
  await write(path.join(r.home, '.claude.json'), { late: 1, oauthAccount: claudeWho('a') });
  await sync.check('claude');
  assert.deepEqual([accounts.defaultId('claude'), await cliLogin(r), (await json(path.join(r.home, '.claude.json'))).late], ['l_b', { token: 'rt-b', email: 'b@example.com' }, 1]);
  assert.equal(listOf(accounts).length, 2);
});

test('what a terminal cannot be signed in as leaves its login alone and says why', async t => {
  const r = await rig(t);
  await r.claude.signIn('a'); await r.codex.signIn('a');
  const { accounts, sync } = await r.start();
  const key = await accounts.addKey('claude', { key: 'sk-ant-api03-test' });
  await accounts.setDefault('claude', key.id); await sync.check('claude');
  assert.deepEqual([sync.terminal('claude').code, (await cliLogin(r)).token], ['key', 'rt-a']);
  await added(r, accounts, 'b', { agent: 'codex', id: 'c_b' });
  await write(path.join(r.codex.folder, 'config.toml'), 'cli_auth_credentials_store = "keyring"');
  await accounts.setDefault('codex', 'c_b'); await sync.check('codex');
  assert.deepEqual([sync.terminal('codex').code, (await json(path.join(r.codex.folder, 'auth.json'))).tokens.refresh_token], ['keyring', 'rt-a']);

  const env = await rig(t, { env: { ANTHROPIC_API_KEY: 'sk-ant-api03-env' } }), one = await env.start();
  await added(env, one.accounts, 'b'); await one.accounts.setDefault('claude', 'l_b'); await one.sync.check('claude');
  assert.equal(one.sync.terminal('claude').code, 'env');
  const test_ = await rig(t, { mayWrite: () => false }), two = await test_.start();
  await added(test_, two.accounts, 'b'); await two.sync.check('claude');
  assert.deepEqual([two.sync.terminal('claude').code, await exists(path.join(test_.claude.folder, '.credentials.json'))], ['off', false]);
  const lost = await r.start(); // the login of the chosen account is gone from its folder
  await added(r, lost.accounts, 'c'); await fs.rm(path.join(r.data, 'claude-homes', 'l_c', '.credentials.json'));
  await lost.accounts.setDefault('claude', 'l_c'); await lost.sync.check('claude');
  assert.deepEqual([lost.sync.terminal('claude').code, (await cliLogin(r)).token], ['signed-out', 'rt-a']);
});

test('accounts saved before the two went together: the chosen account becomes the terminal\'s at the first start', async t => {
  const r = await rig(t);
  await r.claude.signIn('a');
  const { accounts } = await r.start(), [a] = listOf(accounts);
  await added(r, accounts, 'b');
  const saved = await json(r.file);
  await write(r.file, { ...saved, version: 3, agents: { ...saved.agents, claude: { ...saved.agents.claude, defaultId: 'l_b', want: undefined } } });
  const next = await r.start();
  assert.deepEqual([(await cliLogin(r)).token, next.sync.terminal('claude'), listOf(next.accounts).find(item => item.id === a.id).signedOut], ['rt-b', { id: 'l_b' }, undefined]);
  // Settled: a sign-out there is not undone by the next start.
  await r.claude.signOut(); await next.sync.check('claude');
  const last = await r.start();
  assert.equal(last.sync.terminal('claude').id, null);
});

// A sign-in made in Settings: the CLI put the login into a new folder of ADE's (account-login.js), and the server registers it as index.js does.
const loginFiles = {
  codex: (name, token, at) => ({ 'auth.json': { tokens: { access_token: `at-${token}`, refresh_token: token, account_id: name, id_token: idToken({ email: `${name}@example.com` }) }, last_refresh: new Date(at).toISOString() } }),
  claude: (name, token, at) => ({ '.credentials.json': { claudeAiOauth: { accessToken: `at-${token}`, refreshToken: token, expiresAt: at + 8 * 3600_000 } }, '.claude.json': { oauthAccount: claudeWho(name) } })
};
const loginAt = async (r, agent, folder, name, token, at) => { for (const [file, data] of Object.entries(loginFiles[agent](name, token, at))) await write(file === '.claude.json' && folder === r.claude.folder ? path.join(r.home, file) : path.join(folder, file), data); };
async function signedInAgain(r, { accounts, sync }, agent, name, token, at, id = `x_${token.replace(/\W/g, '').toLowerCase()}`) {
  const home = path.join(r.data, `${agent}-homes`, id);
  await loginAt(r, agent, home, name, token, at);
  const account = await sync.renew(agent, home) ?? await accounts[agent === 'codex' ? 'addCodexLogin' : 'addClaudeLogin']({ id, home, identity: (await readFolderLogin(agent, { folder: home, viaVariable: true, home: r.home, platform: 'linux' })).identity });
  return { account, home };
}
const DAY = 86_400_000, OLD = Date.UTC(2026, 11, 24), NEW = OLD + 3 * DAY;
const fileOf = { codex: 'auth.json', claude: '.credentials.json' };

for (const agent of ['codex', 'claude']) {
  const cli = r => r[agent].folder, inCli = path.join('home', `.${agent}`, fileOf[agent]);

  test(`${agent}: signing in again from Settings renews the account where it is kept, and the terminal goes on with the new login`, async t => {
    const asked = [], r = await rig(t, { busy: async (_agent, id) => { asked.push(id); return 0; } });
    await loginAt(r, agent, cli(r), 'a', 'rt-old', OLD); // the provider ended this one: nothing in the file says so
    const on = await r.start(), { accounts, sync } = on, [a] = listOf(accounts, agent);
    const { account, home } = await signedInAgain(r, on, agent, 'a', 'rt-new', NEW);
    await sync.check(agent); await sync.check(agent);
    assert.deepEqual([account.id, account.renewed, account.home], [a.id, true, cli(r)]);
    assert.deepEqual([await r.holders('rt-new'), await r.holders('rt-old')], [[inCli], []], 'the new login, in one folder');
    assert.equal(await exists(home), false, 'the folder it was made in is gone');
    assert.deepEqual([listOf(accounts, agent).map(item => item.id), accounts.defaultId(agent), sync.terminal(agent)], [[a.id], a.id, { id: a.id }]);
    assert.deepEqual(asked, [a.id], 'its idle chats let go of the old login');
    // It is the login the account keeps when the CLI signs in as somebody else, and after a restart.
    const again = await r.start();
    await loginAt(r, agent, cli(r), 'b', 'rt-b', NEW + DAY); await again.sync.check(agent);
    assert.deepEqual(await r.holders('rt-new'), [path.join('data', `${agent}-homes`, a.id, fileOf[agent])]);
  });

  test(`${agent}: an account taken off the list and signed in to again keeps the new login, not the one the terminal still had`, async t => {
    const r = await rig(t);
    await loginAt(r, agent, cli(r), 'a', 'rt-old', OLD);
    const on = await r.start(), { accounts, sync } = on;
    await accounts.remove(agent, listOf(accounts, agent)[0].id); await sync.check(agent);
    const { account } = await signedInAgain(r, on, agent, 'a', 'rt-new', NEW);
    await sync.check(agent); await sync.check(agent);
    assert.equal(account.renewed, undefined, 'a new account of the list');
    assert.deepEqual([await r.holders('rt-new'), await r.holders('rt-old')], [[inCli], []]);
    assert.deepEqual([listOf(accounts, agent).map(item => [item.id, item.home]), sync.terminal(agent)], [[[account.id, cli(r)]], { id: account.id }]);
  });

  test(`${agent}: a login the terminal made or renewed later stays the one`, async t => {
    const r = await rig(t), on = await r.start(), { accounts, sync } = on;
    const { account } = await signedInAgain(r, on, agent, 'a', 'rt-settings', OLD);
    await loginAt(r, agent, cli(r), 'a', 'rt-terminal', NEW);
    await sync.check(agent); await sync.check(agent);
    assert.deepEqual([await r.holders('rt-terminal'), await r.holders('rt-settings')], [[inCli], []]);
    assert.equal(accounts.byKey(agent, account.identity.accountKey).home, cli(r));
  });

  test(`${agent}: an account the terminal does not use is renewed in its own folder; the terminal and the default stay`, async t => {
    const r = await rig(t);
    await loginAt(r, agent, cli(r), 'b', 'rt-b', OLD);
    const on = await r.start(), { accounts, sync } = on, [b] = listOf(accounts, agent);
    const first = await signedInAgain(r, on, agent, 'a', 'rt-old', OLD);
    const second = await signedInAgain(r, on, agent, 'a', 'rt-new', NEW);
    await sync.check(agent);
    assert.deepEqual([second.account.id, second.account.home, second.account.renewed, await exists(second.home)], [first.account.id, first.home, true, false]);
    assert.deepEqual([await r.holders('rt-new'), await r.holders('rt-old'), await r.holders('rt-b')], [[path.join('data', `${agent}-homes`, first.account.id, fileOf[agent])], [], [inCli]]);
    assert.deepEqual([accounts.defaultId(agent), sync.terminal(agent)], [b.id, { id: b.id }]);
  });

  test(`${agent}: where the terminal's login may not be written, the account goes on with the new login in the new folder`, async t => {
    const r = await rig(t, { mayWrite: () => false });
    await loginAt(r, agent, cli(r), 'a', 'rt-old', OLD);
    const on = await r.start(), { accounts, sync } = on, [a] = listOf(accounts, agent);
    const { account, home } = await signedInAgain(r, on, agent, 'a', 'rt-new', NEW);
    await sync.check(agent);
    assert.deepEqual([account.id, account.home, account.inPlace, account.renewed], [a.id, home, undefined, true]);
    assert.deepEqual([await r.holders('rt-new'), await r.holders('rt-old')], [[path.join('data', `${agent}-homes`, path.basename(home), fileOf[agent])], [inCli]]);
    assert.equal(sync.terminal(agent).code, 'off');
    const again = await r.start();
    assert.deepEqual([listOf(again.accounts, agent).map(item => [item.id, item.home]), again.accounts.defaultId(agent)], [[[a.id, home]], a.id]);
  });
}

test('macOS: Claude\'s login is in the keychain, so a new sign-in moves the account to the folder it was made in and the terminal keeps its own', async t => {
  const r = await rig(t, { platform: 'darwin' });
  const accounts = createAgentAccounts({ file: r.file, plant: plantLogin, sealer });
  await accounts.load();
  const sync = createLoginSync({ accounts, env: () => ({}), home: r.home, confirmMs: 5, platform: 'darwin', readClaude: async () => ({ token: 't' }), agents: ['claude'] });
  await write(path.join(r.home, '.claude.json'), { oauthAccount: claudeWho('a') });
  await sync.checkAll();
  const [a] = listOf(accounts), home = path.join(r.data, 'claude-homes', 'l_new');
  await write(path.join(home, '.claude.json'), { oauthAccount: claudeWho('a') });
  const renewed = await sync.renew('claude', home);
  await sync.check('claude');
  assert.deepEqual([renewed.id, renewed.home, accounts.launch('claude', a.id).claudeHome, await exists(home)], [a.id, home, home, true]);
  assert.equal(sync.terminal('claude').code, 'platform');
});

test('a sign-in to nobody in the list, to a signed-out account or to one kept as a token is not a renewal', async t => {
  const r = await rig(t), on = await r.start(), { accounts, sync } = on;
  const at = async (name, id) => { const home = path.join(r.data, 'claude-homes', id); await loginAt(r, 'claude', home, name, `rt-${id}`, NEW); return home; };
  assert.equal(await sync.renew('claude', await at('a', 'l_one')), null);
  await r.claude.signIn('a'); await sync.check('claude'); await r.claude.signOut(); await sync.check('claude');
  assert.equal(await sync.renew('claude', await at('a', 'l_two')), null, 'agent-accounts.js brings that one back');
  await accounts.addToken('claude', { token: 'sk-ant-oat01-abcdefghijklmnopqrstuv', identity: { accountKey: 'claude:u-t/o-t', email: 't@example.com' } });
  assert.equal(await sync.renew('claude', await at('t', 'l_three')), null);
  assert.equal(await exists(path.join(r.data, 'claude-homes', 'l_three')), true, 'nothing is touched');
});
