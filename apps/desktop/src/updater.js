import { isInstalledBuild } from './installed-build.js';
import { readBody } from './plugin-updates.js';
import { observeSignature } from './release-signature.js';
import { CHECK_PLUGIN_STORAGE } from './secure-storage.js';
import { stallGuard } from './stall-guard.js';
import { app, dialog, Notification } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { compareVersions, createDeclined, createFailures, describeFailure, describeReasons, isNewer, isPrerelease, isPreBuild, normalizeReport, pickBranchBuild, pickRelease, branchBuildState, validBranchName, pluginApiSupported, staleUpdateDirs, unknownReport, VERSION_PATTERN } from './update-policy.js';
import { APPLY, HELPER_STARTED, helperCommandLine, startHelperArguments, startHelperScript } from './update-windows.js';
import { APPLY_MAC, MAC_UPDATE_WORK } from './update-mac.js';

export { UPDATE_CHECK_INTERVAL_MS } from './update-policy.js';

// Self-update of the packaged Windows and macOS app from the repository's latest GitHub release (or, with beta updates turned on,
// from the newest release including prereleases such as 1.2.3-beta1).
// The release carries per platform a full zip, an app-only zip (just resources/app) and a small manifest naming the
// shell key (Electron, Node, branding; see package.mjs). When the installed shell key matches, only the app zip is
// fetched and only resources/app is replaced; otherwise the full zip replaces everything. macOS always takes the full zip: changing
// anything inside the bundle breaks its signature, and the new one cannot be made here with the release certificate (docs/MAC_SIGNING.md).
// Full update, Windows: after the app exits, a PowerShell helper mirrors the new folder
// over the install folder and starts the app again, with no console window of its own and without letting the app join a console
// (update-windows.js); user data lives in %APPDATA%, outside the install folder.
// macOS: the zip holds MoonerADE.app (made with ditto so the framework symlinks and signature survive); after the app
// exits, a shell helper swaps the new bundle in for the old one and opens it. User data lives in ~/Library.
// Terminals live in the pty-host, outside the app (apps/local-server/src/pty-host.js): just before the restart the app asks it to keep
// them, and the restarted app takes them over, so agents and commands running in them simply go on. Restored sessions make the app
// look busy almost all the time, so the updater asks about work that would actually be interrupted. There is no idle wait.
// A remote macOS update keeps the previous version until the new remote link is online.

// Only a packaged copy (exe + resources/app, or MoonerADE.app/Contents/Resources/app) updates itself;
// `pnpm dev` / `pnpm start` run from the source tree, even inside a renamed Electron bundle.
const bundlePath = () => path.resolve(process.execPath, '../../..');
const real = file => { try { return fs.realpathSync(file); } catch { return file; } };
const packagedMac = () => process.platform === 'darwin' && bundlePath().endsWith('.app')
  && real(app.getAppPath()) === path.join(real(bundlePath()), 'Contents', 'Resources', 'app');
const portable = () => (process.platform === 'win32' && path.basename(path.dirname(app.getAppPath())) === 'resources') || packagedMac();

