import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createPluginRegistry } from '../apps/plugin-api/registry.js';
import { pluginApi } from '../apps/plugin-api/active.js';
import { stagePluginApi } from '../apps/desktop/plugin-api-package.mjs';
import { createPluginManager, createPluginStore, grantsFor, treeHash, validManifest } from '../apps/desktop/src/plugin-core.js';
import { pluginPrompt, withPluginCommands } from '../apps/local-server/src/slash-commands.js';

const v1 = pluginApi.get(1);
const v2 = { ...v1, version: 2, host: { ...v1.host, encode: message => ({ ...message, testV2: true }) } };
const manifest = apiVersion => ({ id: 'demo', name: 'Test package', version: '1.0.0', apiVersion, main: 'host.js', workspace: true });
function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-plugin-api-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the manifest selects an exact API, including deprecated and retired versions', () => {
  const dual = createPluginRegistry([{ ...v1, status: 'deprecated' }, v2]);
  assert.equal(validManifest(manifest(1), dual).apiVersion, 1);
  assert.equal(validManifest(manifest(2), dual).apiVersion, 2);
  assert.equal(dual.status(1), 'deprecated');
  assert.throws(() => validManifest(manifest('1'), dual), { code: 'PLUGIN_INVALID' });
  assert.throws(() => validManifest(manifest(3), dual), { code: 'PLUGIN_API_UNSUPPORTED' });
  const v2Only = createPluginRegistry([v2], [1]);
  assert.equal(v2Only.status(1), 'removed');
  assert.throws(() => validManifest(manifest(1), v2Only), { code: 'PLUGIN_API_UNSUPPORTED' });
});

test('v1 workspace requests and events are bounded by the 0.6.3 contract', () => {
  const { workspace } = v1;
  assert.equal(workspace.request('future/action', {}), null);
  assert.equal(workspace.request('git/op', { op: 'future-op' }), null);
  assert.equal(workspace.clientMessage({ type: 'future/event' }), null);
  assert.deepEqual(workspace.request('project/open', { path: '/project', futureOption: true }), { path: '/project' });
  assert.equal(workspace.event({ type: 'future/event' }), null);
  assert.equal(workspace.event({ type: 'chat/event', event: { kind: 'future/event' } }), null);
  assert.deepEqual(workspace.event({ type: 'chat/event', event: { kind: 'result', status: 'success', future: true } }),
    { type: 'chat/event', event: { kind: 'result', status: 'success' } });
  assert.deepEqual(workspace.event({ type: 'terminal/size', id: 't', cols: 80, rows: 24, futureField: true }), { type: 'terminal/size', id: 't', cols: 80, rows: 24 });
  assert.deepEqual(workspace.result('snapshot', { id: 'p', terminals: [{ id: 't', cols: 80, future: true }], future: true }), { id: 'p', terminals: [{ id: 't', cols: 80 }] });
  // The agent bus quotes the sender's last user message; dropping it here made every message say the user had typed nothing.
  assert.deepEqual(workspace.result('chat/peers', [{ id: 'c', agent: 'claude', lastUser: { text: 'hi', at: 5, future: true }, future: true }, { id: 'd', agent: 'codex', lastUser: null }]),
    [{ id: 'c', agent: 'claude', lastUser: { text: 'hi', at: 5 } }, { id: 'd', agent: 'codex', lastUser: null }]);
});

test('removal keeps an approved package and its data but never starts its host', async t => {
  const dir = directory(t), folder = path.join(dir, 'demo');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'host.js'), '');
  fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest(1)));
  const store = createPluginStore({ file: path.join(directory(t), 'plugins.bin'), crypto: {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString()
  } });
  store.load();
  const approved = { hash: treeHash(folder), folder: 'demo', version: '1.0.0', approvedAt: 1 };
  store.update(state => ({ ...state, enabled: true, approved: { demo: approved }, data: { demo: '{"held":true}' } }));
  const manager = createPluginManager({ dir, dataRoot: directory(t), store, registry: createPluginRegistry([v2], [1]),
    spawnHost: () => assert.fail('retired plugin would start'), ask: () => assert.fail('retired plugin would ask for approval') });
  t.after(() => manager.close());
  const snapshot = manager.rescan();
  assert.deepEqual(snapshot.supportedApiVersions, [2]);
  assert.equal(snapshot.plugins[0].id, 'demo');
  assert.equal(snapshot.plugins[0].apiStatus, 'removed');
  assert.equal(snapshot.plugins[0].state, 'incompatible');
  await assert.rejects(manager.approve('demo'));
  assert.deepEqual(store.state.approved.demo, approved);
  assert.equal(store.state.data.demo, '{"held":true}');
  assert.ok(fs.existsSync(path.join(folder, 'host.js')));
});

test('a v2 host uses its selected codec alongside a deprecated v1 host', t => {
  const dir = directory(t), seen = [];
  for (const apiVersion of [1, 2]) {
    const id = `demo-${apiVersion}`, folder = path.join(dir, id);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'host.js'), '');
    fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify({ ...manifest(apiVersion), id }));
  }
  const store = { state: { builtin: {} } };
  const manager = createPluginManager({ dir: directory(t), builtinDir: dir, dataRoot: directory(t), store,
    registry: createPluginRegistry([{ ...v1, status: 'deprecated' }, v2]),
    spawnHost() { return Object.assign(new EventEmitter(), { connected: true, send: message => seen.push(message) }); } });
  t.after(() => manager.close());
  assert.deepEqual(manager.rescan().plugins.map(item => item.apiStatus), ['deprecated', 'supported']);
  assert.deepEqual(seen.map(message => [message.apiVersion, message.testV2]), [[1, undefined], [2, true]]);
});

