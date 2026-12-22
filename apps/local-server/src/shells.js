import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const exists = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };

function onPath(names, env = process.env) {
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const name of names) for (const dir of dirs) { const file = path.join(dir, name); if (exists(file)) return file; }
  return null;
}

// Shells a terminal can start on this machine. `id` is what the setting stores: a stable name on Windows, the path elsewhere.
const readEtcShells = () => {
  try { return fs.readFileSync('/etc/shells', 'utf8').split('\n').map(line => line.trim()).filter(line => line.startsWith('/')); } catch { return []; }
};

export function detectShells({ platform = process.platform, env = process.env, isFile = exists, etcShells = readEtcShells } = {}) {
  const found = [];
  const add = (id, label, file) => { if (file && !found.some(item => item.id === id)) found.push({ id, label, path: file }); };
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter(Boolean);
    const systemRoot = env.SystemRoot || 'C:\\Windows';
    // PowerShell 7 is not in System32; the MSI/winget install and the Store package each put it somewhere else.
    const pwsh = onPath(['pwsh.exe'], env) || roots.map(root => path.join(root, 'PowerShell', '7', 'pwsh.exe')).find(isFile);
    add('pwsh', 'PowerShell 7', pwsh);
    const legacy = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    add('powershell', 'Windows PowerShell 5.1', isFile(legacy) ? legacy : onPath(['powershell.exe'], env));
    add('cmd', '명령 프롬프트 (cmd)', path.join(systemRoot, 'System32', 'cmd.exe'));
    add('gitbash', 'Git Bash', roots.map(root => path.join(root, 'Git', 'bin', 'bash.exe')).find(isFile));
    return found;
  }
  for (const file of [env.SHELL, ...etcShells()]) if (file && isFile(file)) add(file, path.basename(file), file);
  if (!found.length) add('/bin/sh', 'sh', '/bin/sh');
  return found;
}

// '' (or a shell that is no longer installed) means automatic: PowerShell 7 when present on Windows, otherwise the login shell.
// Every terminal and chat shell asks for the list: it is a scan of /etc/shells and (on Windows) of PATH, with a stat per entry; a shell installed now shows within 30 s.
let shellCache = null;
// detectShells checks every /etc/shells entry synchronously; callers on a hot path (each chat start) share this 30-second reading.
export const shellsNow = () => (shellCache && Date.now() - shellCache.at < 30_000 ? shellCache : shellCache = { at: Date.now(), list: detectShells() }).list;
export function resolveShell(preferred, shells = shellsNow(), { platform = process.platform, env = process.env } = {}) {
  const chosen = typeof preferred === 'string' && preferred ? shells.find(item => item.id === preferred) : undefined;
  if (chosen) return chosen;
  if (platform === 'win32') return shells.find(item => item.id === 'pwsh') || shells.find(item => item.id === 'powershell') || { id: 'powershell', label: 'Windows PowerShell 5.1', path: 'powershell.exe' };
  return shells.find(item => item.path === env.SHELL) || shells[0];
}

// The shell a workflow node names ("bash", "pwsh", …): the listed one of that id or file name, else (not on Windows) that file on PATH.
// On Windows bash and sh are Git Bash. null when this computer has none: a script written for one shell never runs in another.
export function namedShell(name, shells = shellsNow(), { platform = process.platform, env = process.env, find = onPath } = {}) {
  if (platform === 'win32') return shells.find(item => item.id === (name === 'bash' || name === 'sh' ? 'gitbash' : name)) ?? null;
  const listed = shells.find(item => item.id === name || path.basename(item.path) === name), file = listed ? null : find([name], env);
  return listed ?? (file ? { id: name, label: name, path: file } : null);
}

// Launcher agents and the command each one runs (apps/web/src/Panes.tsx).
const agentCommands = { claude: 'claude', codex: 'codex', grok: 'grok' };

// Agent ids whose command is in none of `dirs`. Windows runs only these extensions from a terminal.
export function missingAgents(dirs, { platform = process.platform, isFile = exists } = {}) {
  const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat', '.ps1'] : [''];
  return Object.entries(agentCommands).filter(([, command]) => !dirs.some(dir => extensions.some(ext => isFile(path.join(dir, command + ext))))).map(([id]) => id);
}

// The PATH a newly opened terminal would get right now, not the one this process started with: a CLI install edits the
// shell profile (macOS/Linux) or the registry (Windows), which the running app never sees. null when it cannot be read.
function freshPath(platform = process.platform) {
  const [file, args] = platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"]]
    : [process.env.SHELL || '/bin/sh', ['-ilc', 'printf "\\n__ADE_PATH__%s\\n" "$PATH"']];
  return new Promise(resolve => execFile(file, args, { timeout: 8000, windowsHide: true, encoding: 'utf8' }, (_error, stdout) => {
    const value = platform === 'win32' ? stdout?.trim() : /__ADE_PATH__(.*)/.exec(stdout || '')?.[1];
    resolve(value || null);
  }));
}

let agentCheck = null, fresh = { at: 0, dirs: null };
// Reading the PATH a new terminal would get starts an interactive login shell (profile, plugins: often a second of CPU), so that PATH is read
// at most every PATH_REUSE_MS; concurrent calls share one shell. Whether each CLI is there is looked up on every call (a few file checks), so
// an install into a folder already on PATH (npm -g, brew) shows at once, and only a folder new to the profile waits for the next read.
// `force` (an agent failed to start) reads the profile again. Folders new to the PATH also join this process's PATH, so terminals opened
// from now on can run what was just installed.
const PATH_REUSE_MS = 10 * 60_000;
export function checkAgents({ force = false } = {}) {
  const key = Object.keys(process.env).find(name => name.toLowerCase() === 'path') || 'PATH';
  // macOS/Linux terminals are shells that rebuild PATH from the profile, so that PATH decides; Windows terminals inherit ours.
  const answer = () => ({ missing: missingAgents(process.platform !== 'win32' && fresh.dirs?.length ? fresh.dirs : (process.env[key] || '').split(path.delimiter).filter(Boolean)) });
  if (!force && fresh.dirs && Date.now() - fresh.at < PATH_REUSE_MS) return Promise.resolve(answer());
  agentCheck ??= freshPath().then(value => {
    const current = (process.env[key] || '').split(path.delimiter).filter(Boolean);
    const dirs = (value || '').split(path.delimiter).filter(dir => dir && path.isAbsolute(dir));
    const added = dirs.filter(dir => !current.includes(dir));
    if (added.length) process.env[key] = [...current, ...added].join(path.delimiter);
    fresh = { at: Date.now(), dirs };
    return answer();
  }).finally(() => { agentCheck = null; });
  return agentCheck;
}
