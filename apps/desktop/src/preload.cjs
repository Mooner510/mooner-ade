const { contextBridge, ipcRenderer, webFrame, webUtils } = require('electron');

// File.path was removed from Electron, so a dropped file's absolute path is only reachable through webUtils here.
// startDrag hands a file (a run's artifact) to the system for a native drag out of the window; main.js checks the sender and the path (drag-out.js).
// OSC 52 copies arrive while the window may be unfocused, where navigator.clipboard refuses to write.
// Plugins: the page can only read the state and start steps; turning them on, approving one and installing a zip are native dialogs.
const pluginCall = name => (...args) => ipcRenderer.invoke(`ade:plugins:${name}`, ...args);
const plugins = Object.fromEntries(['state', 'setEnabled', 'setBuiltin', 'rescan', 'approve', 'revoke', 'restart', 'revertBuiltin', 'action', 'setMcp', 'refreshTools', 'openFolder', 'pickZip', 'installZip', 'checkUpdates', 'installUpdate', 'setUpdateMode', 'connectGithub', 'disconnectGithub', 'signInGithub', 'cancelSignIn', 'probeGithub', 'selectGithubAccount', 'openTokenPage', 'signInHub', 'cancelHubSignIn', 'signOutHub', 'hubCatalog', 'hubInstall', 'hubNotes', 'usageSync', 'console', 'addDev', 'reloadDev'].map(name => [name, pluginCall(name)]));
plugins.onOpen = listener => {
  const handler = () => listener();
  ipcRenderer.on('ade:plugins-open', handler);
  return () => ipcRenderer.off('ade:plugins-open', handler);
};
// A notice about one chat: its click opens that chat (`onOpenChat`), and a warning-level one marks the chat on arrival (`onNotice`).
for (const [name, channel] of [['onOpenChat', 'ade:plugins-open-chat'], ['onNotice', 'ade:plugins-notice']]) plugins[name] = listener => {
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
};
// The console tab of a plugin that declared `console` (API v2): requests out, events back. Desktop window only.
plugins.consoleEvents = listener => {
  const handler = (_event, value) => listener(value);
  ipcRenderer.on('ade:plugins-console', handler);
  return () => ipcRenderer.off('ade:plugins-console', handler);
};
plugins.onState = listener => {
  const handler = (_event, state) => listener(state);
  ipcRenderer.on('ade:plugins-state', handler);
  return () => ipcRenderer.off('ade:plugins-state', handler);
};
// "다른 PC에 접속": the dialog in the main window only reads state and starts steps; every answer is { ok, value } or { ok:false, error }.
const remoteCall = name => async (...args) => {
  const answer = await ipcRenderer.invoke(`ade:remote:${name}`, ...args);
  if (!answer?.ok) throw Object.assign(new Error(answer?.error?.message ?? '요청이 실패했습니다.'), { code: answer?.error?.code ?? 'REMOTE_FAILED' });
  return answer.value;
};
const remote = Object.fromEntries(['state', 'signInStart', 'signInWait', 'signInCancel', 'signOut', 'hosts', 'pair', 'requestStart', 'requestWait', 'requestLeave', 'requestCancel', 'forget', 'open', 'busKeep'].map(name => [name, remoteCall(name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`))]));
const updates = {
  prefs: () => ipcRenderer.invoke('ade:get-update-prefs'),
  setPrefs: patch => ipcRenderer.invoke('ade:set-update-prefs', patch && typeof patch === 'object' ? { ...patch } : {}),
  status: () => ipcRenderer.invoke('ade:update-status'),
  preBuildStatus: branch => ipcRenderer.invoke('ade:pre-build-status', typeof branch === 'string' ? branch : undefined),
  setPreFollow: branch => ipcRenderer.invoke('ade:set-pre-follow', typeof branch === 'string' ? branch : null),
  apply: () => ipcRenderer.invoke('ade:apply-downloaded-update'),
  skipCountdown: () => ipcRenderer.invoke('ade:skip-restart-countdown'),
  onStatus(listener) {
    const handler = (_event, status) => listener(status);
    ipcRenderer.on('ade:update-progress', handler);
    return () => ipcRenderer.off('ade:update-progress', handler);
  },
};
const moveDroppedFiles = async (files, projectId, dir, dirty) => {
  if (!Array.isArray(files) || !files.length || files.length > 500) throw new Error('한 번에 파일을 1개에서 500개까지 옮길 수 있습니다.');
  const paths = files.map(file => webUtils.getPathForFile(file));
  if (paths.some(path => !path)) throw new Error('파일 관리자에 있는 로컬 파일을 놓아 주세요.');
  const result = await ipcRenderer.invoke('ade:move-dropped-files', { paths, projectId, dir, dirty });
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
// Trackpad haptics exist only where main.js found the macOS helper; elsewhere `adeDesktop.haptic` is simply absent and the settings switch stays hidden.
const haptic = process.platform === 'darwin' && ipcRenderer.sendSync('ade:haptic-available') === true ? { haptic: kind => ipcRenderer.send('ade:haptic', String(kind)) } : {};
const readClipboard = () => ipcRenderer.invoke('ade:plugins:readClipboard');
const sendClipboard = (clip, deviceId) => ipcRenderer.invoke('ade:plugins:sendClipboard', clip, typeof deviceId === 'string' ? deviceId : '');
const clipboardSync = () => ipcRenderer.invoke('ade:plugins:clipboardSync');
const setClipboardSync = patch => ipcRenderer.invoke('ade:plugins:setClipboardSync', { auto: patch?.auto === true ? true : patch?.auto === false ? false : undefined, instant: patch?.instant === true ? true : patch?.instant === false ? false : undefined });
const onClipboardSync = listener => {
  const handler = (_event, state) => listener(state);
  ipcRenderer.on('ade:clipboard-sync', handler);
  return () => ipcRenderer.off('ade:clipboard-sync', handler);
};
const onClipboard = listener => {
  const handler = (_event, info) => listener(info);
  ipcRenderer.on('ade:clipboard-received', handler);
  return () => ipcRenderer.off('ade:clipboard-received', handler);
};
contextBridge.exposeInMainWorld('adeDesktop', { ...haptic, pickFolder: options => ipcRenderer.invoke('ade:pick-folder', options), appInfo: () => ipcRenderer.invoke('ade:app-info'), changelogStore: { getItem: key => ipcRenderer.sendSync('ade:changelog-get', String(key)), setItem: (key, value) => { ipcRenderer.sendSync('ade:changelog-set', String(key), String(value)); } }, checkUpdate: () => ipcRenderer.invoke('ade:check-update'), getSystemCa: () => ipcRenderer.invoke('ade:system-ca:get'), setSystemCa: on => ipcRenderer.invoke('ade:system-ca:set', on === true), getLoginStart: () => ipcRenderer.invoke('ade:login-start:get'), setLoginStart: on => ipcRenderer.invoke('ade:login-start:set', on === true), offerSystemCa: () => ipcRenderer.invoke('ade:system-ca:offer'), pathForFile: file => webUtils.getPathForFile(file), moveDroppedFiles, startDrag: file => ipcRenderer.send('ade:drag-out', String(file)), writeClipboard: text => ipcRenderer.send('ade:write-clipboard', String(text)), readClipboard, sendClipboard, onClipboard, clipboardSync, setClipboardSync, onClipboardSync, seen: id => ipcRenderer.send('ade:seen', String(id)), attention: (count, flash) => ipcRenderer.send('ade:attention', Number(count) || 0, flash === true), setZoom: percent => { if (Number.isFinite(percent)) webFrame.setZoomFactor(Math.min(1.5, Math.max(0.8, percent / 100))); }, zoomFactor: () => webFrame.getZoomFactor(), capture: rect => ipcRenderer.invoke('ade:capture', rect ?? null), plugins, remote, updates });

// macOS traffic lights overlay the page without supplying titlebar-area CSS env values.
if (process.platform === 'darwin') {
  window.addEventListener('DOMContentLoaded', () => {
    document.documentElement.style.setProperty('--desktop-titlebar-height', '40px');
    document.documentElement.style.setProperty('--desktop-controls-width', '80px');
  });
}
