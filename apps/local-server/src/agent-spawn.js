import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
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
  stopAgentsOnExit();
  return trackAgent(spawn(file, args, options));
}
