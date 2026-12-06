import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { FileBuffer } from '../apps/web/src/file-buffer.ts';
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

const file = entity => ({ entity, folder: '/p', project: 'p' });

test('an enabled idle timer creates no activity, even with AI sync enabled', async () => {
  const { wakatime, calls, advance } = harness();
  assert.equal(wakatime.record(file('/p/a.ts')), false);
  wakatime.configure(true, { ai: true });
  assert.equal(wakatime.aiSync, true);
  for (let i = 0; i < 32; i++) {
    advance(PULSE / 4);
    assert.equal(wakatime.pulse(), false);
  }
  assert.deepEqual(calls, []);
});

test('same-file typing is throttled, but switches and successful writes are queued with their own times', async () => {
  const { wakatime, calls, inputs, advance } = harness();
  const a = file('/p/a.ts'), b = file('/p/b.ts');
  wakatime.configure(true);
  assert.equal(wakatime.record(a), true);
  assert.equal(wakatime.pulse(), true); await tick();
  assert.ok(calls[0].includes('MoonerADE/1.2.3 MoonerADE-wakatime/1.2.3'));
  assert.ok(calls[0].includes('--sync-ai-disabled'));
  advance(10_000);
  assert.equal(wakatime.record(a), false);
  assert.equal(wakatime.record(b), true);
  advance(10_000);
  assert.equal(wakatime.record(a), true);
  advance(10_000);
  assert.equal(wakatime.record({ ...a, write: true }), true);
  assert.equal(wakatime.pulse(), false);
  advance(PULSE - 30_000);
  assert.equal(wakatime.pulse(), true); await tick();
  assert.deepEqual(JSON.parse(inputs[1]).map(beat => [beat.entity, beat.time]), [['/p/b.ts', 1010], ['/p/a.ts', 1020]]);
  assert.ok(calls[1].includes('--write'));
  assert.equal(calls[1][calls[1].indexOf('--time') + 1], '1030');
  advance(PULSE);
  assert.equal(wakatime.pulse(), false, 'the batch does not repeat on the next tick');
});

test('draining on shutdown sends the final user event even within the batch interval', async () => {
  const { wakatime, calls } = harness();
  wakatime.configure(true);
  wakatime.record(file('/p/a.ts')); wakatime.pulse();
  wakatime.record(file('/p/b.ts'));
  await wakatime.drain();
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1], '/p/b.ts');
});

test('the editor buffer records direct edits and successful saves, never reloads or conflicts', async () => {
  const activities = [];
  let saved = { revision: 'initial', content: 'initial' };
  const buffer = new FileBuffer('a.ts', async (action, input) => {
    if (action === 'files/read') return { file: saved };
    if (input.revision !== saved.revision) return { file: saved, conflict: true };
    saved = { revision: 'later', content: input.content };
    return { file: saved, conflict: false };
  }, kind => activities.push(kind));
  await buffer.refresh();
  saved = { revision: 'log', content: 'external update' };
  await buffer.refresh();
  await buffer.save();
  assert.deepEqual(activities, []);
  buffer.edit('user text');
  await buffer.save();
  assert.deepEqual(activities, ['file', 'save']);
  buffer.edit('conflicted text');
  saved = { revision: 'another', content: 'external update' };
  await buffer.save();
  assert.deepEqual(activities, ['file', 'save', 'file']);
});

test('AI sync is off until the user opts in, then requires AI activity and respects turning it off', async () => {
  let free = true;
  const { wakatime, calls, advance } = harness({ claim: () => free });
  wakatime.configure(true);
  assert.equal(wakatime.aiSync, false);
  wakatime.markAiActivity();
  assert.equal(wakatime.pulse(), false, 'not opted in: no transcript is read');
  wakatime.configure(true, { ai: true });
  assert.equal(wakatime.pulse(), false);
  wakatime.markAiActivity();
  assert.equal(wakatime.pulse(), true); await tick();
  assert.deepEqual(calls.at(-1), ['--sync-ai-activity', '--plugin', 'MoonerADE/1.2.3 MoonerADE-wakatime/1.2.3']);
  free = false;
  wakatime.markAiActivity();
  assert.equal(wakatime.pulse(), false, 'another server took this period');
  free = true; advance(AI_SYNC_EVERY);
  assert.equal(wakatime.pulse(), true, 'the pending sync runs in the next period'); await tick();
  assert.equal(calls.length, 2);
  wakatime.markAiActivity();
  wakatime.configure(true, { ai: false });
  wakatime.markAiActivity();
  assert.equal(wakatime.pulse(), false);
  wakatime.configure(true);
  assert.equal(wakatime.pulse(), false, 'disabling AI cleared the pending sync');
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
  wakatime.record(file('/p/a.ts'));
  assert.equal(wakatime.pulse(), false);
  assert.match((await wakatime.status()).lastError, /wakatime-cli/);
  cli = '/cli'; wakatime.configure(false); wakatime.configure(true);
  wakatime.record(file('/p/a.ts'));
  assert.equal(wakatime.pulse(), true); await tick(); await tick();
  const status = await wakatime.status();
  assert.equal(status.lastError, 'API 키가 올바르지 않습니다.');
  assert.equal(status.lastSent, 0);
});
