import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPluginRegistry } from '../apps/plugin-api/registry.js';
import { pluginApi } from '../apps/plugin-api/active.js';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createPluginManager, createPluginStore, updateReview, validManifest, validPluginState, validView } from '../apps/desktop/src/plugin-core.js';
import { compareVersions, createCredentialCache, createGithub, machineAccounts, machineToken, matchAsset, parseVersion, validSource } from '../apps/desktop/src/plugin-updates.js';

const sha = data => createHash('sha256').update(data).digest('hex');
const sealer = () => ({
  isEncryptionAvailable: () => true,
  encryptString: text => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`),
  decryptString: buffer => Buffer.from(buffer.toString().slice(7), 'base64').toString()
});
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-plugin-updates-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

// ---- versions and source -----------------------------------------------------------------------------------------------
test('versions are read from tags and asset names and ordered like semver', () => {
  assert.deepEqual(parseVersion('v1.2.3'), { parts: [1, 2, 3], pre: '' });
  assert.deepEqual(parseVersion('server-shell-v0.3.0'), { parts: [0, 3, 0], pre: '' });
  assert.deepEqual(parseVersion('plugin/1.0.0-beta.2'), { parts: [1, 0, 0], pre: 'beta.2' });
  assert.equal(parseVersion('latest'), null);
  assert.equal(compareVersions('1.0.0', '1.0.0-beta.9'), 1);
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.9'), 1);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.deepEqual(matchAsset('my-plugin-{version}.zip', 'my-plugin-v1.4.0.zip'), { version: '1.4.0' });
  assert.equal(matchAsset('my-plugin-{version}.zip', 'my-plugin-x.zip'), null);
  assert.deepEqual(matchAsset('my-plugin.zip', 'my-plugin.zip'), { version: null });
});

test('plugin.json source names a GitHub repository and a zip; setup steps are checked plain text', () => {
  const base = { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'host.js' };
  assert.deepEqual(validManifest({ ...base, source: { github: 'owner/repo' } }).source, { github: 'owner/repo', asset: 'demo.zip' });
  assert.deepEqual(validSource({ github: 'Owner-1/my.repo', asset: 'demo-{version}.zip' }, 'demo'), { github: 'Owner-1/my.repo', asset: 'demo-{version}.zip' });
  for (const source of [{ github: 'https://github.com/owner/repo' }, { github: 'owner' }, { github: 'owner/..' }, { github: 'owner/repo', asset: '../x.zip' }, { github: 'owner/repo', asset: 'x.tar.gz' }, 'owner/repo']) {
    assert.throws(() => validManifest({ ...base, source }), /source/);
  }
  const manifest = validManifest({ ...base, setup: [{ id: 'account', label: '계정 연결', detail: '로그인‮합니다' }, { id: 'phone', label: '폰 추가', optional: true }] });
  assert.deepEqual(manifest.setup, [{ id: 'account', label: '계정 연결', detail: '로그인합니다' }, { id: 'phone', label: '폰 추가', detail: '', optional: true }]);
  assert.throws(() => validManifest({ ...base, setup: [{ id: 'a', label: 'x' }, { id: 'a', label: 'y' }] }), /setup/);
  assert.throws(() => validManifest({ ...base, setup: [{ id: 'a', label: 'x‮' }] }), /setup/);
});

test('the view carries setup steps, keyed rows, required fields and lists with their own buttons', () => {
  const view = validView({
    status: { tone: 'ok', text: 'ok' },
    info: [{ label: '키', value: 'abc', key: 'pub', copy: true }, { label: '나쁜 키', value: 'x', key: 'Bad Key' }],
    fields: [{ key: 'url', label: '주소', value: '', required: true }],
    actions: [{ id: 'save', label: '저장', primary: true }, { id: 'wipe', label: '지우기', danger: true }],
    setup: { steps: [{ id: 'server', status: 'done', fields: ['url', 'Bad Key'], actions: ['save'], info: ['pub'] }, { id: 'test', status: 'nope' }, { id: 'pair', status: 'active', qr: true, detail: 'a\u0007b' }] },
    lists: [{ id: 'devices', title: '폰', empty: '없음', items: [{ id: 'dev-1', label: 'Pixel', detail: '제어', tag: { text: '접속 중', tone: 'ok' }, actions: [{ id: 'remove', label: '해제', danger: true }] }, { id: 'bad id!', label: 'x' }] }]
  });
  assert.deepEqual(view.info.map(item => item.key), ['pub', undefined]);
  assert.equal(view.fields[0].required, true);
  assert.equal(view.actions[1].danger, true);
  assert.deepEqual(view.setup, [
    { id: 'server', status: 'done', fields: ['url'], info: ['pub'], actions: ['save'] },
    { id: 'pair', status: 'active', detail: 'ab', fields: [], info: [], actions: [], qr: true }
  ]);
  assert.deepEqual(view.lists, [{ id: 'devices', title: '폰', empty: '없음', items: [{ id: 'dev-1', label: 'Pixel', detail: '제어', tag: { text: '접속 중', tone: 'ok' }, actions: [{ id: 'remove', label: '해제', primary: false, danger: true }] }] }]);
});

test('an update asking for more than the installed version is listed for review', () => {
  const before = validManifest({ id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'host.js', source: { github: 'o/r' } });
  assert.deepEqual(updateReview(before, { ...before, version: '1.1.0' }), []);
  const review = updateReview(before, { ...before, workspace: true, source: { github: 'evil/r', asset: 'demo.zip' } });
  assert.equal(review.length, 2);
  assert.match(review[0], /프로젝트와 터미널/);
  assert.match(review[1], /github\.com\/o\/r → github\.com\/evil\/r/);
});

test('moving an update source between GitHub, the Hub and nowhere is listed for review, also with both named', () => {
  const base = { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'host.js' };
  const github = validManifest({ ...base, source: { github: 'o/r' } }), hub = validManifest({ ...base, source: { hub: true } }), both = validManifest({ ...base, source: { github: 'o/r', hub: true } }), none = validManifest(base);
  assert.deepEqual(updateReview(hub, { ...hub, version: '2.0.0' }), [], 'the same Hub');
  assert.deepEqual(updateReview(both, { ...both, version: '2.0.0' }), []);
  assert.match(updateReview(github, hub)[0], /github\.com\/o\/r → MoonerADE Hub/);
  assert.match(updateReview(github, both)[0], /github\.com\/o\/r → MoonerADE Hub/, 'with the Hub named, it is the place updates come from');
  assert.match(updateReview(hub, github)[0], /MoonerADE Hub → github\.com\/o\/r/);
  assert.match(updateReview(hub, none)[0], /MoonerADE Hub → 없음/);
  assert.match(updateReview(none, hub)[0], /없음 → MoonerADE Hub/);
  assert.deepEqual(updateReview(both, hub), [], 'dropping the GitHub fallback keeps the place');
  assert.deepEqual(validSource({ hub: true }, 'demo'), { hub: true });
  assert.deepEqual(validSource({ github: 'o/r', asset: 'demo.zip', hub: true }, 'demo'), { github: 'o/r', asset: 'demo.zip', hub: true });
  assert.throws(() => validSource({ hub: 1 }, 'demo'), /source\.hub/);
  assert.throws(() => validSource({ hub: true, asset: 'demo.zip' }, 'demo'), /source\.github/);
});

test('saved update modes and the GitHub account are checked when read', () => {
  const state = validPluginState({ version: 1, updates: { demo: { mode: 'auto', notified: 'v1.2.0' }, bad: { mode: 'sometimes' }, 'Bad Id': { mode: 'auto' } }, github: { token: 'ghp_' + 'a'.repeat(36), login: 'someone', via: 'oauth', at: 5 } });
  assert.equal(state.updateMode, 'notify', 'legacy auto does not grant global consent');
  assert.deepEqual(state.updates, { demo: { notified: '1.2.0' } });
  const updates = { demo: { mode: 'auto' }, other: { mode: 'manual' } };
  assert.equal(validPluginState({ version: 1, updateMode: 'invalid', updates }).updateMode, 'manual');
  assert.equal(validPluginState({ version: 1, updateMode: 'notify', updates }).updateMode, 'notify');
  assert.deepEqual(state.github, { token: 'ghp_' + 'a'.repeat(36), login: 'someone', via: 'oauth', at: 5 });
  assert.equal(validPluginState({ version: 1, github: { token: 'short', login: 'x' } }).github, null);
});

test('system Git credentials are used only when gh is absent, without prompting', async () => {
  const calls = [];
  const run = async (command, args, options) => { calls.push({ command, args, env: options.env }); return command === 'gh' ? { code: -1, stdout: '', missing: true } : { code: 0, stdout: `protocol=https\nhost=github.com\nusername=x\npassword=${'g'.repeat(40)}\n` }; };
  assert.deepEqual(await machineAccounts({ run, env: {} }), { ghAvailable: false, accounts: [] });
  calls.length = 0;
  assert.deepEqual(await machineToken({ run, env: {} }), { token: 'g'.repeat(40), via: 'git' });
  assert.equal(calls[1].env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(calls[1].env.GCM_INTERACTIVE, 'never');
  assert.equal(await machineToken({ run: async command => ({ code: -1, stdout: '', missing: command === 'gh' }), env: {} }), null);
});

test('gh lists saved accounts and reads only the selected account without environment token overrides', async () => {
  const calls = [], token = 's'.repeat(40);
  const run = async (command, args, options) => {
    calls.push({ command, args, env: options.env });
    if (args[1] === 'status') return { code: 0, stdout: JSON.stringify({ hosts: { 'github.com': [
      { login: 'alice', active: true, state: 'success', token: 'must-not-leak' },
      { login: 'bob', active: false, state: 'success' }, { login: 'expired', state: 'error' }
    ] } }) };
    return { code: 0, stdout: args[1] === 'token' ? token : 'gh version' };
  };
  const env = { GH_TOKEN: 'override', GITHUB_TOKEN: 'override', PATH: '/bin' };
  assert.deepEqual(await machineAccounts({ run, env }), { ghAvailable: true, accounts: [
    { login: 'alice', active: true, valid: true }, { login: 'bob', active: false, valid: true }, { login: 'expired', active: false, valid: false }
  ] });
  assert.equal(await machineToken({ run, env }), null, 'no implicit active account');
  assert.deepEqual(await machineToken({ run, env, account: 'bob' }), { token, via: 'gh' });
  assert.deepEqual(calls.at(-1).args, ['auth', 'token', '--hostname', 'github.com', '--user', 'bob']);
  assert.deepEqual(calls.at(-1).env, { PATH: '/bin' });
  assert.ok(calls.every(call => call.command === 'gh' && !call.args.includes('switch')));
  await assert.rejects(machineToken({ run, env, account: '../bad' }), { code: 'GH_AUTH_FAILED' });
  await assert.rejects(machineToken({ run: async () => ({ code: 1, stdout: '' }), account: 'bob' }), { code: 'GH_AUTH_FAILED' });
  await assert.rejects(machineToken({ run: async (_command, args) => ({ code: 0, stdout: args[0] === '--version' ? 'gh version' : '' }), account: 'bob' }), { code: 'GH_AUTH_FAILED' });
  await assert.rejects(machineAccounts({ run: async () => ({ code: 1, stdout: '' }) }), { code: 'GH_AUTH_FAILED' });
  await assert.rejects(machineAccounts({ run: async () => ({ code: 0, stdout: '{}' }) }), { code: 'GH_AUTH_FAILED' });
});

// ---- the release client against a fake GitHub ---------------------------------------------------------------------------
// releases: [{ tag, assets: {name: Buffer}, digests?: {name: 'sha256:..'}, draft?, prerelease? }]. Records every request.
// etag: the list carries that ETag and an If-None-Match with it is answered 304; `publish(releases, etag)` replaces the list.
async function fakeGithub(t, { releases, status = 200, privateToken = null, etag = null }) {
  const requests = [];
  let nextId = 1, currentEtag = etag;
  const byId = new Map();
  const list = items => items.map(release => ({
    tag_name: release.tag, draft: release.draft === true, prerelease: release.prerelease === true,
    assets: Object.entries(release.assets).map(([name, data]) => { const id = nextId++; byId.set(id, data); return { id, name, size: data.length, digest: release.digests?.[name] ?? null }; })
  }));
  let listed = list(releases);
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, auth: request.headers.authorization ?? null });
    if (privateToken && request.url.startsWith('/repos/') && !request.url.startsWith('/storage/') && request.headers.authorization !== `Bearer ${privateToken}`) { response.writeHead(404); response.end('{}'); return; }
    if (request.url === '/user') {
      if (request.headers.authorization !== `Bearer ${privateToken}`) { response.writeHead(401); response.end('{}'); return; }
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ login: 'owner-bot' })); return;
    }
    if (/^\/repos\/o\/r\/releases\?/.test(request.url)) {
      if (status !== 200) { response.writeHead(status); response.end('{}'); return; }
      if (currentEtag && request.headers['if-none-match'] === currentEtag) { response.writeHead(304); response.end(); return; }
      response.writeHead(200, { 'content-type': 'application/json', ...(currentEtag && { etag: currentEtag }) }); response.end(JSON.stringify(listed)); return;
    }
    const asset = /^\/repos\/o\/r\/releases\/assets\/(\d+)$/.exec(request.url);
    if (asset) { response.writeHead(302, { location: `/storage/${asset[1]}` }); response.end(); return; }
    const stored = /^\/storage\/(\d+)$/.exec(request.url);
    if (stored && byId.has(Number(stored[1]))) { response.writeHead(200); response.end(byId.get(Number(stored[1]))); return; }
    response.writeHead(404); response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { api: `http://127.0.0.1:${server.address().port}`, requests, publish: (next, tag) => { listed = list(next); currentEtag = tag; } };
}
const sums = files => Buffer.from(Object.entries(files).map(([name, data]) => `${sha(data)}  ${name}`).join('\n'));

test('the newest release carrying the asset wins; versions.json, checksums and redirects without the token', async t => {
  const zip = Buffer.from('zip-1.3.0'), other = Buffer.from('other');
  const versions = Buffer.from(JSON.stringify({ demo: '1.3.0', other: '9.0.0' }));
  const { api, requests } = await fakeGithub(t, { releases: [
    { tag: 'v9.9.9', draft: true, assets: { 'demo.zip': Buffer.from('draft') } },
    { tag: 'other-v9.0.0', assets: { 'other.zip': other, SHA256SUMS: sums({ 'other.zip': other }) } },
    { tag: 'bundle-7', assets: { 'demo.zip': zip, 'versions.json': versions, SHA256SUMS: sums({ 'demo.zip': zip, 'versions.json': versions }) } }
  ] });
  const token = 't'.repeat(40);
  const github = createGithub({ api, credential: async () => ({ token, via: 'ade' }) });
  const found = await github.latest({ github: 'o/r', asset: 'demo.zip' }, 'demo');
  assert.equal(found.version, '1.3.0');
  assert.equal(found.tag, 'bundle-7');
  assert.equal(found.sha256, sha(zip));
  assert.equal(found.via, 'ade');
  assert.deepEqual((await github.download(found)).data, zip);
  assert.ok(requests.filter(item => item.url.startsWith('/repos/')).every(item => item.auth === `Bearer ${token}`));
  assert.ok(requests.filter(item => item.url.startsWith('/storage/')).every(item => item.auth === null), 'the token never follows a redirect');
});

test('a release without a checksum, or with a wrong one, is refused', async t => {
  const zip = Buffer.from('zip');
  const none = await fakeGithub(t, { releases: [{ tag: 'v1.0.0', assets: { 'demo.zip': zip } }] });
  await assert.rejects(createGithub({ api: none.api }).latest({ github: 'o/r', asset: 'demo.zip' }, 'demo'), { code: 'NO_CHECKSUM' });
  // GitHub's own digest is enough on its own.
  const digest = await fakeGithub(t, { releases: [{ tag: 'v1.0.1', assets: { 'demo.zip': zip }, digests: { 'demo.zip': `sha256:${sha(zip)}` } }] });
  const found = await createGithub({ api: digest.api }).latest({ github: 'o/r', asset: 'demo.zip' }, 'demo');
  assert.equal(found.version, '1.0.1');
  const wrong = await fakeGithub(t, { releases: [{ tag: 'v1.0.2', assets: { 'demo.zip': zip, SHA256SUMS: sums({ 'demo.zip': Buffer.from('something else') }) } }] });
  const github = createGithub({ api: wrong.api });
  await assert.rejects(github.download(await github.latest({ github: 'o/r', asset: 'demo.zip' }, 'demo')), { code: 'CHECKSUM' });
});

test('a private repository without an account says how to connect one; a token reveals the account name', async t => {
  const token = 'p'.repeat(40);
  const { api } = await fakeGithub(t, { privateToken: token, releases: [] });
  await assert.rejects(createGithub({ api }).latest({ github: 'o/r', asset: 'demo.zip' }, 'demo'), error => error.code === 'NOT_FOUND' && /GitHub 연결/.test(error.message));
  await assert.rejects(createGithub({ api, credential: async () => ({ token: 'x'.repeat(40), via: 'gh' }) }).latest({ github: 'o/r', asset: 'demo.zip' }, 'demo'), /gh 로그인에 이 저장소를 볼 권한/);
  assert.deepEqual(await createGithub({ api }).whoami(token), { login: 'owner-bot' });
  await assert.rejects(createGithub({ api }).whoami('w'.repeat(40)), { code: 'UNAUTHORIZED' });
  await assert.rejects(createGithub({ api }).whoami('short'), { code: 'INVALID_TOKEN' });
});

// ---- the manager: modes, dialogs and automatic installs --------------------------------------------------------------------
// The "zip" is JSON { files } (like plugin-install.test.mjs), unpacked by a stand-in for tar.
const jsonExtractor = async ({ zip, dest }) => {
  const spec = JSON.parse(fs.readFileSync(zip, 'utf8'));
  for (const [name, data] of Object.entries(spec.files)) { fs.mkdirSync(path.dirname(path.join(dest, name)), { recursive: true }); fs.writeFileSync(path.join(dest, name), data); }
};
const manifestOf = (version, extra = {}) => ({ id: 'demo', name: 'Demo', version, apiVersion: 1, main: 'host.js', source: { github: 'o/r', asset: 'demo.zip' }, ...extra });
const pluginZip = (version, extra) => Buffer.from(JSON.stringify({ files: { 'demo/plugin.json': JSON.stringify(manifestOf(version, extra)), 'demo/host.js': `// ${version}` } }));
function fakeHost() {
  const child = new EventEmitter();
  Object.assign(child, { sent: [], connected: true, exitCode: null, send(message) { child.sent.push(message); }, kill() { child.exitCode = 1; child.connected = false; child.emit('exit', 1); } });
  return child;
}
// latest: what the fake release holds ({ version, extra }); answers: the dialog buttons pressed, in order.
// installed: extra plugin.json fields of the installed 1.0.0; quit: hosts exit when asked to shut down.
function setup(t, { latest, answers = [], probeCredential, extractZip = jsonExtractor, registry, installed, quit = false, selfUpdateWaitMs, onChange }) {
  const root = temp(t), dir = path.join(root, 'plugins'), asked = [], notices = [], hosts = [];
  fs.mkdirSync(path.join(dir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'demo', 'plugin.json'), JSON.stringify(manifestOf('1.0.0', installed)));
  fs.writeFileSync(path.join(dir, 'demo', 'host.js'), '// 1.0.0');
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer() });
  store.load();
  const release = { ...latest };
  const github = {
    latest: async () => ({ repo: 'o/r', tag: `v${release.version}`, version: release.version, apiVersion: release.apiVersion, asset: { id: 1, name: 'demo.zip' }, sha256: 'x', via: null }),
    download: async found => ({ data: pluginZip(found.version, release.extra) }),
    whoami: async token => { if (token !== 'good'.repeat(10)) throw Object.assign(new Error('bad token'), { code: 'UNAUTHORIZED' }); return { login: 'me' }; }
  };
  const manager = createPluginManager({
    dir, dataRoot: path.join(root, 'plugin-data'), stagingRoot: path.join(root, 'staging'), store, nodeBinary: '/node', extractZip, github, probeCredential, registry, selfUpdateWaitMs, onChange,
    log: { log() {}, warn() {}, error() {} }, notify: notice => notices.push(notice),
    spawnHost: options => {
      const child = fakeHost();
      if (quit) child.send = message => { child.sent.push(message); if (message.type === 'shutdown') child.kill(); };
      hosts.push({ options, child });
      return child;
    },
    ask: async options => { asked.push(options); return answers.length ? answers.shift() : 1; }
  });
  t.after(() => manager.close());
  const plugin = () => manager.snapshot().plugins.find(item => item.id === 'demo');
  return { root, dir, store, manager, asked, notices, hosts, release, plugin };
}
// ---- the remote-access plugin updated from a phone ----------------------------------------------------------------------
const REMOTE = { id: 'mooner-remote', workspace: true };
const until = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(check()); };
async function remoteUpdate(t, online, { onChange } = {}) {
  const env = setup(t, { latest: { version: '1.1.0', extra: REMOTE }, installed: REMOTE, quit: true, selfUpdateWaitMs: 100, onChange });
  env.store.update(state => ({ ...state, enabled: true }));
  const item = env.manager.rescan().plugins.find(plugin => plugin.id === 'mooner-remote');
  env.store.update(state => ({ ...state, approved: { 'mooner-remote': { hash: item.hash, folder: 'demo', version: '1.0.0', approvedAt: 1 } } }));
  env.manager.rescan();
  const old = env.hosts.at(-1).child;
  old.emit('message', { type: 'ready' });
  old.emit('message', { type: 'workspace', op: 'api', session: 's1', id: 1, action: 'plugins/update', input: { id: 'mooner-remote' } });
  await until(() => env.store.state.approved['mooner-remote']?.version === '1.1.0' && env.hosts.length === 2);
  if (online) env.hosts.at(-1).child.emit('message', { type: 'remote/online' });
  await new Promise(resolve => setTimeout(resolve, 200));
  return env;
}

