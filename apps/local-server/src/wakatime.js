import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fault } from './files.js';

// Official plugins repeat a heartbeat for the same entity at most every 2 minutes; WakaTime joins heartbeats under 15 minutes apart.
// The CLI is started at most once per PULSE (plus one AI sync per AI_SYNC_EVERY when that is on).
export const PULSE = 2 * 60 * 1000;
// wakatime-cli exit codes worth telling the user about.
const exitMessages = { 102: '오프라인 상태라 heartbeat를 저장해 두었습니다. 연결되면 전송됩니다.', 103: '~/.wakatime.cfg 설정을 읽지 못했습니다.', 104: 'API 키가 올바르지 않습니다.', 112: 'WakaTime 전송 한도에 걸렸습니다.' };
const MISSING_KEY = 110;

// The CLI the official plugins install under ~/.wakatime comes first, then one on PATH.
export function findWakaTimeCli({ home = os.homedir(), platform = process.platform, arch = process.arch, env = process.env, exists = fs.existsSync } = {}) {
  const exe = platform === 'win32' ? '.exe' : '';
  const osName = platform === 'win32' ? 'windows' : platform, archName = { x64: 'amd64', ia32: '386' }[arch] || arch;
  const key = Object.keys(env).find(name => name.toLowerCase() === 'path') || 'PATH';
  const candidates = [path.join(home, '.wakatime', `wakatime-cli${exe}`), path.join(home, '.wakatime', `wakatime-cli-${osName}-${archName}${exe}`),
    ...(env[key] || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, `wakatime-cli${exe}`))];
  return candidates.find(file => exists(file)) || null;
}

// WakaTime names the editor after the first User-Agent token as written, so this one shows up as "MoonerADE".
export const pluginName = version => `MoonerADE/${version} MoonerADE-wakatime/${version}`;

export function heartbeatArgs({ entity, entityType = 'file', project, folder, category = 'coding', write = false, plugin, time }) {
  const args = ['--entity', entity, '--entity-type', entityType, '--category', category, '--plugin', plugin];
  if (folder) args.push('--project-folder', folder);
  // Let the CLI use the same autodetected project as other editors, with the ADE project as a fallback.
  if (project) args.push('--alternate-project', project);
  if (write) args.push('--write');
  if (Number.isFinite(time)) args.push('--time', String(time));
  // Without this flag every call re-parses every Claude/Codex/Cursor transcript on the machine (gigabytes; wakatime-cli 2.28), which
  // made each heartbeat cost seconds of CPU. AI activity is synced by its own call instead, when AI tracking is enabled.
  args.push('--sync-ai-disabled');
  return args;
}
// One queued beat as an entry of `--extra-heartbeats` (wakatime-cli reads a JSON array on stdin).
const extraBeat = ({ entity, entityType = 'file', project, folder, category = 'coding', write = false, time }) => ({
  entity, type: entityType, category, time, ...(folder && { project_folder: folder }), ...(project && { alternate_project: project }), ...(write && { is_write: true })
});

const runCli = (file, args, input) => new Promise((resolve, reject) => {
  const child = execFile(file, args, { windowsHide: true, timeout: 60_000 }, (error, stdout) => error ? reject(Object.assign(new Error(exitMessages[error.code] || error.message), { code: error.code })) : resolve(stdout));
  child.stdin?.on('error', () => {});
  child.stdin?.end(input ?? '');
});
const maskKey = key => key ? `${'•'.repeat(8)}${key.slice(-4)}` : '';