test('the packaging stage excludes an inactive API directory and checks bundled plugins', t => {
  const source = directory(t), builtin = directory(t), out = path.join(directory(t), 'app');
  for (const version of [1, 2]) {
    fs.mkdirSync(path.join(source, `v${version}`));
    fs.writeFileSync(path.join(source, `v${version}`, 'index.js'), 'export {};');
  }
  fs.writeFileSync(path.join(source, 'versions.json'), JSON.stringify({ supported: [{ version: 2, status: 'supported' }], removed: [1] }));
  stagePluginApi(source, out, builtin);
  assert.deepEqual(fs.readdirSync(out).sort(), ['v2', 'versions.json']);
  fs.mkdirSync(path.join(builtin, 'demo'));
  fs.writeFileSync(path.join(builtin, 'demo', 'plugin.json'), JSON.stringify(manifest(1)));
  assert.throws(() => stagePluginApi(source, out, builtin), /excluded API v1/);
});

test('v2 adds the console tab: manifest, init features, events to the window and requests to the plugin', async t => {
  const real = pluginApi.get(2);
  assert.ok(real, 'v2 is supported');
  assert.deepEqual(pluginApi.versions, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(validManifest({ ...manifest(2), console: true }).console, true);
  assert.equal(validManifest({ ...manifest(1), console: true }).console, undefined, 'v1 never had a console');
  assert.throws(() => validManifest({ ...manifest(2), console: 'yes' }), { code: 'PLUGIN_INVALID' });
  assert.ok(real.host.encode({ type: 'init' }).features.includes('console'));
  assert.ok(real.host.encode({ type: 'init' }).features.includes('console.pty'));
  assert.ok(!pluginApi.get(1).host.encode({ type: 'init' }).features.includes('console.pty'));
  assert.ok(!pluginApi.get(1).host.encode({ type: 'init' }).features.includes('console'));
  const { consoleEvent, consoleRequest } = real.host;
  assert.deepEqual(consoleEvent({ run: 'r1', op: 'out', fd: 2, data: 'x', extra: 1 }), { run: 'r1', op: 'out', fd: 2, data: 'x' });
  assert.equal(consoleEvent({ run: 'bad id', op: 'out', data: 'x' }), null);
  assert.equal(consoleEvent({ run: 'r1', op: 'future' }), null);
  assert.deepEqual(consoleEvent({ run: 'r1', op: 'exit', code: 0, signal: 'rm -rf', durationMs: 12.4 }), { run: 'r1', op: 'exit', code: 0, signal: null, timedOut: false, durationMs: 12 });
  // The link to the server has no run; a phase and a refused password are small and fixed in shape.
  assert.deepEqual(consoleEvent({ op: 'link', state: 'ready', who: 'mooner@host', until: 1700000000000.4, extra: 1 }), { op: 'link', state: 'ready', who: 'mooner@host', until: 1700000000000 });
  assert.equal(consoleEvent({ op: 'link', state: 'sleeping' }), null);
  assert.deepEqual(consoleEvent({ run: 'r1', op: 'phase', phase: 'confirm' }), { run: 'r1', op: 'phase', phase: 'confirm' });
  assert.equal(consoleEvent({ run: 'r1', op: 'phase', phase: 'whatever' }), null);
  assert.deepEqual(consoleEvent({ run: 'r1', op: 'prompt' }), { run: 'r1', op: 'prompt' });
  assert.deepEqual(consoleEvent({ run: 'r1', op: 'prompt', saved: true, retry: 'saved-wrong' }), { run: 'r1', op: 'prompt', saved: true, retry: 'saved-wrong' });
  assert.deepEqual(consoleEvent({ run: 'r1', op: 'prompt', retry: 'rm -rf' }), { run: 'r1', op: 'prompt' });
  assert.deepEqual(consoleRequest({ op: 'warm' }), { type: 'console', op: 'warm' });
  assert.deepEqual(consoleRequest({ op: 'focus', id: 'pane-1', on: false, extra: 1 }), { type: 'console', op: 'focus', id: 'pane-1', on: false });
  assert.throws(() => consoleRequest({ op: 'focus', id: 'bad id', on: true }));
  assert.throws(() => consoleRequest({ op: 'focus', id: 'pane-1', on: 'yes' }));
  // The terminal mode: a run on a pseudo terminal. Typed keys and the size are all the tab sends; sizes and input are bounded.
  assert.deepEqual(consoleEvent({ op: 'link', state: 'ready', pty: true, extra: 1 }), { op: 'link', state: 'ready', pty: true });
  assert.deepEqual(consoleEvent({ op: 'link', state: 'ready', pty: 'yes' }), { op: 'link', state: 'ready' });
  assert.deepEqual(consoleRequest({ op: 'pty', run: 'r1', cols: 80, rows: 24, extra: 1 }), { type: 'console', op: 'pty', run: 'r1', cols: 80, rows: 24 });
  assert.deepEqual(consoleRequest({ op: 'resize', run: 'r1', cols: 500, rows: 1 }), { type: 'console', op: 'resize', run: 'r1', cols: 500, rows: 1 });
  assert.deepEqual(consoleRequest({ op: 'input', run: 'r1', data: '\x03' }), { type: 'console', op: 'input', run: 'r1', data: '\x03' });
  for (const bad of [{ cols: 0, rows: 24 }, { cols: 80, rows: 501 }, { cols: 80.5, rows: 24 }, { cols: '80', rows: 24 }, { rows: 24 }]) {
    assert.throws(() => consoleRequest({ op: 'pty', run: 'r1', ...bad }), /크기/);
    assert.throws(() => consoleRequest({ op: 'resize', run: 'r1', ...bad }), /크기/);
  }
  assert.throws(() => consoleRequest({ op: 'input', run: 'r1', data: '' }));
  assert.throws(() => consoleRequest({ op: 'input', run: 'r1', data: 'x'.repeat(64 * 1024 + 1) }));
  assert.throws(() => consoleRequest({ op: 'input', run: 'r1', data: 7 }));
  assert.throws(() => consoleRequest({ op: 'input', run: 'bad id', data: 'x' }));
  // A device that lost its link picks its terminal up where it left it.
  assert.deepEqual(consoleRequest({ op: 'attach', run: 'r1', since: 12, extra: 1 }), { type: 'console', op: 'attach', run: 'r1', since: 12 });
  assert.deepEqual(consoleRequest({ op: 'attach', run: 'r1' }), { type: 'console', op: 'attach', run: 'r1' });
  assert.throws(() => consoleRequest({ op: 'attach', run: 'bad id' }));
  assert.deepEqual(consoleEvent({ run: 'r1', op: 'replay', offset: 12, append: true, data: 'x', extra: 1 }), { run: 'r1', op: 'replay', offset: 12, append: true, data: 'x' });
  assert.deepEqual(consoleRequest({ op: 'run', run: 'r1', command: 'uptime' }), { type: 'console', op: 'run', run: 'r1', command: 'uptime' });
  assert.deepEqual(consoleRequest({ op: 'password', run: 'r1', save: true }), { type: 'console', op: 'password', run: 'r1' }, 'save only with a typed value');
  assert.throws(() => consoleRequest({ op: 'password', run: 'r1', value: 'a\nb' }));
  assert.throws(() => consoleRequest({ op: 'signal', run: 'r1', signal: 'STOP' }));
  assert.throws(() => consoleRequest({ op: 'run', run: 'r1', command: '' }));

  // Through the manager: only a running plugin that declared `console` gets requests, and only its events reach onConsole.
  const dir = directory(t), sent = [], events = [];
  for (const [id, extra] of [['shell', { console: true }], ['plain', {}]]) {
    fs.mkdirSync(path.join(dir, id));
    fs.writeFileSync(path.join(dir, id, 'host.js'), '');
    fs.writeFileSync(path.join(dir, id, 'plugin.json'), JSON.stringify({ ...manifest(2), id, workspace: false, ...extra }));
  }
  const children = new Map();
  const manager = createPluginManager({ dir: directory(t), builtinDir: dir, dataRoot: directory(t), store: { state: { builtin: {} } }, onConsole: event => events.push(event),
    spawnHost({ id }) { const child = Object.assign(new EventEmitter(), { connected: true, send: message => sent.push([id, message]) }); children.set(id, child); return child; } });
  t.after(() => manager.close());
  manager.rescan();
  for (const child of children.values()) child.emit('message', { type: 'ready' });
  const snapshot = manager.snapshot();
  assert.deepEqual(snapshot.plugins.map(item => [item.id, item.console]), [['plain', false], ['shell', true]]);
  manager.consoleRequest('shell', { op: 'run', run: 'r1', command: 'id' });
  assert.deepEqual(sent.filter(([, message]) => message.type === 'console'), [['shell', { type: 'console', op: 'run', run: 'r1', command: 'id' }]]);
  assert.throws(() => manager.consoleRequest('plain', { op: 'run', run: 'r1', command: 'id' }), { code: 'PLUGIN_NO_CONSOLE' });
  children.get('shell').emit('message', { type: 'console', run: 'r1', op: 'out', fd: 1, data: 'uid=1000\n' });
  children.get('plain').emit('message', { type: 'console', run: 'r1', op: 'out', fd: 1, data: 'not declared' });
  assert.deepEqual(events, [{ plugin: 'shell', run: 'r1', op: 'out', fd: 1, data: 'uid=1000\n' }]);
});

test('v3 adds chat commands, the supported API list in init, and feedback proposals', async t => {
  const real = pluginApi.get(3);
  const command = { name: 'plugin-maker', description: '플러그인 만들기', hint: '[설명]', prompt: 'commands/plugin-maker.md' };
  assert.deepEqual(validManifest({ ...manifest(3), slashCommands: [command] }).slashCommands, [command]);
  assert.equal(validManifest({ ...manifest(2), slashCommands: [command] }).slashCommands, undefined, 'v2 never had chat commands');
  for (const bad of [{ ...command, name: 'Bad Name' }, { ...command, prompt: '../x.md' }, { ...command, prompt: 'x.txt' }, { ...command, description: '' }])
    assert.throws(() => validManifest({ ...manifest(3), slashCommands: [bad] }), { code: 'PLUGIN_INVALID' });
  assert.throws(() => validManifest({ ...manifest(3), slashCommands: [command, command] }), { code: 'PLUGIN_INVALID' }, 'a name once');
  const init = real.host.encode({ type: 'init' }, { apiVersions: [1, 2, 3] });
  assert.deepEqual(init.apiVersions, [1, 2, 3]);
  for (const feature of ['console', 'console.pty', 'slashCommands', 'feedback.propose', 'confirm.alt', 'workspace.quiet']) assert.ok(init.features.includes(feature), feature);
  assert.deepEqual(real.workspace.request('feedback/propose', { title: 't', body: 'b', types: ['bug'], extra: 1 }), { title: 't', body: 'b', types: ['bug'] });
  assert.equal(pluginApi.get(1).workspace.request('feedback/propose', { title: 't' }), null, 'v1 and v2 cannot propose');
  assert.ok(grantsFor(validManifest({ ...manifest(3), slashCommands: [command] })).some(line => line.includes('/plugin-maker')), 'approval and update review show the commands');

  // Through the manager: the prompt file is read once and goes to the server while the plugin runs; a proposal asks the person first.
  const dir = directory(t), folder = path.join(dir, 'maker'), emitted = [], toServer = [], answers = [1, 0];
  fs.mkdirSync(path.join(folder, 'commands'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'host.js'), '');
  fs.writeFileSync(path.join(folder, 'commands', 'plugin-maker.md'), '버전 표부터 보여 주세요. 요청: $ARGUMENTS');
  fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify({ ...manifest(3), id: 'maker', slashCommands: [command] }));
  let child;
  const sent = [];
  const manager = createPluginManager({ dir: directory(t), builtinDir: dir, dataRoot: directory(t), store: { state: { builtin: {} } },
    onTerminal: config => emitted.push(config), toServer: message => { toServer.push(message); return true; }, ask: async () => answers.shift(),
    spawnHost() { child = Object.assign(new EventEmitter(), { connected: true, send: message => sent.push(message) }); return child; } });
  t.after(() => manager.close());
  assert.deepEqual(manager.rescan().plugins[0].slash, ['plugin-maker']);
  assert.deepEqual(sent[0].apiVersions, pluginApi.versions);
  child.emit('message', { type: 'ready' });
  const slash = emitted.at(-1).slash;
  assert.deepEqual(slash, [{ name: 'plugin-maker', description: '플러그인 만들기', hint: '[설명]', prompt: '버전 표부터 보여 주세요. 요청: $ARGUMENTS', plugin: 'maker' }]);

  child.emit('message', { type: 'workspace', op: 'api', session: 's', id: 1, action: 'feedback/propose', input: { title: '지원 요청', body: '본문' } });
  child.emit('message', { type: 'workspace', op: 'api', session: 's', id: 2, action: 'feedback/propose', input: { title: '지원 요청', body: '본문' } });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sent.filter(message => message.type === 'workspace').map(message => [message.id, message.ok, message.error?.code]), [[1, false, 'CANCELLED']], 'cancelled: nothing reaches the server');
  assert.deepEqual(toServer.filter(message => message.action === 'feedback/propose').map(message => [message.id, message.confirmed, message.input.title]), [[2, true, '지원 요청']]);

  // The local server: the menu lists it, and sending it gives the agent the prompt (a name the agent has itself stays the agent's).
  assert.deepEqual(withPluginCommands([{ name: 'help', description: '' }], slash).map(item => item.name), ['help', 'plugin-maker']);
  assert.deepEqual(withPluginCommands([{ name: 'plugin-maker', description: '' }], slash).map(item => item.name), ['plugin-maker', 'maker:plugin-maker']);
  assert.equal(pluginPrompt('/plugin-maker 탭 플러그인', slash), '버전 표부터 보여 주세요. 요청: 탭 플러그인');
  assert.equal(pluginPrompt('/plugin-maker', slash, ['plugin-maker']), undefined);
  assert.equal(pluginPrompt('/maker:plugin-maker x', slash, ['plugin-maker']), '버전 표부터 보여 주세요. 요청: x');
  assert.equal(pluginPrompt('plugin-maker', slash), undefined);
});