test('a phone updates the remote-access plugin itself, and it stays once it reaches the Hub', async t => {
  const env = await remoteUpdate(t, true);
  assert.equal(env.store.state.approved['mooner-remote'].version, '1.1.0');
  assert.equal(fs.readFileSync(path.join(env.dir, 'mooner-remote', 'host.js'), 'utf8'), '// 1.1.0');
  assert.deepEqual(fs.readdirSync(path.join(env.root, 'staging')), [], 'the copy of the old version is gone');
  assert.deepEqual(env.notices, []);
});

// The phone's "업데이트 v0.17.0" failed with 'The "data" argument must be … Received an instance of Promise': with clipboard auto-detect on
// and a device connected, the window's change notice threw (Electron 44's clipboard answers with Promises), and the update ended there.
test('a change notice that throws does not fail the update a phone asked for', async t => {
  const env = await remoteUpdate(t, true, { onChange: () => { throw new TypeError('The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received an instance of Promise'); } });
  assert.equal(env.store.state.approved['mooner-remote'].version, '1.1.0');
  assert.equal(fs.readFileSync(path.join(env.dir, 'mooner-remote', 'host.js'), 'utf8'), '// 1.1.0');
  const update = env.manager.snapshot().plugins.find(plugin => plugin.id === 'mooner-remote').update;
  assert.equal(update.error, null);
  assert.notEqual(update.status, 'error');
});

