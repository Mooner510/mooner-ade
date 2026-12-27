import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createPluginManager, createPluginStore, scanPlugins } from '../apps/desktop/src/plugin-core.js';
import { BUILTIN_IDS, BUILTIN_REPO, HOST_CONTRACT, createBuiltinUpdates } from '../apps/desktop/src/builtin-updates.js';
import { builtinRequests } from '../apps/local-server/src/chat-worktree-routes.js';

// The built-ins that come from a public release repository (builtin-updates.js): a fake release site on this PC, a stand-in for tar (the "zip" is JSON
// { files: { path: text } }), and the real scanPlugins and plugin manager.
const quiet = { log() {}, info() {}, warn() {}, error() {} };
const sha = data => createHash('sha256').update(data).digest('hex');
const sealer = () => ({ isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`), decryptString: buffer => Buffer.from(buffer.toString().slice(7), 'base64').toString() });
const jsonExtractor = async ({ zip, dest }) => {
  const spec = JSON.parse(fs.readFileSync(zip, 'utf8'));
  for (const [name, data] of Object.entries(spec.files)) { fs.mkdirSync(path.dirname(path.join(dest, name)), { recursive: true }); fs.writeFileSync(path.join(dest, name), data); }
};
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-builtin-updates-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const manifest = (id, version, extra = {}) => ({ id, name: id, version, apiVersion: 1, hostContract: 1, main: 'host.mjs', workspace: true, ...extra });
const pluginFiles = (id, version, extra = {}, top = id) => ({ [`${top}/plugin.json`]: JSON.stringify(manifest(id, version, extra)), [`${top}/host.mjs`]: `// ${id} ${version}` });

// The app's own copy: `agent-bus` 0.1.0 and `scheduler` 0.1.0 as plugin folders.
function seed(root, versions = { 'agent-bus': '0.1.0', scheduler: '0.1.0' }) {
  const dir = path.join(root, 'seed');
  for (const [id, version] of Object.entries(versions)) for (const [file, text] of Object.entries(pluginFiles(id, version))) { const target = path.join(dir, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); }
  return dir;
}

// The release site: `/<repo>/releases/latest/download/<name>`. `release(...)` publishes a zip and lists it in the catalog and SHA256SUMS.
async function site(t) {
  const files = new Map(), hits = [], catalog = [];
  const server = http.createServer((request, response) => {
    hits.push(request.url);
    const name = request.url.startsWith(`/${BUILTIN_REPO}/releases/latest/download/`) ? decodeURIComponent(request.url.split('/').pop()) : null;
    const body = name && files.get(name);
    if (!body) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const sums = new Map();
  const publish = () => {
    files.set('plugin-releases.json', JSON.stringify({ plugins: catalog }));
    files.set('SHA256SUMS', [...sums].map(([name, hash]) => `${hash}  ${name}`).join('\n') + '\n');
  };
  const release = ({ id, version, files: zipFiles, listed = {}, sum }) => {
    const asset = `${id}-${version}.zip`, data = Buffer.from(JSON.stringify({ files: zipFiles ?? pluginFiles(id, version) }));
    files.set(asset, data);
    sums.set(asset, sum ?? sha(data));
    const at = catalog.findIndex(entry => entry.id === id);
    const entry = { id, version, apiVersion: 1, asset, ...listed };
    if (at >= 0) catalog[at] = entry; else catalog.push(entry);
    publish();
  };
  publish();
  return { url: `http://127.0.0.1:${server.address().port}`, release, hits, close: () => new Promise(resolve => server.close(resolve)), files, catalog, publish };
}

function setup(t, { versions, ...options } = {}) {
  const root = temp(t), seedDir = seed(root, versions), dir = path.join(root, 'builtin-updates');
  const updates = createBuiltinUpdates({ dir, seedDir, extractZip: jsonExtractor, inspect: parent => scanPlugins(parent, { builtin: true, seen: new Set() }), log: quiet, ...options });
  const scanSeed = () => scanPlugins(seedDir, { builtin: true, seen: new Set() });
  return { root, seedDir, dir, updates, scanSeed };
}

test('a newer compatible copy is taken, checked against SHA256SUMS and starts instead of the seed', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  const { updates, dir, scanSeed } = setup(t, { web: fake.url });
  const taken = await updates.check();
  assert.deepEqual(taken, [{ id: 'agent-bus', version: '0.2.0' }]);
  assert.ok(fs.existsSync(path.join(dir, 'agent-bus', '0.2.0', 'plugin.json')));
  assert.equal(updates.state().highest['agent-bus'], '0.2.0');
  const [bus, scheduler] = updates.pick(scanSeed());
  assert.equal(bus.manifest.version, '0.2.0');
  assert.equal(bus.updatedFrom, '0.1.0');
  assert.equal(bus.builtin, true);
  assert.equal(bus.folder, 'builtin:agent-bus', 'the row keeps its place');
  assert.equal(scheduler.manifest.version, '0.1.0');
  assert.deepEqual(updates.view('agent-bus'), { running: '0.2.0', waiting: null });
});

test('what is chosen at the start stays chosen: a copy that arrives later waits for a restart or "apply"', async t => {
  const fake = await site(t);
  const { updates, scanSeed } = setup(t, { web: fake.url });
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.1.0');
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  await updates.check();
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.1.0', 'a rescan does not swap a running plugin');
  assert.deepEqual(updates.view('agent-bus'), { running: null, waiting: '0.2.0' });
  updates.apply('agent-bus');
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.2.0');
  assert.deepEqual(updates.view('agent-bus'), { running: '0.2.0', waiting: null });
});

test('a zip that does not match SHA256SUMS is not kept', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0', sum: 'a'.repeat(64) });
  const { updates, dir } = setup(t, { web: fake.url });
  assert.deepEqual(await updates.check(), []);
  assert.equal(fs.existsSync(path.join(dir, 'agent-bus', '0.2.0')), false);
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.startsWith('.staging')) : [], [], 'no staging folder is left');
});