const run = (file, args, env = {}) => new Promise((resolve, reject) => {
  const child = spawn(file, args, { env: { ...process.env, ...env }, stdio: 'ignore', windowsHide: true });
  child.once('error', reject);
  child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${path.basename(file)} exit ${code}`)));
});

// The current status can also be read by a renderer that missed an event while starting or reloading.
let status = null;
export const updateStatus = () => status;
// Remote devices see the same progress, countdown and restart (main.js passes it on to the local server, which tells every window and device).
let statusListener = null;
export const onUpdateStatus = listener => { statusListener = listener; };
function publishStatus(value) {
  status = value;
  try { statusListener?.(value); } catch (error) { console.warn(`업데이트 상태를 알리지 못했습니다: ${error instanceof Error ? error.message : String(error)}`); }
}

function progressWindow(parent) {
  const main = () => parent && !parent.isDestroyed() ? parent : null;
  let last = 0;
  const publish = value => {
    publishStatus(value);
    main()?.webContents.send('ade:update-progress', value);
  };
  return {
    // fraction === null shows an indeterminate bar.
    set(text, fraction = null, force = true) {
      const now = Date.now();
      if (!force && now - last < 100) return;
      last = now;
      publish({ kind: 'progress', text, fraction });
      if (fraction === null) main()?.setProgressBar(2, { mode: 'indeterminate' });
      else main()?.setProgressBar(fraction);
    },
    close(next = null) { main()?.setProgressBar(-1); publish(next); },
  };
}

// One check or update at a time: the periodic timer, the startup check and the settings button may overlap.
// `applying` stays set once the helper has been started, so no check or prompt can come in during the few seconds the app takes to quit.
let running = false, applying = false, startingRestart = false;
// A prepared update is only applied on a regular quit if the user explicitly chose that option.
let pendingUpdate = null;
// Versions the user answered "later" to; background checks leave them alone until the app is restarted.
const declined = createDeclined();
// Versions whose install failed (update-policy.js createFailures): the timer waits longer each time and finally leaves the version alone.
const failures = createFailures(() => Date.now());

// Resolves to 'unsupported' | 'off' | 'latest' | 'declined' | 'staged' | 'updating' | 'error'. `manual` (the settings button) also answers
// "up to date" and failures in a dialog and asks again about a version turned down earlier; background checks run only with `detect` on and
// stay silent unless a new version is there. With `auto` they also take it at once (as "지금 업데이트" would), without asking.
// `getBusy()` asks the server what a restart would cut off.
export async function checkForUpdate({ repo, asset, window, manual = false, beta = false, detect = true, auto = false, getBusy, getCountdownPosition, beforeRestart, remoteGuard }) {
  if (!portable()) {
    if (manual) await say(window, { type: 'info', title: '업데이트', message: '설치된 앱(Windows 포터블, macOS .app)에서만 자동 업데이트를 지원합니다.', detail: '소스에서 실행 중이면 git pull로 직접 갱신하세요.' });
    return 'unsupported';
  }
  const follow = manual ? null : preFollow();
  if (!manual && !detect && !follow) return 'off';
  if (running || applying) return 'updating';
  running = true;
  try {
    // Following a branch replaces the release channel's background check (the settings button still checks the channel).
    if (follow) return await followBranch({ repo, asset, window, branch: follow, getCountdownPosition });
    if (pendingUpdate) return manual ? await manageStaged({ window, getBusy, beforeRestart, remoteGuard }) : 'staged';
    return await check({ repo, asset, window, manual, beta, auto: detect && auto, getBusy, getCountdownPosition, beforeRestart, remoteGuard });
  }
  catch (error) {
    if (manual) await say(window, { type: 'error', title: '업데이트', message: `업데이트를 확인하지 못했습니다: ${describeFailure(error)}` });
    else throw error;
    return 'error';
  } finally { running = false; }
}

export const stagedUpdateVersion = () => pendingUpdate?.onQuit ? pendingUpdate.version : null;
export const updateRestartPending = () => startingRestart;

export function discardPendingUpdate() {
  const current = pendingUpdate;
  pendingUpdate = null;
  current?.discard();
}

// Called from the app's quit path. Starts the helper that swaps the files in once this process exits. False when nothing is staged.
export async function applyStagedUpdate(window) {
  const current = pendingUpdate;
  if (!current?.onQuit || applying) return false;
  applying = true;
  try {
    await launchPrepared(current, window, false, false);
    pendingUpdate = null;
    return true;
  } catch (error) {
    applying = false;
    showPrepared(window);
    throw error;
  }
}

// An answer that cannot be read counts as busy: the app is not restarted on a guess.
async function readBusy(getBusy) {
  if (!getBusy) return unknownReport('작업 상태를 확인할 수 없습니다');
  try { return normalizeReport(await getBusy()); }
  catch (error) { return unknownReport(error instanceof Error ? error.message : String(error)); }
}

// The settings button while a downloaded update waits (the automatic update waits for running work to end): install it now, or later.
async function manageStaged({ window, getBusy, beforeRestart, remoteGuard }) {
  const current = pendingUpdate;
  const { response } = await ask(window, {
    type: 'info', buttons: ['지금 업데이트', '나중에'], defaultId: 1, cancelId: 1, title: '업데이트',
    message: `v${current.version}을 받아 두었습니다.`,
    detail: '나중에를 선택하면 앱을 종료할 때 설치합니다. 사이드바 하단에서 언제든 적용할 수도 있습니다.',
  });
  if (pendingUpdate !== current || applying) return 'updating';
  if (response !== 0) return 'staged';
  return applyPrepared({ current, window, getBusy, beforeRestart, remoteGuard });
}

export async function applyDownloadedUpdate({ window, getBusy, beforeRestart, remoteGuard }) {
  if (running || applying) return 'updating';
  const current = pendingUpdate;
  if (!current) return 'declined';
  running = true;
  try { return await applyPrepared({ current, window, getBusy, beforeRestart, remoteGuard }); }
  finally { running = false; }
}

// ---- requests from a remote device (the remote-access plugin, apps/desktop/src/plugins.js) ----
// No dialog on the PC: the person is at the phone. The PC only sees the progress and a notification.
const coded = (message, code) => Object.assign(new Error(message), { code });

// A phone opens its info page often, and each time this asked GitHub twice: the answer is kept for a few minutes (and asked once at a time), so
// the next open, or a tap on "다시 확인" right after one, is answered at once. A failed check is not kept. `staged` is read fresh: it is local.
const REMOTE_STATUS_TTL_MS = 5 * 60_000;
const remoteLatest = new Map();
export const clearRemoteStatusCache = () => remoteLatest.clear();
const remoteKey = ({ repo, asset, beta }) => `${repo}|${asset}|${beta ? 'beta' : 'stable'}|${app.getVersion()}`;
async function latestForRemote({ repo, asset, beta }, now = Date.now()) {
  const key = remoteKey({ repo, asset, beta }), kept = remoteLatest.get(key);
  if (kept && (kept.pending || now - kept.at < REMOTE_STATUS_TTL_MS)) return (await (kept.pending ?? kept.picked))?.version ?? null;
  const pending = (async () => {
    const seen = await probeLatest(repo, beta);
    return seen && !isNewer(seen, app.getVersion()) ? null : await newerRelease(repo, asset, beta);
  })();
  remoteLatest.set(key, { pending, at: now });
  try { const picked = await pending; remoteLatest.set(key, { picked, at: Date.now() }); return picked?.version ?? null; }
  catch (error) { remoteLatest.delete(key); throw error; }
}
// The release the device was just shown (its info page read it a moment ago): the update it starts takes that one instead of asking
// api.github.com again, whose 60 requests an hour an office's PCs share.
const shownRelease = target => { const kept = remoteLatest.get(remoteKey(target)); return kept?.picked && Date.now() - kept.at < REMOTE_STATUS_TTL_MS ? kept.picked : null; };
export async function remoteUpdateStatus(target) {
  const current = app.getVersion(), staged = pendingUpdate?.version ?? null;
  if (!portable()) return { current, supported: false, latest: null, staged, state: status };
  return { current, supported: true, latest: await latestForRemote(target), staged, state: status };
}

// Starts the newest release's install for a remote device and answers at once ({ started, version }): the download takes longer than a remote
// call may wait, so the progress, the countdown and the restart reach the device as update status events instead (onUpdateStatus), and so does
// a failure. Two checks the PC's own update does not make: the new bundle must still run the asking plugin's API version (`apiVersion`), or the
// remote link could not come back, and work a restart would cut off is reported back first ({ busy, reasons }) unless the remote user already
// chose to go ahead (`force`).
export async function remoteUpdate({ repo, asset, beta, window, getBusy, beforeRestart }, { apiVersion, force = false }) {
  if (!portable()) throw coded('이 PC의 ADE는 자동 업데이트를 지원하지 않습니다.', 'UNSUPPORTED');
  if (running && !applying && openPrompts.size) await closePrompts();
  if (running || applying) throw coded('이미 업데이트를 확인하거나 설치하는 중입니다.', 'UPDATING');
  running = true;
  let started = false;
  try {
    const wanted = shownRelease({ repo, asset, beta }) ?? await newerRelease(repo, asset, beta);
    if (pendingUpdate && wanted && pendingUpdate.version !== wanted.version) discardPendingUpdate();
    if (!pendingUpdate && !wanted) throw coded('이미 최신 버전입니다.', 'LATEST');
    const version = pendingUpdate?.version ?? wanted.version;
    const report = await readBusy(getBusy);
    if (report.busy && !force) return { busy: true, version, reasons: describeReasons(report.reasons) };
    started = true;
    void installForRemote({ wanted, asset, window, getBusy, beforeRestart, apiVersion })
      .catch(error => {
        const message = error?.code === 'UPDATING' ? error.message : `업데이트하지 못했습니다: ${error?.code ? error.message : describeFailure(error)}`;
        progressWindow(window).close({ kind: 'error', version, message });
        if (pendingUpdate && !applying) showPrepared(window);
      })
      .finally(() => { running = false; });
    return { busy: false, started: true, version };
  } finally { if (!started) running = false; }
}

async function installForRemote({ wanted, asset, window, getBusy, beforeRestart, apiVersion }) {
  let current = pendingUpdate;
  if (!current) {
    const { file, kind } = await pickPackage(wanted.release, asset, wanted.version);
    const signature = wanted.release.assets.find(item => item.name === file.name + '.sig');
    current = await prepareUpdate({ version: wanted.version, file, signature, kind, window, auto: true, manual: false, quiet: true });
  }
  let versions = null;
  try { versions = JSON.parse(fs.readFileSync(path.join(current.appDir, 'apps', 'plugin-api', 'versions.json'), 'utf8')); } catch { /* an older build: unknown */ }
  if (!pluginApiSupported(versions, apiVersion)) throw coded(`v${current.version}에서는 원격 접속을 쓸 수 없어 PC에서만 업데이트할 수 있습니다.`, 'INCOMPATIBLE');
  if (pendingUpdate !== current || applying) throw coded('이미 업데이트를 설치하는 중입니다.', 'UPDATING');
  if (Notification.isSupported()) new Notification({ title: '업데이트', body: `원격 기기에서 v${current.version} 업데이트를 시작했습니다.` }).show();
  await restartNow({ current, window, beforeRestart, remote: true, onFailure: error => { throw error; } });
}

async function applyPrepared({ current, window, getBusy, beforeRestart, remoteGuard }) {
  const report = await readBusy(getBusy);
  if (report.busy && !(await confirmInterrupt(window, report))) return 'staged';
  if (pendingUpdate !== current || applying) return 'updating';
  return restartNow({ current, window, beforeRestart, remote: remoteGuard?.() === true });
}

// ADE_UPDATE_ANSWER ('지금 업데이트|확인', button labels) answers the updater's prompts: native dialogs cannot be clicked by a test
// driver. The prompt is still shown for a second (a sheet on the main window, as for a user) and then closed. Only for isolated test
// runs (scripts/verify/t-update.mjs). Never in an installed app: isInstalledBuild looks at the runtime/ folder because app.isPackaged is false
// for the macOS bundle, so the environment of a user's session cannot point an installed app at a fake release.
const developmentOptions = !isInstalledBuild({ isPackaged: app.isPackaged, dir: import.meta.dirname, exists: fs.existsSync });
const answers = developmentOptions ? process.env.ADE_UPDATE_ANSWER?.split('|') ?? [] : [];
// The update prompts open on the PC. A prompt waits for a click with the one-check lock held, and the PC asked from a phone often has
// nobody in front of it: a remote update closes them (as if cancelled, `takenOver`) instead of being refused for as long as one is open.
const openPrompts = new Set();
const ask = async (window, options) => {
  const auto = options.buttons?.findIndex(label => answers.includes(label)) ?? -1;
  if (auto < 0) {
    const controller = new AbortController(), shown = { ...options, signal: controller.signal };
    openPrompts.add(controller);
    try {
      const result = await (window ? dialog.showMessageBox(window, shown) : dialog.showMessageBox(shown));
      return controller.signal.aborted ? { ...result, response: options.cancelId ?? result.response, takenOver: true } : result;
    } finally { openPrompts.delete(controller); }
  }
  if (window && !window.isDestroyed()) await dialog.showMessageBox(window, { ...options, signal: AbortSignal.timeout(1000) }).catch(() => {});
  return { response: auto, checkboxChecked: false };
};
// Closes the PC's open update prompts and waits (a few seconds at most) for the check that opened them to let go of the lock.
async function closePrompts() {
  const until = Date.now() + 5000;
  while (running && openPrompts.size && Date.now() < until) {
    for (const controller of openPrompts) controller.abort();
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  for (let wait = 0; running && wait < 20; wait++) await new Promise(resolve => setTimeout(resolve, 50));
}
const say = (window, options) => ask(window, { buttons: ['확인'], ...options });

// Shown only for "지금 업데이트" when a restart would cut something off. Cancel leaves this version to be asked about again.
async function confirmInterrupt(window, report) {
  const listed = describeReasons(report.reasons);
  const { response } = await ask(window, {
    type: 'warning', buttons: ['중단하고 업데이트', '취소'], defaultId: 1, cancelId: 1, title: '업데이트',
    message: '아래 작업이 진행 중입니다. 중단해도 괜찮습니까?',
    detail: [listed || '진행 중인 작업을 확인하지 못했습니다. 업데이트하면 끊길 수 있습니다.', report.keepsChats ? '터미널과 채팅, 그 안의 작업은 중단되지 않습니다.' : report.keepsTerminals ? '터미널과 그 안의 작업은 중단되지 않습니다.' : ''].filter(Boolean).join('\n\n'),
  });
  return response === 0;
}

// A request that never answers would hold the one-check-at-a-time lock (and every later check) until undici gives up after minutes.
const REQUEST_TIMEOUT_MS = 30_000;
// A download that receives nothing for this long is dropped (the zip itself may take as long as the link needs).
const STALL_TIMEOUT_MS = 60_000;
// ADE_UPDATE_URL points the release lookup at a stand-in for api.github.com (a local fake release in scripts/verify/t-update.mjs).
// The assets it names are checked against their sha256 digest and the code signature exactly as GitHub's are.
const updateOrigin = developmentOptions ? process.env.ADE_UPDATE_URL : undefined;
const UPDATE_API = (updateOrigin || 'https://api.github.com').replace(/\/+$/, '');
// The same stand-in also serves github.com's own pages (the release redirect and the atom feed) in tests.
const UPDATE_WEB = (updateOrigin || 'https://github.com').replace(/\/+$/, '');

// The installed bundle's shell key, written by package.mjs; null for builds that predate app-only updates.
const installedShell = () => {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(real(app.getAppPath())), 'runtime', 'runtime.json'), 'utf8')).shell ?? null; }
  catch { return null; }
};

// Streams a release asset to `dest` (or into memory without one) and refuses it unless it matches GitHub's sha256 digest.
// `timeoutMs` bounds the whole request and is for the small manifest; the zips stream for as long as they need, but a connection that
// goes quiet for STALL_TIMEOUT_MS (no headers, no data) is given up, so a dead link cannot hold the update lock until the app restarts.
async function fetchAsset(file, { dest, onProgress, timeoutMs } = {}) {
  const guard = stallGuard(STALL_TIMEOUT_MS);
  try {
    const signals = [guard.signal, ...timeoutMs ? [AbortSignal.timeout(timeoutMs)] : []];
    const response = await fetch(file.browser_download_url, { headers: { 'User-Agent': app.getName() }, signal: AbortSignal.any(signals) });
    if (!response.ok) throw new Error(`다운로드 실패 (HTTP ${response.status})`);
    guard.touch();
    const hash = createHash('sha256');
    const total = Number(response.headers.get('content-length')) || file.size || 0;
    const chunks = [];
    let received = 0;
    const source = Readable.fromWeb(response.body);
    const tap = async function* (input) {
      for await (const chunk of input) {
        guard.touch();
        hash.update(chunk); received += chunk.length;
        onProgress?.(received, total);
        yield chunk;
      }
    };
    if (dest) await pipeline(source, tap, fs.createWriteStream(dest), { signal: guard.signal });
    else for await (const chunk of tap(source)) chunks.push(chunk);
    if (file.digest !== `sha256:${hash.digest('hex')}`) throw new Error('받은 업데이트 파일의 해시가 릴리스와 다릅니다.');
    return dest ? null : Buffer.concat(chunks);
  } finally { guard.stop(); }
}

// The app-only zip applies when the release's manifest names the installed shell; anything missing or odd means full.
async function pickPackage(release, asset, version) {
  const find = name => release.assets.find(item => item.name === name);
  const full = find(asset), appZip = find(asset.replace(/\.zip$/, '-app.zip')), manifest = find(asset.replace(/\.zip$/, '.json'));
  const shell = installedShell();
  if (appZip && manifest && shell && process.platform !== 'darwin') {
    try {
      const data = JSON.parse((await fetchAsset(manifest, { timeoutMs: REQUEST_TIMEOUT_MS })).toString('utf8'));
      if (data.version === version && data.shell === shell) return { file: appZip, kind: 'app' };
    } catch (error) { console.warn(`업데이트 매니페스트 확인 실패, 전체 업데이트로 진행: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return { file: full, kind: 'full' };
}

const mb = bytes => (bytes / 1048576).toFixed(1);

// The newest published version, read from github.com's own pages: they do not count against api.github.com's 60 requests per hour and
// IP (an office shares them, and a check every 10 minutes used up the whole allowance: HTTP 403). Stable: where /releases/latest redirects
// to (a few hundred bytes). Beta: the highest tag in releases.atom (prereleases included). null when unreadable: the caller asks the API.
async function probeLatest(repo, beta) {
  try {
    const init = { headers: { 'User-Agent': app.getName() }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
    const tagOf = text => { try { return decodeURIComponent(text).replace(/^v/, ''); } catch { return ''; } };
    if (!beta) {
      const response = await fetch(`${UPDATE_WEB}/${repo}/releases/latest`, { ...init, method: 'HEAD', redirect: 'manual' });
      const version = tagOf(/\/releases\/tag\/([^/?#]+)$/.exec(response.headers.get('location') ?? '')?.[1] ?? '');
      return VERSION_PATTERN.test(version) ? version : null;
    }
    const response = await fetch(`${UPDATE_WEB}/${repo}/releases.atom`, init);
    if (!response.ok) return null;
    const feed = await response.text();
    return [...feed.matchAll(/<link [^>]*href="[^"]*\/releases\/tag\/([^"/]+)"/g)].map(match => tagOf(match[1])).filter(version => VERSION_PATTERN.test(version)).sort(compareVersions).at(-1) ?? null;
  } catch { return null; }
}

// ---- pre-beta builds (settings: branch field, "받기", "이 브랜치 따라가기"): the newest build of a branch (.github/workflows/pre-build.yml,
// update-policy.js pickBranchBuild). What is remembered (pre-build.json in userData): the branch followed, and which branch each build installed
// from here came from, so the app knows the branch it runs (a lower version is installed only when moving to another branch).
let preFile = null;
const preStateFile = () => preFile ??= path.join(app.getPath('userData'), 'pre-build.json');
function readPreState() {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(preStateFile(), 'utf8')); } catch { /* nothing yet */ }
  const builds = saved?.builds && typeof saved.builds === 'object' && !Array.isArray(saved.builds) ? saved.builds : {};
  return { follow: validBranchName(saved?.follow) ? saved.follow : null, builds: Object.fromEntries(Object.entries(builds).filter(([, branch]) => validBranchName(branch)).slice(-20)) };
}
function writePreState(next) {
  fs.writeFileSync(`${preStateFile()}.tmp`, JSON.stringify(next));
  fs.renameSync(`${preStateFile()}.tmp`, preStateFile());
}
const rememberBuild = (version, branch) => { const state = readPreState(); writePreState({ ...state, builds: { ...state.builds, [version]: branch } }); };
// The branch this app was built from, when it was installed from here (null for a regular release or a build installed some other way).
const runningBranch = () => readPreState().builds[app.getVersion()] ?? null;
export const preFollow = () => readPreState().follow;
// Turns following on (a branch name) or off (null). Off leaves the running build as it is; the settings offer the way back to a release.
export function setPreFollow(branch) {
  if (branch !== null && !validBranchName(branch)) throw new Error('브랜치 이름이 올바르지 않습니다.');
  writePreState({ ...readPreState(), follow: branch });
  return branch;
}

async function listBranchBuild(repo, asset, branch) {
  const response = await fetch(`${UPDATE_API}/repos/${repo}/releases?per_page=100`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': app.getName() }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`GitHub 응답 오류 (HTTP ${response.status})`);
  return pickBranchBuild(await response.json(), { asset, branch });
}

// For the settings: { state: 'unsupported' | 'none' | 'older' | 'available' | 'switch', version, current, branch, running, follow }. One request, only when asked.
export async function preBuildStatus({ repo, asset }, branch = 'master') {
  const current = app.getVersion(), base = { current, branch, running: runningBranch(), follow: preFollow() };
  if (!portable()) return { ...base, state: 'unsupported', version: null };
  if (!validBranchName(branch)) return { ...base, state: 'none', version: null };
  const picked = await listBranchBuild(repo, asset, branch);
  return { ...base, state: branchBuildState(picked, current, base.running), version: picked?.version ?? null };
}

// The settings button "받기": installs the newest build of `branch` the way an update is installed (download, hash check, swap, restart).
export async function installPreBuild({ repo, asset, window, getBusy, getCountdownPosition, beforeRestart, remoteGuard }, branch = 'master') {
  if (!portable()) return 'unsupported';
  if (!validBranchName(branch)) return 'none';
  if (running || applying) return 'updating';
  running = true;
  try {
    if (pendingUpdate) {
      await say(window, { type: 'info', title: '업데이트', message: `v${pendingUpdate.version}을 이미 받아 두었습니다.`, detail: '먼저 그 업데이트를 적용한 뒤 pre-beta를 받으세요.' });
      return 'staged';
    }
    const picked = await listBranchBuild(repo, asset, branch);
    const state = branchBuildState(picked, app.getVersion(), runningBranch());
    if (state !== 'available' && state !== 'switch') {
      await say(window, { type: 'info', title: '업데이트', message: picked ? `${branch}의 빌드(v${picked.version})가 이 앱보다 새롭지 않습니다.` : `${branch} 브랜치의 빌드가 없습니다.`, detail: `현재 버전은 ${app.getVersion()}입니다.` });
      return 'latest';
    }
    rememberBuild(picked.version, branch);
    return await offer({ picked, asset, window, manual: true, auto: false, getBusy, getCountdownPosition, beforeRestart, remoteGuard });
  } catch (error) {
    await say(window, { type: 'error', title: '업데이트', message: `pre-beta 빌드를 확인하지 못했습니다: ${describeFailure(error)}` });
    return 'error';
  } finally { running = false; }
}

// Following a branch (the background check, instead of the release channel): a newer build of the branch, or the first build after moving to
// it, is downloaded and installed when the app quits (the sidebar card can apply it sooner). A newer build replaces one still waiting.
async function followBranch({ repo, asset, window, branch, getCountdownPosition }) {
  const picked = await listBranchBuild(repo, asset, branch);
  const state = branchBuildState(picked, app.getVersion(), runningBranch());
  if (state !== 'available' && state !== 'switch') return 'latest';
  if (pendingUpdate?.version === picked.version) return 'staged';
  if (failures.blocked(picked.version)) return 'error';
  if (pendingUpdate) discardPendingUpdate();
  rememberBuild(picked.version, branch);
  return offer({ picked, asset, window, manual: false, auto: false, stage: true, getCountdownPosition });
}

// The settings button "정식 버전으로 되돌아가기", only while a pre-beta build runs: the newest regular release of the user's channel
// (beta: betas included), even when it is older than this build (0.7.0-beta27 < 0.7.0-beta27.pre.47), installed like an update.
export async function installOfficialBuild({ repo, asset, beta, window, getBusy, getCountdownPosition, beforeRestart, remoteGuard }) {
  if (!portable()) return 'unsupported';
  if (!isPreBuild(app.getVersion())) return 'notpre';
  if (running || applying) return 'updating';
  running = true;
  // Going back ends following a branch, or the next background check would bring the branch build back. Kept when the user says "나중에".
  const following = preFollow();
  let result = 'error';
  try {
    if (pendingUpdate) {
      await say(window, { type: 'info', title: '업데이트', message: `v${pendingUpdate.version}을 이미 받아 두었습니다.`, detail: '먼저 그 업데이트를 적용한 뒤 되돌아가세요.' });
      return 'staged';
    }
    const response = await fetch(`${UPDATE_API}/repos/${repo}/releases?per_page=30`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': app.getName() }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`GitHub 응답 오류 (HTTP ${response.status})`);
    const picked = pickRelease(await response.json(), { beta, asset });
    if (!picked) {
      await say(window, { type: 'info', title: '업데이트', message: `되돌아갈 ${beta ? '정식·베타' : '정식'} 버전을 찾지 못했습니다.`, detail: `현재 버전은 ${app.getVersion()}입니다.` });
      return 'none';
    }
    if (following) setPreFollow(null);
    result = await offer({ picked, asset, window, manual: true, auto: false, revert: true, getBusy, getCountdownPosition, beforeRestart, remoteGuard });
    return result;
  } catch (error) {
    await say(window, { type: 'error', title: '업데이트', message: `되돌아갈 버전을 확인하지 못했습니다: ${describeFailure(error)}` });
    return 'error';
  } finally {
    if (following && (result === 'declined' || result === 'error') && preFollow() === null) setPreFollow(following);
    running = false;
  }
}

// The release to offer from api.github.com, or null when it is not newer than this app.
async function newerRelease(repo, asset, beta) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': app.getName() };
  // /releases/latest never returns a prerelease; the beta channel reads the list instead (one request either way).
  const response = await fetch(`${UPDATE_API}/repos/${repo}/releases${beta ? '?per_page=10' : '/latest'}`, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    const wait = response.headers.get('x-ratelimit-remaining') === '0' && reset ? ` — 요청 한도 초과, ${new Date(reset * 1000).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 이후 다시 시도하세요` : '';
    throw new Error(`GitHub 응답 오류 (HTTP ${response.status})${wait}`);
  }
  const body = await response.json();
  const picked = pickRelease(beta ? body : [body], { beta, asset });
  return picked && isNewer(picked.version, app.getVersion()) ? picked : null;
}

async function check({ repo, asset, window, manual, beta, auto, getBusy, getCountdownPosition, beforeRestart, remoteGuard }) {
  const upToDate = async () => {
    if (manual) await say(window, { type: 'info', title: '업데이트', message: '최신 버전을 사용 중입니다.', detail: `현재 버전은 ${app.getVersion()}입니다.${beta ? ' (베타 포함)' : ''}` });
    return 'latest';
  };
  // Nothing newer, or a version the timer must not bring up again: answered without api.github.com. Only a new, wanted version costs an API call.
  const seen = await probeLatest(repo, beta);
  if (seen) {
    if (!isNewer(seen, app.getVersion())) return upToDate();
    if (!manual && declined.has(seen)) return 'declined';
    if (!manual && failures.blocked(seen)) return 'error';
  }
  const picked = await newerRelease(repo, asset, beta);
  if (!picked) return upToDate();
  return offer({ picked, asset, window, manual, auto, getBusy, getCountdownPosition, beforeRestart, remoteGuard });
}

// What a found release does: ask (or, automatic, stage it) and install it. The settings button for a pre-beta build comes here too.
async function offer({ picked, asset, window, manual, auto, stage = false, revert = false, getBusy, getCountdownPosition, beforeRestart, remoteGuard }) {
  const { release, version } = picked, label = isPreBuild(version) ? 'pre-beta 빌드' : isPrerelease(version) ? '베타 버전' : '버전';
  // The timer does not ask again about a version the user answered "later" to (and so does not even fetch its manifest).
  if (!manual && declined.has(version)) return 'declined';
  // It could not be installed a moment ago: the timer does not ask again about it until its wait is over (the settings button does).
  if (!manual && failures.blocked(version)) return 'error';
  const { file, kind } = await pickPackage(release, asset, version);
  const signature = release.assets.find(asset => asset.name === file.name + '.sig');
  const remote = remoteGuard?.() === true;
  const prepare = quiet => prepareUpdate({ version, file, signature, kind, window, auto: quiet, manual, quiet, getCountdownPosition });

  // Automatic update: what "지금 업데이트" does, without asking. A restart never cuts off running work on its own: the downloaded update waits
  // (sidebar card, and it is installed on quit) until nothing would be interrupted, then the countdown starts.
  // `stage` (following a branch): the same download, installed on quit only, without the countdown restart.
  if ((auto || stage) && !manual) {
    const current = await prepare(true);
    current.onQuit = true;
    showPrepared(window);
    if (!stage) whenIdle(current, { window, getBusy, beforeRestart, remoteGuard });
    return 'staged';
  }

  // "나중에" is the default: the prompt can appear while typing, and a stray Enter must not end every session.
  const { response, takenOver } = await ask(window, {
    type: 'info', buttons: ['지금 업데이트', '나중에'], defaultId: 1, cancelId: 1, title: '업데이트',
    message: revert ? `정식 ${label} ${version}(으)로 되돌아갈 수 있습니다.` : `새 ${label} ${version}을 사용할 수 있습니다.`,
    detail: `현재 버전은 ${app.getVersion()}입니다. 다운로드 크기는 ${mb(file.size || 0)} MB입니다.\n\n지금 업데이트를 선택하면 내려받은 뒤 ${COUNTDOWN_MS / 1000}초 뒤에 다시 시작합니다. 터미널과 채팅 작업은 끊기지 않습니다.`,
  });
  // Closed by a remote update: nobody said "나중에", so the version is not set aside.
  if (takenOver) return 'updating';
  if (response !== 0) { declined.add(version); return 'declined'; }
  const report = await readBusy(getBusy);
  if (report.busy && !(await confirmInterrupt(window, report))) return 'declined';
  const current = await prepare(false);
  if (!current) return 'error';
  // Work may have started during the download.
  if (!report.busy) {
    const again = await readBusy(getBusy);
    if (again.busy && !(await confirmInterrupt(window, again))) { current.onQuit = true; showPrepared(window); return 'staged'; }
  }
  return restartNow({ current, window, beforeRestart, remote });
}

// Waits without holding the one-check lock (the settings button and "지금 적용" stay usable), then restarts once nothing would be cut off.
function whenIdle(current, { window, getBusy, beforeRestart, remoteGuard }) {
  const look = async () => {
    if (pendingUpdate !== current || applying) return;
    if (running || startingRestart) { setTimeout(look, IDLE_WAIT_MS).unref?.(); return; }
    running = true;
    try {
      const report = await readBusy(getBusy);
      if (pendingUpdate !== current || applying) return;
      if (report.busy) { setTimeout(look, IDLE_WAIT_MS).unref?.(); return; }
      await restartNow({ current, window, beforeRestart, remote: remoteGuard?.() === true });
    } finally { running = false; }
  };
  setTimeout(look, 1000).unref?.();
}

function showPrepared(window) {
  const current = pendingUpdate;
  progressWindow(window).close(current ? { kind: 'ready', version: current.version, onQuit: current.onQuit } : null);
}

function reportUpdateFailure(error) {
  dialog.showErrorBox('업데이트', `업데이트하지 못했습니다: ${describeFailure(error)}\n\n지금 쓰는 버전은 그대로 사용할 수 있습니다. 설정에서 업데이트를 다시 확인할 수 있습니다.`);
}

// A background download that fails (disk full, no write permission, a link that keeps dropping) used to reach only the log, so the user kept
// using the old version without knowing why. One notice per version; the timer keeps retrying with its own back-off (createFailures).
const notifiedFailures = new Set();
function notifyDownloadFailure(version, error) {
  if (notifiedFailures.has(version) || !Notification.isSupported()) return;
  notifiedFailures.add(version);
  try { new Notification({ title: '업데이트', body: `v${version}을 받지 못했습니다. ${describeFailure(error)} 설정에서 다시 확인할 수 있습니다.` }).show(); }
  catch (failure) { console.warn(`업데이트 실패 알림을 띄우지 못했습니다: ${failure instanceof Error ? failure.message : String(failure)}`); }
}

async function prepareUpdate({ version, file, signature, kind, window, auto, manual, quiet = false, getCountdownPosition }) {
  const progress = progressWindow(window);
  let work;
  try {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'mooner-update-'));
    if (process.platform === 'win32') ensureWritable(kind === 'app' ? app.getAppPath() : path.dirname(process.execPath));
    const zip = path.join(work, file.name);
    progress.set(`v${version} 다운로드 준비 중…`);
    await fetchAsset(file, {
      dest: zip,
      onProgress: (received, total) => progress.set(total ? `v${version} 다운로드 중… ${mb(received)} / ${mb(total)} MB` : `v${version} 다운로드 중… ${mb(received)} MB`, total ? Math.min(1, received / total) : null, false),
    });
    let raw;
    if (signature) {
      try {
        const response = await fetch(signature.browser_download_url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!response.ok) throw new Error('서명을 받을 수 없습니다.');
        raw = (await readBody(response, 'signature', 4096)).toString('utf8');
      } catch { raw = ''; }
    }
    observeSignature(raw, { kind: 'app', id: 'mooner-ade', version, platform: `${process.platform}-${process.arch}`, variant: kind,
      sha256: file.digest.slice(7), size: fs.statSync(zip).size });
    progress.set('압축 푸는 중…');
    const staged = process.platform === 'darwin' ? await stageMac({ zip, progress }) : await stageWindows({ zip, work, kind });
    progress.close();
    pendingUpdate = {
      version, onQuit: false, getCountdownPosition, appDir: staged.appDir,
      verifyRemoteRestart: staged.verifyRemoteRestart && (() => staged.verifyRemoteRestart(work)),
      discard() { try { staged.discard(); } finally { fs.rmSync(work, { recursive: true, force: true }); } },
      launch: remote => staged.launch({ work, remote }),
    };
    failures.clear(version);
    return pendingUpdate;
  } catch (error) {
    progress.close();
    if (work) fs.rmSync(work, { recursive: true, force: true });
    failures.record(version);
    if (auto && !manual) {
      notifyDownloadFailure(version, error);
      throw error;
    }
    reportUpdateFailure(error);
    return null;
  }
}

// The countdown before the restart: a see-through number that takes no focus and no clicks, on the PC and on every remote device (they show
// "이 기기가 업데이트 중입니다" after it until the PC is back).
const COUNTDOWN_MS = 30_000;
// The automatic update looks this often whether the work a restart would cut off has ended.
const IDLE_WAIT_MS = 60_000;
async function launchPrepared(current, window, remote, countdown = true) {
  const progress = progressWindow(window);
  progress.set('설치를 위해 앱을 다시 시작합니다…');
  await current.launch(remote);
  if (!countdown) return;
  progress.close({ kind: 'countdown', version: current.version, restartAt: Date.now() + COUNTDOWN_MS, position: current.getCountdownPosition?.() });
  await new Promise(resolve => setTimeout(resolve, COUNTDOWN_MS));
}

// `remote`: macOS keeps the previous version until the restarted app has its remote link back (update-mac.js), and first checks that the new
// bundle can open the saved plugin approvals: on for a request from a remote device and for any update of a PC with remote access running.
// `onFailure` is the PC's error box; a remote request takes the error back instead (nobody may be at the PC to close a box).
async function restartNow({ current, window, beforeRestart, remote = false, onFailure = reportUpdateFailure }) {
  startingRestart = true;
  try {
    if (remote && current.verifyRemoteRestart) {
      try { await current.verifyRemoteRestart(); }
      catch { throw coded('새 버전에서 보안 저장소를 열 수 없어 원격 접속을 유지할 수 없습니다. 현재 버전을 계속 실행합니다.', 'SECURE_STORAGE_UNAVAILABLE'); }
    }
    await launchPrepared(current, window, remote);
    pendingUpdate = null;
    applying = true;
    failures.clear(current.version);
  } catch (error) {
    showPrepared(window);
    failures.record(current.version);
    startingRestart = false;
    onFailure(error);
    return 'error';
  } finally {
    startingRestart = false;
  }
  progressWindow(window).close({ kind: 'restarting', version: current.version });
  beforeRestart?.();
  // A moment for the last status to leave over the remote link before it goes down with the app.
  setTimeout(() => app.quit(), 500);
  return 'updating';
}

// Windows: the helper that swaps the files in starts only after the app has quit and cannot report back, so a folder it cannot write to would end with the same
// old version coming up again. Asked before anything is downloaded (the macOS stage has the same check, stageMac).
function ensureWritable(dir) {
  const probe = path.join(dir, `.ade-update-${process.pid}.tmp`);
  try { fs.writeFileSync(probe, ''); fs.rmSync(probe, { force: true }); }
  catch (error) { throw new Error(`${dir} 폴더에 쓸 수 없어 업데이트를 설치할 수 없습니다. 앱을 쓰기 가능한 폴더(예: %LOCALAPPDATA%\\Programs\\MoonerADE)에 설치한 뒤 다시 시도하세요. (${error.code ?? error.message})`); }
}

// The app zip holds the `app` folder (mirrored over resources/app); the full zip holds the whole bundle folder.
const appComplete = dir => fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'apps', 'desktop', 'src', 'main.js'));

// Unpacks and checks the new files; `launch` hands them to the helper that swaps them in after the app exits, `discard` drops what
// was staged outside `work` (nothing on Windows, where everything sits under `work`, which the caller removes).
async function stageWindows({ zip, work, kind }) {
  const extracted = path.join(work, 'new');
  fs.mkdirSync(extracted);
  await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', extracted]);
  fs.rmSync(zip);
  const [folder] = fs.readdirSync(extracted);
  const source = path.join(extracted, folder ?? '');
  const valid = kind === 'app' ? folder === 'app' && appComplete(source) : !!folder && fs.existsSync(path.join(source, path.basename(process.execPath)));
  if (!valid) throw new Error('업데이트 파일 구성이 올바르지 않습니다.');
  const target = kind === 'app' ? app.getAppPath() : path.dirname(process.execPath);
  return {
    appDir: kind === 'app' ? source : path.join(source, 'resources', 'app'),
    discard() {},
    async launch() {
      const script = path.join(work, 'apply.ps1'), starter = path.join(work, 'start.ps1');
      fs.writeFileSync(script, APPLY);
      fs.writeFileSync(starter, startHelperScript());
      // Started through WMI, outside the job object Electron's processes are killed with, and without a console window (update-windows.js).
      // It answers once the helper has written its marker, so a helper that never came up fails here, while the app is still running.
      const command = helperCommandLine({ script, pid: process.pid, source, target, exe: process.execPath, work });
      try { await run('powershell.exe', startHelperArguments(starter), { MOONER_UPDATE_COMMAND: command, MOONER_UPDATE_MARKER: path.join(work, HELPER_STARTED) }); }
      catch (error) { throw new Error(`업데이트를 적용할 도우미를 시작하지 못했습니다 (${error instanceof Error ? error.message : String(error)}).`); }
    },
  };
}

// The signing requirement of a bundle ("identifier ... and certificate leaf = H..." for a certificate, "cdhash H..." for an ad hoc build).
const requirement = bundle => new Promise((resolve, reject) => {
  const child = spawn('/usr/bin/codesign', ['-d', '-r-', bundle], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.once('error', reject);
  child.once('exit', code => code === 0 ? resolve(/designated => (.+)/.exec(out)?.[1] ?? '') : reject(new Error(`codesign exit ${code}`)));
});

async function stageMac({ zip, progress }) {
  const target = real(bundlePath());
  const parent = path.dirname(target);
  // Stage next to the installed bundle: it proves the folder is writable now and keeps the later swap on one volume.
  let stage;
  try { stage = fs.mkdtempSync(path.join(parent, '.MoonerADE-update-')); }
  catch { throw new Error(`${parent} 폴더에 쓸 수 없습니다. 앱을 쓰기 가능한 폴더(예: /Applications)로 옮긴 뒤 다시 시도하세요.`); }
  try {
    const next = path.join(stage, path.basename(target));
    const executable = path.join(next, 'Contents', 'MacOS', path.basename(process.execPath));
    await run('/usr/bin/ditto', ['-x', '-k', zip, stage]);
    fs.rmSync(zip);
    if (!fs.existsSync(executable)) throw new Error('업데이트 파일 구성이 올바르지 않습니다.');
    progress.set('서명 확인 중…');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', next]);
    // A certificate-signed install only takes an update signed by the same certificate: a different signer would reset the privacy grants and
    // is not ours. An ad hoc install (before the certificate) takes any build; that is how it moves over.
    const installed = await requirement(target);
    if (!installed) throw new Error('설치된 앱의 서명 조건을 읽지 못했습니다.');
    if (!installed.startsWith('cdhash ') && installed !== await requirement(next)) throw new Error('새 버전의 서명이 설치된 앱과 다릅니다.');
    return {
      appDir: path.join(next, 'Contents', 'Resources', 'app'),
      verifyRemoteRestart(work) {
        const runtime = path.join(next, 'Contents', 'Resources', 'runtime');
        if (!fs.existsSync(path.join(runtime, 'keychain-helper')) ||
            !fs.existsSync(path.join(next, 'Contents', 'Resources', 'app', 'apps', 'desktop', 'src', 'update-mac.js'))) throw new Error('원격 재시작을 확인할 수 없는 버전입니다.');
        const env = { ...process.env, ADE_USER_DATA_DIR: path.join(work, 'storage-check') };
        const file = path.join(app.getPath('userData'), 'plugins.bin');
        return new Promise((resolve, reject) => {
          // Up to three reads of 15 s each with pauses between them (main.js), plus the start of the app.
          execFile(executable, [CHECK_PLUGIN_STORAGE, file], { env, timeout: 75_000, killSignal: 'SIGKILL' }, error => error ? reject(error) : resolve());
        });
      },
      discard() { fs.rmSync(stage, { recursive: true, force: true }); },
      async launch({ work, remote }) {
        const script = path.join(work, 'apply.sh');
        fs.writeFileSync(script, APPLY_MAC, { mode: 0o700 });
        // Detached with no stdio, so the helper outlives the app and finishes the swap once the app's process is gone.
        // The pty-host address is this run's; the restarted app finds its host itself.
        const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ADE_PTY_') && name !== MAC_UPDATE_WORK));
        const helper = spawn('/bin/sh', [script, String(process.pid), next, target, path.join(stage, 'previous.app'), stage, work,
          path.basename(process.execPath), process.env.ADE_USER_DATA_DIR ? 'yes' : '', remote ? 'yes' : ''], { detached: true, stdio: 'ignore', env });
        await new Promise((resolve, reject) => { helper.once('spawn', resolve); helper.once('error', reject); });
        helper.unref();
      },
    };
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

// An update the app never got to clean up (killed mid-download, a helper that was interrupted) leaves a scratch folder behind;
// anything of ours older than a day is removed at startup. Younger ones may belong to an update in progress.
export function sweepStaleUpdates(now = Date.now()) {
  if (!portable()) return;
  const dirs = [os.tmpdir(), ...process.platform === 'darwin' ? [path.dirname(real(bundlePath()))] : []];
  for (const dir of dirs) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(entry => {
        try { return [{ name: entry.name, mtimeMs: fs.statSync(path.join(dir, entry.name)).mtimeMs }]; } catch { return []; }
      });
      for (const name of staleUpdateDirs(entries, now)) {
        const folder = path.join(dir, name);
        if (!fs.existsSync(path.join(folder, 'previous.app'))) fs.rmSync(folder, { recursive: true, force: true });
      }
    } catch { /* unreadable folder: nothing to clean */ }
  }
}