test('the old remote-access plugin comes back when the new one does not reach the Hub in time', async t => {
  const env = await remoteUpdate(t, false);
  await until(() => env.store.state.approved['mooner-remote']?.version === '1.0.0');
  assert.equal(fs.readFileSync(path.join(env.dir, 'mooner-remote', 'host.js'), 'utf8'), '// 1.0.0');
  assert.equal(env.manager.snapshot().plugins.find(plugin => plugin.id === 'mooner-remote').state, 'starting', 'the old version runs again, still approved');
  assert.match(env.notices.at(-1).body, /1\.0\.0\(으\)로 되돌렸습니다/);
  assert.ok(!fs.existsSync(path.join(env.root, 'staging', 'rollback-mooner-remote')));
});

// Approves the plugin as installed (plugins on, hash pinned) without a dialog.
function approve(env) {
  env.store.update(state => ({ ...state, enabled: true }));
  const item = env.manager.rescan().plugins.find(plugin => plugin.id === 'demo');
  env.store.update(state => ({ ...state, approved: { demo: { hash: item.hash, folder: 'demo', version: '1.0.0', approvedAt: 1 } } }));
  env.manager.rescan();
}

test('notify mode: a background round announces a new version once; installing asks in the native dialog', async t => {
  const env = setup(t, { latest: { version: '1.1.0' }, answers: [0] });
  approve(env);
  assert.equal(env.manager.snapshot().updateMode, 'notify');
  assert.equal(env.plugin().update.status, 'idle');
  await env.manager.runUpdateRound();
  await env.manager.runUpdateRound();
  assert.equal(env.notices.length, 1, 'announced once per version');
  assert.match(env.notices[0].body, /Demo 1\.1\.0 업데이트가 있습니다/);
  assert.equal(env.plugin().update.status, 'available');
  assert.equal(env.plugin().version, '1.0.0', 'nothing installed on its own');
  const result = await env.manager.installUpdate('demo');
  assert.equal(env.asked.length, 1);
  assert.equal(env.asked[0].title, '플러그인 업데이트');
  assert.match(env.asked[0].detail, /1\.0\.0 → 1\.1\.0/);
  assert.match(env.asked[0].detail, /github\.com\/o\/r 릴리스/);
  assert.match(result.message, /1\.1\.0\(으\)로 업데이트했습니다/);
  assert.equal(env.plugin().version, '1.1.0');
  assert.equal(env.plugin().state, 'starting', 'the new version runs, approved by the dialog');
  assert.equal(env.plugin().update.status, 'latest');
});