test('a zip whose plugin.json says another id or version than the catalog is refused', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0', files: pluginFiles('agent-bus', '0.9.0') });
  fake.release({ id: 'scheduler', version: '0.2.0', files: pluginFiles('agent-bus', '0.2.0', {}, 'scheduler') });
  const { updates, dir } = setup(t, { web: fake.url });
  assert.deepEqual(await updates.check(), []);
  assert.equal(fs.existsSync(path.join(dir, 'agent-bus')), false);
  assert.equal(fs.existsSync(path.join(dir, 'scheduler')), false);
});

test('a zip without exactly one folder named by the id is refused', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0', files: { ...pluginFiles('agent-bus', '0.2.0'), 'extra/plugin.json': '{}' } });
  fake.release({ id: 'scheduler', version: '0.2.0', files: pluginFiles('scheduler', '0.2.0', {}, 'other-folder') });
  const { updates } = setup(t, { web: fake.url });
  assert.deepEqual(await updates.check(), []);
});

test('only the four built-in ids are taken, whatever the catalog lists', async t => {
  const fake = await site(t);
  fake.release({ id: 'mooner-remote', version: '9.0.0' });
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  const { updates, dir } = setup(t, { web: fake.url });
  assert.deepEqual((await updates.check()).map(item => item.id), ['agent-bus']);
  assert.equal(fs.existsSync(path.join(dir, 'mooner-remote')), false);
  assert.equal(fake.hits.some(url => url.includes('mooner-remote')), false, 'it is not even downloaded');
  assert.deepEqual([...BUILTIN_IDS].sort(), ['ade-control', 'agent-bus', 'orchestrator', 'scheduler']);
});

