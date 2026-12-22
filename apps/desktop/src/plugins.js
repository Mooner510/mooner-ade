// Plugins in the main process: the sealed settings, native dialogs, one Node process per approved plugin, and what the
// plugins add to new terminals (sent to the server child as `plugins/terminal`). The page can only read the state and start
// steps; turning plugins on, approving one and installing a zip are confirmed in native dialogs (see plugin-core.js and
// docs/PLUGINS.md). A .zip dropped directly into the plugin folder starts the install dialog.
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, Notification, powerMonitor, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readSystemClipboard, writeSystemClipboard } from './clipboard-share.js';
import { createClipboardSync, watchClipboard } from './clipboard-sync.js';
import { createDevWatchers, createPluginManager, createPluginStore, createZipExtractor, orchestratorMade, probeMcpHttp, probeMcpTools, scanPlugins } from './plugin-core.js';
import { createBuiltinUpdates } from './builtin-updates.js';
import { pluginApi } from '../../plugin-api/active.js';
import { createSharedHost } from './builtin-host.js';
import { createHubClient } from './hub-client.js';
import { createCredentialCache, createGithub, githubClientId, machineAccounts, machineToken } from './plugin-updates.js';
import { localServerEnv, serverDataRoot } from './server-env.js';

// `terminalNode` runs what plugins add to terminals (their CLIs, agents' MCP servers). Terminals outlive the app across an update, so
// it is the pty-host's copy of Node in the data folder: one in the install folder would be locked while the update replaces it.
// `appActions(action, input, from)` answers the workspace requests MoonerADE itself handles (app/update*, for a remote device; plugin-core.js).
export function setupPlugins({ userData, nodeBinary, terminalNode = nodeBinary, version, getServer, getWindow, trusted, systemCa = () => false, appActions, secureStorage, onRemoteHealth, remoteLinks = null }) {
  // The plugins that ship with the app (apps/desktop/builtin-plugins): no approval, only their own on/off.
  const builtinDir = process.env.ADE_BUILTIN_PLUGINS_DIR || path.join(import.meta.dirname, '..', 'builtin-plugins');
  const dir = process.env.ADE_PLUGINS_DIR || path.join(userData, 'plugins'), stagingRoot = path.join(userData, 'plugin-staging');
  fs.mkdirSync(dir, { recursive: true });
  // Left over from an install the app did not finish.
  try { fs.rmSync(stagingRoot, { recursive: true, force: true }); } catch (failure) { console.warn(`플러그인 임시 폴더를 지우지 못했습니다: ${failure.message}`); }
  const store = createPluginStore({ file: path.join(userData, 'plugins.bin'), crypto: secureStorage });
  let terminal = { node: terminalNode, plugins: [] }, error = null;
  const storageError = () => store.problem === 'unavailable' ? (secureStorage?.failure === 'KEYCHAIN_LOCKED' ? '로그인 키체인이 잠겨 있어 저장된 승인이 필요한 플러그인을 시작하지 못했습니다. Mac의 잠금을 풀면 자동으로 다시 시작합니다.'
      : secureStorage?.failure === 'KEYCHAIN_APPROVAL' ? '키체인 접근을 허용해야 저장된 승인이 필요한 플러그인을 시작할 수 있습니다. 나타나는 안내에서 허용해 주세요.'
      : secureStorage?.failure === 'KEYCHAIN_BUSY' ? '키체인 응답을 기다리는 중이라 저장된 승인이 필요한 플러그인을 아직 시작하지 못했습니다. 자동으로 다시 시도합니다.'
      : '보안 저장소를 열 수 없어 저장된 승인이 필요한 플러그인을 시작하지 못했습니다.')
    : store.problem === 'unreadable' ? '저장된 플러그인 설정을 열 수 없습니다.' : null;

  // Each try asks the Keychain (a helper process on macOS), so while it stays locked the tries thin out: 30 seconds, then doubling up to
  // 10 minutes. Unlocking the screen, waking the PC or coming back to the window tries at once, since that is when it usually opens.
  const RETRY_FIRST_MS = 30_000, RETRY_MAX_MS = 10 * 60_000;
  let retryDelay = RETRY_FIRST_MS, retryTimer = null, triedAt = 0;
  const retryStorage = () => {
    triedAt = Date.now();
    try { if (store.retryUnavailable()) { manager.rescan(); manager.storageRecovered(); devWatchers.sync(); } }
    catch (failure) { console.warn(`보안 저장소를 다시 읽지 못했습니다: ${failure.message}`); }
  };
  const scheduleRetry = () => {
    clearTimeout(retryTimer); retryTimer = null;
    if (store.problem !== 'unavailable') { retryDelay = RETRY_FIRST_MS; return; }
    retryTimer = setTimeout(() => { retryStorage(); retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS); scheduleRetry(); }, retryDelay);
    retryTimer.unref?.();
  };
  // A window can gain focus many times a minute: at most one try per 30 seconds from here.
  const retryNow = () => { if (store.problem !== 'unavailable' || Date.now() - triedAt < RETRY_FIRST_MS) return; retryDelay = RETRY_FIRST_MS; retryStorage(); scheduleRetry(); };
  // The status-bar clipboard menu's auto-detect (clipboard-sync.js) follows whether the remote plugin runs and has a device connected (an older plugin that does not say keeps it on); `sync` is made once the manager exists.
  let sync = null, remoteRunning = false;
  const publish = snapshot => {
    const remote = snapshot.plugins.find(plugin => plugin.id === 'mooner-remote');
    remoteRunning = remote?.state === 'running';
    // The clipboard watcher never keeps the window and the remote health from hearing about the change.
    try { sync?.refresh(); } catch (failure) { console.warn(`클립보드 자동 감지를 갱신하지 못했습니다: ${failure.message}`); }
    if (store.problem === 'unavailable' && !retryTimer) scheduleRetry();
    onRemoteHealth?.(remoteRunning && remote.view?.status?.tone === 'ok');
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send('ade:plugins-state', { ...snapshot, error: error ?? storageError() });
  };
  // Whether feedback can be submitted (a running plugin that declared `feedback` and is signed in); the server shows it in the feedback inbox.
  let feedback = null;
  const pushFeedback = () => { const child = getServer(); if (child?.connected && feedback) child.send({ type: 'feedback/status', status: feedback }); };
  const push = () => { const child = getServer(); if (child?.connected) child.send({ type: 'plugins/terminal', config: terminal }); pushFeedback(); };
  const toServer = message => { const child = getServer(); if (!child?.connected) return false; child.send(message); return true; };
  // A click brings the window forward: on the chat the notice is about (`chat`, set when the plugin knows which chat asked), else on the plugins page.
  // `level: 'attention'` is something the person must act on: a warning mark in the title, a notice that stays, and a red mark on that chat in the window.
  // Shown ones are kept referenced, or the click handler can be collected.
  const shown = new Set();
  const toWindow = (channel, value) => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return null;
    window.webContents.send(channel, value);
    return window;
  };
  function notify({ title, body, chat, projectId, level }) {
    if (!Notification.isSupported()) return;
    const warn = level === 'attention';
    const notification = new Notification({ title: warn ? `⚠ ${title}` : title, body, ...warn && { subtitle: '확인이 필요합니다', urgency: 'critical', timeoutType: 'never' } });
    shown.add(notification);
    notification.on('close', () => shown.delete(notification));
    notification.on('click', () => {
      shown.delete(notification);
      const window = getWindow();
      if (!window || window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show(); window.focus();
      if (chat) window.webContents.send('ade:plugins-open-chat', { chat, ...projectId && { projectId } });
      else window.webContents.send('ade:plugins-open');
    });
    notification.show();
    if (chat && warn) toWindow('ade:plugins-notice', { chat, ...projectId && { projectId }, level });
  }
  async function ask(options) {
    const window = getWindow();
    window?.show(); window?.focus();
    const result = window ? await dialog.showMessageBox(window, { noLink: true, ...options }) : await dialog.showMessageBox({ noLink: true, ...options });
    return result.response;
  }
  // The plugin gets the user's environment, minus what only the app's own processes should see.
  const hostEnv = () => {
    // Settings > 정보 (see system-ca.js): the same switch the app process and the local server use for Hub. It wins over a value inherited from the shell.
    const env = { ...localServerEnv(process.env, systemCa()), ADE_PLUGIN: '1' };
    for (const name of Object.keys(env)) if (/^(ADE_PTY_|ADE_DEV$|ELECTRON_)/.test(name)) delete env[name];
    return env;
  };
  function launch(id, cwd, main) {
    const child = spawn(nodeBinary, [main], { cwd, env: hostEnv(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    const prefix = chunk => String(chunk).split(/\r?\n/).filter(Boolean).map(line => `[plugin ${id}] ${line.slice(0, 2000)}`).join('\n');
    child.stdout.on('data', chunk => console.log(prefix(chunk)));
    child.stderr.on('data', chunk => console.warn(prefix(chunk)));
    return child;
  }
  // The built-ins share one process (builtin-host.js); a plugin the user installed always gets its own.
  const builtins = createSharedHost({ launch: () => launch('builtin', builtinDir, path.join(builtinDir, 'shared-host.mjs')) });
  function spawnHost({ id, dir: cwd, main, builtin }) {
    return builtin ? builtins.spawn({ id, main }) : launch(id, cwd, main);
  }

  // The plugin's MCP server is listed with what an agent in an ADE terminal would run it with: the terminal's Node and the
  // plugin's terminal variables on top of the user's environment.
  const probeMcp = ({ command, args, cwd, env, http }) => http ? probeMcpHttp(http) : probeMcpTools({ command, args, cwd, env: { ...hostEnv(), ...env, ADE_PLUGIN_NODE: terminalNode }, clientVersion: version });
  // Plugin updates from GitHub releases. The connected account comes first, then the selected gh account (git if gh is absent), then
  // none (public repositories). ADE_PLUGIN_UPDATE_TEST_API points it at a fake GitHub on this machine for the tests; then
  // this PC's own login is never used.
  const testApi = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(process.env.ADE_PLUGIN_UPDATE_TEST_API ?? '') ? process.env.ADE_PLUGIN_UPDATE_TEST_API : null;
  // `gh auth token` is a process: one lookup at a time, kept for ten minutes (a 401 drops it), per selected account.
  const machineCredential = createCredentialCache(account => machineToken({ account: account || null }));
  const github = createGithub({
    ...(testApi && { api: testApi, web: testApi }),
    credential: Object.assign(async () => store.state.github ? { token: store.state.github.token, via: 'ade' } : testApi ? null : machineCredential(store.state.ghAccount ?? ''), { reset: machineCredential.reset })
  });
  // MoonerADE Hub (hub-client.js): the plugin market and the updates of plugins whose plugin.json says `source.hub`. Its address is
  // ADE_HUB_URL or the default Hub, never something a plugin names.
  const hub = createHubClient({ store });
  // Only GitHub's own pages and the Hub's sign-in page are opened from here.
  const openExternal = url => { if (/^https:\/\/github\.com\//.test(url) || (hub.url && url.startsWith(`${hub.url}/enroll`))) void shell.openExternal(url); };
  const firstCheckMs = Number(process.env.ADE_PLUGIN_UPDATE_TEST_FIRST_MS);
  // The built-ins can be replaced by a newer copy from the public release repository (builtin-updates.js), in the installed app only: a checkout run from
  // source keeps the plugin code it has (and asks nobody). `ADE_BUILTIN_UPDATES=off` stops it there too; `ADE_BUILTIN_UPDATES_URL` points it at a site on this
  // PC (tests, development) and nowhere else, and turns it on in a checkout.
  const builtinSite = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{2,5}$/.test(process.env.ADE_BUILTIN_UPDATES_URL ?? '') ? { web: process.env.ADE_BUILTIN_UPDATES_URL } : {};
  const builtinUpdates = process.env.ADE_BUILTIN_UPDATES !== 'off' && (app.isPackaged || builtinSite.web) ? createBuiltinUpdates({
    dir: path.join(userData, 'builtin-updates'), seedDir: builtinDir, extractZip: createZipExtractor(),
    inspect: parent => scanPlugins(parent, { builtin: true, seen: new Set(), registry: pluginApi }), supported: apiVersion => Boolean(pluginApi.get(apiVersion)),
    onChange: () => manager.refresh(), ...builtinSite
  }) : null;
  const manager = createPluginManager({
    dir, builtinDir, builtinUpdates, dataRoot: path.join(userData, 'plugin-data'), stagingRoot, store, spawnHost, ask, nodeBinary, terminalNode, appVersion: version,
    // Orchestrator V1 (docs/ORCHESTRATOR.md "V1 동결"): on at first only on a device that ever made an orchestrator.
    builtinFirst: { orchestrator: () => orchestratorMade(serverDataRoot()) },
    // A console tab's output goes to the window, never to the local server. A remote device with a console tab open gets it from the remote-access
    // plugin (plugin-core.js toRemoteConsole), never through the server either.
    onConsole: event => { const window = getWindow(); if (window && !window.isDestroyed()) window.webContents.send('ade:plugins-console', event); },
    onChange: publish, onTerminal: config => { terminal = config; push(); }, onFeedback: status => { feedback = status; pushFeedback(); },
    // A paired device sent its clipboard. It is written here and the window is told only who sent it, never the contents.
    onClipboard: async message => {
      if (!await writeSystemClipboard(clipboard, nativeImage, message?.clip, ClipboardItem)) return;
      void sync?.wrote();
      const from = typeof message?.from?.name === 'string' ? message.from.name.slice(0, 80) : '';
      const window = getWindow();
      if (window && !window.isDestroyed()) window.webContents.send('ade:clipboard-received', { from, kind: message.clip.kind === 'image' ? 'image' : 'text' });
    },
    toServer, notify, probeMcp, remoteLinks,
    github, hub, clientId: githubClientId(), openExternal, ...appActions && { appActions },
    probeCredential: async () => {
      if (testApi) return null;
      const accounts = await machineAccounts();
      const found = accounts.ghAvailable ? null : await machineToken();
      return { ...accounts, via: found?.via ?? null };
    },
    ...(testApi && firstCheckMs > 0 && { firstCheckMs })
  });

  // Nothing is copied while the screen is locked or the PC sleeps: the clipboard is not read then.
  let awake = true;
  const wake = on => () => { awake = on; sync?.refresh(); };
  for (const event of ['lock-screen', 'suspend']) powerMonitor.on(event, wake(false));
  for (const event of ['unlock-screen', 'resume']) powerMonitor.on(event, wake(true));
  sync = createClipboardSync({
    clipboard, file: path.join(userData, 'clipboard-share.json'), hostRunning: () => watchClipboard(remoteRunning && awake, manager.remoteDevices()),
    send: clip => manager.sendClipboard(clip, ''), stage: item => manager.stageClipboard(item),
    onState: state => { const window = getWindow(); if (window && !window.isDestroyed()) window.webContents.send('ade:clipboard-sync', state); }
  });
  const installPickedZip = file => manager.installZip(String(file), { picked: true });
  const handlers = {
    state: () => ({ ...manager.snapshot(), error }),
    setEnabled: value => manager.setEnabled(value === true),
    setBuiltin: (id, on) => manager.setBuiltin(String(id), on === true),
    rescan: () => manager.rescan(),
    approve: folder => manager.approve(String(folder)),
    revoke: (id, options) => manager.revoke(String(id), { forget: options?.forget === true }),
    restart: id => manager.restart(String(id)),
    revertBuiltin: id => manager.revertBuiltin(String(id)),
    console: (id, request) => { manager.consoleRequest(String(id), request); return {}; },
    action: (id, action, values, item) => manager.action(String(id), String(action), values, typeof item === 'string' ? item : undefined),
    // The status-bar clipboard menu: what is copied now, and sending it to a connected device (or all of them).
    readClipboard: async () => ({ clip: await readSystemClipboard(clipboard) }),
    sendClipboard: (clip, deviceId) => manager.sendClipboard(clip, deviceId),
    // Auto-detect and send-at-once: the two switches, and what is ready for a device (a preview only, never the clip).
    clipboardSync: () => sync.state(),
    setClipboardSync: patch => sync.setSettings(patch),
    setMcp: (id, change) => manager.setMcp(String(id), { ...(typeof change?.tool === 'string' && { tool: change.tool }), enabled: change?.enabled === true, ...(typeof change?.autoApprove === 'boolean' && { autoApprove: change.autoApprove }) }),
    refreshTools: id => manager.refreshTools(String(id)),
    openFolder: async () => { const failure = await shell.openPath(dir); if (failure) throw new Error(failure); return manager.snapshot(); },
    installZip: installPickedZip,
    checkUpdates: id => manager.checkUpdates(typeof id === 'string' ? id : undefined),
    installUpdate: (id, expected) => manager.installUpdate(String(id), { expected }),
    setUpdateMode: mode => manager.setUpdateMode(String(mode)),
    connectGithub: token => manager.connectGithub(typeof token === 'string' ? token : ''),
    disconnectGithub: () => manager.disconnectGithub(),
    signInGithub: () => manager.signInGithub(),
    cancelSignIn: () => manager.cancelSignIn(),
    probeGithub: () => manager.probeGithub(),
    selectGithubAccount: login => manager.selectGithubAccount(typeof login === 'string' ? login : ''),
    // MoonerADE Hub: sign in with the browser, the market list, installing from it.
    signInHub: () => manager.signInHub(),
    cancelHubSignIn: () => manager.cancelHubSignIn(),
    signOutHub: () => manager.signOutHub(),
    hubCatalog: options => manager.hubCatalog({ force: options?.force === true }),
    hubInstall: (id, expected) => manager.installFromHub(String(id), expected),
    // The Hub-only release notes for the changelog window; nothing when signed out or the Hub does not answer (the window just shows the public notes).
    hubNotes: async () => {
      try { return { signedIn: true, notes: await hub.notes(version) }; }
      catch (failure) { return failure?.code === 'NOT_SIGNED_IN' ? { signedIn: false, notes: [] } : { signedIn: true, failed: true, notes: [] }; }
    },
    usageSync: async body => {
      try {
        const localId = typeof body?.localId === 'string' ? body.localId : '';
        if (body?.op === 'pull') return await hub.pullUsage({ localId, since: body?.since && typeof body.since === 'object' ? body.since : {}, after: body?.after && typeof body.after === 'object' ? body.after : {} });
        return await hub.pushUsage({ localId, name: typeof body?.name === 'string' ? body.name : '', platform: typeof body?.platform === 'string' ? body.platform : '', records: Array.isArray(body?.records) ? body.records : [] });
      } catch (failure) {
        if (failure?.code === 'NOT_SIGNED_IN') return { signedIn: false, batches: [] };
        return { signedIn: true, failed: true };
      }
    },
    // Where a personal access token is made (read-only access to chosen repositories).
    openTokenPage: async () => { openExternal('https://github.com/settings/personal-access-tokens/new'); return manager.snapshot(); },
    // A development folder: picked here (a native folder dialog), then approved once in manager.approveDev's dialog.
    addDev: async () => {
      const window = getWindow(), options = { title: '개발 중인 플러그인 폴더 선택', properties: ['openDirectory'] };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths[0]) return manager.snapshot();
      return manager.approveDev(result.filePaths[0]);
    },
    reloadDev: id => manager.reloadDev(String(id)),
    pickZip: async () => {
      const window = getWindow(), options = { title: '플러그인 zip 선택', properties: ['openFile'], filters: [{ name: '플러그인 zip', extensions: ['zip'] }] };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths[0]) return manager.snapshot();
      return installPickedZip(result.filePaths[0]);
    }
  };
  // Zips found in the plugin folder go through the same dialog, one after another. A failure is shown once and not retried
  // for the same file.
  function installDropped() {
    for (const file of manager.droppedZips()) {
      manager.installZip(file).then(result => { if (result.message) { error = null; publish(result); } }, failure => {
        error = failure.message; publish(manager.snapshot());
        void ask({ type: 'error', title: '플러그인 설치', message: '플러그인을 설치하지 못했습니다.', detail: `${path.basename(file)}\n\n${failure.message}`, buttons: ['확인'], defaultId: 0, cancelId: 0 }).catch(() => {});
      });
    }
  }
  // Only the app's own page in the app's own window may call these.
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle(`ade:plugins:${name}`, async (event, ...args) => {
    if (BrowserWindow.fromWebContents(event.sender) !== getWindow() || !trusted(event)) throw new Error('허용되지 않은 요청입니다.');
    try { const result = await handler(...args); error = null; devWatchers.sync(); return { ...result, error: storageError() }; }
    catch (failure) {
      error = failure.message; publish(manager.snapshot());
      // Something the user did failed because the keychain was not approved: offer the one-time approval again (it never repeats on its own).
      if (failure?.code === 'ENCRYPTION_UNAVAILABLE') secureStorage?.requestApproval?.();
      throw failure;
    }
  });

  // Development folders (approveDev) restart as soon as they are edited.
  const devWatchers = createDevWatchers({ manager });
  store.load();
  try { manager.rescan(); } catch (failure) { error = failure.message; }
  devWatchers.sync();
  installDropped();
  manager.startUpdates();
  builtinUpdates?.start(testApi && firstCheckMs > 0 ? { firstMs: firstCheckMs } : {});
  // The login keychain can unlock after ADE has already started. Reconcile the
  // stored approvals again so the remote host can come back without a restart.
  scheduleRetry();
  for (const event of ['unlock-screen', 'resume']) powerMonitor.on(event, retryNow);
  app.on('browser-window-focus', retryNow);
  // Files dropped in, updated or edited show up (and an edited plugin stops) without a restart.
  let timer = null;
  try {
    const watcher = fs.watch(dir, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => { try { manager.rescan(); } catch (failure) { console.warn(`플러그인 폴더를 다시 읽지 못했습니다: ${failure.message}`); } installDropped(); }, 500);
    });
    watcher.on('error', failure => { watcher.close(); console.warn(`플러그인 폴더 감시 오류: ${failure.message}`); });
  } catch (failure) { console.warn(`플러그인 폴더를 감시할 수 없습니다: ${failure.message}`); }

  return {
    // Called for every server process the app starts, once it is listening: a new server has none of the old sessions.
    push: () => { push(); manager.serverReset(); },
    // Whether the built-in Orchestrator V1 is on, for a server about to start (main.js startServer: it starts the mode's work only then).
    orchestratorOn: () => manager.snapshot().plugins.some(plugin => plugin.id === 'orchestrator' && plugin.builtin && plugin.builtinEnabled),
    // The agent bus across PCs (plugin-core.js): what a connected PC asks of this one, and the set of connected PCs having changed.
    peerIn: (peer, action, input) => manager.peerIn(peer, action, input),
    linksChanged: () => manager.linksChanged(),
    // Workspace session traffic from the server for a plugin host.
    fromServer: message => manager.fromServer(message),
    // A feedback submission from the server: { meta, images:[{path, mime}] } -> { ok, issueNumber?, error? }.
    submitFeedback: ({ meta, images }) => manager.submitFeedback({ meta, images }),
    queryFeedbackStatus: ({ keys, have }) => manager.queryFeedbackStatus({ keys, have }),
    // The Hub id this PC's remote-access plugin is registered under (null when it was never set up here), read from its sealed data.
    remoteHostId: () => { try { const id = JSON.parse(store.state.data['mooner-remote'] ?? 'null')?.hostId; return typeof id === 'string' && /^[\w-]{1,64}$/.test(id) ? id : null; } catch { return null; } },
    // Right after the one-time Keychain approval, so the saved plugins come back without waiting for the next 30 s round.
    retryStorage,
    close: () => { clearTimeout(retryTimer); sync.close(); devWatchers.close(); builtinUpdates?.stop(); manager.close(); }
  };
}