test('cancelling the update dialog keeps the installed version and the update on offer', async t => {
  const env = setup(t, { latest: { version: '1.1.0' }, answers: [1] });
  approve(env);
  const result = await env.manager.installUpdate('demo');
  assert.equal(result.plugins.find(plugin => plugin.id === 'demo').update.status, 'available', 'the list can offer the update again');
  assert.equal(env.plugin().version, '1.0.0');
  assert.equal(env.plugin().update.status, 'available');
  assert.deepEqual(fs.readdirSync(path.join(env.root, 'staging')), [], 'the download is not left behind');
});

test('auto mode is turned on in a native dialog and installs updates that ask for nothing new without one', async t => {
  const env = setup(t, { latest: { version: '1.2.0' }, answers: [1, 0] });
  approve(env);
  await env.manager.setUpdateMode('auto');
  assert.equal(env.manager.snapshot().updateMode, 'notify', 'cancelled');
  await env.manager.setUpdateMode('auto');
  assert.equal(env.manager.snapshot().updateMode, 'auto');
  assert.match(env.asked[1].message, /모든 플러그인/);
  assert.match(env.asked[1].detail, /확인 창 없이/);
  await env.manager.runUpdateRound();
  assert.equal(env.asked.length, 2, 'no install dialog');
  assert.equal(env.plugin().version, '1.2.0');
  assert.equal(env.store.state.approved.demo.version, '1.2.0');
  assert.match(env.notices.at(-1).body, /1\.0\.0에서 1\.2\.0\(으\)로 자동 업데이트했습니다/);
  // Turning it back down needs no dialog.
  await env.manager.setUpdateMode('manual');
  assert.equal(env.asked.length, 2);
  assert.equal(env.manager.snapshot().updateMode, 'manual');
});

