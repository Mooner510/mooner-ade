// The built-in plugins (apps/desktop/builtin-plugins) updated without a new MoonerADE (docs/plan/PLUGIN_DELIVERY_20261216.md).
// The copy inside the app is the seed. A newer, compatible copy from the public release-only repository is kept in `<dir>/<id>/<version>/` and
// replaces the seed when the app starts (or when the user applies it from settings). Everything here is a refusal first:
//   - only the four built-in ids, only from the one repository in this file, over HTTPS (a test or development override aside);
//   - the zip must match SHA256SUMS, hold exactly `<id>/plugin.json` with the same id and version as the catalog, and pass the plugin manifest check;
//   - `hostContract` (the set of internal requests the app answers for built-ins) must be in the range this app supports;
//   - a version lower than the highest one ever taken is refused (no downgrade), and one that crashed three times is never taken again.
// The files are not signed: the app update itself trusts the same GitHub account, so a signature kept by that account would add nothing.
// A `.sig` is not read here. docs/RELEASE_SIGNATURES.md says how to turn signing on later.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GITHUB_WEB, isNewer, compareVersions, parseSums, parseVersion, readBody, sha256 } from './plugin-updates.js';

export const BUILTIN_IDS = Object.freeze(['ade-control', 'agent-bus', 'orchestrator', 'scheduler']);
export const BUILTIN_REPO = 'Mooner510/mooner-ade-builtin-plugins';
// The internal requests a built-in may use (chat-worktree-routes.js BUILTIN, plugin-core.js peerbus and app/restart) are frozen by number. 2 added `chat/wake`.
// A change that breaks them raises the number and ships in the app first; a built-in of a number outside min..max is not taken.
export const HOST_CONTRACT = Object.freeze({ min: 1, max: 2 });
export const FIRST_CHECK_MS = 60_000;
export const CHECK_EVERY_MS = 10 * 60_000;
const MAX_CATALOG = 256 * 1024, MAX_ZIP = 8 * 1024 * 1024, KEEP_OLD = 1;
const ASSET = /^[A-Za-z0-9._-]{1,120}\.zip$/;
const VERSION_DIR = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
// Where a download may end up after redirects when the repository is the real one (the files are served from GitHub's own hosts).
const GITHUB_HOST = /(^|\.)(github\.com|githubusercontent\.com)$/;

const fail = (message, code = 'BUILTIN_UPDATE') => Object.assign(new Error(message), { code });
const isDir = target => { try { return fs.statSync(target).isDirectory(); } catch { return false; } };
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const emptyState = () => ({ version: 1, highest: {}, bad: {}, skipped: {} });
// What is kept between runs: the highest version taken per id, the versions that crashed, and the ones this app could not use (and why).
function cleanState(value) {
  const state = emptyState();
  if (!value || typeof value !== 'object' || value.version !== 1) return state;
  for (const id of BUILTIN_IDS) {
    if (typeof value.highest?.[id] === 'string' && parseVersion(value.highest[id])) state.highest[id] = value.highest[id];
    if (Array.isArray(value.bad?.[id])) state.bad[id] = value.bad[id].filter(item => typeof item === 'string' && VERSION_DIR.test(item)).slice(-20);
    const skipped = value.skipped?.[id];
    if (skipped && typeof skipped.version === 'string' && VERSION_DIR.test(skipped.version) && Number.isInteger(skipped.max)) state.skipped[id] = { version: skipped.version, max: skipped.max };
  }
  return state;
}

