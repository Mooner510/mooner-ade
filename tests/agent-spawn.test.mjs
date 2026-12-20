import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { resolveTerminalCommand } from '../apps/local-server/src/agent-spawn.js';

// node-pty on Windows looks a bare name up as it is written ("File not found: " for `claude`), so a terminal's command is named in full.
const win = String.raw`C:\Users\me\.local\bin`, npm = String.raw`C:\Users\me\AppData\Roaming\npm`, cmd = String.raw`C:\Windows\System32\cmd.exe`;
const winEnv = { Path: `relative;"${npm}";${win};`, ComSpec: cmd };
const has = (...files) => ({ platform: 'win32', env: winEnv, exists: file => files.includes(file) });

test('a terminal command on Windows is named in full: the .exe on Path, in Path order', () => {
  assert.deepEqual(resolveTerminalCommand('claude', ['auth', 'login'], has(`${win}\\claude.exe`)), { file: `${win}\\claude.exe`, args: ['auth', 'login'] });
  assert.deepEqual(resolveTerminalCommand('claude', ['auth', 'login'], { ...has(`${win}\\claude.exe`), env: { PATH: win } }), { file: `${win}\\claude.exe`, args: ['auth', 'login'] });
  assert.deepEqual(resolveTerminalCommand('powershell.exe', [], has(`${win}\\powershell.exe`, `${win}\\powershell.exe.exe`)), { file: `${win}\\powershell.exe`, args: [] });
  // The extensionless file npm puts next to the launcher is a shell script, and a relative Path entry is never searched.
  assert.deepEqual(resolveTerminalCommand('claude', [], has(`${npm}\\claude`, 'relative\\claude.exe', `${win}\\claude.exe`)), { file: `${win}\\claude.exe`, args: [] });
});

test('an npm launcher (.cmd) is run by cmd.exe; the earlier Path folder wins', () => {
  assert.deepEqual(resolveTerminalCommand('codex', ['login'], has(`${npm}\\codex.cmd`, `${win}\\codex.exe`)), { file: cmd, args: ['/d', '/c', `${npm}\\codex.cmd`, 'login'] });
  assert.deepEqual(resolveTerminalCommand(`${npm}\\codex.cmd`, ['login'], has()), { file: cmd, args: ['/d', '/c', `${npm}\\codex.cmd`, 'login'] });
  assert.deepEqual(resolveTerminalCommand('codex', ['login'], { ...has(`${npm}\\codex.cmd`), env: { Path: npm, SystemRoot: 'D:\\Win' } }).file, 'D:\\Win\\System32\\cmd.exe');
});

test('a terminal command is left as it is when it is not found, has a folder, or off Windows', () => {
  assert.deepEqual(resolveTerminalCommand('claude', ['auth', 'login'], has()), { file: 'claude', args: ['auth', 'login'] });
  assert.deepEqual(resolveTerminalCommand(`${win}\\claude`, [], has(`${win}\\claude.exe`)), { file: `${win}\\claude`, args: [] });
  assert.deepEqual(resolveTerminalCommand('claude', ['auth', 'login'], { platform: 'darwin', env: { PATH: '/usr/bin' }, exists: () => true }), { file: 'claude', args: ['auth', 'login'] });
});