test('v4 adds the scheduler: read and run requests, a narrowed change event, and workflows shown as the Commands it was published with', () => {
  const v4 = pluginApi.get(4), v3 = pluginApi.get(3);
  assert.equal(validManifest(manifest(4)).apiVersion, 4);
  assert.ok(v4.host.encode({ type: 'init' }, { apiVersions: [1, 2, 3, 4] }).features.includes('scheduler'));
  assert.ok(!v3.host.encode({ type: 'init' }).features.includes('scheduler'));
  for (const action of ['sched/list', 'sched/run', 'sched/stop', 'sched/runs', 'sched/instances', 'sched/run-log']) assert.ok(v4.workspace.request(action, { id: 'x' }), action);
  for (const action of ['sched/workflow/upsert', 'sched/workflow/delete', 'sched/schedule/upsert', 'sched/placement/upsert', 'sched/db/list', 'sched/issue/find', 'sched/draft/get'])
    assert.equal(v4.workspace.request(action, {}), null, `${action} stays out of v4`);
  assert.deepEqual(v4.workspace.request('sched/run', { id: 'c1', note: 'n', trigger: 'button' }), { id: 'c1', note: 'n' });
  // The remote plugin (on v1) carries the whole surface; the server refuses it to other plugins before v4 (index.js pluginApi).
  assert.deepEqual(pluginApi.get(1).workspace.request('sched/workflow/upsert', { workflow: { name: 'a' } }), { workflow: { name: 'a' } });
  const listed = v4.workspace.result('sched/list', { workflows: [{ id: 'c1', name: '빌드', scope: { type: 'global' }, nodes: [{ id: 's', type: 'shell', script: 'echo secret', env: { TOKEN: 'x' } }], vars: [] }],
    summary: { c1: { running: 1, last: { id: 'r', workflowId: 'c1', status: 'done', vars: { a: 1 } }, extra: 1 } }, schedules: [{}], dbs: [{}] });
  assert.deepEqual(listed, { commands: [{ id: 'c1', name: '빌드', kind: 'workflow', scope: { type: 'global' } }], summary: { c1: { running: 1, last: { id: 'r', commandId: 'c1', kind: 'workflow', status: 'done' } } } });
  assert.deepEqual(v4.workspace.result('sched/run-log', { run: { id: 'r', workflowId: 'c1', status: 'done', nodes: {}, chat: { root: '/x' } }, output: 'hi' }), { run: { id: 'r', commandId: 'c1', kind: 'workflow', status: 'done' }, output: 'hi' });
  assert.deepEqual(v4.workspace.event({ type: 'sched/changed', workflowId: 'c1', events: [{ kind: 'failed', title: 't' }] }), { type: 'sched/changed', commandId: 'c1' });
  assert.equal(v4.workspace.event({ type: 'sched/changed', placements: true }), null, 'only a workflow change reaches a plugin');
  assert.equal(v4.workspace.event({ type: 'sched/changed', db: 'd1', issueId: 'i1' }), null, 'issue DBs never reach a plugin');
  assert.deepEqual(pluginApi.get(1).workspace.event({ type: 'sched/changed', workflowId: 'c1', events: [{ kind: 'failed', title: 't', secret: 1 }] }), { type: 'sched/changed', workflowId: 'c1', events: [{ kind: 'failed', title: 't' }] });
});