test('a hostContract outside what this app supports is not taken and not asked for again', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0', files: pluginFiles('agent-bus', '0.2.0', { hostContract: HOST_CONTRACT.max + 1 }) });
  const { updates, dir } = setup(t, { web: fake.url });
  assert.deepEqual(await updates.check(), []);
  assert.equal(fs.existsSync(path.join(dir, 'agent-bus', '0.2.0')), false);
  const downloads = () => fake.hits.filter(url => url.endsWith('agent-bus-0.2.0.zip')).length;
  assert.equal(downloads(), 1);
  await updates.check();
  assert.equal(downloads(), 1, 'the same version is not downloaded every ten minutes');
  fake.release({ id: 'agent-bus', version: '0.2.1' });
  assert.deepEqual((await updates.check()).map(item => item.version), ['0.2.1']);
});

test('a missing hostContract counts as outside the range', async t => {
  const fake = await site(t);
  const files = pluginFiles('agent-bus', '0.2.0');
  files['agent-bus/plugin.json'] = JSON.stringify({ ...manifest('agent-bus', '0.2.0'), hostContract: undefined });
  fake.release({ id: 'agent-bus', version: '0.2.0', files });
  const { updates } = setup(t, { web: fake.url });
  assert.deepEqual(await updates.check(), []);
});

test('a version lower than the highest one taken before is never a downgrade', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.3.0' });
  const { updates, dir } = setup(t, { web: fake.url });
  await updates.check();
  fs.rmSync(path.join(dir, 'agent-bus'), { recursive: true });
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  assert.deepEqual(await updates.check(), []);
  assert.equal(fs.existsSync(path.join(dir, 'agent-bus', '0.2.0')), false);
  assert.equal(updates.state().highest['agent-bus'], '0.3.0');
});

test('the seed wins when it is as new as, or newer than, a copy on disk', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  const { updates, scanSeed, dir } = setup(t, { web: fake.url, versions: { 'agent-bus': '0.5.0' } });
  assert.deepEqual(await updates.check(), [], 'a download that is not newer than the seed is not taken');
  for (const [file, text] of Object.entries(pluginFiles('agent-bus', '0.2.0'))) { const target = path.join(dir, 'agent-bus', '0.2.0', file.replace(/^agent-bus\//, '')); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); }
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.5.0');
});

test('a plugin API this app does not have is skipped', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0', listed: { apiVersion: 99 } });
  const { updates } = setup(t, { web: fake.url, supported: apiVersion => apiVersion === 1 });
  assert.deepEqual(await updates.check(), []);
});

test('with no network or no release yet nothing happens and nothing throws', async t => {
  const fake = await site(t);
  const { updates } = setup(t, { web: fake.url });
  fake.files.clear();
  assert.deepEqual(await updates.check(), [], 'a 404 is quiet');
  const { updates: offline } = setup(t, { web: 'http://127.0.0.1:9' });
  assert.deepEqual(await offline.check(), []);
});

test('a version that was marked bad is not started and not taken again', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  const { updates, scanSeed } = setup(t, { web: fake.url });
  await updates.check();
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.2.0');
  updates.markBad('agent-bus', '0.2.0');
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.1.0');
  assert.deepEqual(await updates.check(), []);
  fake.release({ id: 'agent-bus', version: '0.2.1' });
  assert.deepEqual((await updates.check()).map(item => item.version), ['0.2.1'], 'the next version is fine');
});

test('the files on disk are checked again when the plugin starts: a copy that no longer fits is passed over', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  const { updates, dir, scanSeed } = setup(t, { web: fake.url });
  await updates.check();
  fs.writeFileSync(path.join(dir, 'agent-bus', '0.2.0', 'plugin.json'), JSON.stringify(manifest('agent-bus', '0.2.0', { hostContract: 7 })));
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.1.0');
});

