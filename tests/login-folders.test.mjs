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
async function rig(t, { env = {}, saved = null, app = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-login-folders-')), home = path.join(root, 'home'), data = path.join(root, 'data');
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  await fs.mkdir(home, { recursive: true }); await fs.mkdir(data, { recursive: true });
  const file = path.join(data, 'agent-accounts.json');
  if (saved) await write(file, saved);
  const changes = [];
  const start = async () => {
    const accounts = createAgentAccounts({ file, plant: plantLogin, sealer: app ? sealer : null });
    await accounts.load();
    const sync = createLoginSync({ accounts, env: () => env, home, confirmMs: 5, platform: 'linux', onChange: agent => changes.push(agent) });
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
  assert.equal(accounts.defaultId('claude'), 'l_settings', 'a sign-in does not change where new chats start');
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
  assert.equal(accounts.defaultId('claude'), a.id, 'new chats still start on A');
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
