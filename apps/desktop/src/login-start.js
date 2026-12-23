// "PC 시작 시 자동 실행": the app registers itself as a login item of the signed-in user (Windows: HKCU\...\Run; macOS: login items), so it
// comes up as soon as the user signs in. Nothing needs administrator rights or a password, and nothing runs before sign-in. On by default,
// also for users who never saw the setting (no file = on); the choice is kept in userData/login-start.json. A dev checkout never registers.
// Linux has no login-item API in Electron, so the setting is not offered there.
import fs from 'node:fs';
import path from 'node:path';

export const loginStartSupported = (platform = process.platform) => platform === 'win32' || platform === 'darwin';

/** `@param` onChange — called when the user changed the setting. */
export function setupLoginStart({ app, ipcMain, userData, installed, trusted, onChange, platform = process.platform }) {
  const file = path.join(userData, 'login-start.json');
  const supported = loginStartSupported(platform);
  const enabled = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).enabled !== false; } catch { return true; } };
  // An installed build only: a source checkout would register the Electron binary that happens to run it.
  const apply = () => {
    if (!supported || !installed) return;
    const on = enabled();
    try {
      // Re-applied on every start: an update that moved the executable, or a profile copied to another PC, points the entry at this one.
      if (on) app.setLoginItemSettings({ openAtLogin: true, path: process.execPath });
      else app.setLoginItemSettings({ openAtLogin: false });
    } catch (error) { console.warn(`시작 프로그램을 등록하지 못했습니다: ${error.message}`); }
  };
  const set = on => { fs.writeFileSync(file, JSON.stringify({ enabled: on === true })); apply(); onChange?.(); return enabled(); };
  // null: the setting is not shown (unsupported system, or a dev checkout).
  const state = () => supported && installed ? enabled() : null;
  ipcMain.handle('ade:login-start:get', event => { if (!trusted(event)) throw new Error('허용되지 않은 요청입니다.'); return state(); });
  ipcMain.handle('ade:login-start:set', (event, on) => { if (!trusted(event)) throw new Error('허용되지 않은 요청입니다.'); return state() === null ? null : set(on); });
  apply();
  // wanted: the choice itself, also where nothing is registered. On Windows it also decides whether an app that was closed from outside comes back (recovery.js).
  return { enabled: state, wanted: enabled, apply };
}
