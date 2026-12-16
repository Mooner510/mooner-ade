import assert from 'node:assert/strict';
import test from 'node:test';
import { createGithub, findGh, parseAccounts, parseGithubRemote, parseRepos } from '../apps/local-server/src/github.js';

const hosts = JSON.stringify({ hosts: { 'github.com': [
  { state: 'success', active: true, login: 'Mooner510' }, { state: 'success', active: false, login: 'mooner-nexus' },
  { state: 'error', active: false, login: 'broken' }, { state: 'success', login: 'bad login; rm -rf' }, { state: 'success', login: 'Mooner510' }
] } });

test('only signed-in accounts with a plain login are listed, once each', () => {
  assert.deepEqual(parseAccounts(hosts), [{ login: 'Mooner510', active: true }, { login: 'mooner-nexus', active: false }]);
  assert.deepEqual(parseAccounts('not json'), []);
  assert.deepEqual(parseAccounts('{}'), []);
});

test('repository lines are parsed, malformed ones skipped', () => {
  const lines = [
    JSON.stringify({ fullName: 'a/b', description: 'hi', private: true, fork: false, archived: false, pushedAt: '2026-01-01T00:00:00Z' }),
    'garbage', '', JSON.stringify({ fullName: 'nope' }), JSON.stringify({ fullName: 'o/x', description: null, private: false })
  ].join('\n');
  const repos = parseRepos(lines);
  assert.equal(repos.length, 2);
  assert.deepEqual(repos[0], { fullName: 'a/b', owner: 'a', name: 'b', description: 'hi', private: true, fork: false, archived: false, pushedAt: '2026-01-01T00:00:00Z' });
  assert.equal(repos[1].description, '');
});

test('gh is found on a short PATH through the usual install folders', async () => {
  const seen = [];
  const file = await findGh({ env: { PATH: '/usr/bin' }, platform: 'darwin', exists: async candidate => { seen.push(candidate); return candidate === '/opt/homebrew/bin/gh'; } });
  assert.equal(file, '/opt/homebrew/bin/gh');
  assert.equal(await findGh({ env: { PATH: '' }, platform: 'linux', exists: async () => false }), null);
});

function fake({ installed = true } = {}) {
  const calls = [];
  const run = async (file, args, options = {}) => {
    calls.push({ args, env: options.env });
    if (args[0] === 'auth' && args[1] === 'status') return { error: null, stdout: hosts, stderr: '' };
    if (args[0] === 'auth' && args[1] === 'token') return { error: null, stdout: `token-for-${args.at(-1)}\n`, stderr: '' };
    if (args[0] === 'api') return { error: null, stdout: JSON.stringify({ fullName: 'o/r', private: false }) + '\n', stderr: '' };
    throw new Error('unexpected');
  };
  let at = 0;
  return { calls, github: createGithub({ run, find: async () => installed ? '/bin/gh' : null, now: () => at }), tick: ms => { at += ms; } };
}

test('without the GitHub CLI there are no accounts and it is said so', async () => {
  assert.deepEqual(await fake({ installed: false }).github.accounts(), { installed: false, accounts: [] });
});

test('repositories are read as the chosen account (token in the environment only) and cached for a minute', async () => {
  const { github, calls, tick } = fake();
  assert.equal((await github.repos('mooner-nexus')).length, 1);
  const api = calls.find(call => call.args[0] === 'api');
  assert.equal(api.env.GH_TOKEN, 'token-for-mooner-nexus');
  assert.ok(!api.args.join(' ').includes('token-for'));
  await github.repos('mooner-nexus');
  assert.equal(calls.filter(call => call.args[0] === 'api').length, 1);
  await github.repos('mooner-nexus', { force: true });
  assert.equal(calls.filter(call => call.args[0] === 'api').length, 2);
  tick(61_000);
  await github.repos('mooner-nexus');
  assert.equal(calls.filter(call => call.args[0] === 'api').length, 3);
});

test('an account that is not signed in, or is not a plain login, is refused before anything runs with it', async () => {
  const { github, calls } = fake();
  await assert.rejects(github.repos('stranger'), { code: 'ACCOUNT_NOT_FOUND' });
  await assert.rejects(github.cloneAuth('x"; echo pwned; "'), { code: 'INVALID_ACCOUNT' });
  assert.equal(calls.filter(call => call.args[0] === 'auth' && call.args[1] === 'token').length, 0);
});

test('clone credentials come from the environment, never the command line', async () => {
  const { github } = fake();
  const auth = await github.cloneAuth('Mooner510');
  assert.equal(auth.env.ADE_GITHUB_TOKEN, 'token-for-Mooner510');
  assert.ok(!auth.args.join(' ').includes('token-for'));
  assert.deepEqual(auth.args.slice(0, 2), ['-c', 'credential.helper=']);
});

test('every spelling of a github.com remote names the same repository, anything else names none', () => {
  for (const url of ['https://github.com/Mooner510/Mooner-ADE.git', 'https://github.com/mooner510/mooner-ade', 'https://user@github.com/Mooner510/mooner-ade.git/', 'git@github.com:Mooner510/mooner-ade.git',
    'ssh://git@github.com/Mooner510/mooner-ade.git', 'ssh://git@github.com:22/Mooner510/mooner-ade.git', 'git://github.com/Mooner510/mooner-ade.git', ' https://www.github.com/Mooner510/mooner-ade.git\n']) {
    assert.equal(parseGithubRemote(url), 'mooner510/mooner-ade', url);
  }
  for (const url of ['https://gitlab.com/a/b.git', 'https://github.com.evil.com/a/b.git', 'https://evil.com/github.com/a/b.git', 'git@bitbucket.org:a/b.git', 'https://github.com/a', 'https://github.com/a/../b', '', null, 'file:///x/github.com/a/b']) {
    assert.equal(parseGithubRemote(url), null, String(url));
  }
});

test('known project folders are matched to repositories through all their remotes, once each, and a folder that is not a git repository is just skipped', async () => {
  const remoteOf = {
    '/p/one': 'remote.origin.url https://github.com/Owner/Repo.git\nremote.upstream.url git@github.com:other/fork.git\n',
    '/p/two': 'remote.origin.url git@github.com:owner/repo.git\nremote.mirror.url https://github.com/owner/repo\n',
    '/p/three': 'remote.origin.url https://gitlab.com/owner/repo.git\n'
  };
  const calls = [];
  const github = createGithub({ run: async (file, args) => { calls.push(args[1]); if (!(args[1] in remoteOf)) return { error: new Error('not a git repository'), stdout: '', stderr: '' }; return { error: null, stdout: remoteOf[args[1]], stderr: '' }; }, find: async () => '/bin/gh' });
  assert.deepEqual(await github.linked(['/p/one', '/p/two', '/p/three', '/p/none']), { 'owner/repo': ['/p/one', '/p/two'], 'other/fork': ['/p/one'] });
  assert.equal(calls.length, 4);
  await github.linked(['/p/one']);
  assert.equal(calls.length, 4, 'a folder is read again only after a few seconds');
});
