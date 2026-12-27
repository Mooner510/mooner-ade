import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, safeStorage, screen, shell } from 'electron';
import { createActivity } from './activity.js';
import { setupAttention } from './attention.js';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { helloPtyHost, ptyHostControl } from '../../local-server/src/pty-client.js';
import { PTY_PROTOCOL } from '../../local-server/src/pty-protocol.js';
import { NO_ATTACH_CONSOLE, shouldLeaveConsole, startOffConsole } from './console-detach.js';
import { setupHaptic } from './haptic.js';
import { setupDragOut } from './drag-out.js';
import { shrinkFile } from './image-shrink.js';
import { watchRtxHdr } from './nvidia-rtx-hdr.js';
import { setupPlugins } from './plugins.js';
import { registerRemoteScheme, setupRemote } from './remote.js';
import { localServerEnv } from './server-env.js';
import { setupLoginStart } from './login-start.js';
import { createKeepAwake } from './keep-awake.js';
import { setupRecovery } from './recovery.js';
import { setupSystemCa } from './system-ca.js';
import { CHECK_PLUGIN_STORAGE, initializeSecureStorage, REPAIR_KEYCHAIN } from './secure-storage.js';
import { createKeychainApproval } from './keychain-approval.js';
import { createKeychainGuide } from './keychain-guide.js';
import { clearRendezvous, markHostCopy, newEndpoint, prepareHostCopy, processAlive, readRendezvous, sweepHostCopies, writeRendezvous } from './pty-host-files.js';
import { describeReasons, isPrerelease, normalizeReport, QUIT_CANCEL, QUIT_KEEP, quitPrompt, unknownReport } from './update-policy.js';
import { bundledNodePath } from './installed-build.js';
import { applyDownloadedUpdate, applyStagedUpdate, checkForUpdate, clearRemoteStatusCache, discardPendingUpdate, onUpdateStatus, preBuildStatus, setPreFollow, remoteUpdate, remoteUpdateStatus, skipRestartCountdown, stagedUpdateVersion, sweepStaleUpdates, updateRestartPending, updateStatus, UPDATE_CHECK_INTERVAL_MS } from './updater.js';
import { confirmMacRemoteRestart, MAC_UPDATE_WORK } from './update-mac.js';

// Keep the existing profile when changing the displayed product name. ADE_USER_DATA_DIR gives a copy of the app started from a shell
// (an isolated test of a packaged build) a profile of its own: its own single-instance lock, pty-host, plugins and Chromium data.
// The page protocol of the windows that show another PC's ADE (remote.js) must be registered before the app is ready.
registerRemoteScheme();
app.setPath('userData', process.env.ADE_USER_DATA_DIR || path.join(app.getPath('appData'), '@mooner/ade-desktop'));
// Chromium ends the whole app ("GPU process isn't usable. Goodbye.") once the GPU process has crashed a few times, which many busy
// terminal panes can cause. Without the limit it just starts the GPU process again and the window recovers.
app.commandLine.appendSwitch('disable-gpu-process-crash-limit');