test('auto mode never installs an update that asks for a new permission or moves its source; it is announced for review', async t => {
  const env = setup(t, { latest: { version: '2.0.0', extra: { workspace: true } }, answers: [0] });
  approve(env);
  await env.manager.setUpdateMode('auto');
  await env.manager.runUpdateRound();
  assert.equal(env.plugin().version, '1.0.0');
  assert.equal(env.plugin().update.status, 'available');
  assert.match(env.plugin().update.review[0], /새 권한: 이 PC의 프로젝트와 터미널/);
  assert.match(env.notices.at(-1).body, /새 권한을 요청해 자동으로 설치하지 않았습니다/);
  // Installing it by hand shows what is new in the dialog.
  env.asked.length = 0;
  await env.manager.installUpdate('demo');
  assert.match(env.asked[0].detail, /전에 없던 것을 요청합니다:\n• 새 권한: 이 PC의 프로젝트와 터미널/);
});

test('switching to manual while an automatic update is unpacked stops the install', async t => {
  const env = setup(t, { latest: { version: '1.1.0' }, answers: [0], extractZip: async options => {
    await jsonExtractor(options);
    await env.manager.setUpdateMode('manual');
  } });
  approve(env);
  await env.manager.setUpdateMode('auto');
  await env.manager.runUpdateRound();
  assert.equal(env.plugin().version, '1.0.0');
  assert.equal(env.plugin().update.status, 'available');
  assert.equal(env.notices.length, 0);
  assert.equal(env.asked.length, 1);
});

