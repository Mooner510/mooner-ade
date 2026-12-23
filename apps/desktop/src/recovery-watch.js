// The watcher of recovery.js: waits for the app to end, and starts it again when it did not quit.
//   node recovery-watch.js start <folder> <id>    starts the watcher and ends, so the watcher is not below the app
//   node recovery-watch.js watch <folder> <id>    watches the run that wrote this id into state.json
// It ends once the file is gone or belongs to another run: the app quit, the setting was turned off, or the app is up again. The file is the app's: the
// watcher only reads it, so it cannot take away the one of an app that was started by hand in the meantime.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { startOffConsole } from './console-detach.js';
import { DELAYS, note, readJson, recentRestarts, recoveryFiles, restartDelay, writeJson } from './recovery.js';
import { START_SCRIPT } from './start-app-windows.js';
import { startHelperArguments } from './update-windows.js';

const [mode, folder, id] = process.argv.slice(2), file = recoveryFiles(folder);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// The state of the watched run, or null. Only a missing file means that the app quit: one that cannot be read just now is read again.
async function mine() {
  for (let attempt = 1; ; attempt++) {
    try { const state = JSON.parse(fs.readFileSync(file.state, 'utf8')); return state.id === id ? state : null; }
    catch (error) { if (error.code === 'ENOENT' || attempt >= 10) return null; await sleep(100); }
  }
}
// Resolves when the connection ends; false when there was none, because the app (or its pipe) is not there.
const connection = endpoint => new Promise(resolve => {
  let connected = false;
  const socket = net.connect(endpoint, () => { connected = true; socket.write(String(process.pid)); });
  socket.on('error', () => {}); socket.on('close', () => resolve(connected)); socket.resume();
});
// Whether the app is still missing after `ms`.
async function stillGone(ms) {
  for (const end = Date.now() + ms; ;) {
    if (!await mine()) return false;
    const left = end - Date.now();
    if (left <= 0) return true;
    await sleep(Math.min(left, 500));
  }
}
function startApp({ exe, args, direct }) {
  const here = () => startOffConsole({ execPath: exe, args });
  if (direct || process.platform !== 'win32') return here();
  return new Promise((resolve, reject) => {
    const script = path.join(folder, 'start-app.ps1');
    fs.writeFileSync(script, START_SCRIPT);
    const child = spawn('powershell.exe', [...startHelperArguments(script), exe], { cwd: folder, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`exit ${code}`)));
  }).catch(here); // whatever kept the desktop from being asked must not keep the app from starting
}

async function watch() {
  let state = await mine();
  if (!state) return;
  // A connection that broke while the app still answers is made again.
  while (await connection(state.endpoint)) { if (!await mine()) return; await sleep(500); }
  if (!(state = await mine())) return;
  const delays = { ...DELAYS, ...state.delays };
  // The new app cannot open while the old one still holds the profile.
  for (let i = 0; i < 100 && alive(state.pid); i++) await sleep(100);
  for (let asked = state.restart === true; ; asked = false) {
    const before = recentRestarts(readJson(file.restarts)), wait = asked ? 0 : restartDelay(before, Date.now(), delays);
    if (wait === delays.later) note(folder, `한 시간 안에 ${before.length}번 다시 켰습니다. ${Math.round(wait / 60_000)}분 뒤에 켭니다`);
    if (!await stillGone(wait)) return;
    if (!fs.existsSync(state.exe)) { note(folder, `실행 파일이 없어 다시 켜지 않습니다: ${state.exe}`); return; }
    if (!asked) {
      // A start that cannot be counted is still better than none.
      try { writeJson(file.restarts, [...before, { at: Date.now(), id }]); } catch (error) { note(folder, `다시 켠 횟수를 남기지 못했습니다: ${error.message}`); }
      note(folder, `정상 종료 없이 꺼져 다시 켭니다 (pid ${state.pid})`);
    }
    await startApp(state);
    if (!await stillGone(delays.cameUp)) return;
    note(folder, '다시 켰지만 앱이 뜨지 않았습니다');
  }
}

if (mode === 'start') spawn(process.execPath, [import.meta.filename, 'watch', folder, id], { cwd: folder, detached: true, stdio: 'ignore', windowsHide: true }).unref();
else if (mode === 'watch') await watch().catch(error => note(folder, `감시가 오류로 끝났습니다: ${error.stack}`));