// The local server runs under the system Node (not Electron's), so node-pty keeps its normal Node ABI build.
const serverEntry = path.resolve(import.meta.dirname, '../../local-server/src/index.js');
const background = '#0c0d0f';
const iconPath = path.resolve(import.meta.dirname, '../assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
// `pnpm dev`: the server hosts a Vite dev server (HMR) instead of web/dist.
const dev = process.argv.includes('--dev');
// Cleared otherwise: started from a terminal of a `pnpm dev` app, the packaged app would inherit it and look for Vite.
if (dev) process.env.ADE_DEV = '1'; else delete process.env.ADE_DEV;
// A dev app started from a terminal of an older dev app inherits the NODE_ENV=development its Vite leaked; the server would pass it on.
if (dev) delete process.env.NODE_ENV;
let server = null, origin = '', quitting = false, restarting = false, mainWindow = null, plugins = null, remote = null;
let updateWork = process.platform === 'darwin' ? process.env[MAC_UPDATE_WORK] : undefined;
delete process.env[MAC_UPDATE_WORK];
let remoteOnline = false, confirmUpdateTimer;
// Whether remote access is up (its plugin runs and reaches the Hub): an update of such a PC keeps the previous version unless it comes back.
let remoteRunning = false;
function checkRemoteRestart() {
  clearTimeout(confirmUpdateTimer);
  if (!updateWork || !remoteOnline || !server?.connected || !mainWindow || mainWindow.isDestroyed()) return;
  confirmUpdateTimer = setTimeout(() => {
    if (quitting || !server?.connected || mainWindow?.isDestroyed()) return;
    try { confirmMacRemoteRestart(updateWork); }
    catch (error) { console.warn(`원격 업데이트 재시작을 확인하지 못했습니다: ${error.message}`); }
    updateWork = undefined;
  }, 3000);
}
// Settings > 정보. Read again on each spawn (a dev reload included); the running server keeps the env it started with.
let systemCaEnabled = () => false;
// An installed app is told from a dev one by the runtime/ folder (installed-build.js), not by app.isPackaged. A GUI launch (Finder, Dock)
// has no node on PATH, so never rely on the system Node fallback there.
const bundledNode = bundledNodePath(import.meta.dirname);
const packaged = fs.existsSync(bundledNode);
// A copy with a profile of its own (ADE_USER_DATA_DIR) must not change what belongs to the user's installed app, like what Windows starts at sign-in.
const isolated = Boolean(process.env.ADE_USER_DATA_DIR);
// Windows: starts the app again when it ended without being quit (recovery.js).
let recovery = null, restartOnQuit = false;
// Quits and starts the app again. The installed Windows app leaves the start to its watcher (see the quit event), everything else to Electron.
const restartApp = () => { if (recovery?.watched()) restartOnQuit = true; else app.relaunch(); app.quit(); };
const usingKeychainHelper = process.platform === 'darwin' && packaged && fs.existsSync(path.join(process.resourcesPath, 'runtime', 'keychain-helper'));
if (usingKeychainHelper) {
  // The signed main process hands sealed data to its approved plugin hosts. The
  // process that receives it must use our bundled Node, without injected startup code.
  for (const name of Object.keys(process.env)) {
    if (/^(NODE_OPTIONS$|NODE_PATH$|DYLD_|ADE_NODE$|ADE_BUILTIN_PLUGINS_DIR$)/.test(name)) delete process.env[name];
  }
}
const storageCheck = packaged && process.platform === 'darwin' && process.argv[1] === CHECK_PLUGIN_STORAGE;
const repairKeychain = packaged && process.platform === 'darwin' && process.argv[1] === REPAIR_KEYCHAIN;
// A Mac that has not approved the Keychain helper yet is asked once, in the app (the update check and the repair itself never ask).
let requestKeychainApproval = () => {};
const secureStorage = initializeSecureStorage({ packaged, safeStorage,
  userData: storageCheck ? path.dirname(process.argv[2] || '') : app.getPath('userData'),
  probe: storageCheck, onApproval: storageCheck || repairKeychain ? undefined : () => requestKeychainApproval(),
  // The key opened on a later look after a slow start (right after an update): bring the saved plugins back without waiting for their 30 s retry.
  onRecovered: storageCheck || repairKeychain ? undefined : () => plugins?.retryStorage?.() });
if (usingKeychainHelper && !storageCheck && !repairKeychain) {
  const parent = () => mainWindow && !mainWindow.isDestroyed() ? [mainWindow] : [];
  const say = async options => { await app.whenReady(); return dialog.showMessageBox(...parent(), { type: 'info', title: '무너에이드', buttons: ['확인'], defaultId: 0, cancelId: 0, ...options }); };
  // The repair is a copy of this app: its Keychain window is macOS's, and it blocks while the window is open, which must not freeze this one.
  // The guide sits beside that window and says which button to press (keychain-guide.js).
  const guide = createKeychainGuide({ BrowserWindow, screen, windows: () => secureStorage.securityWindows?.() ?? [],
    restoreDock: () => { if (app.dock && !app.dock.isVisible()) void app.dock.show(); } });
  const repairInChild = () => new Promise(resolve => {
    const child = spawn(process.execPath, [REPAIR_KEYCHAIN], { stdio: 'ignore', env: process.env });
    const timer = setTimeout(() => child.kill('SIGKILL'), 200_000);
    const done = ok => { clearTimeout(timer); guide.stop(); resolve(ok); };
    child.once('error', () => done(false));
    child.once('exit', code => done(code === 0));
    guide.start();
  });
  requestKeychainApproval = createKeychainApproval({
    offer: async () => (await say({ message: '키체인 접근을 한 번 허용해 주세요', buttons: ['허용하기', '나중에'], cancelId: 1,
      detail: '저장된 로그인 정보를 열려면 이 Mac의 키체인에서 무너에이드의 접근을 허용해야 합니다.\n다음 창에 Mac 로그인 암호를 입력하고 꼭 "항상 허용"을 눌러 주세요. 그러면 이후 업데이트에서도 다시 묻지 않습니다. "허용"만 누르면 계속 반복됩니다.' })).response === 0,
    repair: repairInChild,
    finished: ok => say(ok ? { message: '키체인 접근을 허용했습니다', detail: '저장된 로그인 정보를 다시 사용할 수 있습니다. 로그인이 필요했다면 다시 시도해 주세요.' }
      : { type: 'warning', message: '키체인 접근을 허용하지 못했습니다', detail: '"항상 허용"을 누르지 않았거나 로그인 키체인이 잠겨 있을 수 있습니다. 잠시 뒤 같은 동작을 다시 하면 다시 안내합니다.' }),
    retry: () => { secureStorage.reset?.(); plugins?.retryStorage?.(); },
  });
}
// Electron attaches itself to the console of whatever started it, so an app started from a PowerShell or cmd window (the update helper of an older
// version, a terminal) lives and dies with that window: closing it ended the app. Such a start hands over to a copy of itself that is not on the
// console and exits; the copy is the one that runs (console-detach.js). The marker the copy carries is dropped at once: terminals and every other
// child of the app must not inherit it (an Electron app run in a terminal would lose its console output).
const leavingConsole = shouldLeaveConsole({ packaged, dev }) && startOffConsole();
delete process.env[NO_ATTACH_CONSOLE];
if (leavingConsole) app.exit(0);
// The version comes from package.json two folders above src/: the repository root in dev, the packaged app's own package.json
// (written by package.mjs) once installed. Electron's app.getVersion() would report Electron's own version in dev.
const appVersion = (() => { try { return JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../package.json'), 'utf8')).version || app.getVersion(); } catch { return app.getVersion(); } })();
const nodeBinary = process.env.ADE_NODE || (packaged ? bundledNode : 'node');

// Terminals live in their own process, the pty-host (apps/local-server/src/pty-host.js), so they keep running while the server is
// replaced (dev reload, a crash) and while the app restarts for an update; the next app finds the host through pty-host.json and its
// server takes the terminals over. A normal quit ends them as before. Without a host (it could not start) the server keeps its
// terminals in its own process, which is how every terminal used to live.
// `pnpm dev` has a folder of its own: its host runs from the source tree (key null, maybe an older protocol), and an installed app
// that found it through the shared pty-host.json would take it over, or the other way round.
const ptyRoot = path.join(app.getPath('userData'), dev ? 'pty-host-dev' : 'pty-host');
// How long the host keeps terminals for the app that an update is restarting.
const UPDATE_LINGER_MS = 5 * 60_000;
// keepTerminalsOnQuit: an update restart or the user's "leave running in the background"; `leftInBackground` is the latter, kept with no time limit.
let ptyHostInfo = null, keepTerminalsOnQuit = false, leftInBackground = false, ptyNotice = '';

async function ensurePtyHost() {
  const known = readRendezvous(ptyRoot);
  if (known && processAlive(known.pid)) {
    try {
      const { socket, hello } = await helloPtyHost({ endpoint: known.endpoint, token: known.token, role: 'control' });
      socket.destroy();
      if (hello.pid === known.pid) {
        console.log(`실행 중인 pty-host에 연결합니다 (pid ${hello.pid}, 터미널 ${hello.terminals}개)`);
        return usePtyHost({ ...known, features: Array.isArray(hello.features) ? hello.features : [] });
      }
    } catch (error) {
      // Not ended here: it may be an older host whose terminals someone still wants. It ends them itself once nobody takes them over.
      console.warn(`실행 중인 pty-host를 이어받을 수 없어 새로 시작합니다: ${error.message}`);
      if (error.code === 'PTY_INCOMPATIBLE') ptyNotice = '이전 버전에서 열려 있던 터미널은 이 버전에서 이어받지 못했습니다. 그 터미널은 몇 분 뒤 종료됩니다.';
    }
  }
  const token = randomBytes(32).toString('hex'), endpoint = newEndpoint();
  // The packaged app runs the host from a copy in its data folder, so updating the install folder never hits its locked files.
  // `pnpm dev` runs it from the source tree with the system Node.
  const source = path.dirname(serverEntry);
  const files = packaged && !dev
    ? prepareHostCopy({ root: ptyRoot, serverSrc: source, nodePtyDir: path.dirname(createRequire(serverEntry).resolve('node-pty/package.json')), nodeBinary })
    : { dir: ptyRoot, entry: path.join(source, 'pty-host.js'), node: nodeBinary, key: null };
  fs.mkdirSync(ptyRoot, { recursive: true });
  const logFile = path.join(ptyRoot, 'pty-host.log');
  try { if (fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, `${logFile}.old`); } catch { /* no log yet */ }
  const log = fs.openSync(logFile, 'a');
  let child;
  try {
    // Detached with its own stdio, so it outlives this app; its cwd is its own folder, never the install folder.
    child = spawn(files.node, [files.entry], { cwd: files.dir, env: { ...process.env, ADE_PTY_ENDPOINT: endpoint, ADE_PTY_TOKEN: token }, detached: true, stdio: ['ignore', log, log], windowsHide: true });
  } finally { fs.closeSync(log); }
  if (files.key) markHostCopy(files.dir, child.pid);
  let exited = null;
  child.once('exit', code => { exited = code ?? 'signal'; });
  child.once('error', error => { exited = error.message; });
  child.unref();
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (exited !== null) throw new Error(`pty-host가 시작하지 못했습니다 (${exited}). ${logFile}을 확인하세요.`);
    try { const { socket } = await helloPtyHost({ endpoint, token, role: 'control', timeoutMs: 2000 }); socket.destroy(); break; }
    catch (error) { if (Date.now() > deadline) { try { child.kill(); } catch { /* gone */ } throw new Error(`pty-host가 응답하지 않습니다: ${error.message}`); } }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const info = { protocol: PTY_PROTOCOL, endpoint, token, pid: child.pid, key: files.key, features: ['proc', 'linger-forever'] };
  writeRendezvous(ptyRoot, info);
  return usePtyHost(info);
}
function usePtyHost(info) {
  // The copy's Node also runs the plugin tools in terminals (see setupPlugins); `pnpm dev` has no copy.
  ptyHostInfo = { ...info, node: info.key ? path.join(ptyRoot, info.key, process.platform === 'win32' ? 'node.exe' : 'node') : null };
  // Read by the server it starts, which removes them from its own environment so terminals never see them.
  process.env.ADE_PTY_ENDPOINT = info.endpoint; process.env.ADE_PTY_TOKEN = info.token;
  // Copies of earlier versions no running host uses any more.
  if (packaged && !dev) sweepHostCopies(ptyRoot, info.key ? [info.key] : []);
}
// Before the server goes: an update restart asks the host to keep the terminals for the next app (the background choice: until it comes back);
// a normal quit ends them.
async function releasePtyHost() {
  const info = ptyHostInfo;
  if (!info) return;
  // An older host (handed over by an update) has no "forever": it keeps them for its longest time, 30 minutes.
  const forever = info.features?.includes('linger-forever') ? 0 : 30 * 60_000;
  const request = keepTerminalsOnQuit ? { op: 'linger', ms: leftInBackground ? forever : UPDATE_LINGER_MS } : { op: 'shutdown', reason: '앱 종료' };
  const result = await ptyHostControl(info, request).catch(error => ({ ok: false, error: error.message }));
  if (!result.ok) console.warn(`pty-host에 ${request.op}를 알리지 못했습니다: ${result.error ?? '응답 없음'}`);
  if (!keepTerminalsOnQuit) clearRendezvous(ptyRoot, info.pid);
}

let keepAwake = null; // made at the first word from the server: powerMonitor needs the app to be ready
function startServer() {
  return new Promise((resolve, reject) => {
    // Anonymous feedback to the Hub leaves from here, so this child gets the OS-certificate switch. Plugin children and this process do too.
    // Whether Orchestrator V1 is on goes with it, so a server never reopens that mode's work before the plugin config arrives (docs/ORCHESTRATOR.md "V1 동결").
    const orchestrator = plugins ? { ADE_ORCHESTRATOR: plugins.orchestratorOn() ? 'on' : 'off' } : {};
    const child = server = spawn(nodeBinary, [serverEntry], { env: { ...localServerEnv(process.env, systemCaEnabled()), ...orchestrator }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => {
      process.stdout.write(chunk);
      output += chunk;
      const match = /(http:\/\/127\.0\.0\.1:\d+)\/#token=([a-f0-9]+)/.exec(output);
      // Listening means its IPC handlers are in place: hand it what the plugins add to terminals.
      if (match && !origin) { origin = match[1]; plugins?.push(); resolve(`${match[1]}/#token=${match[2]}`); }
    });
    child.stderr.on('data', chunk => process.stderr.write(chunk));
    child.on('message', message => {
      if (server !== child) return;
      if (message?.type === 'plugin/workspace' || message?.type === 'plugin/page') plugins?.fromServer(message);
      // A scheduler run that ended or waits for the person (docs/SCHEDULER.md): an OS notification; a click brings the window forward.
      else if (message?.type === 'notify' && typeof message.title === 'string') notifyFromServer(message);
      else if (message?.type === 'keep-awake') (keepAwake ??= createKeepAwake({ powerSaveBlocker, powerMonitor })).set(message.on);
      // Feedback submissions go out through the plugin that declared `feedback` (docs/PLUGINS.md); the answer goes back by id.
      // Where the feedback sent through the account has got to: the same way round (a plugin that can answer, else "unsupported").
      else if (message?.type === 'feedback/status-query' && Number.isSafeInteger(message.id) && Array.isArray(message.keys)) {
        const answer = value => { if (child.connected) child.send({ type: 'feedback/status-result', id: message.id, ...value }); };
        if (!plugins) answer({ ok: false, error: { code: 'unsupported' } });
        else plugins.queryFeedbackStatus({ keys: message.keys.filter(key => typeof key === 'string').slice(0, 50), have: message.have }).then(answer, () => answer({ ok: false, error: { code: 'network_error' } }));
      }
      // A remote device that saves data gets a smaller picture: the server has no image codec, the app (nativeImage) does (docs/REMOTE_UI.md).
      else if (message?.type === 'media/shrink' && Number.isSafeInteger(message.id)) {
        const answer = value => { if (child.connected) child.send({ type: 'media/shrink-result', id: message.id, ...value }); };
        shrinkFile({ nativeImage, file: message.file, dev: message.dev, ino: message.ino, type: message.mime, maxBytes: message.maxBytes, maxSide: message.maxSide, minScale: message.minScale })
          .then(result => answer(result ? { ok: true, ...result } : { ok: false }), () => answer({ ok: false }));
      }
      // The agent accounts' keys and tokens (local-server agent-accounts.js): the server keeps only what this seals with the OS keychain.
      else if ((message?.type === 'secrets/seal' || message?.type === 'secrets/open') && Number.isSafeInteger(message.id) && typeof message.value === 'string') {
        const answer = value => { if (child.connected) child.send({ type: 'secrets/result', id: message.id, ...value }); };
        try {
          const value = message.type === 'secrets/seal' ? Buffer.from(secureStorage.encryptString(message.value)).toString('base64') : secureStorage.decryptString(Buffer.from(message.value, 'base64'));
          answer({ ok: true, value });
        } catch (error) {
          secureStorage.requestApproval?.();
          answer({ ok: false, error: error?.message || '키체인을 쓸 수 없습니다.' });
        }
      }
      else if (message?.type === 'feedback/submit' && Number.isSafeInteger(message.id)) {
        const answer = value => { if (child.connected) child.send({ type: 'feedback/result', id: message.id, ...value }); };
        if (!plugins) answer({ ok: false, error: { code: 'FEEDBACK_UNAVAILABLE', message: '플러그인을 쓸 수 없어 피드백을 제출할 수 없습니다.' } });
        else plugins.submitFeedback(message).then(answer, error => answer({ ok: false, error: { code: 'PLUGIN_FEEDBACK', message: error.message } }));
      }
    });
    child.once('error', error => { if (server === child) server = null; reject(error); });
    child.once('exit', code => {
      // A replaced server exiting late must not be mistaken for the current one dying.
      if (server !== child) return;
      server = null; keepAwake?.set(false);
      if (!origin) reject(new Error(`로컬 서버가 시작되지 않았습니다 (exit ${code}).\n${output}`));
      else if (!quitting && !restarting) recoverServer(code);
    });
  });
}

// Graceful stop lets the server save state and release the project lock; SIGKILL after 5 s. `keep: false` (a plain quit) ends the chat
// agents instead of leaving them in the pty-host for the next server.
// Kept referenced until closed, or the click handler can be collected.
const serverNotices = new Set();
function notifyFromServer({ title, body }) {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title: title.slice(0, 120), body: String(body ?? '').slice(0, 200) });
  serverNotices.add(notification);
  notification.on('close', () => serverNotices.delete(notification));
  notification.on('click', () => {
    serverNotices.delete(notification);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.focus();
  });
  notification.show();
}
// `quit`: the app quits (the scheduler's services end with it); a dev reload replaces only the server and leaves them running in the pty-host.
function stopServer({ keep = true, clearChatText = !keep, quit = false } = {}) {
  if (!server) return Promise.resolve();
  const child = server;
  return new Promise(resolve => {
    // Resolve only once the old process is gone: it still holds the Vite HMR port and project locks until then,
    // and a new server started earlier fails to open those projects. SIGTERM would only re-enter its running shutdown.
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    if (child.connected) child.send({ type: 'shutdown', keep, clearChatText, quit }, error => { if (error) child.kill(); }); else child.kill();
  });
}

// Dev hot reload: replace only the server process (terminals stay in the pty-host) and reload the window against the new one.
let restartQueue = Promise.resolve();
function watchServerSources() {
  const root = path.resolve(import.meta.dirname, '../../..');
  const dirs = [path.join(root, 'apps/local-server/src')];
  let timer;
  const changed = (_event, name) => {
    // The host is not reloaded (that would kill the terminals it protects); changing it needs a full restart of the app.
    if (!name || /pty-host\.js$|\.(md|d\.ts)$|\.stackdump$/.test(name)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      // One waiting reload covers every change made while it waits; a change after it has started queues the next one.
      if (reloadPending) return;
      reloadPending = true;
      restartQueue = restartQueue.then(restartWhenIdle).catch(error => dialog.showErrorBox('무너에이드', `서버 재시작 실패: ${error.message}`));
    }, 400);
  };
  const watchError = error => console.warn(`개발 모드 파일 감시 오류 (${error.code || 'WATCH_FAILED'}). 변경 반영은 앱을 직접 재시작하세요.`);
  for (const dir of dirs) try {
    const watcher = fs.watch(dir, { recursive: true }, changed);
    watcher.on('error', error => { watcher.close(); watchError(error); });
  } catch (error) { watchError(error); }
  let preloadTimer;
  try {
    const watcher = fs.watch(import.meta.dirname, (_event, name) => {
      if (name !== 'preload.cjs') return;
      clearTimeout(preloadTimer);
      preloadTimer = setTimeout(() => {
        restartQueue = restartQueue.then(() => {
          if (quitting || !mainWindow) return;
          console.log('[dev] preload 코드가 변경되어 창을 새로고침합니다 (터미널 유지)');
          mainWindow.webContents.reloadIgnoringCache();
        }).catch(error => dialog.showErrorBox('무너에이드', `창 새로고침 실패: ${error.message}`));
      }, 400);
    });
    watcher.on('error', error => { watcher.close(); clearTimeout(preloadTimer); watchError(error); });
  } catch (error) { watchError(error); }
}
// Replacing the server ends every chat turn it runs (the turn is a child of the server). Editing server files from inside a chat therefore cut that very chat
// off after each edit, with no closing message. The reload waits until nothing is working; terminals kept by the pty-host do not count, they survive it.
let reloadPending = false;
async function restartWhenIdle() {
  try {
    for (let announced = false; !quitting; announced = true) {
      const report = await serverBusy().catch(() => null); // no answer means a stuck server: reloading is the cure, not a reason to wait
      if (!report?.reasons.some(reason => !reason.keeps)) break;
      if (!announced) console.log('[dev] 서버 코드가 변경되었습니다. 진행 중인 작업(채팅 턴 등)이 끝나면 서버만 다시 시작합니다');
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  } finally { reloadPending = false; }
  console.log('[dev] 서버 코드가 변경되어 서버만 다시 시작합니다 (터미널 유지)');
  await restartServer();
}
async function restartServer() {
  if (quitting || !mainWindow) return;
  restarting = true;
  try {
    // Leave the old page first: once the new dev server is up, its Vite HMR client reloads the page against the dead origin,
    // which aborts the load below (ERR_ABORTED) and leaves an error page.
    loadGeneration++;
    await mainWindow.loadURL('about:blank').catch(() => {});
    await stopServer(); origin = ''; const url = await startServer();
    // Not awaited: the server is up, so loading the page can no longer fail the restart, and retries must not hold up the queue.
    if (mainWindow) void load(mainWindow, url);
  } finally { restarting = false; }
}
// loadURL rejects whenever the page doesn't finish loading, e.g. ERR_ABORTED (-3) when the page navigates itself meanwhile (Vite's
// reload after a dev server start). For an aborted document load Electron leaves `code` (the description) empty, so no error is
// matched by name: while this server runs, every failure is retried. A newer load, a restart or a dead server ends the retries.
let loadGeneration = 0;
async function load(window, url) {
  const generation = ++loadGeneration;
  const current = () => generation === loadGeneration && !quitting && !window.isDestroyed() && sameOrigin(url);
  for (let attempt = 1; current(); attempt++) {
    try { return await window.loadURL(url); }
    catch (error) {
      if (!current()) return;
      console.warn(`창 불러오기 실패, 다시 시도합니다 (${attempt}): ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, Math.min(250 * attempt, 5000)));
    }
  }
}
// A server that dies on its own is started again instead of closing the app (outside `pnpm dev` its terminals die with it).
// Only a server that keeps dying ends the app.
let serverCrashes = [];
function recoverServer(code) {
  const now = Date.now();
  serverCrashes = [...serverCrashes.filter(time => now - time < 60_000), now];
  if (serverCrashes.length > 3 || !mainWindow) { dialog.showErrorBox('무너에이드', `로컬 서버가 계속 종료됩니다 (exit ${code}).`); app.quit(); return; }
  console.warn(`로컬 서버가 종료되어 다시 시작합니다 (exit ${code})`);
  restartQueue = restartQueue.then(restartServer).catch(error => { dialog.showErrorBox('무너에이드', `서버 재시작 실패: ${error.message}`); app.quit(); });
}

function sameOrigin(target) {
  try { return new URL(target).origin === origin; } catch { return false; }
}

function createWindow(url) {
  const window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 720, minHeight: 480, backgroundColor: background, title: '무너에이드', show: false, icon: iconPath,
    // The web UI's tab bar becomes the title bar; window controls overlay it on Windows.
    titleBarStyle: 'hidden', ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 12, y: 13 } } : { titleBarOverlay: { color: background, symbolColor: '#8b9099', height: 40 } }),
    webPreferences: { preload: path.resolve(import.meta.dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
  });
  // Back after it was closed from outside: nobody asked for a window now, so it does not take the keyboard from what the user is doing.
  window.once('ready-to-show', () => { if (recovery?.recovered) window.showInactive(); else window.show(); });
  // Windows ends the app right after this, without a quit.
  window.on('session-end', () => recovery?.ended({ reason: 'Windows 종료 또는 로그아웃' }));
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//.test(target) && !sameOrigin(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  // Compare parsed origins: a prefix check would let http://127.0.0.1:PORT@evil.example/ through.
  const guard = (event, target) => { if (!sameOrigin(target)) event.preventDefault(); };
  window.webContents.on('will-navigate', guard);
  window.webContents.on('will-redirect', guard);
  // A renderer that crashed (e.g. out of memory with many busy panes) leaves a dead window; the server and its terminals keep
  // running, so load the app again (the session cookie still signs it in). Repeated crashes stop the reloads.
  let rendererCrashes = [];
  window.webContents.on('render-process-gone', (_event, details) => {
    if (quitting || restarting || details.reason === 'clean-exit') return;
    const now = Date.now();
    rendererCrashes = [...rendererCrashes.filter(time => now - time < 60_000), now];
    console.warn(`화면 프로세스 종료 (${details.reason}, exit ${details.exitCode})`);
    if (rendererCrashes.length > 3) { dialog.showErrorBox('무너에이드', `화면 프로세스가 계속 종료됩니다 (${details.reason}). 열린 패널 수를 줄인 뒤 다시 실행하세요.`); return; }
    if (origin && !window.isDestroyed()) void load(window, `${origin}/`);
  });
  mainWindow = window; window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  attention.attach(window);
  // The window's X quits through before-quit, so its question (end, background, cancel) comes while the window is still there to go back to.
  window.on('close', event => { if (!quitting) { event.preventDefault(); app.quit(); } });
  void load(window, url);
}

ipcMain.handle('ade:pick-folder', async (event, options) => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const title = typeof options?.title === 'string' && options.title ? options.title.slice(0, 200) : '프로젝트 폴더 선택';
  const defaultPath = typeof options?.defaultPath === 'string' && options.defaultPath ? options.defaultPath : undefined;
  const result = await dialog.showOpenDialog(owner, { title, defaultPath, properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.on('ade:write-clipboard', (_event, text) => { if (typeof text === 'string' && text.length <= 8 * 1024 * 1024) void Promise.resolve(clipboard.writeText(text)).catch(() => {}); });
// Feedback capture: a PNG of the app's own window, or of a rectangle of it (DIP, window coordinates). Only the app's page in the
// main window may ask, and only for that window: nothing outside MoonerADE is ever captured.
ipcMain.handle('ade:capture', async (event, rect) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window !== mainWindow || !sameOrigin(event.senderFrame?.url ?? '')) throw new Error('허용되지 않은 요청입니다.');
  const [width, height] = window.getContentSize();
  let area;
  if (rect && typeof rect === 'object') {
    const x = Math.max(0, Math.floor(Number(rect.x))), y = Math.max(0, Math.floor(Number(rect.y)));
    const right = Math.min(width, Math.ceil(Number(rect.x) + Number(rect.width))), bottom = Math.min(height, Math.ceil(Number(rect.y) + Number(rect.height)));
    if (![x, y, right, bottom].every(Number.isFinite) || right - x < 1 || bottom - y < 1) throw new Error('캡쳐할 영역이 올바르지 않습니다.');
    area = { x, y, width: right - x, height: bottom - y };
  }
  const image = await window.webContents.capturePage(area);
  if (image.isEmpty()) throw new Error('화면을 캡쳐하지 못했습니다.');
  return new Uint8Array(image.toPNG());
});

// Asks the server what an app restart would cut off (running agent turns, background tasks, commands). The answer is
// { busy, reasons, keepsTerminals, keepsChats, live }; a missing or silent server rejects, which the updater counts as busy instead of guessing idle.
let busyRequests = 0;
function serverBusy() {
  const child = server;
  if (!child) return Promise.resolve({ busy: false, reasons: [] }); // no server, so no terminals either
  if (!child.connected) return Promise.reject(new Error('서버와 연결되어 있지 않습니다'));
  return new Promise((resolve, reject) => {
    const id = ++busyRequests;
    const finish = result => { clearTimeout(timer); child.off('message', onMessage); result instanceof Error ? reject(result) : resolve(result); };
    // The whole report goes on (keepsTerminals, keepsChats, live too): without them every hosted chat turn read as work an update would cut off.
    const onMessage = message => { if (message?.type === 'busy' && message.id === id) { const { type, id: _, ...report } = message; finish(report); } };
    const timer = setTimeout(() => finish(new Error('서버가 작업 상태에 응답하지 않습니다')), 10_000);
    child.on('message', onMessage);
    child.send({ type: 'busy?', id }, error => { if (error) finish(error); });
  });
}
// The page's origin changes with every launch (the server takes a free port), so its localStorage starts empty each time and cannot remember which
// version ran last. The changelog keeps its few values here instead; the page reads and writes them synchronously through the preload (changelogStore).
const changelogFile = path.join(app.getPath('userData'), 'changelog-state.json');
const CHANGELOG_KEYS = new Set(['ade-changelog-seen', 'ade-changelog-viewed', 'ade-changelog-last', 'ade-changelog-from']);
const readChangelogState = () => { try { const value = JSON.parse(fs.readFileSync(changelogFile, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } };
ipcMain.on('ade:changelog-get', (event, key) => { event.returnValue = sameOrigin(event.senderFrame?.url ?? '') && CHANGELOG_KEYS.has(key) ? readChangelogState()[key] ?? null : null; });
ipcMain.on('ade:changelog-set', (event, key, value) => {
  if (sameOrigin(event.senderFrame?.url ?? '') && CHANGELOG_KEYS.has(key) && typeof value === 'string' && value.length <= 100_000) {
    try { fs.writeFileSync(`${changelogFile}.tmp`, JSON.stringify({ ...readChangelogState(), [key]: value })); fs.renameSync(`${changelogFile}.tmp`, changelogFile); }
    catch (error) { console.warn(`변경 내역 상태를 저장하지 못했습니다: ${error.message}`); }
  }
  event.returnValue = null;
});
// Update preferences belong to the desktop process and must survive a change of the local server's origin.
const channelFile = path.join(app.getPath('userData'), 'update-channel.json');
const isCountdownPosition = value => typeof value === 'string' && /^(top|middle|bottom)-(left|center|right)$/.test(value);
// `detect`: look for new versions (a prompt with 지금 업데이트 / 나중에). `auto`: take them without asking (only with `detect`). `beta`: the
// prerelease channel; unset, it follows the version running now, so a beta install keeps getting betas (every release may be a prerelease
// for weeks, and a stable-channel beta would hear only of the older stable version).
const readUpdatePreferences = () => {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(channelFile, 'utf8')); } catch { /* use defaults */ }
  return { beta: typeof saved?.beta === 'boolean' ? saved.beta : isPrerelease(app.getVersion()), detect: saved?.detect !== false, auto: saved?.auto === true,
    countdownPosition: isCountdownPosition(saved?.countdownPosition) ? saved.countdownPosition : 'middle-center' };
};
// A partial change from the settings page or a remote device; anything not understood is left as it was.
const setUpdatePreferences = patch => {
  const next = { ...readUpdatePreferences() };
  for (const key of ['beta', 'detect', 'auto']) if (typeof patch?.[key] === 'boolean') next[key] = patch[key];
  if (isCountdownPosition(patch?.countdownPosition)) next.countdownPosition = patch.countdownPosition;
  fs.writeFileSync(`${channelFile}.tmp`, JSON.stringify(next));
  fs.renameSync(`${channelFile}.tmp`, channelFile);
  clearRemoteStatusCache();
  // Turning detection (or the automatic update) on looks at once rather than at the next 10-minute round.
  if (!dev && next.detect && (patch?.detect === true || patch?.auto === true || typeof patch?.beta === 'boolean')) setTimeout(() => void checkForUpdate(updateTarget()).catch(error => console.warn(`업데이트 확인 실패: ${error.message}`)), 1000);
  return next;
};
const updateTarget = (manual = false) => {
  const { beta, detect, auto } = readUpdatePreferences();
  return { repo: 'Mooner510/mooner-ade', asset: `MoonerADE-${process.platform}-${process.arch}.zip`, window: mainWindow, manual, beta, detect, auto, getBusy: serverBusy,
    getCountdownPosition: () => readUpdatePreferences().countdownPosition, beforeRestart: () => { keepTerminalsOnQuit = true; },
    // A PC reached remotely keeps its previous version unless remote access comes back after the restart (macOS, update-mac.js).
    remoteGuard: () => remoteRunning };
};
const fromMainWindow = event => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame && sameOrigin(event.senderFrame?.url ?? '');
// Tabs that need the user: window title count from the page, taskbar flash and dot (Windows) or Dock badge (macOS) from here.
// What the remote-access plugin asks (`app/activity`) to hold a phone's push while the PC is in use: whether a window has the focus and
// how long ago the person last used the app.
const activity = createActivity({ isFocused: () => BrowserWindow.getAllWindows().some(window => !window.isDestroyed() && window.isFocused()), idleSeconds: () => powerMonitor.getSystemIdleTime() });
app.on('browser-window-blur', () => activity.blurred());
// The page tells that the person looked at a terminal or a chat that had finished or asked something; the plugin drops a held push about it.
ipcMain.on('ade:seen', (event, id) => { if (fromMainWindow(event)) activity.seen(id); });
const attention = setupAttention({ ipcMain, app, nativeImage, getWindow: () => mainWindow, trusted: fromMainWindow });
// Trackpad haptics (macOS): the helper sits in resources/runtime of a packaged build, or comes from the dev launcher (ADE_HAPTIC).
setupHaptic({ ipcMain, spawn, file: process.env.ADE_HAPTIC || path.join(path.dirname(bundledNode), 'haptic'), exists: fs.existsSync, trusted: fromMainWindow });
// A run's artifact dragged out of the scheduler's file list into a browser, a mail window or the Finder (the page asks, startDrag hands the file over).
setupDragOut({ ipcMain, nativeImage, iconPath, trusted: fromMainWindow, home: app.getPath('home') });
ipcMain.handle('ade:move-dropped-files', (event, input) => {
  if (!fromMainWindow(event)) throw new Error('허용되지 않은 요청입니다.');
  const child = server;
  if (!child?.connected) throw new Error('서버와 연결되어 있지 않습니다.');
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const finish = (error, result) => {
      child.off('message', onMessage);
      child.off('disconnect', onDisconnect);
      if (error) reject(error); else resolve(result);
    };
    const onMessage = message => {
      if (message?.type === 'files/drop-result' && message.id === id) finish(null, message.result);
    };
    const onDisconnect = () => finish(new Error('서버와 연결이 끊겼습니다.'));
    child.on('message', onMessage);
    child.once('disconnect', onDisconnect);
    child.send({ type: 'files/drop', id, input }, error => { if (error) finish(error); });
  });
});
ipcMain.handle('ade:app-info', () => ({ version: appVersion, dev }));
// The update's progress, countdown and restart go to the local server too, which tells every window and remote device (`app/update`).
// Download progress moves several times a second: remote devices (often on mobile data) get it at most once a second; every other status at once.
let updateRelayedAt = 0;
onUpdateStatus(state => {
  const now = Date.now();
  if (state?.kind === 'progress' && state.fraction !== null && now - updateRelayedAt < 1000) return;
  updateRelayedAt = now;
  if (server?.connected) server.send({ type: 'app/update-state', state }, () => {});
});
ipcMain.handle('ade:get-update-prefs', () => readUpdatePreferences());
ipcMain.handle('ade:set-update-prefs', (event, patch) => fromMainWindow(event) ? setUpdatePreferences(patch) : readUpdatePreferences());
ipcMain.handle('ade:check-update', event => fromMainWindow(event) && checkForUpdate(updateTarget(true)));
// "따라갈 브랜치" (settings): the branch whose builds the update check takes instead of the releases (empty: the releases; on a pre-beta build that
// is the way back). The status looks up the branch typed. Never from a remote device (the plugin API is frozen).
const branchArg = value => typeof value === 'string' && value.trim() ? value.trim() : 'master';
ipcMain.handle('ade:pre-build-status', (event, branch) => fromMainWindow(event) ? preBuildStatus(updateTarget(), branchArg(branch)).catch(error => ({ state: 'error', version: null, current: app.getVersion(), branch: branchArg(branch), message: error?.message ?? String(error) })) : null);
ipcMain.handle('ade:set-pre-follow', (event, branch) => {
  if (!fromMainWindow(event)) return null;
  const next = setPreFollow(typeof branch === 'string' && branch.trim() ? branch.trim() : null);
  // A changed source is looked at once rather than at the next 10-minute round (only with update detection on, as always).
  if (!dev) setTimeout(() => void checkForUpdate(updateTarget()).catch(error => console.warn(`업데이트 확인 실패: ${error.message}`)), 1000);
  return next;
});
ipcMain.handle('ade:update-status', event => fromMainWindow(event) ? updateStatus() : null);
// A remote device (through the remote-access plugin) checks and installs this app's update without a dialog here (updater.js remoteUpdate).
const remoteAppAction = async (action, input, { apiVersion, pluginId }) => {
  if (action === 'app/update-status') return remoteUpdateStatus(updateTarget());
  // The same update settings as the PC's own settings page (detection, automatic update, beta, countdown position).
  if (action === 'app/update-prefs') return readUpdatePreferences();
  if (action === 'app/update-prefs/set') return setUpdatePreferences(input);
  // Only the remote-access plugin: whether the person is at this PC is not for every plugin to know.
  if (action === 'app/activity') {
    if (pluginId !== 'mooner-remote') throw Object.assign(new Error('이 플러그인에서는 쓸 수 없는 요청입니다.'), { code: 'UNSUPPORTED' });
    return activity.snapshot();
  }
  if (action === 'app/update') {
    if (quitting) throw Object.assign(new Error('앱이 종료되는 중입니다.'), { code: 'UPDATING' });
    if (process.platform === 'darwin' && pluginId !== 'mooner-remote') throw Object.assign(new Error('이 플러그인에서는 원격 재시작을 확인할 수 없습니다.'), { code: 'UNSUPPORTED' });
    return remoteUpdate(updateTarget(), { apiVersion, force: input.force === true });
  }
  // Not in the plugin API's request list (apps/plugin-api/v1/workspace-requests.json is frozen, so no remote device can send it): the built-in ADE
  // control plugin lets an agent restart the app without a window to click. Terminals and chats are kept (the same path as an update restart);
  // work a restart would cut off is reported back instead of being cut off.
  if (action === 'app/restart') {
    if (pluginId !== 'ade-control') throw Object.assign(new Error('이 플러그인에서는 쓸 수 없는 요청입니다.'), { code: 'UNSUPPORTED' });
    if (quitting) throw Object.assign(new Error('앱이 종료되는 중입니다.'), { code: 'UPDATING' });
    if (dev) throw Object.assign(new Error('--dev로 실행한 앱은 다시 시작할 수 없습니다.'), { code: 'UNSUPPORTED' });
    const report = await serverBusy().then(normalizeReport, error => unknownReport(error instanceof Error ? error.message : String(error)));
    if (report.busy) return { busy: true, reasons: describeReasons(report.reasons) };
    keepTerminalsOnQuit = true;
    // A moment before the quit, so the answer reaches the agent before its tool server goes down with the app.
    setTimeout(restartApp, 1500);
    return { busy: false, restarting: true };
  }
  throw Object.assign(new Error('이 MoonerADE에서는 쓸 수 없는 요청입니다.'), { code: 'UNSUPPORTED' });
};
ipcMain.handle('ade:skip-restart-countdown', event => fromMainWindow(event) && !quitting && skipRestartCountdown());
ipcMain.handle('ade:apply-downloaded-update', event => fromMainWindow(event) && !quitting && applyDownloadedUpdate(updateTarget()));

function installMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(dev ? Menu.buildFromTemplate([{ label: 'Dev', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }] }]) : null);
    return;
  }
  // macOS needs a menu for copy/paste and quit shortcuts.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] }, { role: 'windowMenu' }]));
}

if (storageCheck) {
  // The signed update candidate probes the current plugin data without opening a window or taking over the profile.
  // A freshly unpacked bundle can be slow for macOS to check, so a read that got no answer (or a "no" that may be that) is tried
  // again before the update is refused: three tries, three seconds apart (updater.js waits long enough for all of them).
  app.whenReady().then(async () => {
    const sealed = fs.readFileSync(process.argv[2]);
    for (let attempt = 1; ; attempt++) {
      try {
        const saved = JSON.parse(secureStorage.decryptString(sealed));
        app.exit(saved?.version === 1 ? 0 : 1);
        return;
      } catch {
        if (attempt >= 3 || secureStorage.failure !== 'KEYCHAIN_BUSY') { app.exit(1); return; }
        secureStorage.reset?.();
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
    }
  }).catch(() => app.exit(1));
} else if (repairKeychain) {
  // An operator explicitly starts the repair locally. Normal starts and updates cannot request this grant.
  app.whenReady().then(() => {
    try {
      app.dock?.hide();   // a helper process of the running app, not a second app in the Dock
      if (!secureStorage.repair) throw new Error('키체인 도우미가 없는 빌드입니다.');
      secureStorage.repair();
      console.log('키체인 접근을 확인했습니다.');
      app.exit(0);
    } catch (error) {
      console.error(`키체인 접근을 복구하지 못했습니다: ${error.message}`);
      app.exit(1);
    }
  });
} else if (leavingConsole) {
  // Nothing to start: the copy that is off the console takes over, and takes the single-instance lock itself.
} else if (!app.requestSingleInstanceLock()) {
  console.error('무너에이드가 이미 실행 중입니다. 실행 중인 창을 앞으로 가져오고 종료합니다. (완전히 끄려면 앱을 종료한 뒤 다시 실행하세요)');
  app.quit();
} else {
  app.on('second-instance', () => { const window = mainWindow ?? BrowserWindow.getAllWindows()[0]; if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
  app.whenReady().then(async () => {
    const loginStart = setupLoginStart({ app, ipcMain, userData: app.getPath('userData'), installed: packaged && !dev && !isolated, trusted: fromMainWindow, onChange: () => recovery?.sync() });
    if (process.platform === 'win32' && packaged && !dev) {
      // An isolated copy only when asked (ADE_RECOVERY=1): a test that ends its copy does not expect it back. The desktop passes on neither the
      // environment such a copy needs nor arguments, so those starts go without it.
      recovery = setupRecovery({ userData: app.getPath('userData'), node: bundledNode, version: appVersion, direct: isolated || process.argv.length > 1,
        wanted: () => isolated ? process.env.ADE_RECOVERY === '1' : loginStart.wanted() });
      recovery.sync();
    }
    installMenu();
    if (process.platform === 'darwin') app.dock?.setIcon(iconPath);
    try {
      // First, so plugins learn which Node terminals use. A host that cannot start leaves terminals in the server process, as they
      // used to be: nothing is kept through a restart then.
      await ensurePtyHost().catch(error => console.warn(`pty-host 없이 시작합니다: ${error.message}`));
      // Needs the app to be ready (safeStorage). Off unless turned on and each plugin approved; a plugin setup that fails leaves plugins off, never the app.
      const systemCa = setupSystemCa({ trusted: event => sameOrigin(event.senderFrame?.url ?? ''), userData: app.getPath('userData'), nodeBinary, getWindow: () => mainWindow, restart: restartApp });
      systemCaEnabled = systemCa.enabled;
      try { plugins = setupPlugins({ systemCa: systemCa.enabled, userData: app.getPath('userData'), nodeBinary, terminalNode: ptyHostInfo?.node ?? nodeBinary, version: appVersion, getServer: () => server, getWindow: () => mainWindow, trusted: event => sameOrigin(event.senderFrame?.url ?? ''), appActions: remoteAppAction, secureStorage,
        onRemoteHealth: online => { remoteRunning = online; if (updateWork && remoteOnline !== online) { remoteOnline = online; checkRemoteRestart(); } },
        // The PCs this app is connected to (remote.js) that the agent bus may reach; `remote` is made after the plugins, so it is looked up when asked.
        remoteLinks: { list: () => remote?.busLinks() ?? [], call: (hostId, action, input) => remote ? remote.busCall(hostId, action, input) : Promise.reject(Object.assign(new Error('원격 접속을 쓸 수 없습니다.'), { code: 'NOT_CONNECTED' })),
          states: () => remote?.busStates() ?? [], retry: hostId => remote?.busRetry(hostId), keep: hostId => remote?.busKeep(hostId, true) },
        circle: { link: message => remote?.circle.link(message), hosts: (hosts, gone) => remote?.circle.hosts(hosts, gone), card: () => remote?.circle.card() ?? null, sibling: async input => await remote?.sibling(input) ?? null } }); }
      catch (error) { console.warn(`플러그인을 불러오지 못했습니다: ${error.message}`); }
      // "다른 PC에 접속": nothing starts until the user opens it (the sealed store is read then, not at startup), except the links to the PCs paired
      // for message only: those come up by themselves, and only when a plain marker file says there is one (remote-peer-links.js).
      try { remote = setupRemote({ userData: app.getPath('userData'), getWindow: () => mainWindow, trusted: event => sameOrigin(event.senderFrame?.url ?? ''), iconPath, background, ownHostId: () => plugins?.remoteHostId() ?? null, secureStorage,
        onPeer: (peer, action, input) => plugins ? plugins.peerIn(peer, action, input) : Promise.reject(Object.assign(new Error('플러그인을 쓸 수 없습니다.'), { code: 'BUS_OFF' })), onLinks: () => plugins?.linksChanged(),
        askSibling: async input => await plugins?.sibling(input) ?? null, onCircle: () => plugins?.circleChanged() }); }
      catch (error) { console.warn(`원격 접속 클라이언트를 준비하지 못했습니다: ${error.message}`); }
      for (const event of ['resume', 'unlock-screen']) powerMonitor.on(event, () => remote?.wake());
      try { remote?.startPeerLinks(); } catch (error) { console.warn(`메시지 전용 PC 연결을 시작하지 못했습니다: ${error.message}`); }
      createWindow(await startServer());
      checkRemoteRestart();
      if (ptyNotice) void dialog.showMessageBox(mainWindow, { type: 'warning', buttons: ['확인'], title: '무너에이드', message: ptyNotice });
      // Windows + NVIDIA: RTX HDR holds every frame ~49 ms unless the driver has a profile for this executable (nvidia-rtx-hdr.js).
      void watchRtxHdr({ app, dialog, getWindow: () => mainWindow, userData: app.getPath('userData'), restart: restartApp });
      if (dev) watchServerSources();
      else {
        // Once shortly after start, then every 10 minutes for an app that stays open for days.
        sweepStaleUpdates();
        const background = () => checkForUpdate(updateTarget()).catch(error => console.warn(`업데이트 확인 실패: ${error.message}`));
        setTimeout(background, 5000); setInterval(background, UPDATE_CHECK_INTERVAL_MS).unref();
      }
    }
    catch (error) { dialog.showErrorBox('무너에이드', error instanceof Error ? error.message : String(error)); app.quit(); }
  });
  app.on('child-process-gone', (_event, details) => { if (details.type === 'GPU') console.warn(`GPU 프로세스 종료 (${details.reason}, exit ${details.exitCode})`); });
  app.on('window-all-closed', () => app.quit());
  app.on('quit', () => {
    // Before anything that could fail: without it the watcher takes this for an end nobody asked for.
    if (recovery && !recovery.ended({ restart: restartOnQuit }) && restartOnQuit) app.relaunch();
    try { discardPendingUpdate(); } catch (error) { console.warn(`받아 둔 업데이트를 정리하지 못했습니다: ${error.message}`); }
    plugins?.close(); remote?.close();
  });
  let asking = false;
  const quitNow = () => {
    quitting = true;
    // Linger is set before the server lets go of the terminals; shutdown after it has saved the sessions it reads from them.
    const steps = keepTerminalsOnQuit ? [releasePtyHost, () => stopServer({ clearChatText: leftInBackground, quit: true })] : [() => stopServer({ keep: false, quit: true }), releasePtyHost];
    void steps.reduce((chain, step) => chain.then(step).catch(error => console.warn(error.message)), Promise.resolve()).finally(() => app.quit());
  };
  // Quitting with terminals or chat agents running asks whether to end them or leave them running in the pty-host (the background), where the
  // next start takes them over. An immediate update restart already set keepTerminalsOnQuit, so it skips this. A server that does not answer
  // is not a reason to hold the quit.
  async function confirmQuit() {
    if (keepTerminalsOnQuit) return true;
    const report = await serverBusy().catch(() => null), live = report?.live;
    if (!live?.terminals && !live?.chats && !live?.services) return true;
    const canKeep = Boolean(ptyHostInfo && report.keepsTerminals), chatsStop = live.chats > 0 && !report.keepsChats;
    const open = [live.terminals && `터미널 ${live.terminals}개`, live.chats && `채팅 ${live.chats}개${live.answering ? `(응답 중 ${live.answering}개)` : ''}`].filter(Boolean).join('와 ');
    // With an update waiting, quitting installs it and starts the app again (terminals stay), so the question says that instead of "종료".
    const { detail, buttons } = quitPrompt({ open, services: live.services ?? 0, canKeep, chatsStop, lingerForever: Boolean(ptyHostInfo?.features?.includes('linger-forever')), stagedVersion: stagedUpdateVersion() });
    const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const { response } = await dialog.showMessageBox(...(window ? [window] : []), { type: 'question', buttons, defaultId: buttons.length - 1, cancelId: buttons.length - 1, title: '무너에이드', message: '무너에이드를 종료할까요?', detail });
    if (buttons[response] === QUIT_CANCEL) return false;
    if (buttons[response] === QUIT_KEEP) { keepTerminalsOnQuit = true; leftInBackground = true; }
    return true;
  }
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault();
    if (updateRestartPending()) return;
    // An explicit restart already got its answer, even if a normal quit was being confirmed in the meantime.
    if (keepTerminalsOnQuit && !leftInBackground) { quitNow(); return; }
    if (asking) return;
    asking = true;
    void confirmQuit().catch(() => true).then(async go => {
      if (!go) restartOnQuit = false;
      if (quitting || !go || updateRestartPending()) return;
      // Left in the background, the app must not come back on its own: a downloaded update waits for a plain quit.
      // The update's helper starts the app itself, after it has replaced the files.
      try { if (!leftInBackground && await applyStagedUpdate(mainWindow)) { keepTerminalsOnQuit = true; restartOnQuit = false; } }
      catch (error) { dialog.showErrorBox('업데이트', `설치를 시작하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`); return; }
      quitNow();
    }).finally(() => { asking = false; });
  });
}