test('the contract lets a remote device undo a turn, read a turn file, work a chat worktree and read the tree git colours', async () => {
  const { request, result } = await import('../apps/plugin-api/v1/workspace.js');
  const keep = (action, value) => request(action, { ...value, extra: 'dropped', force: true });
  assert.deepEqual(keep('chat/rewind-preview', { projectId: 'p', id: 'c', uuid: 'u' }), { projectId: 'p', id: 'c', uuid: 'u' });
  assert.deepEqual(keep('chat/rewind-undo', { projectId: 'p', id: 'c', seq: 3, preview: true }), { projectId: 'p', id: 'c', seq: 3, preview: true });
  assert.deepEqual(keep('chat/turn-file', { projectId: 'p', id: 'c', from: 'a', to: 'b', path: 'x', original: 'x', encoding: 'gzip' }), { projectId: 'p', id: 'c', from: 'a', to: 'b', path: 'x', original: 'x', encoding: 'gzip' });
  assert.deepEqual(keep('chat/worktree/status', { projectId: 'p', id: 'c', detail: true, forClose: true, cached: true }), { projectId: 'p', id: 'c', forClose: true, cached: true, detail: true });
  assert.deepEqual(keep('chat/worktree/merge', { projectId: 'p', id: 'c', message: 'm', by: 'agent' }), { projectId: 'p', id: 'c', message: 'm' }); // `by` is the server's own, a device cannot pass itself off as the agent
  assert.deepEqual(keep('chat/worktree/remove', { projectId: 'p', id: 'c', discard: true, confirm: 'b', deleteBranch: true, onlyIfClean: true, message: 'm' }), { projectId: 'p', id: 'c', onlyIfClean: true, discard: true, confirm: 'b', message: 'm', deleteBranch: true });
  assert.deepEqual(keep('chat/worktree/cleanup', { projectId: 'p', path: '/x', discard: true }), { projectId: 'p', path: '/x', discard: true });
  for (const action of ['chat/worktree/enter', 'chat/worktree/leave']) assert.deepEqual(keep(action, { projectId: 'p', id: 'c' }), { projectId: 'p', id: 'c' });
  assert.deepEqual(keep('chat/worktree/list', { projectId: 'p' }), { projectId: 'p' });
  assert.deepEqual(keep('files/git-status', { projectId: 'p', cache: 'h' }), { projectId: 'p', cache: 'h' });
  assert.deepEqual(keep('sched/tools', { projectId: 'p', root: '/x' }), { projectId: 'p', root: '/x' }); // the scheduler editor's list of the tools an `ade` step can call
  // Handing a chat to an orchestrator and taking it back, the spend, removing and following tasks: the remote screen does what the window does.
  assert.deepEqual(keep('orch/promote', { projectId: 'p', chatId: 'c', attach: ['d'], orchId: 'o' }), { projectId: 'p', chatId: 'c', attach: ['d'], orchId: 'o' });
  assert.deepEqual(keep('orch/detach', { projectId: 'p', chatId: 'c' }), { projectId: 'p', chatId: 'c' });
  assert.deepEqual(keep('orch/task/remove', { id: 'o', tasks: ['t'], closed: false }), { id: 'o', tasks: ['t'], closed: false });
  assert.deepEqual(keep('orch/task/follow', { id: 'o', task: 't' }), { id: 'o', task: 't' });
  assert.deepEqual(keep('orch/spend', { id: 'o' }), { id: 'o' });
  assert.deepEqual(keep('agent-accounts/cache-ttl', { cacheTtl: '1h' }), { cacheTtl: '1h' });
  assert.equal(request('agent-accounts/login-start', { projectId: 'p' }), null, 'signing an AI account in stays on the PC');
  assert.deepEqual(result('files/git-status', { states: { a: 'M' } }), { states: { a: 'M' } });
});

