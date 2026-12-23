import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fault } from './files.js';
import { stopAgentsOnExit, trackAgent } from './agent-tree.js';

// A terminal (node-pty) on Windows starts exactly the file it is given: for a bare name it looks through Path for that very name and tries no
// extension, so `claude` is not found although claude.exe is there ("File not found: "). So the file is named in full here, found the way cmd.exe
// finds it (Path order, then extension). An npm install is a .cmd launcher, which only cmd.exe can run (the extensionless file next to it is a
// shell script). `args` must be fixed words, never user text: cmd.exe reads them once more.
const WINDOWS_PROGRAM = ['.exe', '.com', '.cmd', '.bat'];
const isFile = file => { try { return statSync(file).isFile(); } catch { return false; } };
const envValue = (env, name) => env[Object.keys(env).find(key => key.toLowerCase() === name)];
const pathDirs = env => String(envValue(env, 'path') ?? '').split(';').map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => path.win32.isAbsolute(dir));
export function resolveTerminalCommand(file, args = [], { platform = process.platform, env = process.env, exists = isFile } = {}) {
  if (platform !== 'win32') return { file, args };
  let found = file;
  if (!/[\\/]/.test(file)) {
    const names = WINDOWS_PROGRAM.includes(path.win32.extname(file).toLowerCase()) ? [file] : WINDOWS_PROGRAM.map(extension => file + extension);
    for (const dir of pathDirs(env)) { const hit = names.map(name => path.win32.join(dir, name)).find(exists); if (hit) { found = hit; break; } }
  }
  if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args };
  return { file: envValue(env, 'comspec') || path.win32.join(envValue(env, 'systemroot') || 'C:\\Windows', 'System32', 'cmd.exe'), args: ['/d', '/c', found, ...args] };
}

// The program an npm-style launcher (.cmd, written by npm, pnpm or yarn) starts: the last quoted path before %*, relative to the launcher's folder.
function launcherTarget(launcher, read) {
  let text; try { text = read(launcher); } catch { return null; }
  const target = [...text.matchAll(/"([^"\r\n]+)"[ \t]+%\*/g)].at(-1)?.[1].replace(/^%(?:~dp0|dp0%)\\?/i, () => path.win32.dirname(launcher) + '\\');
  return target && !target.includes('%') && path.win32.isAbsolute(target) ? path.win32.normalize(target) : null;
}
// Codex's npm package is a Node script that starts codex.exe from a package next to it. The .exe is started directly: stopping the script on Windows
// would leave codex.exe running. Looked up like the script does (nested or hoisted node_modules; pnpm links, hence the real path).
const CODEX_NATIVE = { x64: ['codex-win32-x64', 'x86_64-pc-windows-msvc'], arm64: ['codex-win32-arm64', 'aarch64-pc-windows-msvc'] };
function codexNative(script, { arch, exists, realpath }) {
  if (!/[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js$/i.test(script)) return null;
  let real = script; try { real = realpath(script); } catch { /* looked up from the path as it is */ }
  const builds = Object.keys(CODEX_NATIVE).sort((a, b) => (b === arch) - (a === arch)).map(key => CODEX_NATIVE[key]);
  for (let dir = path.win32.dirname(real); ; dir = path.win32.dirname(dir)) {
    for (const [name, triple] of builds) {
      const file = path.win32.join(dir, 'node_modules', '@openai', name, 'vendor', triple, 'bin', 'codex.exe');
      if (exists(file)) return file;
    }
    if (dir === path.win32.dirname(dir)) return null;
  }
}
const findLauncher = (file, env, exists) => /[\\/]/.test(file) ? null : pathDirs(env).map(dir => path.win32.join(dir, `${file}.cmd`)).find(exists) ?? null;

// The same for a piped process (chats, probes). Without a shell Windows finds only .exe and .com, so an npm install (a .cmd) is ENOENT. cmd.exe is
// not used: these arguments can hold user text. The launcher is read instead and what it starts is started directly. An .exe on Path keeps winning, as before.
// `native: false` keeps Codex's own script: it tells `codex update` which package manager installed it.
export function resolveAgentCommand(file, args = [], { platform = process.platform, arch = process.arch, env = process.env, exists = isFile, read = name => readFileSync(name, 'utf8'), realpath = realpathSync, node = process.execPath, native = true } = {}) {
  const asIs = { file, args };
  if (platform !== 'win32' || /[\\/]/.test(file) || path.win32.extname(file)) return asIs;
  if (pathDirs(env).some(dir => ['.com', '.exe'].some(extension => exists(path.win32.join(dir, file + extension))))) return asIs;
  const launcher = findLauncher(file, env, exists), target = launcher && launcherTarget(launcher, read);
  if (!target || !exists(target)) return asIs;
  if (/\.exe$/i.test(target)) return { file: target, args };
  if (!/\.[cm]?js$/i.test(target)) return asIs;
  const program = native && codexNative(target, { arch, exists, realpath });
  return program ? { file: program, args } : { file: node, args: [target, ...args] };
}

// Why an agent CLI did not start, for the chat.
export function agentStartError(file, error, { cwd, platform = process.platform, env = process.env, exists = isFile } = {}) {
  // A working folder that is gone is ENOENT too.
  if (error?.code !== 'ENOENT' || (cwd && !existsSync(cwd))) return `${file} 명령을 시작하지 못했습니다. 설치와 로그인을 확인하세요.`;
  const launcher = platform === 'win32' && findLauncher(file, env, exists);
  return launcher ? `${launcher}는 찾았지만 이 파일이 실행하는 프로그램을 찾지 못했습니다. ${file} CLI를 다시 설치하세요.`
    : `${file} 실행 파일을 PATH에서 찾지 못했습니다. 설치했는지 확인하세요.`;
}

// Every agent CLI started here is stopped, with what it started, when this server ends (agent-tree.js).
export function spawnAgent(file, args, options) {
  stopAgentsOnExit();
  const command = resolveAgentCommand(file, args, { env: options?.env ?? process.env });
  return trackAgent(spawn(command.file, command.args, options));
}
