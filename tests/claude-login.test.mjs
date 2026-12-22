import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAccountLogins, claudeKeychainService } from '../apps/local-server/src/account-login.js';
import { createAgentAccounts } from '../apps/local-server/src/agent-accounts.js';
import { createUsage, claudeKeychainServices, readClaudeLogin } from '../apps/local-server/src/usage.js';

const tempDir = prefix => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const removeDir = dir => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
const exists = file => fs.stat(file).then(() => true, () => false);
const until = async predicate => { for (let i = 0; i < 200; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail('did not settle'); };

// A terminal whose "CLI" the test drives: it records how it was started and lets the test print output and exit.
function fakeTerminal() {
  const opened = [];
  return { opened, async open(options) {
    const handlers = { data: [], exit: [] }, pty = { onData: fn => handlers.data.push(fn), onExit: fn => handlers.exit.push(fn), write: () => {}, close() { pty.exit(1); },
      print: text => handlers.data.forEach(fn => fn(text)), exit: code => handlers.exit.forEach(fn => fn({ exitCode: code })) };
    opened.push({ ...options, pty });
    return pty;
  } };
}
const setup = async (onClaudeLogin) => { // `run` is never the real CLI here
  const dataRoot = await tempDir('ade-claude-login-');
  const terminal = fakeTerminal(), resolved = [];
  const logins = createAccountLogins({ terminal, dataRoot, resolve: (file, args, env) => { resolved.push({ file, args, env }); return { file, args }; }, run: (file, args, options, done) => done(null), onClaudeLogin });
  return { dataRoot, terminal, resolved, logins };
};
const signIn = async (home, email = 'ai@example.com') => fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-1', emailAddress: email, planDisplayName: 'Max 20x' } }));

test('a subscription account is added by `claude auth login` in its own folder, and named by its e-mail', async () => {
  const added = [];
  const { dataRoot, terminal, resolved, logins } = await setup(async account => { added.push(account); return { id: account.id, label: account.identity.email }; });
  try {
    const run = await logins.start('claude', { hint: 'ignored@example.com' });
    const home = terminal.opened[0].env.CLAUDE_CONFIG_DIR;
    assert.deepEqual(resolved[0].args, ['auth', 'login']);
    assert.equal(path.dirname(home), path.join(dataRoot, 'claude-homes'));
    assert.equal(terminal.opened[0].env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    terminal.opened[0].pty.print('Opening browser to sign in…\nIf the browser did not open, visit:\n\u001b]8;;https://claude.ai/oauth/authorize?abc\u0007https://claude.ai/oauth/authorize?abc\u001b]8;;\u0007\nPaste code here if prompted > ');
    await until(() => logins.status(run.id).url);
    assert.equal(logins.status(run.id).url, 'https://claude.ai/oauth/authorize?abc');
    await signIn(home);
    terminal.opened[0].pty.exit(0);
    await until(() => logins.status(run.id).state === 'done');
    assert.equal(added.length, 1);
    assert.deepEqual([added[0].home, added[0].identity, added[0].label], [home, { accountKey: 'claude:u-1', email: 'ai@example.com', plan: 'Max 20x' }, undefined]);
    assert.equal(logins.status(run.id).account.label, 'ai@example.com');
    assert.ok(await exists(home), 'the folder stays: the login lives in it');
  } finally { await removeDir(dataRoot); }
});

test('a sign-in that did not finish leaves no folder behind', async () => {
  const { dataRoot, terminal, logins } = await setup(async () => assert.fail('nothing to register'));
  try {
    const run = await logins.start('claude');
    const home = terminal.opened[0].env.CLAUDE_CONFIG_DIR;
    assert.ok(await exists(home));
    terminal.opened[0].pty.exit(1);
    await until(() => logins.status(run.id).state === 'failed');
    assert.equal(await exists(home), false);
    assert.match(logins.status(run.id).error, /로그인을 마치지 못했습니다/);
  } finally { await removeDir(dataRoot); }
});

test('an account that is already registered is refused and its new folder removed; cancelling removes it too', async () => {
  const { dataRoot, terminal, logins } = await setup(async () => { throw Object.assign(new Error('이미 등록된 구독 계정입니다.'), { code: 'ACCOUNT_EXISTS' }); });
  try {
    const run = await logins.start('claude');
    const home = terminal.opened[0].env.CLAUDE_CONFIG_DIR;
    await signIn(home);
    terminal.opened[0].pty.exit(0);
    await until(() => logins.status(run.id).state === 'failed');
    assert.equal(logins.status(run.id).error, '이미 등록된 구독 계정입니다.');
    assert.equal(await exists(home), false);
    const second = await logins.start('claude'), secondHome = terminal.opened[1].env.CLAUDE_CONFIG_DIR;
    assert.ok(await exists(secondHome));
    await logins.cancel(second.id);
    assert.equal(await exists(secondHome), false);
  } finally { await removeDir(dataRoot); }
});

test('the token method stays available and uses an empty folder that is removed afterwards', async () => {
  const { dataRoot, terminal, resolved, logins } = await setup();
  try {
    await logins.start('claude', { method: 'token' });
    assert.deepEqual(resolved[0].args, ['setup-token']);
    const dir = terminal.opened[0].env.CLAUDE_CONFIG_DIR;
    assert.ok(path.basename(dir).startsWith('login-claude-'));
    await logins.closeAll();
    assert.equal(await exists(dir), false);
  } finally { await removeDir(dataRoot); }
});

test('removing a signed-in account unlinks the shared folders before signing out, and keeps the shared folder whole', async () => {
  const { dataRoot, resolved, logins } = await setup();
  try {
    const shared = path.join(dataRoot, 'shared'), home = path.join(dataRoot, 'claude-homes', 'l_x');
    await fs.mkdir(path.join(shared, 'projects'), { recursive: true });
    await fs.writeFile(path.join(shared, 'projects', 'keep.jsonl'), 'history');
    await fs.mkdir(home, { recursive: true });
    await fs.symlink(path.join(shared, 'projects'), path.join(home, 'projects'), 'dir');
    await fs.writeFile(path.join(home, '.claude.json'), '{}');
    await logins.removeClaudeLogin(home);
    assert.equal(await exists(home), false);
    assert.equal(await fs.readFile(path.join(shared, 'projects', 'keep.jsonl'), 'utf8'), 'history');
    assert.deepEqual(resolved.map(call => call.args), [['auth', 'logout']]);
    assert.equal(resolved[0].env.CLAUDE_CONFIG_DIR, home);
  } finally { await removeDir(dataRoot); }
});

test('a signed-in account is stored with its folder, launches with it, is unique by login and is named by its e-mail', async () => {
  const dir = await tempDir('ade-claude-accounts-');
  try {
    const file = path.join(dir, 'agent-accounts.json'), make = () => createAgentAccounts({ file, legacyFile: path.join(dir, 'old.json') });
    const accounts = make(); await accounts.load();
    const home = path.join(dir, 'claude-homes', 'l_one');
    const added = await accounts.addClaudeLogin({ id: 'l_one', home, identity: { accountKey: 'claude:u-1', email: 'ai@example.com', plan: 'Max 20x' } });
    assert.deepEqual([added.kind, added.label, added.hint, added.home], ['claude-login', 'ai@example.com', 'ai@example.com', home]);
    const launch = accounts.launch('claude', 'l_one');
    assert.equal(launch.claudeHome, home);
    assert.ok('CLAUDE_CODE_OAUTH_TOKEN' in launch.env && launch.env.CLAUDE_CODE_OAUTH_TOKEN === undefined, 'another source\'s login is removed');
    assert.equal(launch.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(accounts.tokenOf('claude', 'l_one'), null);
    assert.equal(accounts.authOf('claude', 'l_one'), 'login');
    assert.deepEqual(accounts.identity('claude', 'l_one'), { accountKey: 'claude:u-1', label: 'ai@example.com', plan: 'Max 20x', stable: true, provider: 'claude', auth: 'login' });
    assert.notEqual(accounts.signature('claude', 'l_one'), accounts.signature('claude', 'l_none'));
    await assert.rejects(accounts.addClaudeLogin({ id: 'l_two', home: path.join(dir, 'other'), identity: { accountKey: 'claude:u-1' } }), { code: 'ACCOUNT_EXISTS' });
    const unnamed = await accounts.addClaudeLogin({ id: 'l_three', home: path.join(dir, 'third'), identity: { accountKey: 'claude:u-3' } });
    assert.equal(unnamed.label, '구독 계정 2');
    await accounts.update('claude', 'l_three', { identity: { accountKey: 'claude:u-3', email: 'late@example.com' } });
    assert.equal(accounts.get('claude', 'l_three').label, 'late@example.com');
    const again = make(); await again.load(); // it survives a restart with its folder
    assert.equal(again.launch('claude', 'l_one').claudeHome, home);
    assert.equal((await accounts.remove('claude', 'l_one')).home, home);
    assert.equal(accounts.launch('claude', 'l_one').missing, 'removed');
  } finally { await removeDir(dir); }
});

test('the usage of a signed-in account reads only its own login, never the CLI login', async () => {
  const seen = [];
  const usage = createUsage({ now: () => 1_000_000, accountLogin: (provider, id) => id === 'l_one' ? { home: '/data/claude-homes/l_one' } : null,
    claudeLogin: async ({ env, strict }) => { seen.push({ dir: env.CLAUDE_CONFIG_DIR, strict, home: env.ADE_ACCOUNT_HOME }); return { token: 'own-token', expiresAt: 0, plan: 'max' }; },
    fetch: async (url, init) => ({ ok: true, status: 200, headers: new Map(), json: async () => url.endsWith('/profile') ? { organization: {} } : { seven_day: { utilization: 42, resets_at: null } } }) });
  const reading = await usage.status('claude', { account: 'l_one' });
  assert.deepEqual(seen, [{ dir: '/data/claude-homes/l_one', strict: true, home: '1' }]);
  assert.equal(reading.account.from, 'account');
  assert.ok(reading.windows.some(window => window.used === 42 || window.percent === 42 || JSON.stringify(window).includes('42')));
  // strict: the fallback entry (the CLI's own login) is not read for such a folder
  const services = [];
  await readClaudeLogin({ env: { CLAUDE_CONFIG_DIR: '/data/claude-homes/l_one' }, platform: 'darwin', strict: true, readSecret: async service => { services.push(service); return null; }, readFile: async () => null });
  assert.deepEqual(services, [claudeKeychainServices({ CLAUDE_CONFIG_DIR: '/data/claude-homes/l_one' })[0]]);
  assert.equal(services[0], claudeKeychainService('/data/claude-homes/l_one'));
});

test('a CLI the terminal cannot find is named in the error, and the folder made for it is removed', async () => {
  const dataRoot = await tempDir('ade-claude-login-');
  const terminal = { async open() { throw new Error('File not found: '); } };
  const logins = createAccountLogins({ terminal, dataRoot, resolve: (file, args) => ({ file, args }), onClaudeLogin: async () => assert.fail('nothing to register') });
  try {
    await assert.rejects(logins.start('claude'), { code: 'LOGIN_FAILED', message: /claude 명령을 찾지 못했습니다/ });
    assert.deepEqual(await fs.readdir(path.join(dataRoot, 'claude-homes')), []);
    await logins.start('claude').catch(() => {}); // not left "busy" either
    await assert.rejects(logins.start('claude'), { code: 'LOGIN_FAILED' });
  } finally { await removeDir(dataRoot); }
});

test('removing an account also removes the folders made for its other history folders', async () => {
  const { dataRoot, resolved, logins } = await setup();
  try {
    const home = path.join(dataRoot, 'claude-homes', 'l_x'), derived = `${home}--abcd1234`, other = path.join(dataRoot, 'claude-homes', 'l_y');
    for (const dir of [home, derived, other]) await fs.mkdir(dir, { recursive: true });
    await logins.removeClaudeLogin(home);
    assert.deepEqual([await exists(home), await exists(derived), await exists(other)], [false, false, true]);
    assert.deepEqual(resolved.map(call => call.env.CLAUDE_CONFIG_DIR).sort(), [derived, home].sort());
  } finally { await removeDir(dataRoot); }
});