test('v5 adds an orchestration screen: ui.orchestration, main optional, and v4 workspace as it is', () => {
  const v5 = pluginApi.get(5), v4 = pluginApi.get(4);
  const id = { id: 'orch-stage', name: '무대', version: '0.1.0', apiVersion: 5 };
  assert.deepEqual(v5.host.validManifest({ ui: { orchestration: { entry: 'ui/stage.js', name: '무대' } } }, id), { ...id, ui: { orchestration: { entry: 'ui/stage.js', name: '무대' } } });
  assert.equal(v5.host.validManifest({ main: 'host.js', ui: { orchestration: { entry: 'ui/a/stage.js', name: '무대' } } }, id).main, 'host.js');
  assert.equal(v5.host.validManifest({ main: 'host.js' }, id).ui, undefined);
  for (const bad of [{}, { ui: {} }, { ui: { orchestration: { entry: 'stage.js', name: 'x' } } }, { ui: { orchestration: { entry: 'ui/../x.js', name: 'x' } } },
    { ui: { orchestration: { entry: 'ui/x.html', name: 'x' } } }, { ui: { orchestration: { entry: '/ui/x.js', name: 'x' } } }, { ui: { orchestration: { entry: 'ui/x.js', name: '' } } },
    { ui: { orchestration: { entry: 'ui/x.js', name: 'x' }, panel: {} } }, { main: 'host.sh', ui: { orchestration: { entry: 'ui/x.js', name: 'x' } } }])
    assert.throws(() => v5.host.validManifest(bad, id), undefined, JSON.stringify(bad));
  // v4 never had it: a v4 manifest still needs main and its ui stays unread.
  assert.throws(() => v4.host.validManifest({ ui: { orchestration: { entry: 'ui/stage.js', name: '무대' } } }, { ...id, apiVersion: 4 }));
  assert.ok(v5.host.encode({ type: 'init' }, { apiVersions: [1, 2, 3, 4, 5] }).features.includes('ui.orchestration'));
  assert.equal(v5.workspace.request('sched/list', {}) !== undefined, true);
  assert.deepEqual(v5.workspace.request('sched/run', { id: 'c1', note: 'n', trigger: 'button' }), v4.workspace.request('sched/run', { id: 'c1', note: 'n', trigger: 'button' }));
});

