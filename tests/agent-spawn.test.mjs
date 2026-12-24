import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentStartError, resolveAgentCommand, resolveTerminalCommand } from '../apps/local-server/src/agent-spawn.js';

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

// A piped process: Windows finds only .exe/.com without a shell, so what an npm launcher starts is started directly, never through cmd.exe.
const node = String.raw`C:\ade\runtime\node.exe`, pkg = `${npm}\\node_modules\\@openai\\codex`, script = `${pkg}\\bin\\codex.js`;
const shim = target => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;
const vendor = (root, cpu = 'x64') => `${root}\\@openai\\codex-win32-${cpu}\\vendor\\${cpu === 'x64' ? 'x86_64' : 'aarch64'}-pc-windows-msvc\\bin\\codex.exe`;
const agent = (files, options = {}) => ({ ...has(...Object.keys(files)), arch: 'x64', node, read: file => files[file], realpath: file => file, ...options });
const codexShim = { [`${npm}\\codex.cmd`]: shim('node_modules\\@openai\\codex\\bin\\codex.js'), [script]: '' };
const odd = ['app-server', '-c', 'a="b & c"'];

test('codex from npm: a chat starts the codex.exe of the package, nested or hoisted', () => {
  for (const exe of [vendor(`${pkg}\\node_modules`), vendor(`${npm}\\node_modules`), vendor(`${pkg}\\node_modules`, 'arm64')])
    assert.deepEqual(resolveAgentCommand('codex', odd, agent({ ...codexShim, [exe]: '' })), { file: exe, args: odd });
  const both = { ...codexShim, [vendor(`${pkg}\\node_modules`)]: '', [vendor(`${pkg}\\node_modules`, 'arm64')]: '' };
  assert.equal(resolveAgentCommand('codex', [], agent(both, { arch: 'arm64' })).file, vendor(`${pkg}\\node_modules`, 'arm64'));
});

test('codex from pnpm: the package is found through its real path', () => {
  const store = String.raw`C:\pnpm\global\5\.pnpm\@openai+codex@1\node_modules`, linked = String.raw`C:\pnpm\global\5\node_modules\@openai\codex\bin\codex.js`;
  const files = { [`${npm}\\codex.cmd`]: `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "${linked}" %*\r\n) ELSE (\r\n  node  "${linked}" %*\r\n)`, [linked]: '', [vendor(store)]: '' };
  assert.equal(resolveAgentCommand('codex', [], agent(files, { realpath: () => `${store}\\@openai\\codex\\bin\\codex.js` })).file, vendor(store));
});

test('other launchers: a script runs with node, an .exe directly', () => {
  assert.deepEqual(resolveAgentCommand('codex', odd, agent(codexShim)), { file: node, args: [script, ...odd] });
  assert.deepEqual(resolveAgentCommand('codex', ['update'], agent({ ...codexShim, [vendor(`${pkg}\\node_modules`)]: '' }, { native: false })), { file: node, args: [script, 'update'] });
  const claude = `${npm}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
  assert.deepEqual(resolveAgentCommand('claude', odd, agent({ [`${npm}\\claude.cmd`]: '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n', [claude]: '' })), { file: claude, args: odd });
});

test('an agent command is left as it is with an .exe on Path, an unreadable launcher, a path, or off Windows', () => {
  const asIs = { file: 'codex', args: odd };
  assert.deepEqual(resolveAgentCommand('codex', odd, agent({ ...codexShim, [`${win}\\codex.exe`]: '' })), asIs);
  assert.deepEqual(resolveAgentCommand('codex', odd, agent({ [`${npm}\\codex.cmd`]: 'something else' })), asIs);
  assert.deepEqual(resolveAgentCommand('codex', odd, agent({ [`${npm}\\codex.cmd`]: codexShim[`${npm}\\codex.cmd`] })), asIs);
  assert.deepEqual(resolveAgentCommand('codex', odd, agent({})), asIs);
  assert.deepEqual(resolveAgentCommand(node, odd, agent(codexShim)), { file: node, args: odd });
  assert.deepEqual(resolveAgentCommand('codex', odd, agent(codexShim, { platform: 'darwin' })), asIs);
});

test('a CLI that did not start: the message names what was found', () => {
  const missing = { code: 'ENOENT' };
  assert.match(agentStartError('codex', missing, has(`${npm}\\codex.cmd`)), /npm\\codex\.cmd/);
  assert.match(agentStartError('codex', missing, has()), /PATH에서 찾지 못했습니다/);
  assert.match(agentStartError('codex', missing, { ...has(), cwd: path.join(os.tmpdir(), 'ade-no-such-folder') }), /시작하지 못했습니다/);
  assert.match(agentStartError('codex', { code: 'EACCES' }, has()), /시작하지 못했습니다/);
});

test('on Windows an npm launcher really starts, with its arguments intact', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ade-shim-'));
  try {
    await writeFile(path.join(dir, 'ade-fake.cmd'), shim('fake.js'));
    await writeFile(path.join(dir, 'fake.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    const { file, args } = resolveAgentCommand('ade-fake', odd, { env: { Path: dir } });
    assert.deepEqual(JSON.parse(execFileSync(file, args, { encoding: 'utf8' })), odd);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