// `dir`: where the downloaded copies live (`<userData>/builtin-updates`). `seedDir`: the plugins inside the app.
// `extractZip({ zip, dest })`: the plugin installer's checked unpacker. `inspect(parent)`: scanPlugins of a folder of plugin folders (plugin-core.js), each
// item `{ dir, manifest, error }`. `supported(apiVersion)`: whether this app has that plugin API. `web`: the site the files come from (tests, development).
export function createBuiltinUpdates({ dir, seedDir, extractZip, inspect, supported = () => true, fetchImpl = globalThis.fetch, repo = BUILTIN_REPO, web = GITHUB_WEB,
  contract = HOST_CONTRACT, timeoutMs = 30_000, log = console, onChange = () => {} }) {
  const stateFile = path.join(dir, 'state.json');
  const official = web === GITHUB_WEB && repo === BUILTIN_REPO;
  // id -> the version chosen for this run of the app (null: the seed). Decided once, so a later rescan never swaps a plugin that is running; `apply` forgets it.
  const selected = new Map();
  // Versions not used for the rest of this run (a crash that may be the plugin's or the shared process's: see plugin-core.js), and what is known of the copies on disk.
  const suspended = new Set(), cache = new Map();
  let generation = 0;
  let state = cleanState(readJson(stateFile)), checking = null, timers = [];

  function save() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${stateFile}.${crypto.randomUUID()}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 }); fs.renameSync(tmp, stateFile); } finally { fs.rmSync(tmp, { force: true }); }
  }
  const seedVersion = id => { const value = readJson(path.join(seedDir, id, 'plugin.json')); return typeof value?.version === 'string' ? value.version : null; };
  // The versions kept for an id, newest first (a folder name is the version).
  function installed(id) {
    const base = path.join(dir, id);
    let names = [];
    try { names = fs.readdirSync(base); } catch { return []; }
    return names.filter(name => VERSION_DIR.test(name) && isDir(path.join(base, name)) && !state.bad[id]?.includes(name) && !suspended.has(`${id}@${name}`)).sort((a, b) => compareVersions(b, a));
  }
  const contractOf = folder => { const value = readJson(path.join(folder, 'plugin.json'))?.hostContract; return Number.isInteger(value) ? value : null; };
  const inRange = value => value !== null && value >= contract.min && value <= contract.max;

  // A downloaded copy as the plugin manager would run it, or null when it no longer passes the checks (the manifest, its id and version, the contract).
  function load(id, version) {
    const found = inspect(path.join(dir, id)).find(entry => path.basename(entry.dir) === version);
    return !found?.manifest || found.error || found.manifest.id !== id || found.manifest.version !== version || !inRange(contractOf(found.dir)) ? null : found;
  }
  // The newest copy on disk that is newer than the seed and passes `load`. Kept until the folder or the choices change (settings asks on every snapshot).
  function usableBest(id) {
    let stamp = 0;
    try { stamp = fs.statSync(path.join(dir, id)).mtimeMs; } catch { /* none yet */ }
    const key = `${stamp}:${generation}`, hit = cache.get(id);
    if (hit?.key === key) return hit.value;
    const seed = seedVersion(id) ?? '0.0.0';
    let value = null;
    for (const version of installed(id)) { if (!isNewer(version, seed)) break; if (load(id, version)) { value = version; break; } }
    cache.set(id, { key, value });
    return value;
  }
  const forget = () => { generation++; };

  // Replaces a built-in of the seed list with a newer downloaded copy that passes the same checks again (the files could have changed on disk).
  // `list`: what scanPlugins found in the seed folder; `scan(parent)`: scanPlugins of one folder. Returns the list to use.
  function pick(list) {
    return list.map(item => {
      const id = item.manifest?.id;
      if (!id || item.error || !BUILTIN_IDS.includes(id)) return item;
      const seed = item.manifest.version, decided = selected.get(id);
      if (decided === null) return item;
      for (const version of decided ? [decided] : installed(id)) {
        if (!isNewer(version, seed)) break;
        const found = load(id, version);
        if (!found) continue;
        selected.set(id, version);
        return { ...found, folder: item.folder, builtin: true, updatedFrom: seed };
      }
      selected.set(id, null);
      return item;
    });
  }
  // The user chose to start from the newest copy now: the next pick decides again.
  const apply = id => { selected.delete(id); forget(); };

  // For the settings page: the version the app would start from now, and a newer one that is only waiting for a restart.
  function view(id) {
    const best = usableBest(id);
    const now = selected.get(id) ?? null;
    return { running: now, waiting: best && best !== now && (!now || isNewer(best, now)) ? best : null };
  }

  // A version that kept crashing is never taken again; the seed (or the next older copy) starts instead.
  function markBad(id, version) {
    if (!BUILTIN_IDS.includes(id) || !VERSION_DIR.test(String(version))) return;
    state.bad[id] = [...new Set([...(state.bad[id] ?? []), version])].slice(-20);
    forget();
    try { save(); } catch (error) { log.warn?.(`내장 플러그인 업데이트 상태를 저장하지 못했습니다: ${error.message}`); }
    selected.delete(id);
    onChange();
  }

  // The version is not used again until the app starts anew (nothing is written): the plugin starts from the seed or an older copy at once.
  function suspend(id, version) {
    if (!BUILTIN_IDS.includes(id) || !VERSION_DIR.test(String(version))) return;
    suspended.add(`${id}@${version}`);
    selected.delete(id);
    forget();
  }

  const urlOf = name => `${web}/${repo}/releases/latest/download/${name}`;
  async function get(name, max) {
    const response = await fetchImpl(urlOf(name), { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'MoonerADE-builtin-updates' } });
    if (response.url && official) {
      const host = new URL(response.url);
      if (host.protocol !== 'https:' || !GITHUB_HOST.test(host.hostname)) throw fail(`${name}이(가) 예상한 주소가 아닌 곳에서 왔습니다.`);
    }
    if (!response.ok) throw fail(`${name}을(를) 받지 못했습니다 (HTTP ${response.status}).`, response.status === 404 ? 'NOT_FOUND' : 'BUILTIN_UPDATE');
    return readBody(response, name, max);
  }

  // The newest release of the repository: its catalog lists one zip per built-in. Resolves the versions taken: [{ id, version }].
  async function take(entry, sums) {
    const { id, version, asset } = entry;
    const data = await get(asset, MAX_ZIP);
    if (sha256(data) !== sums.get(asset)) throw fail(`${asset}이(가) SHA256SUMS와 다릅니다.`, 'CHECKSUM');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const staging = fs.mkdtempSync(path.join(dir, '.staging-'));
    try {
      const zip = path.join(staging, 'in.zip'), out = path.join(staging, 'out');
      fs.writeFileSync(zip, data, { mode: 0o600 });
      fs.mkdirSync(out);
      await extractZip({ zip, dest: out });
      const tops = fs.readdirSync(out).filter(name => name !== '__MACOSX' && name !== '.DS_Store');
      if (tops.length !== 1 || tops[0] !== id || !fs.lstatSync(path.join(out, id, 'plugin.json'), { throwIfNoEntry: false })?.isFile()) throw fail(`${asset} 안에 ${id} 폴더 하나와 plugin.json이 있어야 합니다.`, 'SHAPE');
      const found = inspect(out).find(item => path.basename(item.dir) === id);
      if (!found?.manifest || found.error) throw fail(`${asset}의 plugin.json이 올바르지 않습니다: ${found?.error ?? '찾을 수 없음'}`, 'MANIFEST');
      if (found.manifest.id !== id || found.manifest.version !== version) throw fail(`${asset}의 id나 버전이 목록과 다릅니다.`, 'MISMATCH');
      const number = contractOf(path.join(out, id));
      if (!inRange(number)) {
        state.skipped[id] = { version, max: contract.max };
        save();
        return null;
      }
      const target = path.join(dir, id, version);
      fs.mkdirSync(path.join(dir, id), { recursive: true, mode: 0o700 });
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(path.join(out, id), target);
      delete state.skipped[id];
      forget();
      if (!state.highest[id] || compareVersions(version, state.highest[id]) > 0) state.highest[id] = version;
      save();
      return { id, version };
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }

  // Old copies go, except the one running now and the newest few (a chat's MCP script is started from the running copy's folder).
  function prune(id) {
    const keep = new Set([selected.get(id)].filter(Boolean));
    let kept = 0;
    for (const version of installed(id)) { if (kept < 1 + KEEP_OLD) { keep.add(version); kept++; } }
    let names = [];
    try { names = fs.readdirSync(path.join(dir, id)); } catch { return; }
    for (const name of names) if (VERSION_DIR.test(name) && !keep.has(name)) fs.rmSync(path.join(dir, id, name), { recursive: true, force: true });
    forget();
  }

  async function run() {
    let catalog, sums;
    try {
      catalog = JSON.parse((await get('plugin-releases.json', MAX_CATALOG)).toString('utf8'));
      sums = parseSums((await get('SHA256SUMS', MAX_CATALOG)).toString('utf8'));
    } catch (error) { if (error.code !== 'NOT_FOUND') log.info?.(`내장 플러그인 업데이트 목록을 읽지 못했습니다: ${error.message}`); return []; }
    const taken = [];
    for (const entry of Array.isArray(catalog?.plugins) ? catalog.plugins : []) {
      const { id, version, asset, apiVersion } = entry ?? {};
      if (!BUILTIN_IDS.includes(id) || typeof version !== 'string' || !parseVersion(version) || typeof asset !== 'string' || !ASSET.test(asset) || !sums.has(asset)) continue;
      if (apiVersion !== undefined && !supported(apiVersion)) continue;
      // A copy on disk that no longer passes the checks does not count: the same version is fetched again and replaces it.
      const have = [seedVersion(id), usableBest(id)].filter(Boolean).sort((a, b) => compareVersions(b, a))[0] ?? '0.0.0';
      if (!isNewer(version, have) || state.bad[id]?.includes(version)) continue;
      if (state.highest[id] && compareVersions(version, state.highest[id]) < 0) continue; // lower than one taken before: never a downgrade
      if (state.skipped[id]?.version === version && state.skipped[id].max === contract.max) continue;
      try {
        const done = await take(entry, sums);
        if (done) { taken.push(done); prune(id); }
      } catch (error) { log.warn?.(`내장 플러그인 ${id} ${version}을(를) 받지 못했습니다: ${error.message}`); }
    }
    if (taken.length) onChange();
    return taken;
  }
  // One check at a time; a second call waits for the one running.
  const check = () => checking ??= run().finally(() => { checking = null; });

  function start({ firstMs = FIRST_CHECK_MS, everyMs = CHECK_EVERY_MS } = {}) {
    stop();
    // A staging folder left by an app that was closed in the middle of a download.
    try { for (const name of fs.readdirSync(dir)) if (name.startsWith('.staging-')) fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch { /* no folder yet */ }
    const first = setTimeout(() => { check().catch(() => {}); }, firstMs), every = setInterval(() => { check().catch(() => {}); }, everyMs);
    first.unref?.(); every.unref?.();
    timers = [first, every];
  }
  function stop() { for (const timer of timers) { clearTimeout(timer); clearInterval(timer); } timers = []; }

  return { pick, apply, view, markBad, suspend, check, start, stop, state: () => state, installed };
}