test('a release whose zip is another plugin or another version is not installed', async t => {
  const env = setup(t, { latest: { version: '1.1.0' }, answers: [0] });
  approve(env);
  env.release.extra = { version: '1.0.5' };
  await assert.rejects(env.manager.installUpdate('demo'), /업데이트 정보\(demo 1\.1\.0\)와 다릅니다/);
  assert.equal(env.asked.length, 0);
  assert.equal(env.plugin().version, '1.0.0');
  assert.equal(env.plugin().update.status, 'error');
});

test('manual mode persists and skips background checks for all plugins, including ones added later', async t => {
  const env = setup(t, { latest: { version: '1.1.0' } });
  approve(env);
  await env.manager.setUpdateMode('manual');
  env.store.load();
  assert.equal(env.manager.snapshot().updateMode, 'manual');
  const other = path.join(env.dir, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'plugin.json'), JSON.stringify(manifestOf('1.0.0', { id: 'other', name: 'Other' })));
  fs.writeFileSync(path.join(other, 'host.js'), '// 1.0.0');
  env.manager.rescan();
  await env.manager.runUpdateRound();
  assert.deepEqual(env.manager.snapshot().plugins.map(plugin => plugin.update.status), ['idle', 'idle']);
  assert.match((await env.manager.checkUpdates('demo')).message, /Demo 1\.1\.0 업데이트가 있습니다/);
  assert.match((await env.manager.checkUpdates()).message, /업데이트 2개: Demo, Other/);
  fs.writeFileSync(path.join(env.dir, 'demo', 'plugin.json'), JSON.stringify({ ...manifestOf('1.0.0'), source: undefined }));
  env.manager.rescan();
  assert.deepEqual(env.plugin().update, { source: null });
  await assert.rejects(env.manager.checkUpdates('demo'), { code: 'NO_SOURCE' });
});

test('a GitHub token is checked, confirmed with its account name, sealed, and never shown to the page', async t => {
  const env = setup(t, { latest: { version: '1.0.0' }, answers: [1, 0] });
  await assert.rejects(env.manager.connectGithub('bad'.repeat(10)), /bad token/);
  await env.manager.connectGithub('good'.repeat(10));
  assert.equal(env.store.state.github, null, 'cancelled');
  const result = await env.manager.connectGithub(` ${'good'.repeat(10)} `);
  assert.match(env.asked[1].message, /GitHub 계정 me을\(를\) 연결할까요/);
  assert.equal(env.store.state.github.token, 'good'.repeat(10));
  assert.deepEqual({ login: result.github.login, via: result.github.via }, { login: 'me', via: 'pat' });
  assert.ok(!JSON.stringify(env.manager.snapshot()).includes('good'.repeat(10)));
  env.manager.disconnectGithub();
  assert.equal(env.store.state.github, null);
});

test('plugins are told which features this MoonerADE has, and a list button sends its item', async t => {
  const env = setup(t, { latest: { version: '1.0.0' } });
  approve(env);
  const child = env.hosts[0].child;
  assert.deepEqual(child.sent[0].features, ['view.setup', 'view.lists', 'view.document', 'view.password', 'view.folder', 'header', 'updates', 'hub', 'workspace.quiet', 'workspace.lazyOutput', 'confirm.alt', 'header.panels']);
  child.emit('message', { type: 'ready' });
  const pending = env.manager.action('demo', 'remove', { device: '1' }, 'dev-1');
  const sent = child.sent.at(-1);
  assert.deepEqual({ action: sent.action, values: sent.values, item: sent.item }, { action: 'remove', values: { device: '1' }, item: 'dev-1' });
  child.emit('message', { type: 'action-result', id: sent.id, ok: true, message: 'done' });
  assert.equal((await pending).message, 'done');
  await assert.rejects(env.manager.action('demo', 'remove', {}, '../x'), /잘못된 항목/);
});

test('gh account selection is validated, persisted across restarts, and never exposes tokens', async t => {
  let accounts = [{ login: 'alice', active: true, valid: true }, { login: 'bob', active: false, valid: true }, { login: 'expired', active: false, valid: false }];
  const env = setup(t, { latest: { version: '1.0.0' }, answers: [0], probeCredential: async () => ({ ghAvailable: true, accounts }) });
  await env.manager.connectGithub('good'.repeat(10));
  await assert.rejects(env.manager.selectGithubAccount('unknown'), { code: 'GH_AUTH_FAILED' });
  await assert.rejects(env.manager.selectGithubAccount('expired'), { code: 'GH_AUTH_FAILED' });
  assert.equal(env.store.state.github.login, 'me', 'invalid selection preserves existing connection');
  const selected = await env.manager.selectGithubAccount('bob');
  assert.equal(selected.github.ghAccount, 'bob');
  assert.equal(selected.github.login, null);
  assert.equal(env.store.state.github, null);
  assert.ok(!JSON.stringify(selected).includes('good'.repeat(10)));
  const reopened = createPluginStore({ file: path.join(env.root, 'plugins.bin'), crypto: sealer() });
  reopened.load();
  assert.equal(reopened.state.ghAccount, 'bob');
  assert.equal(validPluginState({ version: 1, ghAccount: '../bad' }).ghAccount, null);
  accounts = [];
  await assert.rejects(env.manager.selectGithubAccount('bob'), { code: 'GH_AUTH_FAILED' });
  assert.equal(env.store.state.ghAccount, 'bob', 'no silent account change');
});

