import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { AI_SYNC_EVERY, aiSyncSlot, createWakaTime, findWakaTimeCli, heartbeatArgs, pluginName, PULSE } from '../apps/local-server/src/wakatime.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function harness({ claim = () => true } = {}) {
  let clock = 1_000_000;
  const calls = [], inputs = [];
  const wakatime = createWakaTime({ version: '1.2.3', find: () => '/cli', run: async (file, args, input) => { calls.push(args); inputs.push(input); return ''; }, now: () => clock, claimAiSync: claim });
  return { wakatime, calls, inputs, advance(ms) { clock += ms; } };
}

test('the ~/.wakatime install wins over PATH, and the platform build name is mapped', () => {
  const home = '/home/u', bin = '/usr/bin';
  const found = new Set([path.join(home, '.wakatime', 'wakatime-cli-linux-amd64'), path.join(bin, 'wakatime-cli')]);
  assert.equal(findWakaTimeCli({ home, platform: 'linux', arch: 'x64', env: { PATH: bin }, exists: file => found.has(file) }), path.join(home, '.wakatime', 'wakatime-cli-linux-amd64'));
  assert.equal(findWakaTimeCli({ home, platform: 'win32', arch: 'x64', env: { Path: bin }, exists: file => file === path.join(bin, 'wakatime-cli.exe') }), path.join(bin, 'wakatime-cli.exe'));
  assert.equal(findWakaTimeCli({ home, platform: 'darwin', arch: 'arm64', env: {}, exists: () => false }), null);
});

test('heartbeat arguments carry the app entity, project fallback, write flag and time, and never re-read AI transcripts', () => {
  assert.deepEqual(heartbeatArgs({ entity: 'MoonerADE', entityType: 'app', folder: '/p/demo', project: 'demo', plugin: 'x/1', time: 12.5 }),
    ['--entity', 'MoonerADE', '--entity-type', 'app', '--category', 'coding', '--plugin', 'x/1', '--project-folder', '/p/demo', '--alternate-project', 'demo', '--time', '12.5', '--sync-ai-disabled']);
  assert.deepEqual(heartbeatArgs({ entity: '/p/a.ts', write: true, plugin: 'x/1' }), ['--entity', '/p/a.ts', '--entity-type', 'file', '--category', 'coding', '--plugin', 'x/1', '--write', '--sync-ai-disabled']);
});

const app = folder => ({ entity: 'MoonerADE', entityType: 'app', folder, project: folder.split('/').pop() });

test('nothing is sent until enabled, and one project repeats only after the pulse', async () => {
  const { wakatime, calls, advance } = harness();
  assert.equal(wakatime.pulse([app('/p/a')]), false);
  wakatime.configure(true);
  assert.equal(wakatime.pulse([app('/p/a')]), true, 'the first beat goes out at once'); await tick();
  assert.ok(calls[0].includes('MoonerADE/1.2.3 MoonerADE-wakatime/1.2.3'));
  assert.ok(calls[0].includes('--sync-ai-disabled'));
  for (let i = 0; i < 3; i++) { advance(PULSE / 4); assert.equal(wakatime.pulse([app('/p/a')]), false); }
  advance(PULSE / 4);
  assert.equal(wakatime.pulse([app('/p/a')]), true); await tick();
  assert.equal(calls.length, 2, 'one CLI call per pulse');
});

test('busy projects take turns tick by tick, and a pulse sends them all in one CLI call with their own times', async () => {
  const { wakatime, calls, inputs, advance } = harness();
  wakatime.configure(true);
  const beats = [app('/p/a'), app('/p/b')];
  wakatime.pulse(beats); await tick();
  for (let i = 0; i < 4; i++) { advance(PULSE / 4); wakatime.pulse(beats); await tick(); }
  assert.equal(calls.length, 2);
  const last = calls[1];
  assert.ok(last.includes('--extra-heartbeats'));
  const extra = JSON.parse(inputs[1]);
  assert.equal(extra.length, 3, 'three earlier ticks ride along on stdin');
  assert.deepEqual(extra.map(beat => beat.alternate_project), ['b', 'a', 'b']);
  assert.ok(extra.every(beat => beat.type === 'app' && beat.category === 'coding' && beat.project_folder));
  assert.deepEqual(extra.map(beat => beat.time), [1_000_000 + PULSE / 4, 1_000_000 + PULSE / 2, 1_000_000 + 3 * PULSE / 4].map(ms => ms / 1000));
  assert.equal(last[last.indexOf('--alternate-project') + 1], 'a', 'the newest tick is the heartbeat itself');
});

