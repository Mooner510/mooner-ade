// Orchestrator V1 (docs/ORCHESTRATOR.md "V1 동결"): the built-in `orchestrator` starts on only on a device that ever made an orchestrator, the
// first answer is saved as if the user had chosen it, and the plugin config tells the server which built-ins are on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginManager, createPluginStore, orchestratorMade } from '../apps/desktop/src/plugin-core.js';
import { serverDataRoot } from '../apps/desktop/src/server-env.js';

const PLUGIN_DIR = path.resolve(import.meta.dirname, '../apps/desktop/builtin-plugins');
const sealer = () => ({ isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`), decryptString: buffer => Buffer.from(buffer.toString().slice(7), 'base64').toString() });
function fakeHost() {
  const child = new EventEmitter();
  Object.assign(child, { sent: [], connected: true, exitCode: null, send(message, done) { child.sent.push(message); done?.(); }, kill() { child.exitCode = 0; child.connected = false; child.emit('exit', 0); } });
  return child;
}
function folder(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-orch-v1-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'plugins'));
  fs.cpSync(path.join(PLUGIN_DIR, 'orchestrator'), path.join(root, 'builtin', 'orchestrator'), { recursive: true });
  return root;
}
const made = (root, list) => { fs.mkdirSync(path.join(root, 'server', 'orchestration'), { recursive: true }); fs.writeFileSync(path.join(root, 'server', 'orchestration', 'index.json'), JSON.stringify(list)); };
// One start of the app's plugin manager over `root`; `root/server` stands for the local server's data folder.
function start(t, root) {
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer() });
  store.load();
  const hosts = [], terminals = [];
  const manager = createPluginManager({ dir: path.join(root, 'plugins'), builtinDir: path.join(root, 'builtin'), dataRoot: path.join(root, 'data'), store, nodeBinary: '/node', log: { log() {}, warn() {}, error() {} },
    spawnHost: options => { const child = fakeHost(); hosts.push({ options, child }); return child; }, ask: async () => 1, onTerminal: config => terminals.push(config),
    builtinFirst: { orchestrator: () => orchestratorMade(path.join(root, 'server')) } });
  t.after(() => manager.close());
  manager.rescan();
  const entry = () => manager.snapshot().plugins.find(plugin => plugin.id === 'orchestrator');
  return { store, manager, hosts, terminals, entry };
}

test('what counts as having made an orchestrator: one listed, archived too; an unreadable list counts, a missing or empty one does not', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-orch-made-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'server'), index = path.join(data, 'orchestration', 'index.json');
  assert.equal(orchestratorMade(data), false, 'no folder');
  made(root, []);
  assert.equal(orchestratorMade(data), false, 'an empty list (the mode was only opened)');
  made(root, [{ id: 'o1', chatId: 'c1', title: '보관', agent: 'claude', createdAt: 1, order: 0, archivedAt: 2 }]);
  assert.equal(orchestratorMade(data), true, 'an archived one counts');
  fs.writeFileSync(index, '{not json');
  assert.equal(orchestratorMade(data), true, 'there but unreadable: kept on');
  assert.equal(serverDataRoot({ ADE_DATA_DIR: '/x/data' }), '/x/data');
  assert.equal(serverDataRoot({}, 'darwin'), path.join(os.homedir(), 'Library', 'Application Support', 'mooner-ade'), 'the same folder the local server uses');
});

test('a device that never made an orchestrator starts with Orchestrator V1 off, saved, and the server is told', t => {
  const root = folder(t);
  const first = start(t, root);
  assert.deepEqual([first.entry().builtinEnabled, first.entry().state], [false, 'off']);
  assert.equal(first.hosts.length, 0, 'nothing started');
  assert.deepEqual(first.store.state.builtin, { orchestrator: { enabled: false } }, 'decided once and saved');
  assert.deepEqual(first.terminals.at(-1).builtins, []);
  // An orchestrator made later (on another path, e.g. data copied in) does not turn it on: the choice is the saved one.
  made(root, [{ id: 'o1', chatId: 'c1', title: '나중', agent: 'claude', createdAt: 1, order: 0 }]);
  const again = start(t, root);
  assert.equal(again.entry().builtinEnabled, false);
  // The user turns it on: it stays on.
  again.manager.setBuiltin('orchestrator', true);
  assert.deepEqual(again.terminals.at(-1).builtins, ['orchestrator']);
  assert.equal(start(t, root).entry().builtinEnabled, true);
});

test('a device that made one keeps Orchestrator V1 on, also after deleting its last orchestrator; an explicit choice always wins', t => {
  const root = folder(t);
  made(root, [{ id: 'o1', chatId: 'c1', title: '메인', agent: 'claude', createdAt: 1, order: 0 }]);
  const first = start(t, root);
  assert.equal(first.entry().builtinEnabled, true);
  assert.equal(first.hosts.length, 1, 'started');
  assert.deepEqual(first.store.state.builtin, { orchestrator: { enabled: true } });
  assert.deepEqual(first.terminals.at(-1).builtins, ['orchestrator']);
  made(root, []);
  assert.equal(start(t, root).entry().builtinEnabled, true, 'its last orchestrator deleted: still on');

  const other = folder(t);
  made(other, [{ id: 'o1', chatId: 'c1', title: '메인', agent: 'claude', createdAt: 1, order: 0 }]);
  fs.writeFileSync(path.join(other, 'plugins.json'), JSON.stringify({ version: 1, enabled: false, builtin: { orchestrator: { enabled: false } } }));
  const off = start(t, other);
  assert.equal(off.entry().builtinEnabled, false, 'turned off by the user before: stays off');
});

test('the shipped plugin is named Orchestrator V1 and its tools version matches plugin.json', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'orchestrator', 'plugin.json'), 'utf8'));
  const { NAME, VERSION } = await import('../apps/desktop/builtin-plugins/orchestrator/tools.mjs');
  assert.deepEqual([manifest.id, manifest.name, manifest.mcp.name, NAME], ['orchestrator', '오케스트레이터 V1', 'orchestrator', 'orchestrator']);
  assert.equal(VERSION, manifest.version);
  assert.doesNotMatch(manifest.description, /·/);
});