test('old copies are removed but the running one and the newest two stay', async t => {
  const fake = await site(t);
  const { updates, dir, scanSeed } = setup(t, { web: fake.url });
  for (const version of ['0.2.0', '0.3.0', '0.4.0', '0.5.0']) { fake.release({ id: 'agent-bus', version }); await updates.check(); if (version === '0.2.0') updates.pick(scanSeed()); }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'agent-bus')).sort(), ['0.2.0', '0.4.0', '0.5.0']);
});

test('only one check runs at a time', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  const { updates } = setup(t, { web: fake.url });
  const [a, b] = await Promise.all([updates.check(), updates.check()]);
  assert.equal(a, b);
  assert.equal(fake.hits.filter(url => url.endsWith('plugin-releases.json')).length, 1);
});

test('the real repository is a public GitHub one and the official site is checked for where a download ends up', async () => {
  assert.equal(BUILTIN_REPO, 'Mooner510/mooner-ade-builtin-plugins');
  const calls = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-builtin-updates-'));
  try {
    const seedDir = seed(dir);
    const updates = createBuiltinUpdates({ dir: path.join(dir, 'u'), seedDir, extractZip: jsonExtractor, inspect: () => [], log: quiet,
      fetchImpl: async url => { calls.push(url); return { ok: true, status: 200, url: 'https://evil.example/plugin-releases.json', headers: new Map(), body: [Buffer.from('{}')] }; } });
    assert.deepEqual(await updates.check(), []);
    assert.equal(calls[0], 'https://github.com/Mooner510/mooner-ade-builtin-plugins/releases/latest/download/plugin-releases.json', 'a web address, not the API');
    assert.equal(calls.length, 1, 'a reply from another host stops the check');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the plugin manager ----------------------------------------------------------------------------------------------
function fakeHost() {
  const child = new EventEmitter();
  Object.assign(child, { sent: [], connected: true, exitCode: null, send(message) { child.sent.push(message); }, kill() { child.exitCode = 1; child.connected = false; child.emit('exit', 1); } });
  return child;
}
async function managed(t, { versions } = {}) {
  const fake = await site(t);
  const root = temp(t), seedDir = seed(root, versions), dir = path.join(root, 'plugins'), hosts = [];
  fs.mkdirSync(dir);
  const updates = createBuiltinUpdates({ dir: path.join(root, 'builtin-updates'), seedDir, extractZip: jsonExtractor, web: fake.url, log: quiet,
    inspect: parent => scanPlugins(parent, { builtin: true, seen: new Set() }) });
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer() });
  store.load();
  const manager = createPluginManager({ dir, builtinDir: seedDir, builtinUpdates: updates, builtinBadAfterMs: 1500, dataRoot: path.join(root, 'data'), stagingRoot: path.join(root, 'staging'), store, nodeBinary: '/node',
    log: quiet, spawnHost: options => { const child = fakeHost(); hosts.push({ options, child }); return child; }, ask: async () => 1 });
  t.after(() => manager.close());
  const row = id => manager.snapshot().plugins.find(item => item.id === id);
  return { fake, updates, manager, hosts, row, root };
}

test('the manager starts a built-in from the downloaded copy and shows where it came from', async t => {
  const { fake, updates, manager, hosts, row } = await managed(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  await updates.check();
  manager.rescan();
  const bus = hosts.find(host => host.options.id === 'agent-bus');
  assert.match(bus.options.main, /builtin-updates[\\/]agent-bus[\\/]0\.2\.0[\\/]host\.mjs$/);
  assert.equal(bus.options.builtin, true, 'it keeps the built-in standing');
  assert.equal(row('agent-bus').version, '0.2.0');
  assert.deepEqual(row('agent-bus').builtinUpdate, { running: '0.2.0', waiting: null, from: '0.1.0' });
  assert.equal(row('scheduler').version, '0.1.0');
  assert.deepEqual(row('scheduler').builtinUpdate, { running: null, waiting: null, from: null });
});

test('a download that arrives while the app runs only waits; "restart" starts it', async t => {
  const { fake, updates, manager, hosts, row } = await managed(t);
  manager.rescan();
  assert.match(hosts.find(host => host.options.id === 'agent-bus').options.main, /seed[\\/]agent-bus[\\/]host\.mjs$/);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  await updates.check();
  manager.rescan();
  assert.equal(row('agent-bus').version, '0.1.0');
  assert.equal(row('agent-bus').builtinUpdate.waiting, '0.2.0');
  manager.restart('agent-bus');
  assert.equal(row('agent-bus').version, '0.2.0');
  assert.equal(row('agent-bus').builtinUpdate.waiting, null);
  assert.equal(hosts.filter(host => host.options.id === 'agent-bus').length, 2, 'only this plugin started again');
  assert.equal(hosts.filter(host => host.options.id === 'scheduler').length, 1);
});

test('a downloaded copy that keeps crashing is dropped and the seed starts', async t => {
  const { fake, updates, manager, hosts, row } = await managed(t);
  const busHosts = () => hosts.filter(host => host.options.id === 'agent-bus');
  const until = async (check, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 25)); } throw new Error('timed out'); };
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  await updates.check();
  manager.rescan();
  for (let crash = 0; crash < 4; crash++) {
    const before = busHosts().length;
    busHosts().at(-1).child.kill();
    if (crash < 3) await until(() => busHosts().length > before); // the manager starts it again after a pause
  }
  await until(() => /seed[\\/]agent-bus[\\/]host\.mjs$/.test(busHosts().at(-1).options.main));
  assert.equal(row('agent-bus').version, '0.1.0', 'back on the copy in the app');
  assert.deepEqual(updates.state().bad['agent-bus'] ?? [], [], 'not written off yet: the exit may have been another plugin\'s (they share one process)');
  await until(() => updates.state().bad['agent-bus']?.length === 1); // the seed ran steadily, so the copy was the cause
});