test('AI activity syncs only when turned on, after an agent worked, at most once per period across servers', async () => {
  let free = true;
  const { wakatime, calls, advance } = harness({ claim: () => free });
  wakatime.configure(true);
  wakatime.pulse([], { agentWorked: true }); await tick();
  assert.equal(calls.length, 0, 'off by default');
  wakatime.configure(true, { ai: true });
  assert.equal(wakatime.aiSync, true);
  assert.equal(wakatime.pulse([]), false, 'nothing worked since it was turned on');
  assert.equal(wakatime.pulse([], { agentWorked: true }), true); await tick();
  assert.deepEqual(calls.at(-1), ['--sync-ai-activity', '--plugin', 'MoonerADE/1.2.3 MoonerADE-wakatime/1.2.3']);
  free = false;
  assert.equal(wakatime.pulse([], { agentWorked: true }), false, 'another server took this period');
  free = true; advance(AI_SYNC_EVERY);
  assert.equal(wakatime.pulse([]), true, 'the pending sync runs in the next period'); await tick();
  assert.equal(calls.filter(args => args[0] === '--sync-ai-activity').length, 2);
  wakatime.configure(false);
  assert.equal(wakatime.aiSync, false);
});

test('the AI sync slot is taken by exactly one claimant per period', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-waka-slot-'));
  try {
    const one = aiSyncSlot({ dir, every: 1000 }), two = aiSyncSlot({ dir, every: 1000 });
    assert.equal(one(5_000), true);
    assert.equal(two(5_500), false);
    assert.equal(two(6_000), true);
    assert.deepEqual(fs.readdirSync(dir), ['6'], 'old periods are cleared');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the plugin name keeps its case, which WakaTime shows as the editor name', () => {
  assert.equal(pluginName('0.1.0').split(' ')[0], 'MoonerADE/0.1.0');
});

test('status masks the API key and config writes are validated before reaching the CLI', async () => {
  const calls = [];
  const values = { api_key: 'waka_12345678-1234-1234-1234-1234567890ab' };
  const wakatime = createWakaTime({ version: '1', find: () => '/cli', run: async (file, args) => {
    calls.push(args);
    if (args[0] === '--config-read') { if (!values[args[1]]) throw Object.assign(new Error('missing'), { code: 110 }); return `${values[args[1]]}\n`; }
    if (args[0] === '--today') return '1 hr 2 mins\n';
    return '';
  } });
  let status = await wakatime.status();
  assert.equal(status.apiKey, '••••••••90ab'); assert.equal(status.apiUrl, ''); assert.equal(status.today, '', 'today is only fetched while enabled');
  wakatime.configure(true);
  assert.equal((await wakatime.status()).today, '1 hr 2 mins');
  await assert.rejects(wakatime.writeConfig({ apiKey: 'nope' }), /API 키/);
  await assert.rejects(wakatime.writeConfig({ apiUrl: 'ftp://x' }), /API 주소/);
  await wakatime.writeConfig({ apiKey: ' 12345678-1234-1234-1234-1234567890ab ', apiUrl: 'https://wakapi.local/api' });
  assert.deepEqual(calls.filter(args => args[0] === '--config-write'), [['--config-write', 'api_key=12345678-1234-1234-1234-1234567890ab'], ['--config-write', 'api_url=https://wakapi.local/api']]);
  values.api_url = 'https://wakapi.local/api';
  status = await wakatime.status();
  assert.equal(status.apiUrl, 'https://wakapi.local/api', 'a write drops the cached config');
});

test('a missing CLI and CLI failures are reported in status', async () => {
  let cli = null;
  const wakatime = createWakaTime({ version: '1', find: () => cli, run: async () => { throw Object.assign(new Error('API 키가 올바르지 않습니다.'), { code: 104 }); } });
  wakatime.configure(true);
  assert.equal(wakatime.pulse([app('/p/a')]), false);
  assert.match((await wakatime.status()).lastError, /wakatime-cli/);
  cli = '/cli'; wakatime.configure(false); wakatime.configure(true);
  assert.equal(wakatime.pulse([app('/p/a')]), true); await tick(); await tick();
  const status = await wakatime.status();
  assert.equal(status.lastError, 'API 키가 올바르지 않습니다.');
  assert.equal(status.lastSent, 0);
});
