import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fault } from './files.js';
import { stopAgentsOnExit, trackAgent } from './agent-tree.js';

// Windows only runs .exe through spawn(shell:false). `cursor-agent` is installed as .cmd/.ps1 launchers (Node refuses to spawn .cmd without a shell),
// so run the bundled node.exe + index.js of the newest version folder directly, exactly as the launcher does.
const VERSION = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/;
const versionKey = name => { const m = VERSION.exec(name); return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : -1; };

// A verify session's isolated HOME has no Cursor login, and `cursor-agent acp` opens the browser sign-in page for every process it starts.
// With the file credential store (set for such a HOME) and no auth.json or API key, do not start it at all.
export function cursorNeedsLogin(env = process.env, { platform = process.platform, exists = existsSync } = {}) {
  if (env.AGENT_CLI_CREDENTIAL_STORE !== 'file' || env.CURSOR_API_KEY || platform === 'win32') return false;
  const home = env.HOME || '';
  const auth = platform === 'darwin' ? path.join(home, '.cursor', 'auth.json') : path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'cursor', 'auth.json');
  return !exists(auth);
}

export function resolveAgentCommand(file, args = [], { platform = process.platform, env = process.env, exists = existsSync, list = dir => readdirSync(dir) } = {}) {
  if (file === 'cursor-agent' && cursorNeedsLogin(env, { platform, exists })) throw fault('CURSOR_LOGIN_REQUIRED', '이 세션에는 Cursor 로그인이 없습니다. 이 세션의 터미널에서 cursor-agent login을 한 번 실행하세요.', 409);
  if (platform !== 'win32' || file !== 'cursor-agent') return { file, args };
  const dirs = [];
  if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'cursor-agent'));
  for (const dir of String(env.Path ?? env.PATH ?? '').split(';')) if (dir && exists(path.join(dir, 'cursor-agent.cmd'))) dirs.push(dir);
  for (const dir of dirs) {
    let versions;
    try { versions = list(path.join(dir, 'versions')).filter(name => versionKey(name) >= 0).sort((a, b) => versionKey(b) - versionKey(a) || (a < b ? 1 : -1)); } catch { continue; }
    for (const name of versions) {
      const root = path.join(dir, 'versions', name), node = path.join(root, 'node.exe'), entry = path.join(root, 'index.js');
      if (exists(node) && exists(entry)) return { file: node, args: [entry, ...args] };
    }
  }
  return { file, args };
}

// A terminal (node-pty) on Windows starts exactly the file it is given: for a bare name it looks through Path for that very name and tries no
// extension, so `claude` is not found although claude.exe is there ("File not found: "). So the file is named in full here, found the way cmd.exe
// finds it (Path order, then extension). An npm install is a .cmd launcher, which only cmd.exe can run (the extensionless file next to it is a
// shell script). `args` must be fixed words, never user text: cmd.exe reads them once more.
const WINDOWS_PROGRAM = ['.exe', '.com', '.cmd', '.bat'];
const isFile = file => { try { return statSync(file).isFile(); } catch { return false; } };
const envValue = (env, name) => env[Object.keys(env).find(key => key.toLowerCase() === name)];
export function resolveTerminalCommand(file, args = [], { platform = process.platform, env = process.env, exists = isFile } = {}) {
  if (platform !== 'win32') return { file, args };
  let found = file;
  if (!/[\\/]/.test(file)) {
    const names = WINDOWS_PROGRAM.includes(path.win32.extname(file).toLowerCase()) ? [file] : WINDOWS_PROGRAM.map(extension => file + extension);
    const dirs = String(envValue(env, 'path') ?? '').split(';').map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => path.win32.isAbsolute(dir));
    for (const dir of dirs) { const hit = names.map(name => path.win32.join(dir, name)).find(exists); if (hit) { found = hit; break; } }
  }
  if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args };
  return { file: envValue(env, 'comspec') || path.win32.join(envValue(env, 'systemroot') || 'C:\\Windows', 'System32', 'cmd.exe'), args: ['/d', '/c', found, ...args] };
}

// Every agent CLI started here is stopped, with what it started, when this server ends (agent-tree.js).
export function spawnAgent(file, args, options) {
  const resolved = resolveAgentCommand(file, args, { env: options?.env ?? process.env });
  stopAgentsOnExit();
  return trackAgent(spawn(resolved.file, resolved.args, options));
}
