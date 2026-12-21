import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentAccounts, CODEX_KEY_ENV, CODEX_PROVIDER, LEGACY_KEY } from '../apps/local-server/src/agent-accounts.js';
import { ensureCodexHome, readCodexIdentity } from '../apps/local-server/src/codex-home.js';
import { findLoginUrl, findToken } from '../apps/local-server/src/account-login.js';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
const until = async predicate => { for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail('chat did not settle'); };
const tempDir = prefix => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const removeDir = dir => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });

async function store(options = {}) {
  const dir = await tempDir('ade-accounts-');
  const file = path.join(dir, 'agent-accounts.json'), legacyFile = path.join(dir, 'agent-keys.json');
  const make = () => createAgentAccounts({ file, legacyFile, ...options });
  const accounts = make();
  await accounts.load();
  return { dir, file, legacyFile, accounts, make };
}

test('accounts: the CLI login is always there; keys are added, masked, kept across a restart and launched by id', async () => {
  const { dir, file, accounts, make } = await store();
  try {
    assert.deepEqual(accounts.launch('claude', 'cli'), { env: {}, args: [] });
    assert.equal(accounts.defaultId('claude'), 'cli');
    const a = await accounts.addKey('claude', { key: '  sk-ant-api03-aaaaaaaa1111  ', label: '회사' });
    const b = await accounts.addKey('claude', { key: 'sk-ant-api03-bbbbbbbb2222' });
    assert.equal(a.hint, '••••••••1111');
    assert.equal(b.label, 'API 키 2222');
    await assert.rejects(accounts.addKey('claude', { key: 'sk-ant-api03-bbbbbbbb2222' }), { code: 'ACCOUNT_EXISTS' });
    const launch = accounts.launch('claude', a.id);
    assert.equal(launch.env.ANTHROPIC_API_KEY, 'sk-ant-api03-aaaaaaaa1111');
    // Other sources' logins are taken out: an .envrc or the server's own ANTHROPIC_API_KEY never wins over the chat's account.
    assert.ok('CLAUDE_CODE_OAUTH_TOKEN' in launch.env && launch.env.CLAUDE_CODE_OAUTH_TOKEN === undefined);
    assert.ok('ANTHROPIC_AUTH_TOKEN' in launch.env && launch.env.ANTHROPIC_AUTH_TOKEN === undefined);
    assert.equal(accounts.launch('claude', b.id).env.ANTHROPIC_API_KEY, 'sk-ant-api03-bbbbbbbb2222');
    assert.equal(accounts.authOf('claude', a.id), 'key');
    assert.equal(accounts.authOf('claude', 'cli'), 'login');
    assert.notEqual(accounts.signature('claude', a.id), accounts.signature('claude', b.id));
    assert.ok(!accounts.signature('claude', a.id).includes('1111'));
    const status = JSON.stringify(accounts.status());
    assert.ok(!status.includes('aaaaaaaa') && !status.includes('bbbbbbbb'), 'no secret reaches the page');
    // Without the app the secrets stay in the 0600 file, as agent-keys.json did.
    assert.equal(accounts.status().storage, 'file');
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    const again = make(); await again.load();
    assert.equal(again.launch('claude', a.id).env.ANTHROPIC_API_KEY, 'sk-ant-api03-aaaaaaaa1111');
    // A removed account is never replaced by another: launch says so and the chat refuses to start.
    await accounts.remove('claude', a.id);
    assert.equal(accounts.launch('claude', a.id).missing, 'removed');
    await assert.rejects(accounts.remove('claude', 'cli'), { code: 'INVALID_INPUT' });
  } finally { await removeDir(dir); }
});

test('accounts: the setting for new chats is only a default; a removed default falls back to the CLI login', async () => {
  const { dir, accounts } = await store();
  try {
    const a = await accounts.addKey('claude', { key: 'sk-ant-api03-aaaaaaaa1111' });
    await accounts.setDefault('claude', a.id);
    assert.equal(accounts.defaultId('claude'), a.id);
    assert.equal(accounts.keyId('claude'), a.id);
    await assert.rejects(accounts.setDefault('claude', 'k_nothere'), { code: 'NOT_FOUND' });
    await accounts.remove('claude', a.id);
    assert.equal(accounts.defaultId('claude'), 'cli');
    assert.equal(accounts.keyId('claude'), null);
  } finally { await removeDir(dir); }
});