test('v6 adds a page and the scheduler data a plugin declares: ui.page, scheduler { dbs, workflows }, and the data requests', () => {
  const v6 = pluginApi.get(6), v5 = pluginApi.get(5);
  const id = { id: 'my-flow', name: '내 일감', version: '0.1.0', apiVersion: 6 };
  const page = { entry: 'ui/page.js', name: '내 일감' };
  assert.deepEqual(v6.host.validManifest({ ui: { page }, scheduler: { dbs: ['할 일', '할 일'], workflows: ['초안 만들기'] } }, id),
    { ...id, ui: { page }, scheduler: { dbs: ['할 일'], workflows: ['초안 만들기'] } }, 'a page-only plugin, its grants without repeats');
  const both = v6.host.validManifest({ main: 'host.js', workspace: true, ui: { orchestration: { entry: 'ui/s.js', name: '무대' }, page } }, id);
  assert.deepEqual([both.main, both.ui.orchestration.name, both.ui.page.name, both.scheduler], ['host.js', '무대', '내 일감', undefined]);
  for (const bad of [{ ui: {} }, { ui: { page: { entry: 'page.js', name: 'x' } } }, { ui: { page: { entry: 'ui/x.js', name: 'x', extra: 1 } } }, { ui: { panel: {} } },
    { main: 'host.js', scheduler: {} }, { main: 'host.js', scheduler: { dbs: [] } }, { main: 'host.js', scheduler: { dbs: 'x' } }, { main: 'host.js', scheduler: { dbs: ['a\nb'] } }, { main: 'host.js', scheduler: { tables: ['x'] } }])
    assert.throws(() => v6.host.validManifest(bad, id), undefined, JSON.stringify(bad));
  // v5 never had a page.
  assert.throws(() => v5.host.validManifest({ ui: { page } }, { ...id, apiVersion: 5 }));
  assert.deepEqual(v6.host.encode({ type: 'init' }, { apiVersions: [1, 2, 3, 4, 5, 6] }).features.slice(-5), ['ui.orchestration', 'ui.page', 'scheduler.data', 'palette', 'notify.push']);
  // Palette commands: action ids and plain labels, at most 20; a notice with push goes to the phone only when v1 let it through.
  const commandHost = { item: { manifest: { name: '내 일감' } }, notices: [] }, pushed = [];
  v6.host.onMessage(commandHost, { type: 'commands', commands: [{ id: 'collect', label: '할 일 모으기' }, { id: 'Bad Id', label: 'x' }, { id: 'ok', label: '' }, ...Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, label: `명령 ${i}` }))] }, { changed() {} });
  assert.deepEqual([commandHost.palette[0], commandHost.palette.length], [{ id: 'collect', label: '할 일 모으기' }, 20]);
  const context = { notify() {}, pushNotice: (_, notice) => pushed.push(notice) };
  v6.host.onMessage(commandHost, { type: 'notify', title: '초안 3개', body: '확인할 차례입니다', push: true, level: 'attention' }, context);
  v6.host.onMessage(commandHost, { type: 'notify', title: '조용히' }, context);
  assert.deepEqual(pushed, [{ title: '내 일감: 초안 3개', body: '확인할 차례입니다', level: 'attention' }]);
  // Requests: the data ones keep their fields and never a plugin's own `confirm`; the rest is v5's (v4's) as it was.
  assert.deepEqual(v6.workspace.request('sched/draft/exec', { db: 'd', issue: 'i', id: 'x', confirm: true, reviewed: { body: 'b' } }), { db: 'd', issue: 'i', id: 'x', reviewed: { body: 'b' } });
  assert.deepEqual(v6.workspace.request('sched/issue/answer', { db: 'd', id: 'i', askId: 'a', option: 'approve', by: 'x' }), { db: 'd', id: 'i', askId: 'a', option: 'approve' });
  assert.deepEqual(v6.workspace.request('sched/issue/check', { db: 'd', id: 'i', at: 5, index: 0, checked: true }), { db: 'd', id: 'i', at: 5, index: 0, checked: true });
  assert.deepEqual(v6.workspace.request('sched/run', { id: 'w', input: { a: 1 }, wait: 5, trigger: 'x' }), { id: 'w', input: { a: 1 }, wait: 5 });
  assert.equal(v6.workspace.request('sched/workflow/upsert', { workflow: {} }), null);
  assert.equal(v6.workspace.request('sched/db/update', { id: 'd' }), null);
  assert.equal(v5.workspace.request('sched/issue/find', { db: 'd' }), null, 'v5 reads no DB');
  assert.deepEqual(v6.workspace.request('sched/list', {}), v5.workspace.request('sched/list', {}));
  assert.deepEqual(v6.workspace.event({ type: 'sched/changed', db: 'd', issueId: 'i', events: [{ kind: 'done' }] }), { type: 'sched/changed', db: 'd', issueId: 'i' });
  assert.deepEqual(v6.workspace.event({ type: 'sched/changed', workflowId: 'w' }), { type: 'sched/changed', commandId: 'w' });
  // A page message from the plugin's process goes to the app's relay only when it declared a page.
  const relayed = [];
  const host = { item: { manifest: { ui: { page } } } };
  v6.host.onMessage(host, { type: 'page', data: { a: 1 } }, { relayPage: (_, data) => relayed.push(data) });
  v6.host.onMessage({ item: { manifest: {} } }, { type: 'page', data: { b: 1 } }, { relayPage: (_, data) => relayed.push(data) });
  assert.deepEqual(relayed, [{ a: 1 }]);
});