test('GitHub selects the highest compatible package from a shared release', async t => {
  const zip1 = pluginZip('1.9.1'), zip2 = pluginZip('2.0.0', { apiVersion: 2 });
  const catalog = Buffer.from(JSON.stringify({ plugins: [
    { id: 'demo', version: '1.9.1', apiVersion: 1, asset: 'demo.zip' },
    { id: 'demo', version: '2.0.0', apiVersion: 2, asset: 'demo-api-v2.zip' }
  ] }));
  const assets = { 'demo.zip': zip1, 'demo-api-v2.zip': zip2, 'plugin-releases.json': catalog, 'versions.json': Buffer.from('{"demo":"1.9.1"}') };
  const { api } = await fakeGithub(t, { releases: [{ tag: 'shared-bundle', assets: { ...assets, SHA256SUMS: sums(assets) } }] });
  const github = createGithub({ api }), source = { github: 'o/r', asset: 'demo.zip' };
  assert.equal((await github.latest(source, 'demo')).version, '1.9.1');
  assert.equal((await github.latest(source, 'demo', { apiVersions: [1] })).apiVersion, 1);
  const newest = await github.latest(source, 'demo', { apiVersions: [1, 2] });
  assert.equal(newest.apiVersion, 2);
  assert.deepEqual((await github.download(newest)).data, zip2);
  await assert.rejects(github.latest(source, 'demo', { apiVersions: [3] }), { code: 'PLUGIN_API_UNSUPPORTED' });
});

test('legacy GitHub packages are inspected before offering them as compatible', async t => {
  const older = pluginZip('1.9.1'), newer = pluginZip('2.0.0', { apiVersion: 2 });
  const { api } = await fakeGithub(t, { releases: [
    { tag: 'v2.0.0', assets: { 'demo.zip': newer, SHA256SUMS: sums({ 'demo.zip': newer }) } },
    { tag: 'v1.9.1', assets: { 'demo.zip': older, SHA256SUMS: sums({ 'demo.zip': older }) } }
  ] });
  const github = createGithub({ api }), source = { github: 'o/r', asset: 'demo.zip' };
  const inspect = data => JSON.parse(JSON.parse(data).files['demo/plugin.json']);
  const found = await github.latest(source, 'demo', { apiVersions: [1], inspect });
  assert.equal(found.version, '1.9.1');
  assert.equal(found.apiVersion, 1);
});

test('an API upgrade always asks even when no new permissions are declared', async t => {
  const v1 = pluginApi.get(1), registry = createPluginRegistry([{ ...v1, status: 'deprecated' }, { ...v1, version: 2 }]);
  const env = setup(t, { registry, latest: { version: '2.0.0', apiVersion: 2, extra: { apiVersion: 2 } }, answers: [0, 0] });
  approve(env);
  await env.manager.setUpdateMode('auto');
  await env.manager.runUpdateRound();
  assert.equal(env.plugin().apiVersion, 1);
  assert.equal(env.plugin().update.status, 'available');
  assert.match(env.plugin().update.review[0], /v1 → v2/);
  assert.equal(env.asked.length, 1);
  await env.manager.installUpdate('demo');
  assert.match(env.asked[1].detail, /v1 → v2/);
  assert.equal(env.plugin().apiVersion, 2);
  assert.equal(env.hosts.at(-1).child.sent[0].apiVersion, 2);
});

test('an update whose ZIP declares another supported API is rejected', async t => {
  const v1 = pluginApi.get(1), registry = createPluginRegistry([v1, { ...v1, version: 2 }]);
  const env = setup(t, { registry, latest: { version: '2.0.0', apiVersion: 1, extra: { apiVersion: 2 } }, answers: [0] });
  approve(env);
  await assert.rejects(env.manager.installUpdate('demo'), { code: 'PLUGIN_ZIP' });
  assert.equal(env.plugin().version, '1.0.0');
  assert.deepEqual(env.asked, []);
});

// ---- credential cache, ETag and early stop -------------------------------------------------------------------------------
test('the credential lookup runs once at a time, is kept for its time and per account, and a failure or a 401 is not kept', async () => {
  const clock = { now: 1000 }, loads = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const credential = createCredentialCache(async account => { loads.push(account); await gate; return account ? { token: `t-${account}`, via: 'gh' } : null; }, { ttlMs: 600, now: () => clock.now });
  const together = Promise.all([credential('alice'), credential('alice'), credential('alice')]);
  assert.deepEqual(loads, ['alice'], 'three callers, one lookup');
  release();
  assert.deepEqual((await together).map(item => item.token), ['t-alice', 't-alice', 't-alice']);
  await credential('alice');
  assert.equal(loads.length, 1, 'kept');
  assert.equal(await credential(''), null);
  assert.deepEqual(loads, ['alice', ''], 'another account is its own answer, and "no account" (null) is kept too');
  await credential('');
  assert.equal(loads.length, 2);
  clock.now += 601;
  await credential('alice');
  assert.equal(loads.length, 3, 'asked again after the time');
  credential.reset();
  await credential('alice');
  assert.equal(loads.length, 4, 'reset drops it');
  // A failure is not kept; a lookup that was running while reset() was called does not store its (revoked) answer.
  let fails = true, calls = 0;
  const flaky = createCredentialCache(async () => { calls++; if (fails) throw new Error('gh failed'); return { token: 'x'.repeat(20), via: 'gh' }; });
  await assert.rejects(flaky('a'), /gh failed/);
  fails = false;
  assert.equal((await flaky('a')).via, 'gh');
  assert.equal(calls, 2);
  let slow; const held = new Promise(resolve => { slow = resolve; });
  let answer = 'old';
  const racing = createCredentialCache(async () => { const value = answer; await held; return value; });
  const first = racing('a');
  racing.reset(); answer = 'new'; slow();
  assert.equal(await first, 'old');
  assert.equal(await racing('a'), 'new', 'the answer that was running during reset() was not kept');
});