test('accounts: Claude tokens and Codex keys through -c overrides; Grok takes no saved key', async () => {
  const { dir, accounts } = await store();
  try {
    const token = await accounts.addToken('claude', { token: 'sk-ant-oat01-tokentokentokentoken', identity: { accountKey: 'claude:u1', email: 'me@example.com', plan: 'Max' } });
    assert.deepEqual([token.kind, token.label, token.hint], ['token', 'me@example.com', 'me@example.com']);
    const claude = accounts.launch('claude', token.id).env;
    assert.equal(claude.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-tokentokentokentoken');
    assert.ok('ANTHROPIC_API_KEY' in claude && claude.ANTHROPIC_API_KEY === undefined);
    assert.equal(accounts.authOf('claude', token.id), 'login', 'a subscription bills the plan');
    assert.deepEqual(accounts.identity('claude', token.id).accountKey, 'claude:u1');
    await assert.rejects(accounts.addToken('codex', { token: 'sk-ant-oat01-tokentokentokentoken' }), { code: 'INVALID_INPUT' });
    const codexKey = await accounts.addKey('codex', { key: 'sk-proj-codexkey9999' });
    const codex = accounts.launch('codex', codexKey.id);
    assert.equal(codex.env[CODEX_KEY_ENV], 'sk-proj-codexkey9999');
    assert.ok(codex.args.includes(`model_provider="${CODEX_PROVIDER}"`));
    assert.ok(!codex.args.join(' ').includes('codexkey'), 'the key never goes on the command line');
    await assert.rejects(accounts.addKey('cursor', { key: 'key_cursor0000' }), { code: 'INVALID_INPUT' });
    assert.equal(accounts.get('cursor', 'cli'), null, 'Cursor has no accounts any more');
    const login = await accounts.addCodexLogin({ id: 'c_abc', home: path.join(dir, 'home'), identity: { accountKey: 'codex:acc', email: 'x@y.z', plan: 'plus' } });
    assert.deepEqual([login.kind, accounts.launch('codex', 'c_abc').codexHome], ['codex-login', path.join(dir, 'home')]);
    await assert.rejects(accounts.addCodexLogin({ id: 'c_def', home: path.join(dir, 'other'), identity: { accountKey: 'codex:acc' } }), { code: 'ACCOUNT_EXISTS' });
  } finally { await removeDir(dir); }
});

test('accounts: a subscription account is named by its e-mail; without one the name is numbered and later renamed by the e-mail it learns', async () => {
  const { dir, accounts } = await store();
  try {
    // setup-token's token often cannot read its profile: the e-mail of the row the user signed in from names it (a hint), else a numbered name.
    const hinted = await accounts.addToken('claude', { token: 'sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa', label: 'work@example.com' });
    assert.equal(hinted.label, 'work@example.com');
    const plain = await accounts.addToken('claude', { token: 'sk-ant-oat01-bbbbbbbbbbbbbbbbbbbb' });
    const second = await accounts.addToken('claude', { token: 'sk-ant-oat01-cccccccccccccccccccc' });
    assert.deepEqual([plain.label, second.label], ['구독 계정 2', '구독 계정 3'], 'a second unnamed account is not called the same as the first');
    // The e-mail read later replaces a default name, never one the user chose.
    const read = await accounts.update('claude', plain.id, { identity: { accountKey: 'claude:u2', email: 'late@example.com', plan: 'Pro' } });
    assert.equal(read.label, 'late@example.com');
    await accounts.update('claude', second.id, { label: '내 계정' });
    const kept = await accounts.update('claude', second.id, { identity: { accountKey: 'claude:u3', email: 'other@example.com' } });
    assert.equal(kept.label, '내 계정');
    const login = await accounts.addCodexLogin({ id: 'c_one', home: path.join(dir, 'home'), identity: { accountKey: 'codex:1', email: 'gpt@example.com' } });
    assert.equal(login.label, 'gpt@example.com');
    const noMail = await accounts.addCodexLogin({ id: 'c_two', home: path.join(dir, 'home2'), identity: { accountKey: 'codex:2' } });
    assert.equal(noMail.label, 'ChatGPT 계정 2');
  } finally { await removeDir(dir); }
});

test('accounts: Claude cache lifetime goes on every Claude account and survives a restart', async () => {
  const { dir, accounts, make } = await store();
  try {
    const a = await accounts.addKey('claude', { key: 'sk-ant-api03-aaaaaaaa1111' });
    await accounts.setCacheTtl('1h');
    assert.equal(accounts.launch('claude', a.id).env.ENABLE_PROMPT_CACHING_1H, '1');
    assert.deepEqual(accounts.launch('claude', 'cli').env, { ENABLE_PROMPT_CACHING_1H: '1' });
    assert.ok(accounts.signature('claude', 'cli').endsWith(':1h'));
    assert.deepEqual(accounts.launch('codex', 'cli'), { env: {}, args: [] });
    const again = make(); await again.load();
    assert.equal(again.status().cacheTtl, '1h');
    await assert.rejects(accounts.setCacheTtl('2h'));
  } finally { await removeDir(dir); }
});

test('accounts: agent-keys.json becomes one key account per agent, the one in use becomes the default, and the old file goes', async () => {
  const dir = await tempDir('ade-accounts-legacy-');
  try {
    const legacyFile = path.join(dir, 'agent-keys.json');
    // Fake keys, built so secret scanners do not take the fixture for a credential.
    const claudeKey = ['sk-ant-api03', 'legacy0001'].join('-'), codexKey = ['sk-proj', 'legacy0002'].join('-');
    await fs.writeFile(legacyFile, JSON.stringify({ version: 1, claude: { key: claudeKey, use: true }, codex: { key: codexKey, use: false }, cursor: { key: 'key_cursor_old', use: true }, grok: { key: '', use: false }, cacheTtl: '5m' }));
    const accounts = createAgentAccounts({ file: path.join(dir, 'agent-accounts.json'), legacyFile });
    await accounts.load();
    assert.equal(accounts.defaultId('claude'), LEGACY_KEY);
    assert.equal(accounts.defaultId('codex'), 'cli');
    assert.equal(accounts.launch('claude', LEGACY_KEY).env.ANTHROPIC_API_KEY, claudeKey);
    assert.equal(accounts.launch('codex', LEGACY_KEY).env[CODEX_KEY_ENV], codexKey);
    assert.equal(accounts.status().cacheTtl, '5m');
    assert.equal(accounts.status().agents.cursor, undefined, 'a Cursor key in the old file is dropped, not carried over');
    // A chat from before accounts: 'key' meant that one key, 'login' the CLI login. Today's default plays no part.
    assert.equal(accounts.legacyId('claude', 'key'), LEGACY_KEY);
    assert.equal(accounts.legacyId('claude', 'login'), 'cli');
    assert.equal(accounts.legacyId('grok', 'key'), 'cli', 'a key from the environment (none saved) keeps running on the environment');
    await assert.rejects(fs.access(legacyFile));
  } finally { await removeDir(dir); }
});

test('accounts: with the app the secrets are sealed and only the sealed text is on disk; a locked keychain blocks, never falls back', async () => {
  const sealer = { seal: async text => Buffer.from(`sealed:${text}`).toString('base64'), open: async value => { const text = Buffer.from(value, 'base64').toString('utf8'); if (!text.startsWith('sealed:')) throw new Error('bad'); return text.slice(7); } };
  const { dir, file, accounts } = await store({ sealer });
  try {
    const a = await accounts.addKey('codex', { key: 'key_codex_sealed_1' });
    const disk = await fs.readFile(file, 'utf8');
    assert.ok(!disk.includes('key_codex_sealed_1'));
    assert.equal(JSON.parse(disk).plain, undefined);
    assert.equal(accounts.status().storage, 'keychain');
    const reopened = createAgentAccounts({ file, sealer }); await reopened.load();
    assert.equal(reopened.launch('codex', a.id).env[CODEX_KEY_ENV], 'key_codex_sealed_1');
    const locked = createAgentAccounts({ file, sealer: { seal: sealer.seal, open: async () => { throw new Error('locked'); } } }); await locked.load();
    assert.equal(locked.launch('codex', a.id).missing, 'locked');
    await assert.rejects(locked.addKey('codex', { key: 'key_codex_other_2' }), { code: 'SECRETS_LOCKED' });
  } finally { await removeDir(dir); }
});

test('accounts: while the keychain is locked no change is made, so the sealed keys and tokens are never overwritten with an empty set', async () => {
  const sealer = { seal: async text => Buffer.from(`sealed:${text}`).toString('base64'), open: async value => { const text = Buffer.from(value, 'base64').toString('utf8'); if (!text.startsWith('sealed:')) throw new Error('bad'); return text.slice(7); } };
  const { dir, file, accounts } = await store({ sealer });
  try {
    const a = await accounts.addKey('codex', { key: 'key_codex_sealed_1' });
    const before = await fs.readFile(file, 'utf8');
    const locked = createAgentAccounts({ file, sealer: { seal: sealer.seal, open: async () => { throw new Error('locked'); } } }); await locked.load();
    const claudeLogin = { id: 'c_login_1', home: '/tmp/claude-home' };
    await assert.rejects(locked.setDefault('codex', a.id), { code: 'SECRETS_LOCKED' });
    await assert.rejects(locked.update('codex', a.id, { label: 'renamed' }), { code: 'SECRETS_LOCKED' });
    await assert.rejects(locked.remove('codex', a.id), { code: 'SECRETS_LOCKED' });
    await assert.rejects(locked.setCacheTtl('1h'), { code: 'SECRETS_LOCKED' });
    await assert.rejects(locked.addClaudeLogin(claudeLogin), { code: 'SECRETS_LOCKED' });
    await assert.rejects(locked.addCodexLogin({ id: 'x_login_1', home: '/tmp/codex-home' }), { code: 'SECRETS_LOCKED' });
    assert.equal(await fs.readFile(file, 'utf8'), before, 'the sealed file is untouched');
    assert.equal(locked.status().agents.claude.accounts.some(account => account.id === claudeLogin.id), false, 'a refused change leaves nothing half added in memory');
    const reopened = createAgentAccounts({ file, sealer }); await reopened.load();
    assert.equal(reopened.launch('codex', a.id).env[CODEX_KEY_ENV], 'key_codex_sealed_1');
  } finally { await removeDir(dir); }
});

test('accounts: a keychain that answered late is tried again by the next change instead of staying locked until the status is read', async () => {
  const seal = async text => Buffer.from(`sealed:${text}`).toString('base64');
  const open = async value => { const text = Buffer.from(value, 'base64').toString('utf8'); if (!text.startsWith('sealed:')) throw new Error('bad'); return text.slice(7); };
  const { dir, file, accounts } = await store({ sealer: { seal, open } });
  try {
    const a = await accounts.addKey('codex', { key: 'key_codex_sealed_1' });
    let slow = true;
    const late = createAgentAccounts({ file, sealer: { seal, open: async value => { if (slow) throw new Error('busy'); return open(value); } } }); await late.load();
    assert.equal(late.status().locked, true);
    slow = false; // the keychain answers now
    await late.setDefault('codex', a.id);
    const reopened = createAgentAccounts({ file, sealer: { seal, open } }); await reopened.load();
    assert.equal(reopened.launch('codex', a.id).env[CODEX_KEY_ENV], 'key_codex_sealed_1', 'the key survived the change made after the late answer');
    assert.equal(reopened.status().agents.codex.defaultId, a.id);
  } finally { await removeDir(dir); }
});

test('accounts: bad input is rejected', async () => {
  const { dir, accounts } = await store();
  try {
    await assert.rejects(accounts.addKey('gemini', { key: 'abcdefgh1234' }), { code: 'INVALID_INPUT' });
    await assert.rejects(accounts.addKey('claude', { key: 'has space inside' }), { code: 'INVALID_INPUT' });
    await assert.rejects(accounts.addKey('claude', { key: 'short' }), { code: 'INVALID_INPUT' });
    await assert.rejects(accounts.update('claude', 'k_nothere', { label: 'x' }), { code: 'NOT_FOUND' });
  } finally { await removeDir(dir); }
});

test('codex home: an account folder shares everything with the chat folder except its own auth.json', { skip: process.platform === 'win32' }, async () => {
  const dir = await tempDir('ade-codex-home-');
  try {
    const source = path.join(dir, 'codex'), home = path.join(dir, 'account');
    await fs.mkdir(path.join(source, 'sessions'), { recursive: true });
    await fs.writeFile(path.join(source, 'config.toml'), 'model = "a"\n');
    await fs.writeFile(path.join(source, 'auth.json'), '{"tokens":{"access_token":"cli"}}');
    await ensureCodexHome({ home, source });
    assert.equal(await fs.readlink(path.join(home, 'sessions')), path.join(source, 'sessions'));
    assert.equal(await fs.readlink(path.join(home, 'config.toml')), path.join(source, 'config.toml'));
    await assert.rejects(fs.lstat(path.join(home, 'auth.json')), 'the CLI login is never shared');
    // A setting Codex saved through the account (replacing the link with a newer file) goes back to the shared folder.
    await fs.rm(path.join(home, 'config.toml'));
    await new Promise(resolve => setTimeout(resolve, 20));
    await fs.writeFile(path.join(home, 'config.toml'), 'model = "b"\n');
    await fs.writeFile(path.join(source, 'AGENTS.md'), 'new');
    await ensureCodexHome({ home, source });
    assert.equal(await fs.readFile(path.join(source, 'config.toml'), 'utf8'), 'model = "b"\n');
    assert.equal(await fs.readlink(path.join(home, 'config.toml')), path.join(source, 'config.toml'));
    assert.equal(await fs.readlink(path.join(home, 'AGENTS.md')), path.join(source, 'AGENTS.md'));
    // An imported login uses the other folder's auth.json in place.
    const other = path.join(dir, 'codex-work'); await fs.mkdir(other);
    const claims = Buffer.from(JSON.stringify({ email: 'w@x.y', 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro', chatgpt_account_id: 'acc-1' } })).toString('base64url');
    await fs.writeFile(path.join(other, 'auth.json'), JSON.stringify({ tokens: { access_token: 'a', id_token: `h.${claims}.s`, account_id: 'acc-1' } }));
    await ensureCodexHome({ home, source, link: path.join(other, 'auth.json') });
    assert.equal(await fs.readlink(path.join(home, 'auth.json')), path.join(other, 'auth.json'));
    assert.deepEqual(await readCodexIdentity(path.join(home, 'auth.json')), { accountKey: 'codex:acc-1', email: 'w@x.y', plan: 'pro', apiKey: false });
  } finally { await removeDir(dir); }
});

test('codex home on Windows: folders are junctions, files copies (newer wins), databases and locks stay apart, an imported login is refused', { skip: process.platform !== 'win32' }, async () => {
  const dir = await tempDir('ade-codex-home-win-');
  try {
    const source = path.join(dir, 'codex'), home = path.join(dir, 'account');
    await fs.mkdir(path.join(source, 'sessions'), { recursive: true });
    await fs.writeFile(path.join(source, 'config.toml'), 'model = "a"\n');
    await fs.writeFile(path.join(source, 'state_5.sqlite'), 'db');
    await fs.writeFile(path.join(source, 'auth.json'), '{"tokens":{"access_token":"cli"}}');
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(home, 'auth.json'), 'own');
    await fs.writeFile(path.join(home, 'auth.lock'), '');
    await ensureCodexHome({ home, source });
    assert.ok((await fs.lstat(path.join(home, 'sessions'))).isSymbolicLink(), 'a folder is a junction');
    await fs.writeFile(path.join(home, 'sessions', 'x'), 'turn');
    assert.equal(await fs.readFile(path.join(source, 'sessions', 'x'), 'utf8'), 'turn', 'what the account writes lands in the shared folder');
    assert.equal(await fs.readFile(path.join(home, 'config.toml'), 'utf8'), 'model = "a"\n');
    await assert.rejects(fs.lstat(path.join(home, 'state_5.sqlite')), 'a database is never shared');
    assert.equal(await fs.readFile(path.join(home, 'auth.json'), 'utf8'), 'own', 'the account keeps its own login');
    await assert.rejects(fs.lstat(path.join(source, 'auth.lock')), 'a lock stays in the account');
    await new Promise(resolve => setTimeout(resolve, 20));
    await fs.writeFile(path.join(home, 'config.toml'), 'model = "b"\n');
    await ensureCodexHome({ home, source });
    assert.equal(await fs.readFile(path.join(source, 'config.toml'), 'utf8'), 'model = "b"\n', 'a newer copy goes back to the shared folder');
    await assert.rejects(ensureCodexHome({ home, source, link: path.join(dir, 'other', 'auth.json') }), { code: 'UNSUPPORTED' });
    await fs.unlink(path.join(home, 'sessions'));
  } finally { await removeDir(dir); }
});

test('login output: the token and the sign-in address are found through colours and redraws', () => {
  const output = '\u001b[2J\u001b[32mBrowser didn\'t open? Use the url below to sign in:\u001b[0m\r\nhttps://claude.ai/oauth/authorize?code=true&client_id=x\r\n\u001b[1mYour OAuth token:\u001b[0m sk-ant-oat01-AbC_d-EfGhIjKlMnOpQrStUv\r\n';
  assert.equal(findToken(output), 'sk-ant-oat01-AbC_d-EfGhIjKlMnOpQrStUv');
  assert.equal(findLoginUrl(output), 'https://claude.ai/oauth/authorize?code=true&client_id=x');
  assert.equal(findToken('no token here'), null);
});

test('a chat keeps its own account: a new chat copies the default, an older chat stays on what it ran on, and only the chat itself switches', async () => {
  const dir = await tempDir('ade-accounts-chat-');
  const { accounts } = await store();
  const calls = [];
  const spawnProcess = (file, args, options) => { calls.push({ env: options.env }); return spawn(file, args, options); };
  const adapter = { get: id => accounts.get('codex', id), legacyId: auth => accounts.legacyId('codex', auth), authOf: id => accounts.authOf('codex', id), keyId: () => accounts.keyId('codex'), identity: () => null,
    prepare: async id => { const launch = accounts.launch('codex', id); return launch.missing ? { missing: launch.missing } : {}; } };
  const base = { directory: dir, cwd: dir, agent: 'codex', executable: process.execPath, spawnProcess, accounts: adapter,
    env: id => ({ ...accounts.launch('codex', id ?? accounts.defaultId('codex')).env, CODEX_HOME: path.join(dir, 'home'), OPENAI_API_KEY: undefined }), executableArgs: id => [fixture, 'codex', ...accounts.launch('codex', id ?? accounts.defaultId('codex')).args] };
  const chats = [];
  const open = async (id, defaults) => { const chat = await openChatSession({ ...base, id, defaults }); chats.push(chat); return chat; };
  try {
    const a = await accounts.addKey('codex', { key: 'sk-proj-aaaaaaaa1111' });
    const b = await accounts.addKey('codex', { key: 'sk-proj-bbbbbbbb2222' });
    await accounts.setDefault('codex', a.id);
    const first = await open('first', { account: accounts.defaultId('codex') });
    assert.equal(first.state().account.id, a.id);
    await first.send('hello'); await until(() => first.state().status === 'idle');
    assert.equal(calls.at(-1).env[CODEX_KEY_ENV], 'sk-proj-aaaaaaaa1111');
    assert.equal(first.state().lastAccount, a.id);
    // The setting moves to B: the open chat stays on A at its next start.
    await accounts.setDefault('codex', b.id);
    await first.close(); chats.length = 0;
    const reopened = await open('first');
    assert.equal(reopened.state().account.id, a.id);
    await reopened.send('again'); await until(() => reopened.state().status === 'idle');
    assert.equal(calls.at(-1).env[CODEX_KEY_ENV], 'sk-proj-aaaaaaaa1111');
    // Switching the chat itself: the same conversation goes on with B's key.
    await reopened.set({ account: b.id });
    await reopened.send('third'); await until(() => reopened.state().status === 'idle');
    assert.equal(calls.at(-1).env[CODEX_KEY_ENV], 'sk-proj-bbbbbbbb2222');
    assert.equal(reopened.replay().events.filter(event => event.kind === 'user').length, 3);
    // A chat whose meta predates accounts ('login') is pinned to the CLI login, not to today's default (B).
    await fs.mkdir(path.join(dir, '.ade', 'chats'), { recursive: true }).catch(() => {});
    const legacy = await open('legacy', { auth: 'login' });
    await legacy.close();
    const metaFile = (await fs.readdir(dir, { recursive: true })).find(name => name.endsWith(path.join('legacy', 'meta.json')));
    if (metaFile) { const meta = JSON.parse(await fs.readFile(path.join(dir, metaFile), 'utf8').catch(() => '{}')); delete meta.account; meta.auth = 'login'; await fs.writeFile(path.join(dir, metaFile), JSON.stringify(meta)); }
    const legacyAgain = await open('legacy');
    assert.equal(legacyAgain.state().account.id, 'cli');
    // A removed account stops the chat instead of running it on something else.
    await accounts.remove('codex', b.id);
    reopened.refreshAccount();
    assert.equal(reopened.state().account.kind, 'missing');
    await reopened.close();
    const orphan = await open('first');
    await assert.rejects(orphan.send('fourth'), { code: 'ACCOUNT_MISSING' });
    // The environment's own key never reaches a chat on a registered account.
    assert.ok(calls.every(call => !('OPENAI_API_KEY' in call.env)));
  } finally {
    for (const chat of chats) await chat.close().catch(() => {});
    await removeDir(dir);
  }
});

test('chat launch reads env and executableArgs functions at every spawn', async () => {
  const dir = await tempDir('ade-keys-chat-');
  const calls = [];
  let env = { [CODEX_KEY_ENV]: 'sk-proj-first' };
  const spawnProcess = (file, args, options) => { calls.push({ args, env: options.env }); return spawn(file, args, options); };
  const options = { directory: dir, id: 'c1', cwd: dir, agent: 'codex', executable: process.execPath, spawnProcess, env: () => env, executableArgs: () => [fixture, 'codex'] };
  let chat;
  try {
    chat = await openChatSession(options);
    await chat.send('hello');
    await until(() => chat.state().status === 'idle');
    assert.deepEqual(calls.at(-1).args, [fixture, 'codex', 'app-server']);
    assert.equal(calls.at(-1).env[CODEX_KEY_ENV], 'sk-proj-first');
    // The key is switched on for an existing chat: the next start gets the new key, and its resume asks for the provider configured now
    // (the fake app-server reports FAKE_PROVIDER from config/read and fails a resume without EXPECT_PROVIDER).
    env = { [CODEX_KEY_ENV]: 'sk-proj-second', FAKE_PROVIDER: CODEX_PROVIDER, EXPECT_PROVIDER: CODEX_PROVIDER };
    await chat.close();
    chat = await openChatSession(options);
    await chat.send('again');
    await until(() => chat.state().status === 'idle');
    assert.equal(calls.at(-1).env[CODEX_KEY_ENV], 'sk-proj-second', 'a restart picks up the new key');
    assert.equal(chat.replay().events.filter(event => event.kind === 'user').length, 2, 'the same conversation went on');
    // And back to the login: resume with the default provider.
    env = { EXPECT_PROVIDER: 'openai' };
    await chat.close();
    chat = await openChatSession(options);
    await chat.send('third');
    await until(() => chat.state().status === 'idle');
    assert.equal(chat.state().error ?? null, null);
  } finally {
    await chat?.close().catch(() => {});
    await removeDir(dir);
  }
});

test('cli login: shown with its e-mail and plan like any account, and the same login is never added a second time', async () => {
  const cli = { claude: { accountKey: 'claude:u1/o1', email: 'me@example.com', plan: 'Max', org: 'Me' }, codex: { accountKey: 'codex:acct1', email: 'me@example.com', plan: 'plus' } };
  const { dir, accounts } = await store({ cliIdentity: async agent => cli[agent] });
  try {
    const status = await accounts.statusWithCli();
    assert.equal(status.agents.claude.accounts[0].id, 'cli');
    assert.deepEqual(status.agents.claude.accounts[0].identity, { accountKey: 'claude:u1/o1', email: 'me@example.com', plan: 'Max', org: 'Me' });
    assert.equal(status.agents.codex.accounts[0].identity.email, 'me@example.com');
    // Same login as the CLI's: refused whichever way it arrives, and nothing is registered or left behind.
    await assert.rejects(accounts.addClaudeLogin({ id: 'l_same', home: path.join(dir, 'h1'), identity: { ...cli.claude } }), { code: 'ACCOUNT_EXISTS', message: /CLI 로그인/ });
    await assert.rejects(accounts.addToken('claude', { token: 'sk-ant-oat01-aaaaaaaaaaaa', identity: { ...cli.claude } }), { code: 'ACCOUNT_EXISTS' });
    await assert.rejects(accounts.addCodexLogin({ id: 'c_same', home: path.join(dir, 'h2'), identity: { ...cli.codex } }), { code: 'ACCOUNT_EXISTS' });
    assert.equal(accounts.status().agents.claude.accounts.length, 1);
    assert.equal(accounts.status().agents.codex.accounts.length, 1);
    // Another person, or the same e-mail in another organization, is a login of its own.
    const other = await accounts.addClaudeLogin({ id: 'l_other', home: path.join(dir, 'h3'), identity: { accountKey: 'claude:u1/o2', email: 'me@example.com', plan: 'Team', org: 'Work' } });
    assert.equal(other.id, 'l_other');
    // The CLI row stays what it was when nobody is signed in (or the files cannot be read).
    const none = await store({ cliIdentity: async () => { throw new Error('unreadable'); } });
    try { assert.equal((await none.accounts.statusWithCli()).agents.claude.accounts[0].identity, undefined); await none.accounts.addClaudeLogin({ id: 'l_ok', home: path.join(none.dir, 'h'), identity: cli.claude }); }
    finally { await removeDir(none.dir); }
  } finally { await removeDir(dir); }
});

test('cli login: its identity is read from the CLI folders, and the found list calls it (and the same person elsewhere) registered', async () => {
  const home = await tempDir('ade-cli-login-');
  try {
    const { readCliIdentity } = await import('../apps/local-server/src/cli-login.js');
    const { discoverAccounts } = await import('../apps/local-server/src/account-discovery.js');
    assert.equal(await readCliIdentity('claude', { env: {}, home }), null);
    await fs.mkdir(path.join(home, '.claude'), { recursive: true });
    await fs.mkdir(path.join(home, '.claude-work'), { recursive: true });
    // The default folder keeps its state file beside it (~/.claude.json).
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u1', organizationUuid: 'o1', emailAddress: 'me@example.com', planDisplayName: 'Max', organizationName: 'Me' } }));
    assert.deepEqual(await readCliIdentity('claude', { env: {}, home }), { accountKey: 'claude:u1/o1', email: 'me@example.com', plan: 'Max', org: 'Me' });
    await fs.mkdir(path.join(home, '.codex'), { recursive: true });
    const claims = Buffer.from(JSON.stringify({ email: 'me@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } })).toString('base64url');
    await fs.writeFile(path.join(home, '.codex', 'auth.json'), JSON.stringify({ tokens: { access_token: 'a', id_token: `x.${claims}.y`, account_id: 'acct1' } }));
    assert.deepEqual(await readCliIdentity('codex', { env: {}, home }), { accountKey: 'codex:acct1', email: 'me@example.com', plan: 'plus' });
    assert.equal(await readCliIdentity('grok', { env: {}, home }), null);

    const login = { token: 't', plan: 'Max' };
    const found = await discoverAccounts('claude', { env: {}, home, registered: { identities: new Set(['claude:u1/o1']), keys: new Set(), links: new Set() }, readClaude: async ({ env }) => env.CLAUDE_CONFIG_DIR && !env.CLAUDE_CONFIG_DIR.endsWith('.claude-work') ? null : login,
      profile: async () => ({ email: 'me@example.com', plan: 'Max', org: 'Me', accountKey: 'claude:u1/o1' }) });
    // The CLI's own folder is registered by being the CLI login; a folder signed in as the same person is already covered by it.
    assert.deepEqual(found.map(item => [item.kind, item.registered]), [['cli', true], ['login-dir', true]]);
    const unregistered = await discoverAccounts('claude', { env: {}, home, registered: { identities: new Set(), keys: new Set(), links: new Set() }, readClaude: async () => login, profile: async () => ({ email: 'x@example.com', accountKey: 'claude:other' }) });
    assert.deepEqual(unregistered.map(item => [item.kind, item.registered]), [['cli', true], ['login-dir', false]]);
  } finally { await removeDir(home); }
});
