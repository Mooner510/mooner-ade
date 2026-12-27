// "다른 PC에 접속": this app as the client of another PC's ADE (docs/REMOTE_UI.md). The pieces are free of Electron (remote-link.js: Hub
// session, pairing, the encrypted link; remote-ui-proxy.js: the other PC's page; remote-bridge.js: the page's messages); this file is the
// Electron part: the sealed store, the `ade-remote:` page protocol, one window per PC, and the IPC the main window's dialog uses.
//
// A remote window is the other PC's own web UI in a window of its own, in its own session (partition), with a preload that gives it only
// `AdeRemoteNative`. Its page may not reach any network: every request goes through the link.
import { BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, Notification, protocol, session, shell } from 'electron';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readSystemClipboard, writeSystemClipboard } from './clipboard-share.js';
import { createBridge, remoteRequestAllowed } from './remote-bridge.js';
import { createBusRoutes } from './remote-bus-routes.js';
import { createRemoteCircle } from './remote-circle.js';
import { createRemoteClient } from './remote-link.js';
import { createPeerLinks, UPDATE_PLUGIN } from './remote-peer-links.js';
import { createRemoteStore } from './remote-store.js';
import { createUiProxy } from './remote-ui-proxy.js';
import { createVideoProxy } from './remote-video.js';

const SCHEME = 'ade-remote';
// Before the app is ready, or Electron refuses.
export function registerRemoteScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
}

// The ids of the PCs paired for message only, in a plain file (no key, no token): it tells the app at start whether any link has to come up
// before the sealed store is read (remote-peer-links.js). Written whole through a temporary file.
function peerMarker(file) {
  return {
    read() { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } },
    write(value) { const temporary = `${file}.${process.pid}.tmp`; fs.writeFileSync(temporary, JSON.stringify(value)); fs.renameSync(temporary, file); }
  };
}
const MESSAGE_ONLY_DETAIL = '화면은 열 수 없습니다. 두 PC의 AI 에이전트가 메시지와 작은 텍스트 파일을 주고받는 연결은 창 없이 이어집니다. 화면을 다시 쓰려면 그 PC의 설정 → 플러그인 → 원격 접속에서 이 PC의 권한을 제어로 바꾸세요.';
// changed: that PC has just made this one message-only (seen on connecting); otherwise it was paired so.
const messageOnly = (changed = false) => Object.assign(new Error(`${changed ? '그 PC에서 이 PC를 메시지 전용으로 바꿨습니다.' : '이 PC는 에이전트 메시지 전용으로 연결되어 있습니다.'} ${MESSAGE_ONLY_DETAIL}`), { code: 'MESSAGE_ONLY' });
const hostLabel = hostId => `h${createHash('sha256').update(hostId).digest('hex').slice(0, 24)}`;
const b64url = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