test('"revert" goes back to the copy in the app and does not take that version again', async t => {
  const { fake, updates, manager, row } = await managed(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  await updates.check();
  manager.rescan();
  assert.equal(row('agent-bus').version, '0.2.0');
  manager.revertBuiltin('agent-bus');
  assert.equal(row('agent-bus').version, '0.1.0');
  assert.deepEqual(await updates.check(), []);
  assert.throws(() => manager.revertBuiltin('agent-bus'), /앱에 들어 있는 버전/);
});

// ---- hostContract 2 ---------------------------------------------------------------------------------------------------
// The internal requests of the built-ins (what the local server answers for them beyond the plugin API) are the contract a downloaded copy is held to.
// Adding one is for a new number: raise HOST_CONTRACT.max and set `hostContract` in the plugin that needs it (an older app then refuses that copy).
// Removing or changing one breaks the copies already out: raise HOST_CONTRACT.min and ship the app before the plugins.
const FROZEN = {
  'ade-control': ['chat/peers', 'sched/caller', 'settings/get', 'settings/patch', 'ui/command'],
  'agent-bus': ['chat/peers', 'chat/wake', 'chat/worktree/check', 'chat/worktree/diff', 'chat/worktree/integrate', 'chat/worktree/list', 'chat/worktree/merge', 'chat/worktree/status', 'sched/caller'],
  'orchestrator': ['orch/tool', 'orch/tools'],
  'scheduler': ['sched/cron/preview', 'sched/db/create', 'sched/db/delete', 'sched/db/get', 'sched/db/list', 'sched/db/update', 'sched/db/view/delete', 'sched/db/view/upsert', 'sched/draft/exec', 'sched/draft/get', 'sched/draft/remove', 'sched/draft/save', 'sched/home', 'sched/issue/ack', 'sched/issue/ask', 'sched/issue/attach', 'sched/issue/find', 'sched/issue/get', 'sched/issue/note', 'sched/issue/remove', 'sched/issue/result', 'sched/issue/save', 'sched/list', 'sched/placement/delete', 'sched/placement/reorder', 'sched/placement/upsert', 'sched/proc/stop', 'sched/procs', 'sched/run', 'sched/run-log', 'sched/runs', 'sched/schedule/delete', 'sched/schedule/upsert', 'sched/session/reset', 'sched/sessions', 'sched/state', 'sched/state/clear', 'sched/stop', 'sched/tools', 'sched/wait', 'sched/workflow/delete', 'sched/workflow/get', 'sched/workflow/patch', 'sched/workflow/upsert']
};
test('hostContract 2 freezes the internal requests of the four built-ins', () => {
  for (const id of BUILTIN_IDS) assert.deepEqual(builtinRequests(id), FROZEN[id], `${id}: the list changed; read the comment above FROZEN`);
});

test('the built-ins in the app declare a hostContract this app supports', () => {
  const dir = path.resolve(import.meta.dirname, '../apps/desktop/builtin-plugins');
  for (const id of BUILTIN_IDS) {
    const value = JSON.parse(fs.readFileSync(path.join(dir, id, 'plugin.json'), 'utf8'));
    assert.ok(Number.isInteger(value.hostContract) && value.hostContract >= HOST_CONTRACT.min && value.hostContract <= HOST_CONTRACT.max, `${id} hostContract`);
  }
});

test('a copy that is suspended is left out for this run only; nothing is written', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  const { updates, scanSeed, dir } = setup(t, { web: fake.url });
  await updates.check();
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.2.0');
  updates.suspend('agent-bus', '0.2.0');
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.1.0');
  assert.equal(updates.view('agent-bus').waiting, null);
  assert.deepEqual(updates.state().bad, {}, 'not written off');
  assert.ok(fs.existsSync(path.join(dir, 'agent-bus', '0.2.0')));
});

