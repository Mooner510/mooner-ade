// A remote device saves the general settings on the PC (`app/settings`), the PC's windows and the other devices hear it, and it reads a project's picture file (`project/media`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';


// `env`: more for the server's environment (the runner test puts the fake `claude` first on PATH and gives it a HOME of its own).
async function boot(t, data, env = {}) {
  const child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '', ...env }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  const messages = [];
  child.on('message', message => messages.push(message));
  const stop = async () => { if (child.exitCode === null && child.signalCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await exited; } };
  servers.push(stop);
  const line = await new Promise((resolve, reject) => { child.stdout.once('data', chunk => resolve(String(chunk))); child.once('exit', () => reject(new Error('server exited'))); });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line);
  const auth = await fetch(`${origin}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  // The window's own requests.
  const api = async (action, body = {}, expected = 200) => {
    const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
    const value = await response.json();
    assert.equal(response.status, expected, `${action}: ${JSON.stringify(value)}`);
    return value;
  };
  // A plugin's workspace session, the way the app relays it. `heard(predicate)`: the next event the session got that matches.
  let ids = 0, sessions = 0;
  const until = async predicate => { const end = Date.now() + 20_000; while (Date.now() < end) { const index = messages.findIndex(predicate); if (index >= 0) return messages.splice(index, 1)[0]; await new Promise(resolve => setTimeout(resolve, 25)); } throw new Error('timeout'); };
  const plugin = name => {
    const session = `s${++sessions}`;
    const send = (op, extra = {}) => child.send({ type: 'plugin/workspace', plugin: name, ...(name === 'phone-link' && { device: true }), apiVersion: 1, generation: 'generation-one', op, ...extra });
    send('open', { session });
    const call = async (action, input = {}) => { const id = ++ids; send('api', { session, id, action, input }); return until(message => message.type === 'plugin/workspace' && message.op === 'api-result' && message.id === id); };
    call.heard = predicate => until(message => message.type === 'plugin/workspace' && message.op === 'message' && message.plugin === name && message.session === session && predicate(JSON.parse(message.text)));
    call.messages = () => messages.filter(message => message.type === 'plugin/workspace' && message.op === 'message' && message.plugin === name && message.session === session).map(message => JSON.parse(message.text));
    return call;
  };
  return { origin, cookie, api, plugin, stop };
}
// The servers stop before their data folder is removed.
const servers = [];
async function dataDir(t) {
  t.after(async () => { for (const stop of servers.splice(0)) await stop(); await rm(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  return data;
}
  const data = await realpath(await mkdtemp(join(tmpdir(), 'ade-orch-data-')));

test('a remote device saves the general settings on the PC, and every window and the other devices hear it', { timeout: 120_000 }, async t => {
  const data = await dataDir(t);
  const first = await boot(t, data);
  const device = first.plugin('phone-link'), other = first.plugin('phone-link'), stranger = first.plugin('example');
  const saved = async () => (JSON.parse(await readFile(join(data, 'app-state.json'), 'utf8')).settings ?? {});
  // The settings of the one screen, minus what only means something on the device that holds it (its zoom, its layout).
  const heard = other.heard(message => message.type === 'settings/changed');
  const done = await device('app/settings', { settings: { chatFontSize: 15, cursorStyle: 'block', uiZoom: 120, sidebarWidth: 300, notASetting: 1 } });
  assert.deepEqual(done.value, { changed: { chatFontSize: 15, cursorStyle: 'block' } }, JSON.stringify(done));
  assert.deepEqual(JSON.parse((await heard).text).settings, { chatFontSize: 15, cursorStyle: 'block' }, 'the other device hears what changed, without the device own settings');
  assert.deepEqual(await saved(), { chatFontSize: 15, cursorStyle: 'block' });
  assert.equal((await first.api('app/state')).settings.chatFontSize, 15, 'the PC window reads it back');
  // Never a value the PC would not take, and never another plugin's. The orchestration settings have a request of their own.
  assert.equal((await device('app/settings', { settings: { chatDefaultPermission: 'unsupported' } })).error.code, 'INVALID_INPUT');
  assert.equal((await device('app/settings', { settings: { orchestration: {} } })).error.code, 'SETTING_LOCKED');
  assert.equal((await device('app/settings', { settings: { chatFontSize: 99 } })).error.code, 'INVALID_INPUT');
  assert.equal((await device('app/settings', { settings: {} })).error.code, 'INVALID_INPUT');
  assert.equal((await stranger('app/settings', { settings: { chatFontSize: 12 } })).ok, false);
  assert.deepEqual(await saved(), { chatFontSize: 15, cursorStyle: 'block' }, 'a refused change leaves the PC as it was');
  assert.deepEqual((await device('app/settings', { settings: { chatDefaultPermission: 'bypassPermissions' } })).value, { changed: { chatDefaultPermission: 'bypassPermissions' } }, 'a device sets the mode of new chats');
  assert.equal((await saved()).chatDefaultPermission, 'bypassPermissions');
  // The PC window saves its settings whole: a device hears only what differs from before.
  const windowSaved = other.heard(message => message.type === 'settings/changed' && 'chatFontSize' in message.settings);
  await first.api('app/state', { state: { version: 1, openProjects: [], activeProjectId: '', settings: { chatFontSize: 17, cursorStyle: 'block' } } });
  assert.deepEqual(JSON.parse((await windowSaved).text).settings, { chatFontSize: 17 });
  assert.equal(stranger.messages().some(message => message.type === 'settings/changed'), false, 'only the remote plugin hears it');
});

test('a remote device reads a project\'s picture through project/media, and no other plugin does', { timeout: 120_000 }, async t => {
  const data = await dataDir(t);
  const project = join(data, 'proj');
  await mkdir(project, { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await (await import('node:fs/promises')).writeFile(join(project, 'a.png'), png);
  await (await import('node:fs/promises')).writeFile(join(project, 'notes.txt'), 'text');
  const first = await boot(t, data);
  const opened = await first.api('project/open', { path: project });
  const device = first.plugin('phone-link'), stranger = first.plugin('example');
  const info = await device('project/media', { projectId: opened.id, path: 'a.png', info: true });
  assert.equal(info.value.type, 'image/png', JSON.stringify(info));
  assert.equal(info.value.size, png.length);
  const whole = await device('project/media', { projectId: opened.id, path: 'a.png' });
  assert.deepEqual(Buffer.from(whole.value.data, 'base64'), png);
  assert.equal((await device('project/media', { projectId: opened.id, path: 'notes.txt' })).ok, false, 'pictures and videos only');
  assert.equal((await device('project/media', { projectId: opened.id, path: '../a.png' })).ok, false);
  assert.equal((await stranger('project/media', { projectId: opened.id, path: 'a.png' })).ok, false);
});

test('a device saves what only the user may change, reads it back, and no other plugin sees it', { timeout: 120_000 }, async t => {
  const data = await dataDir(t), pc = await boot(t, data), device = pc.plugin('phone-link'), other = pc.plugin('phone-link'), stranger = pc.plugin('example');
  const trust = { claude: [], codex: [{ server: 'docs' }], grok: [] }, accountRotation = { on: true, accounts: [{ id: 'l_1', session: 80 }, { id: 'l_2', off: true }, { id: 'c_1', agent: 'codex' }] }, accountRoles = [{ id: 'r', name: '그림', work: '아이콘', agent: 'codex', account: 'c_1' }], heard = other.heard(message => message.type === 'settings/changed');
  assert.deepEqual((await device('app/settings', { settings: { mcpTrust: trust, claudeArgs: '--verbose', claudeSyncedPlugins: false, accountRotation, accountRoles } })).value.changed, { mcpTrust: trust, claudeArgs: '--verbose', claudeSyncedPlugins: false, accountRotation, accountRoles });
  assert.deepEqual(JSON.parse((await heard).text).settings, { mcpTrust: trust, claudeArgs: '--verbose', claudeSyncedPlugins: false, accountRotation, accountRoles });
  // Read whole, so a device adds to the PC's list instead of replacing it with its own.
  const seen = (await device('app/state')).value.settings;
  assert.deepEqual([seen.mcpTrust, seen.claudeSyncedPlugins, seen.accountRotation, seen.accountRoles], [trust, false, accountRotation, accountRoles]);
  assert.equal('claudeSyncedPlugins' in ((await stranger('app/state')).value?.settings ?? {}), false);
  // An agent's own hand (ade_control) stays locked out.
  const { patchSettings } = await import('../apps/local-server/src/ui-state.js');
  assert.throws(() => patchSettings({ claudeArgs: '' }, { claudeArgs: '--x' }), { code: 'SETTING_LOCKED' });
  // The settings shared with the CLIs, the GitHub list and 새 작업 보내기 answer a device, and only it.
  const cli = await device('agent-settings/status');
  assert.ok(cli.ok && cli.value.claude && cli.value.codex, JSON.stringify(cli).slice(0, 200));
  assert.deepEqual((await device('task/list')).value, { tasks: [] });
  for (const action of ['agent-settings/status', 'task/list', 'github/accounts']) assert.equal((await stranger(action)).ok, false, action);
});