test('remote scheduler requests retain their required fields while plugin v4 stays read-and-run only', () => {
  const remote = v1.workspace, v4 = pluginApi.get(4);
  assert.deepEqual(remote.request('sched/ask/answer', { id: 'w', runId: 'r', node: 'n', option: 'o1', text: 't', extra: true }), { id: 'w', runId: 'r', node: 'n', option: 'o1', text: 't' });
  assert.deepEqual(remote.request('sched/artifact', { id: 'c', runId: 'r', index: 1, entry: 'a', extra: true }), { id: 'c', runId: 'r', index: 1, entry: 'a' });
  assert.deepEqual(remote.request('sched/session/reset', { id: 'c', tag: 'main', extra: true }), { id: 'c', tag: 'main' });
  assert.deepEqual(remote.request('sched/issue/find', { db: 'd', view: 'v', filter: {}, search: 's', sort: {}, limit: 5, extra: true }), { db: 'd', view: 'v', filter: {}, search: 's', sort: {}, limit: 5 });
  assert.deepEqual(remote.request('sched/issue/move', { db: 'd', id: 'i', status: 'done', extra: true }), { db: 'd', id: 'i', status: 'done' });
  assert.deepEqual(remote.request('sched/draft/edit', { db: 'd', issue: 'i', id: 'x', body: 'b', extra: true }), { db: 'd', issue: 'i', id: 'x', body: 'b' });
  assert.deepEqual(remote.request('sched/draft/exec', { db: 'd', issue: 'i', id: 'x', confirm: true }), { db: 'd', issue: 'i', id: 'x', confirm: true });
  for (const action of ['sched/ask/answer', 'sched/artifact', 'sched/home', 'sched/issue/find', 'sched/draft/exec', 'sched/session/reset']) {
    assert.equal(v4.workspace.request(action, { id: 'c' }), null, action);
  }
  for (const gone of ['sched/command/upsert', 'sched/jobs', 'sched/confirm', 'sched/inline/list']) assert.equal(remote.request(gone, {}), null, `${gone} is gone`);
});