test('a copy on disk that no longer passes the checks is not offered, and the same version is fetched again', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  const { updates, dir, scanSeed } = setup(t, { web: fake.url });
  await updates.check();
  fs.rmSync(path.join(dir, 'agent-bus', '0.2.0', 'host.mjs'));
  assert.equal(updates.view('agent-bus').waiting, null, 'it would not start, so it is not offered');
  assert.equal(updates.pick(scanSeed())[0].manifest.version, '0.1.0');
  assert.deepEqual((await updates.check()).map(item => item.version), ['0.2.0'], 'the broken copy is replaced');
  assert.equal(updates.view('agent-bus').waiting, '0.2.0');
});

test('the settings view sees a copy that appears on disk while the app runs', async t => {
  const fake = await site(t);
  const { updates, dir, scanSeed } = setup(t, { web: fake.url });
  updates.pick(scanSeed());
  assert.equal(updates.view('agent-bus').waiting, null);
  for (const [file, text] of Object.entries(pluginFiles('agent-bus', '0.3.0'))) { const target = path.join(dir, 'agent-bus', '0.3.0', file.replace(/^agent-bus\//, '')); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); }
  assert.equal(updates.view('agent-bus').waiting, '0.3.0');
});

test('a staging folder left by a download that was cut off is removed when the checks start', async t => {
  const { updates, dir } = setup(t, { web: 'http://127.0.0.1:9' });
  fs.mkdirSync(path.join(dir, '.staging-abc'), { recursive: true });
  updates.start({ firstMs: 3_600_000, everyMs: 3_600_000 });
  t.after(() => updates.stop());
  assert.equal(fs.existsSync(path.join(dir, '.staging-abc')), false);
});

test('a failing SHA256SUMS is as quiet as a failing catalog', async t => {
  const fake = await site(t);
  fake.release({ id: 'agent-bus', version: '0.2.0' });
  fake.files.delete('SHA256SUMS');
  const { updates } = setup(t, { web: fake.url });
  assert.deepEqual(await updates.check(), []);
});