test('the releases list is asked with its ETag; a 304 reuses the answer without scanning, a new list is scanned again', async t => {
  const zip = Buffer.from('zip-1.0.0'), zip2 = Buffer.from('zip-1.1.0');
  const release = (tag, data) => ({ tag, assets: { 'demo.zip': data, SHA256SUMS: sums({ 'demo.zip': data }) } });
  const fake = await fakeGithub(t, { releases: [release('v1.0.0', zip)], etag: '"list-1"' });
  const github = createGithub({ api: fake.api }), source = { github: 'o/r', asset: 'demo.zip' };
  const first = await github.latest(source, 'demo', { apiVersions: [1] });
  const afterFirst = fake.requests.length;
  assert.ok(afterFirst >= 3, 'list, redirect and storage for SHA256SUMS');
  const second = await github.latest(source, 'demo', { apiVersions: [1] });
  assert.deepEqual(second, first);
  assert.equal(fake.requests.length, afterFirst + 1, 'only the list was asked, and it answered 304');
  // Other options are another answer, worked out from the same cached list.
  const other = await github.latest(source, 'demo');
  assert.equal(other.version, '1.0.0');
  fake.publish([release('v1.1.0', zip2), release('v1.0.0', zip)], '"list-2"');
  const third = await github.latest(source, 'demo', { apiVersions: [1] });
  assert.equal(third.version, '1.1.0', 'a changed list is read and scanned again');
  // Another credential never gets an answer that was worked out for this one.
  let token = 'a'.repeat(40);
  const keyed = createGithub({ api: fake.api, credential: async () => ({ token, via: 'ade' }) });
  await keyed.latest(source, 'demo', { apiVersions: [1] });
  const before = fake.requests.length;
  await keyed.latest(source, 'demo', { apiVersions: [1] });
  assert.equal(fake.requests.length, before + 1);
  assert.equal(fake.requests.at(-1).auth, `Bearer ${token}`);
  token = 'b'.repeat(40);
  await keyed.latest(source, 'demo', { apiVersions: [1] });
  assert.ok(fake.requests.length > before + 2, 'a new token is a new list: read in full, not 304');
});

test('without an ETag the list is read every time; an error is never kept', async t => {
  const zip = Buffer.from('zip');
  const fake = await fakeGithub(t, { releases: [{ tag: 'v1.0.0', assets: { 'demo.zip': zip, SHA256SUMS: sums({ 'demo.zip': zip }) } }] });
  const github = createGithub({ api: fake.api }), source = { github: 'o/r', asset: 'demo.zip' };
  await github.latest(source, 'demo', { apiVersions: [1] });
  const lists = () => fake.requests.filter(item => item.url.startsWith('/repos/o/r/releases?')).length;
  await github.latest(source, 'demo', { apiVersions: [1] });
  assert.equal(lists(), 2);
  await assert.rejects(github.latest(source, 'other-plugin', { apiVersions: [3] }), { code: 'PLUGIN_API_UNSUPPORTED' });
  await assert.rejects(github.latest(source, 'other-plugin', { apiVersions: [3] }), { code: 'PLUGIN_API_UNSUPPORTED' });
});

test('the scan ends at the first release with a package this MoonerADE can install; older releases cost no download', async t => {
  const newer = pluginZip('2.0.0'), older = pluginZip('1.0.0');
  const catalogOf = (version, apiVersion) => Buffer.from(JSON.stringify({ plugins: [{ id: 'demo', version, apiVersion, asset: 'demo.zip' }] }));
  const files = (zip, version, apiVersion) => { const assets = { 'demo.zip': zip, 'plugin-releases.json': catalogOf(version, apiVersion) }; return { ...assets, SHA256SUMS: sums(assets) }; };
  const fake = await fakeGithub(t, { releases: [
    { tag: 'v2.0.0', assets: files(newer, '2.0.0', 1) },
    { tag: 'v1.0.0', assets: files(older, '1.0.0', 1) }
  ] });
  const github = createGithub({ api: fake.api }), source = { github: 'o/r', asset: 'demo.zip' };
  const found = await github.latest(source, 'demo', { apiVersions: [1] });
  assert.equal(found.version, '2.0.0');
  const assetCalls = fake.requests.filter(item => item.url.startsWith('/repos/o/r/releases/assets/'));
  assert.equal(assetCalls.length, 2, 'SHA256SUMS and plugin-releases.json of the first release only');
  assert.ok(assetCalls.every(item => Number(item.url.split('/').pop()) <= 3));
  // A newest release only for a newer API does not end the scan: the next one is looked at.
  const apiTwo = await fakeGithub(t, { releases: [
    { tag: 'v3.0.0', assets: files(pluginZip('3.0.0', { apiVersion: 2 }), '3.0.0', 2) },
    { tag: 'v1.0.0', assets: files(older, '1.0.0', 1) }
  ] });
  const second = await createGithub({ api: apiTwo.api }).latest(source, 'demo', { apiVersions: [1] });
  assert.equal(second.version, '1.0.0');
});

test('a 401 from GitHub drops the cached credential', async t => {
  const fake = await fakeGithub(t, { releases: [], status: 401 });
  let resets = 0;
  const credential = Object.assign(async () => ({ token: 'z'.repeat(40), via: 'gh' }), { reset: () => { resets++; } });
  await assert.rejects(createGithub({ api: fake.api, credential }).latest({ github: 'o/r', asset: 'demo.zip' }, 'demo'), { code: 'UNAUTHORIZED' });
  assert.equal(resets, 1);
});