test('v7 adds panels: ui.panels [{ id, name, entry }], messages to and from one of them, everything else as v6', () => {
  const v7 = pluginApi.get(7), v6 = pluginApi.get(6), id = { id: 'desk', name: '작업판', version: '0.1.0', apiVersion: 7 };
  const panels = [{ id: 'projects', name: '프로젝트', entry: 'ui/projects.js' }, { id: 'chats', name: '채팅', entry: 'ui/chats.js' }], page = { entry: 'ui/page.js', name: '화면' };
  assert.deepEqual(v7.host.validManifest({ ui: { panels } }, id), { ...id, ui: { panels } }, 'panels alone need no process');
  assert.deepEqual(v7.host.validManifest({ main: 'host.js', workspace: true, ui: { page, panels } }, id).ui, { page, panels });
  assert.deepEqual(v7.host.validManifest({ ui: { page } }, id), v6.host.validManifest({ ui: { page } }, id), 'a page as in v6');
  const one = panels[0];
  for (const bad of [[], {}, [one, one], [{ ...one, id: 'Bad' }], [{ ...one, entry: 'x.js' }], [{ ...one, entry: '../ui/x.js' }], [{ ...one, name: '' }], [{ ...one, name: ' ' }], [{ ...one, extra: 1 }], [null],
    Array.from({ length: 9 }, (_, i) => ({ ...one, id: `p${i}` }))]) assert.throws(() => v7.host.validManifest({ ui: { panels: bad } }, id), undefined, JSON.stringify(bad));
  assert.throws(() => v7.host.validManifest({}, id));
  assert.throws(() => v7.host.validManifest({ ui: { panels, other: {} } }, id));
  assert.throws(() => v6.host.validManifest({ ui: { panels } }, { ...id, apiVersion: 6 }), 'v6 has none');
  assert.deepEqual(v7.host.encode({ type: 'init' }, { apiVersions: [7] }).features.slice(-2), ['ui.panels', 'panel.read']);
  const sent = [], context = { relayPage: (_, data, panel) => sent.push([data, panel]) }, host = { item: { manifest: { ui: { panels } } } };
  v7.host.onMessage(host, { type: 'page', data: 1 }, context);
  v7.host.onMessage(host, { type: 'page', data: 2, panel: 'chats' }, context);
  v7.host.onMessage(host, { type: 'page', data: 3, panel: 'gone' }, context);
  v7.host.onMessage({ item: { manifest: {} } }, { type: 'page', data: 4 }, context);
  assert.deepEqual(sent, [[1, undefined], [2, 'chats']]);
  // A device that saves the tabs keeps which panel a pane shows.
  const pane = { id: 'a', kind: 'panel', plugin: 'desk', panel: 'chats' };
  assert.deepEqual(v1.workspace.request('ui/layout', { paneTabs: [{ id: 't', pane }] }).paneTabs[0].pane, pane);
});

test('v8 adds tools that wait for the user: mcp.waits [{ tool, label, by, done, expired }]', () => {
  const v8 = pluginApi.get(8), id = { id: 'shell', name: '셸', version: '1.0.0', apiVersion: 8 }, rule = { tool: 'run_wait', label: '실행을 기다리는 중', by: 'name', done: '끝', expired: ['시작되지 않았습니다'] };
  const check = waits => v8.host.validManifest({ main: 'host.js', mcp: { name: 'my_shell', script: 'mcp.js', waits } }, id);
  assert.deepEqual(check([rule]).mcp, { name: 'my_shell', script: 'mcp.js', args: [], waits: [rule] });
  assert.deepEqual(check([{ tool: 'a', label: 'b' }]).mcp.waits, [{ tool: 'a', label: 'b' }], 'only the tool and the words are needed');
  for (const bad of [[], {}, [{ tool: 'a' }], [{ ...rule, tool: 'a b' }], [rule, rule], [{ ...rule, label: '' }], [{ ...rule, label: 'x'.repeat(31) }], [{ ...rule, by: 'a b' }], [{ ...rule, done: '' }], [{ ...rule, expired: [] }], [{ ...rule, expired: ['a\nb'] }], [{ ...rule, more: 1 }]])
    assert.throws(() => check(bad), undefined, JSON.stringify(bad));
  assert.ok(v8.host.encode({ type: 'init' }, { apiVersions: [8] }).features.includes('mcp.waits'));
});

test('v8 adds cards: ui.cards [{ id, tool, name, entry }] for the plugin\'s own tools, messages by the card\'s id, everything else as v7', () => {
  const v8 = pluginApi.get(8), v7 = pluginApi.get(7), id = { id: 'shell', name: '서버 셸', version: '0.1.0', apiVersion: 8 };
  const card = { id: 'run', tool: 'handoff_wait', name: '실행', entry: 'ui/run.js' }, base = { main: 'host.js', mcp: { name: 'shell', script: 'mcp.js' } };
  assert.deepEqual(v8.host.validManifest({ ...base, ui: { cards: [card] } }, id).ui, { cards: [card] });
  assert.deepEqual(v8.host.validManifest({ ui: { panels: [{ id: 'a', name: 'A', entry: 'ui/a.js' }] } }, id), v7.host.validManifest({ ui: { panels: [{ id: 'a', name: 'A', entry: 'ui/a.js' }] } }, id));
  for (const bad of [[], {}, [card, card], [{ ...card, tool: 'a b' }], [{ ...card, tool: undefined }], [card, { ...card, id: 'other' }], [{ ...card, entry: 'x.js' }], [{ ...card, name: ' ' }], [{ ...card, extra: 1 }], [null]])
    assert.throws(() => v8.host.validManifest({ ...base, ui: { cards: bad } }, id), undefined, JSON.stringify(bad));
  assert.throws(() => v8.host.validManifest({ main: 'host.js', ui: { cards: [card] } }, id), /mcp/, 'only for a tool of its own');
  assert.throws(() => v8.host.validManifest({ ...base, ui: { cards: [card], panels: [{ id: 'run', name: 'A', entry: 'ui/a.js' }] } }, id), /겹칩니다/);
  assert.throws(() => v7.host.validManifest({ ...base, ui: { cards: [card] } }, { ...id, apiVersion: 7 }), 'v7 has none');
  assert.equal(v8.host.encode({ type: 'init' }, { apiVersions: [8] }).features.includes('ui.cards'), true);
  const sent = [], context = { relayPage: (_, data, panel) => sent.push([data, panel]) }, host = { item: { manifest: { ui: { cards: [card] } } } };
  for (const message of [{ data: 1, panel: 'run' }, { data: 2, panel: 'gone' }]) v8.host.onMessage(host, { type: 'page', ...message }, context);
  assert.deepEqual(sent, [[1, 'run']]);
});