// `onPeer(peer, action, input)` answers what a connected PC asks of the agent bus (remote-bus.js); `onLinks()` says the set of connected PCs changed.
export function setupRemote({ userData, getWindow, trusted, iconPath, background, client = null, ownHostId, onPeer = null, onLinks = () => {}, secureStorage, askSibling = async () => null, onCircle = () => {} }) {
  const store = createRemoteStore({ file: path.join(userData, 'remote.bin'), crypto: secureStorage });
  const remote = client ?? createRemoteClient({ store, ownHostId });
  const windows = new Map();   // hostId → { window, link }
  const byContents = new Map();   // webContents id → bridge
  // The links with no window, to the PCs paired for message only. They answer what those PCs' agents ask of this one through the same `onPeer`.
  const peerLinks = createPeerLinks({ remote, marker: peerMarker(path.join(userData, 'remote-peer-links.json')), onPeer, onChange: () => onLinks(),
    canRead: () => secureStorage?.isEncryptionAvailable?.({ quiet: true }) !== false });
  // Which of the two (a window's link or a background one) the agent bus uses to a PC.
  const busRoutes = createBusRoutes({ remote, peerLinks, windows });

  // ---- the main window's dialog -------------------------------------------------------------------------------------------
  // The answers are { ok, value } or { ok:false, error }, so the dialog gets the error text as written here, not wrapped by IPC.
  const handle = (name, fn) => ipcMain.handle(`ade:remote:${name}`, async (event, ...args) => {
    if (!trusted(event) || BrowserWindow.fromWebContents(event.sender) !== getWindow()) return { ok: false, error: { code: 'FORBIDDEN', message: '허용되지 않은 요청입니다.' } };
    try { return { ok: true, value: await fn(...args) }; }
    catch (error) { return { ok: false, error: { code: error.code ?? 'REMOTE_FAILED', message: error.message ?? String(error) } }; }
  });
  const text = value => typeof value === 'string' && value.length <= 2000 ? value : '';
  // A connection request outlives the dialog: it waits here until a phone scans its QR code (up to 10 minutes), and a dialog opened
  // again picks it up, QR code and all, from `state`. When nobody is looking at it (the dialog closed, or this window in the background), a notification
  // says how it ended; clicking one for an approval opens that PC.
  let asking = null;   // { hostId, link, done, watched }
  const shown = new Set();
  function announce(ended, hostId, result) {
    if (ended.watched && getWindow()?.isFocused() || !Notification.isSupported() || result?.code === 'CANCELLED') return;
    const approved = !(result instanceof Error);
    const notification = new Notification({ title: approved ? '연결 요청이 승인되었습니다' : '연결 요청이 끝났습니다',
      body: approved ? `${result.name}에 접속하려면 누르세요.` : String(result.message ?? '') });
    shown.add(notification);
    notification.on('close', () => shown.delete(notification));
    notification.on('click', () => { shown.delete(notification); if (approved) void openHost(hostId).catch(() => {}); });
    notification.show();
  }
  // A pairing just made or a sign-in just finished may have added a message-only PC: its link comes up now.
  const synced = value => { peerLinks.sync({ force: true }); return value; };
  // The user's own PCs, as their phone introduces them (remote-circle.js): signed in without the browser, paired without a QR code.
  const circle = createRemoteCircle({ remote, ask: askSibling, canRead: () => secureStorage?.isEncryptionAvailable?.({ quiet: true }) !== false, changed: onCircle,
    adopted({ gone, rekeyed }) {
      for (const hostId of gone) windows.get(hostId)?.window.close();
      for (const hostId of [...gone, ...rekeyed]) peerLinks.forget(hostId);
      synced();
    } });
  handle('state', () => ({ available: remote.available, hubHost: remote.hubHost, signedIn: remote.signedIn, account: remote.account, open: [...windows.keys()],
    asking: asking && { hostId: asking.hostId, link: asking.link } }));
  handle('sign-in-start', async () => {
    // Another role of this PC is on the account: no browser.
    if (await circle.signIn()) { synced(); onCircle(); return { userCode: null, expiresAt: Date.now(), signedIn: true }; }
    const info = await remote.signInStart();
    if (!process.env.ADE_REMOTE_NO_BROWSER) void shell.openExternal(info.verifyUrl);   // the Hub's own page (checked in remote-link.js); tests never open a browser
    return { userCode: info.userCode, expiresAt: info.expiresAt };
  });
  handle('sign-in-wait', async () => { const signed = synced(await remote.signInWait()); onCircle(); return signed; });
  handle('sign-in-cancel', () => remote.signInCancel());
  handle('sign-out', async () => { for (const { window } of [...windows.values()]) window.close(); peerLinks.signOut(); await remote.signOut(); onCircle(); });
  // `link`: how the background link to a message-only PC is doing ('connecting', 'open', 'ended'), null for the others.
  handle('hosts', async () => (await remote.hosts()).map(host => ({ ...host, link: peerLinks.stateOf(host.hostId)?.state ?? null, linkReason: peerLinks.stateOf(host.hostId)?.reason || undefined })));
  handle('pair', async link => synced(await remote.pair(text(link))));
  handle('request-start', async (hostId, scope) => {
    const started = await remote.requestStart(text(hostId), ['view', 'peer'].includes(scope) ? scope : 'control');
    const current = asking = { hostId: started.hostId, link: started.link, watched: true, done: remote.requestWait().then(synced) };
    current.done.then(host => announce(current, current.hostId, host), error => announce(current, current.hostId, error))
      .finally(() => { if (asking === current) asking = null; });
    return started;
  });
  handle('request-wait', () => { if (!asking) throw Object.assign(new Error('연결 요청을 먼저 시작하세요.'), { code: 'NOT_STARTED' }); asking.watched = true; return asking.done; });
  // The dialog closed: the request goes on, and how it ends is told by a notification.
  handle('request-leave', () => { if (asking) asking.watched = false; });
  handle('request-cancel', () => remote.requestCancel());
  handle('forget', hostId => { const open = windows.get(text(hostId)); open?.window.close(); peerLinks.forget(text(hostId)); remote.forget(text(hostId)); });
  handle('open', hostId => openHost(text(hostId)));
  // The message link to a PC paired with control (docs/AGENT_BUS.md "메시지 연결"): turned on over a control session (the window's, or one opened just for
  // this), where that PC records that it takes this PC's message links with its remote access off too. Turned off from here, and that PC is told over the link.
  async function busKeep(hostId, on) {
    const id = text(hostId), host = remote.pairedHost(id);
    if (!host) throw Object.assign(new Error('페어링하지 않은 PC입니다.'), { code: 'NOT_PAIRED' });
    if (host.scope !== 'control') throw Object.assign(new Error(host.scope === 'peer' ? '이미 메시지 전용으로 연결된 PC입니다.' : '제어 권한으로 연결한 PC만 메시지 연결을 켤 수 있습니다.'), { code: 'FORBIDDEN' });
    if (on === true) {
      const shown = windows.get(id)?.link, link = shown?.open ? shown : remote.link(id, {});
      try {
        await link.whenOpen();
        if (link.hello?.scope !== 'control') throw Object.assign(new Error('제어 권한으로 연결해야 메시지 연결을 켤 수 있습니다.'), { code: 'FORBIDDEN' });
        if (!link.hello.api?.includes('bus/keep')) throw Object.assign(new Error(UPDATE_PLUGIN), { code: 'UPDATE' });
        await link.call('bus/keep', { on: true }, 15_000);
      } finally { if (link !== shown) link.close(); }
      remote.setBus(id, true);
    } else {
      await peerLinks.call(id, 'keep', { on: false }, 10_000).catch(() => {});
      remote.setBus(id, false);
    }
    peerLinks.sync({ force: true });
    return { bus: on === true };
  }
  handle('bus-keep', busKeep);

  // ---- the page's messages ------------------------------------------------------------------------------------------------
  ipcMain.on('ade:remote-bridge:post', (event, raw) => {
    // Only the main frame of a remote window: a frame inside the page (a chat's sandboxed UI) never gets this app's help.
    if (event.senderFrame !== event.sender.mainFrame || typeof raw !== 'string') return;
    byContents.get(event.sender.id)?.receive(raw);
  });

  async function openHost(hostId) {
    const open = windows.get(hostId);
    if (open) { if (open.window.isMinimized()) open.window.restore(); open.window.focus(); return { reused: true }; }
    const host = remote.pairedHost(hostId);
    if (!host) throw Object.assign(new Error('페어링하지 않은 PC입니다.'), { code: 'NOT_PAIRED' });
    // A message-only PC has no screen to open: only its agents' chats are reachable, and its link runs by itself.
    // One the phone introduced may have been given control again there since: that PC says so when it answers.
    if (host.scope === 'peer' && host.via !== 'circle') throw messageOnly();
    const label = hostLabel(hostId), origin = `${SCHEME}://${label}`;
    let window = null, bridge = null, ended = false, proxy = null, shown = '';
    // What the page was loaded with: the PC's UI files (manifest version) and what the PC allows (hello). After the PC restarts (an update) and the
    // link comes back, a different one reloads the window, so it runs the PC's new UI without being closed and opened again.
    const screenKey = (version, hello) => JSON.stringify([version, hello?.scope, hello?.api ?? [], hello?.messages ?? [], hello?.features ?? [], hello?.host?.version ?? '']);
    const pageUrl = (entry, version, hello) => `${origin}${entry}?v=${encodeURIComponent(version)}#remote=${b64url({ scope: hello.scope, api: hello.api ?? [], messages: hello.messages ?? [], features: hello.features ?? [], host: hello.host })}`;
    let refreshing = null;
    const refreshScreen = () => {
      if (refreshing || !proxy || !window || window.isDestroyed()) return;
      refreshing = (async () => {
        const { entry, version } = await proxy.prepare();
        const hello = link.hello;
        if (!hello || !window || window.isDestroyed() || screenKey(version, hello) === shown) return;
        shown = screenKey(version, hello);
        await window.loadURL(pageUrl(entry, version, hello));
      })().catch(error => console.warn(`원격 화면을 새로 불러오지 못했습니다: ${error.message}`)).finally(() => { refreshing = null; });
    };
    // That PC's person changed what it gives this one (its 원격 접속 settings) while the window was open: the session came back with the new scope.
    // The pairing follows it. Message only has no screen: the window closes and says why, and the message link comes up by itself (remote-peer-links.js).
    // true when the window is closing for it.
    const followScope = () => {
      const given = link.hello?.scope;
      if (!window || window.isDestroyed() || ended || !remote.setScope(hostId, given)) return false;
      peerLinks.sync({ force: true });
      if (given !== 'peer') return false;
      ended = true;
      link.close();   // the page loaded for control would only ask what that PC now refuses
      void dialog.showMessageBox(window, { type: 'info', buttons: ['확인'], title: '무너에이드', message: `${host.name}에서 이 PC를 메시지 전용으로 바꿨습니다`, detail: MESSAGE_ONLY_DETAIL })
        .then(() => { if (!window.isDestroyed()) window.close(); });
      return true;
    };
    const post = value => { if (window && !window.isDestroyed()) window.webContents.send('ade:remote-bridge:message', JSON.stringify(value)); };
    const link = remote.link(hostId, {
      state: value => { bridge?.onState(value); onLinks(); if (value && !followScope()) refreshScreen(); },
      message: value => bridge?.onMessage(value),
      // The other PC sent its clipboard. It lands on this PC's clipboard; the window only says that it arrived.
      clipboard: clip => {
        void writeSystemClipboard(clipboard, nativeImage, clip, ClipboardItem).then(written => {
          if (written && window && !window.isDestroyed()) window.webContents.send('ade:remote-bridge:clipboard');
        });
      },
      // The PC's agents reach this PC's chats through the agent bus. Only a link with control, to a PC that offers it, may; everything else is refused here.
      peer: (action, input) => {
        const from = busRoutes.windowPeer(hostId, link);
        if (!onPeer) throw Object.assign(new Error('이 연결에서는 허용되지 않습니다.'), { code: 'FORBIDDEN' });
        return onPeer(from, action, input);
      },
      // The PC ended it for good (not allowed any more, a different key, too many failures): say why and close.
      closed: info => {
        if (ended) return;
        ended = true;
        const target = window && !window.isDestroyed() ? window : undefined;
        void dialog.showMessageBox(...(target ? [target] : []), { type: 'warning', buttons: ['확인'], title: '무너에이드', message: `${host.name}에서 연결이 끝났습니다`, detail: info.message })
          .then(() => { if (window && !window.isDestroyed()) window.close(); });
      }
    });
    try {
      await link.whenOpen();
      // Paired with view or control, but that PC has made this one message-only since: the pairing follows, and there is no screen to open.
      if (link.hello?.scope === 'peer') { if (remote.setScope(hostId, 'peer')) peerLinks.sync({ force: true }); throw messageOnly(true); }
      if (remote.setScope(hostId, link.hello?.scope)) peerLinks.sync({ force: true });
      proxy = createUiProxy({ link, cacheDir: path.join(userData, 'remote-ui'), origin });
      const { entry, version } = await proxy.prepare();
      const hello = link.hello;
      shown = screenKey(version, hello);

      // A session of its own per PC: its page storage, its permissions, its protocol. Nothing but the page protocol may leave it.
      const partition = session.fromPartition(`persist:ade-remote-${label}`);
      const videoResponse = createVideoProxy({ link, origin });
      if (partition.protocol.isProtocolHandled(SCHEME)) partition.protocol.unhandle(SCHEME);
      partition.protocol.handle(SCHEME, async request => {
        if (request.method !== 'GET') return new Response(null, { status: 405 });
        const video = await videoResponse(request);
        if (video) return video;
        const answer = await proxy.respond(request.url);
        return new Response(answer.body, { status: answer.status, headers: answer.headers });
      });
      const fullscreenAllowed = (contents, permission, url, mainFrame) => permission === 'fullscreen'
        && mainFrame === true && contents === window?.webContents && typeof url === 'string'
        && (url === origin || url.startsWith(`${origin}/`));
      partition.setPermissionRequestHandler((contents, permission, done, details) =>
        done(fullscreenAllowed(contents, permission, details.requestingUrl, details.isMainFrame)));
      partition.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
        fullscreenAllowed(contents, permission, requestingOrigin, details.isMainFrame));
      partition.webRequest.onBeforeRequest((details, done) => done({ cancel: !remoteRequestAllowed(details.url, origin) }));

      const title = `${host.name} — Remote`;
      window = new BrowserWindow({
        width: 1440, height: 900, minWidth: 720, minHeight: 480, backgroundColor: background, title, show: false, icon: iconPath,
        webPreferences: { preload: path.resolve(import.meta.dirname, 'remote-preload.cjs'), partition: `persist:ade-remote-${label}`, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
      });
      window.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      const contentsId = window.webContents.id;
      bridge = createBridge({ link, post, copy: value => { void Promise.resolve(clipboard.writeText(value)).then(() => { if (!window.isDestroyed()) window.webContents.send('ade:remote-bridge:copied'); }, () => {}); }, read: () => readSystemClipboard(clipboard), close: () => window.close() });
      byContents.set(contentsId, bridge);
      windows.set(hostId, { window, link });
      onLinks();
      window.once('ready-to-show', () => window.show());
      // The page is the other PC's: its title would say "무너에이드"; this window says whose it is.
      window.on('page-title-updated', event => { event.preventDefault(); window.setTitle(title); });
      const inPage = target => { try { const url = new URL(target); return url.protocol === `${SCHEME}:` && url.host === label; } catch { return false; } };
      let confirming = false;
      window.webContents.setWindowOpenHandler(({ url }) => {
        if (!confirming && /^https:\/\//.test(url)) {
          confirming = true;
          void dialog.showMessageBox(window, { type: 'question', message: '기본 브라우저에서 열까요?', detail: url,
            buttons: ['취소', '열기'], defaultId: 0, cancelId: 0 }).then(({ response }) => {
              if (response === 1 && !window.isDestroyed()) return shell.openExternal(url);
            }).catch(() => {}).finally(() => { confirming = false; });
        }
        return { action: 'deny' };
      });
      const guard = (event, target) => { if (!inPage(target)) event.preventDefault(); };
      window.webContents.on('will-navigate', guard);
      window.webContents.on('will-redirect', guard);
      window.on('closed', () => { ended = true; byContents.delete(contentsId); if (windows.get(hostId)?.window === window) windows.delete(hostId); link.close(); onLinks(); });
      await window.loadURL(pageUrl(entry, version, hello));
      return { reused: false };
    } catch (error) {
      ended = true;
      link.close();
      if (window && !window.isDestroyed()) window.destroy();
      windows.delete(hostId);
      throw error;
    }
  }

  return { circle, sibling: input => remote.enrollSibling(input), busLinks: busRoutes.links, busCall: (hostId, action, input) => busRoutes.call(hostId, action, input), busKeep,
    // For the agent bus settings: how each background link is doing, and starting one over at once.
    busStates: () => peerLinks.states(), busRetry: hostId => peerLinks.retry(text(hostId)),
    // The PC woke up or was unlocked: the links are checked now instead of when their timers run out (up to 90 s for a dead socket, 2 min between tries).
    wake() { peerLinks.wake(); for (const { link } of windows.values()) link.nudge(); },
    // At start: brings the links of the message-only PCs up when the marker names one (and reads nothing when it does not).
    startPeerLinks() { peerLinks.sync(); },
    close() { circle.close(); peerLinks.close(); for (const { window } of [...windows.values()]) if (!window.isDestroyed()) window.destroy(); } };
}