// AI activity (`--sync-ai-activity`) re-reads every agent transcript, so it runs at most this often, and only after an agent worked.
export const AI_SYNC_EVERY = 15 * 60 * 1000;
// Several ADE servers on one machine (the app, a dev build, test sessions) share one AI sync per period: the first to create the
// period's folder runs it. mkdir is atomic, so exactly one wins.
export function aiSyncSlot({ dir = path.join(os.tmpdir(), `ade-wakatime-ai-${process.getuid?.() ?? 'user'}`), every = AI_SYNC_EVERY } = {}) {
  return at => {
    const slot = String(Math.floor(at / every));
    try { fs.mkdirSync(dir, { recursive: true }); } catch { return true; }
    try { fs.mkdirSync(path.join(dir, slot)); } catch (error) { return error.code !== 'EEXIST'; }
    try { for (const name of fs.readdirSync(dir)) if (name !== slot) fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch {}
    return true;
  };
}

const QUEUE_MAX = 64, TODAY_EVERY = 5 * 60 * 1000;
export function createWakaTime({ version, find = findWakaTimeCli, run = runCli, now = Date.now, claimAiSync = aiSyncSlot() }) {
  const plugin = pluginName(version);
  let enabled = false, aiSync = false, aiPending = false, aiRunning = false, cli, lastSent = 0, lastError = null, config = null, today = { at: 0, text: '' };
  // Beats wait here and go out together, at most once per PULSE, in one CLI call: the newest as the heartbeat, the rest on stdin with
  // their own times, so WakaTime still sees each moment (and splits time between projects) while one process runs instead of many.
  let queue = [], last = null, lastFlush = -Infinity, sending = null;
  const locate = () => (cli ??= find());
  const read = key => run(locate(), ['--config-read', key]).then(value => value.trim(), error => { if (error.code === MISSING_KEY) return ''; throw error; });
  const keyOf = beat => `${beat.entity}\0${beat.category || 'coding'}\0${beat.folder || ''}`;
  function flush(at) {
    if (sending || !queue.length || !locate()) return false;
    const beats = queue.sort((a, b) => a.time - b.time); queue = []; lastFlush = at;
    const main = beats.at(-1), extra = beats.slice(0, -1);
    const args = heartbeatArgs({ ...main, plugin });
    if (extra.length) args.push('--extra-heartbeats');
    sending = run(cli, args, extra.length ? JSON.stringify(extra.map(extraBeat)) : undefined)
      .then(() => { lastSent = now(); lastError = null; }, error => { if (error.code === 102) lastSent = now(); lastError = error.message; })
      .finally(() => { sending = null; });
    return true;
  }
  function syncAi(at) {
    if (!aiSync || !aiPending || aiRunning || sending || !locate() || !claimAiSync(at)) return false;
    aiPending = false; aiRunning = true;
    run(cli, ['--sync-ai-activity', '--plugin', plugin])
      .then(() => { lastSent = now(); lastError = null; }, error => {
        if (error.code === 102) lastSent = now();
        lastError = error.message;
        if (aiSync) aiPending = true; // Retry during the next shared sync period.
      })
      .finally(() => { aiRunning = false; });
    return true;
  }
  return {
    configure(on, { ai = aiSync } = {}) {
      if (on && !enabled) cli = undefined; // re-detect after the user installs the CLI and toggles again
      enabled = on; aiSync = on && ai;
      if (!enabled) { queue = []; last = null; lastFlush = -Infinity; }
      if (!aiSync) aiPending = false;
    },
    get enabled() { return enabled; },
    get aiSync() { return aiSync; },
    record(beat, at = now()) {
      if (!enabled) return false;
      const key = keyOf(beat);
      if (!beat.write && key === last?.key && at - last.at < PULSE) return false;
      queue.push({ ...beat, time: at / 1000 });
      last = { key, at };
      if (queue.length > QUEUE_MAX) queue.shift();
      return true;
    },
    markAiActivity() {
      if (aiSync) aiPending = true;
    },
    pulse() {
      if (!enabled || (!queue.length && !aiPending)) return false;
      const at = now();
      if (!locate()) { lastError = 'wakatime-cli를 찾을 수 없습니다. WakaTime 플러그인을 하나 설치하거나 wakatime-cli를 PATH에 두세요.'; return false; }
      if (at - lastFlush >= PULSE && flush(at)) return true;
      return syncAi(at);
    },
    async drain() {
      if (sending) await sending;
      if (enabled && flush(now())) await sending;
    },
    async status() {
      const base = { enabled, aiSync, cli: locate(), lastSent, lastError, apiKey: '', apiUrl: '', today: '' };
      if (!base.cli) return base;
      config ??= Promise.all([read('api_key'), read('api_url')]).then(([apiKey, apiUrl]) => ({ apiKey: maskKey(apiKey), apiUrl }), error => { config = null; throw error; });
      // Today's total is an API call, so it is refreshed at most every five minutes.
      if (enabled && now() - today.at >= TODAY_EVERY) {
        today.at = now();
        today.text = await run(cli, ['--today', '--plugin', plugin]).then(value => value.trim(), () => today.text);
      }
      return { ...base, ...await config.catch(() => ({})), today: enabled ? today.text : '' };
    },
    // Writes to ~/.wakatime.cfg, which every WakaTime plugin on this machine shares.
    async writeConfig({ apiKey, apiUrl }) {
      if (!locate()) throw fault('WAKATIME_MISSING', 'wakatime-cli를 찾을 수 없습니다.', 404);
      if (apiKey !== undefined && !(typeof apiKey === 'string' && /^(waka_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(apiKey.trim()))) throw fault('INVALID_INPUT', 'API 키 형식이 올바르지 않습니다.');
      if (apiUrl !== undefined && !(typeof apiUrl === 'string' && (apiUrl === '' || (apiUrl.length <= 512 && /^https?:\/\/[^\s]+$/.test(apiUrl))))) throw fault('INVALID_INPUT', 'API 주소는 http(s):// 로 시작해야 합니다.');
      config = null; today.at = 0;
      if (apiKey !== undefined) await run(cli, ['--config-write', `api_key=${apiKey.trim()}`]);
      if (apiUrl !== undefined) await run(cli, ['--config-write', `api_url=${apiUrl}`]);
      return {};
    }
  };
}
