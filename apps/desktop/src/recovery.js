// Windows: starts the app again when it ended without being quit: it crashed, or another program ended it. "PC 시작 시 자동 실행" cannot do that, because
// Windows reads it at sign-in only, and a PC that is used from elsewhere has nobody in front of it to start the app.
//
// While it runs, the app keeps recovery/state.json, and takes it away when it quits or Windows signs the user out. A small Node process, the watcher
// (recovery-watch.js), stays connected to the app. When the connection is gone and the file is still there, the app did not quit: the watcher starts it.
// - What ends a program often ends everything below it too, so the watcher is not below the app: a process that ends at once starts it.
// - Once a minute the app looks whether its watcher is there, and starts another one when it is not.
// - An app that keeps ending is started again right away a few times an hour, then every half hour (restartDelay).
// - A restart the user asked for goes the same way: app.relaunch() would leave the app with a parent that is gone (start-app-windows.js).
// No Electron import: the watcher and the tests load this file too.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const WATCHER = path.join(import.meta.dirname, 'recovery-watch.js');
const HOUR_MS = 60 * 60_000, AT_ONCE = 3, LOG_BYTES = 256 * 1024;
// settle: before a start, so that a PC that is shutting down ends the watcher first. cameUp: how long a started app may take to replace the state.
export const DELAYS = { settle: 3000, later: 30 * 60_000, cameUp: 60_000 };

export const recoveryFiles = folder => ({ state: path.join(folder, 'state.json'), restarts: path.join(folder, 'restarts.json'), log: path.join(folder, 'recovery.log') });
export const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
export const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value)); // nobody reads these files while they are written
// When the app ended, how, and what the watcher did about it: the only record of it on the PC.
export function note(folder, text) {
  const { log } = recoveryFiles(folder);
  try {
    if ((fs.statSync(log, { throwIfNoEntry: false })?.size ?? 0) > LOG_BYTES) fs.renameSync(log, `${log}.old`);
    fs.appendFileSync(log, `[${new Date().toISOString()}] ${text}\n`);
  } catch { /* it only helps to look back */ }
}
// The automatic starts of the last hour ({ at, id: the run that had ended }), and how long to wait before the next one.
export const recentRestarts = (list, now = Date.now()) => (Array.isArray(list) ? list : []).filter(entry => entry?.at <= now && now - entry.at < HOUR_MS);
export const restartDelay = (list, now = Date.now(), delays = DELAYS) => recentRestarts(list, now).length < AT_ONCE ? delays.settle : delays.later;

/** `@param` wanted — whether the setting is on; `@param` direct — start the program itself instead of asking the desktop, which passes on neither arguments nor environment. */
export function setupRecovery({ userData, node, wanted, direct = false, version = '', exe = process.execPath, args = process.argv.slice(1), env = process.env, checkMs = 60_000, delays }) {
  const folder = path.join(userData, 'recovery'), file = recoveryFiles(folder), watchers = new Set();
  let server = null, state = null, timer = null, outcome = null;
  // Retried: a file that something else has open would otherwise stay, and the app would come back after it was quit.
  const clear = () => { try { fs.rmSync(file.state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (error) { console.warn(`앱 실행 기록을 지우지 못했습니다: ${error.message}`); } };
  // A state that is still there is from a run that did not quit. This start takes over from it, whoever started the app, and its watcher ends.
  const left = readJson(file.state)?.id, last = recentRestarts(readJson(file.restarts)).at(-1);
  const recovered = Boolean(left) && last?.id === left && Date.now() - last.at < DELAYS.cameUp;
  clear();

  function launch() {
    const { ADE_PTY_ENDPOINT, ADE_PTY_TOKEN, ...rest } = env; // this run's terminal host, not the next one's
    const failed = error => console.warn(`앱 다시 켜기 감시를 시작하지 못했습니다: ${error.message}`);
    try { const child = spawn(node, [WATCHER, 'start', folder, state.id], { cwd: folder, env: rest, detached: true, stdio: 'ignore', windowsHide: true }); child.once('error', failed); child.unref(); } catch (error) { failed(error); }
  }
  function start() {
    if (server || outcome !== null) return;
    const id = randomBytes(8).toString('hex'), endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\mooner-ade-alive-${id}` : path.join(os.tmpdir(), `mooner-ade-alive-${id}.sock`);
    // The watcher says its pid once it is connected.
    const own = server = net.createServer(socket => { socket.on('error', () => {}); socket.on('close', () => watchers.delete(socket)); socket.once('data', pid => { watchers.add(socket); note(folder, `감시 연결 (pid ${Number(pid)})`); }); socket.resume(); });
    const failed = error => { console.warn(`앱 다시 켜기를 준비하지 못했습니다: ${error.message}`); if (server === own) stop(); };
    own.on('error', failed);
    own.listen(endpoint, () => {
      if (server !== own) return;
      state = { id, pid: process.pid, endpoint, exe, args, direct, ...(delays && { delays }) };
      try { fs.mkdirSync(folder, { recursive: true }); writeJson(file.state, state); } catch (error) { failed(error); return; }
      note(folder, `시작 (pid ${process.pid}${version && `, ${version}`})`);
      launch();
      timer = setInterval(() => { if (!watchers.size) launch(); }, checkMs);
    });
  }
  function stop() {
    clearInterval(timer);
    const own = server; server = null;
    clear(); // first: the watcher looks for the file as soon as its connection ends
    for (const socket of watchers) socket.destroy();
    own?.close();
  }
  return {
    // The watcher started this run, after one that did not quit.
    recovered,
    watched: () => watchers.size > 0,
    // At the start and whenever the setting changes.
    sync() { if (wanted()) start(); else stop(); },
    // The app is about to end on purpose. Nothing runs after Electron's last event, so all of it is synchronous. True: the watcher starts the app again.
    ended({ restart = false, reason = '앱 종료' } = {}) {
      if (outcome !== null) return outcome;
      outcome = false;
      if (restart && watchers.size) try { writeJson(file.state, { ...state, restart: true }); outcome = true; } catch (error) { console.warn(`다시 시작을 맡기지 못했습니다: ${error.message}`); }
      if (!outcome) clear();
      if (server) note(folder, outcome ? '종료: 다시 시작' : `종료: ${reason}`);
      return outcome;
    }
  };
}
