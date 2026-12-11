import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { adoptUserToken, isLoginFailure, pushLogin, sharedPushLogin } from '../apps/local-server/src/git-auth.js';

test('what git prints when the saved GitHub login is turned away is told apart from other failures', () => {
  for (const text of [
    "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
    "remote: Invalid username or password.\nfatal: Authentication failed for 'https://github.com/o/r.git/'",
    "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 401",
    "remote: Repository not found.\nfatal: repository 'https://github.com/o/private.git/' not found"
  ]) assert.equal(isLoginFailure(text), true, text);
  for (const text of ["fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com", "error: src refspec HEAD does not match any", "", null])
    assert.equal(isLoginFailure(text), false, String(text));
});

test('only a login that is known to be turned away is reported: a network or repository problem never blocks a runner', async () => {
  const run = (ok, text) => async () => ({ ok, text });
  assert.equal(await pushLogin('x', { run: run(true, '') }), 'ok');
  assert.equal(await pushLogin('x', { run: run(false, "fatal: could not read Username for 'https://github.com': terminal prompts disabled"), platform: 'linux', env: {} }), 'rejected');
  assert.equal(await pushLogin('x', { run: run(false, 'fatal: unable to access: Could not resolve host: github.com') }), 'ok');
  assert.equal(await pushLogin('x', { run: async () => { throw new Error('spawn git ENOENT'); } }), 'ok');
});

test('the answer for a folder is kept for a minute', async () => {
  let asked = 0, clock = 0;
  const run = async () => { asked++; return { ok: false, text: 'fatal: Authentication failed' }; };
  assert.equal(await sharedPushLogin('keep-1', { run, now: () => clock, platform: 'linux', env: {} }), 'rejected');
  clock = 59_000; assert.equal(await sharedPushLogin('keep-1', { run, now: () => clock, platform: 'linux', env: {} }), 'rejected');
  assert.equal(asked, 1);
  clock = 61_000; await sharedPushLogin('keep-1', { run, now: () => clock, platform: 'linux', env: {} });
  assert.equal(asked, 2);
  await sharedPushLogin('keep-2', { run, now: () => clock, platform: 'linux', env: {} });
  assert.equal(asked, 3, 'another folder asks for itself');
});

test('against a real repository whose remote needs a login git cannot read, the probe says rejected and creates nothing', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-git-auth-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).toString();
  git('init', '-q', '-b', 'main'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
  // A local server that answers every request with 401 stands in for GitHub turning an expired token away (no helper can give a login, so git cannot read one).
  const http = await import('node:http');
  const server = http.createServer((_req, res) => { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  git('remote', 'add', 'origin', `http://127.0.0.1:${server.address().port}/o/r.git`);
  git('config', 'credential.helper', '');
  assert.equal(await pushLogin(dir), 'rejected');
  assert.equal(git('branch', '--list').includes('ade-login-check'), false);
});

const REG = ['HKEY_CURRENT_USER', '    GH_TOKEN    REG_SZ    ghp_secretvalue', ''].join(String.fromCharCode(10));
test('a GH_TOKEN set after ADE started is read from the Windows user environment, other systems and an existing value are left alone', async () => {
  const env = {}, query = async () => REG;
  assert.equal(await adoptUserToken({ platform: 'win32', env, query }), true);
  assert.equal(env.GH_TOKEN, 'ghp_secretvalue');
  assert.equal(await adoptUserToken({ platform: 'win32', env, query: async () => { throw new Error('not asked'); } }), false);
  assert.equal(await adoptUserToken({ platform: 'darwin', env: {}, query }), false);
  assert.equal(await adoptUserToken({ platform: 'win32', env: {}, query: async () => 'ERROR: not found' }), false);
});

test('a rejected saved login is tried again with the user GH_TOKEN before the user is asked to sign in', async () => {
  const env = {}, seen = [];
  const run = async () => { seen.push(env.GH_TOKEN ?? ''); return env.GH_TOKEN ? { ok: true, text: '' } : { ok: false, text: 'fatal: Authentication failed' }; };
  assert.equal(await pushLogin('x', { run, platform: 'win32', env, query: async () => REG }), 'ok');
  assert.deepEqual(seen, ['', 'ghp_secretvalue']);
  const bad = { ok: false, text: 'fatal: Authentication failed' };
  assert.equal(await pushLogin('x', { run: async () => bad, platform: 'win32', env: {}, query: async () => REG }), 'rejected', 'a token that is also turned away still asks the user');
});

test('a GH_TOKEN set after ADE started is taken up before a runner starts, asked for at most once a minute', async () => {
  const { refreshUserToken } = await import('../apps/local-server/src/git-auth.js');
  let asked = 0, clock = 1_000_000;
  const query = async () => { asked++; return ''; };
  const options = { platform: 'win32', env: {}, query, now: () => clock };
  assert.equal(await refreshUserToken(options), false);
  assert.equal(await refreshUserToken(options), false);
  assert.equal(asked, 1);
  clock += 61_000;
  options.query = async () => REG;
  assert.equal(await refreshUserToken(options), true);
  assert.equal(options.env.GH_TOKEN, 'ghp_secretvalue');
});
