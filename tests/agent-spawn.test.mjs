import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { resolveAgentCommand, resolveTerminalCommand } from '../apps/local-server/src/agent-spawn.js';

const local = 'LOCAL', base = path.join(local, 'cursor-agent');
const env = { LOCALAPPDATA: local, Path: '' };
const fs = present => ({ exists: p => present.includes(p), list: () => ['2026.11.05-86047df', '2026.11.11-043ef28', 'promote-staged.cmd', '.download-1.zip'] });

test('Windows cursor-agent runs the newest bundled node.exe + index.js', () => {
  const root = path.join(base, 'versions', '2026.11.11-043ef28'), node = path.join(root, 'node.exe'), entry = path.join(root, 'index.js');
  assert.deepEqual(resolveAgentCommand('cursor-agent', ['acp'], { platform: 'win32', env, ...fs([node, entry]) }), { file: node, args: [entry, 'acp'] });
});

test('falls back to the original command when nothing is found or off Windows', () => {
  assert.deepEqual(resolveAgentCommand('cursor-agent', ['acp'], { platform: 'win32', env, ...fs([]) }), { file: 'cursor-agent', args: ['acp'] });
  assert.deepEqual(resolveAgentCommand('cursor-agent', ['acp'], { platform: 'darwin', env }), { file: 'cursor-agent', args: ['acp'] });
  assert.deepEqual(resolveAgentCommand('claude', ['-p'], { platform: 'win32', env }), { file: 'claude', args: ['-p'] });
});

test('cursor-agent is not started where the file credential store has no login (it would open the sign-in page each time)', () => {
  const file = { AGENT_CLI_CREDENTIAL_STORE: 'file', HOME: '/h' };
  assert.throws(() => resolveAgentCommand('cursor-agent', ['acp'], { platform: 'darwin', env: file, exists: () => false }), { code: 'CURSOR_LOGIN_REQUIRED' });
  assert.deepEqual(resolveAgentCommand('cursor-agent', ['acp'], { platform: 'darwin', env: file, exists: p => p === path.join('/h', '.cursor', 'auth.json') }), { file: 'cursor-agent', args: ['acp'] });
  assert.deepEqual(resolveAgentCommand('cursor-agent', ['acp'], { platform: 'darwin', env: { ...file, CURSOR_API_KEY: 'k' }, exists: () => false }), { file: 'cursor-agent', args: ['acp'] });
  assert.deepEqual(resolveAgentCommand('cursor-agent', ['acp'], { platform: 'darwin', env: { HOME: '/h' }, exists: () => false }), { file: 'cursor-agent', args: ['acp'] });
});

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
