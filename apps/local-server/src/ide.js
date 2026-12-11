// "Open in IDE": finds the editors installed on this machine (VS Code family, Zed, JetBrains) and starts one on a project folder or file,
// and shows a path in the OS file manager. The server always runs on the user's own machine, so these open on their desktop.
// Editor launchers are found on disk and invoked with an absolute target path.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fault } from './files.js';

const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const list = dir => { try { return fs.readdirSync(dir); } catch { return []; } };

// VS Code and its forks share one command line (`<exe> <folder> -g <file>:<line>:<col>`); Zed takes `<folder> <file>:<line>:<col>`.
// Windows entries are the app's own .exe (Node cannot start a .cmd shim without a shell); macOS entries are the CLI script inside the app bundle.
const EDITORS = [
  { id: 'vscode', label: 'Visual Studio Code', kind: 'vscode', win: ['Microsoft VS Code/Code.exe'], mac: ['Visual Studio Code.app/Contents/Resources/app/bin/code'], linux: ['code'] },
  { id: 'vscode-insiders', label: 'VS Code Insiders', kind: 'vscode', win: ['Microsoft VS Code Insiders/Code - Insiders.exe'], mac: ['Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders'], linux: ['code-insiders'] },
  { id: 'cursor', label: 'Cursor', kind: 'vscode', win: ['cursor/Cursor.exe', 'Cursor/Cursor.exe'], mac: ['Cursor.app/Contents/Resources/app/bin/cursor'], linux: ['cursor'] },
  { id: 'windsurf', label: 'Windsurf', kind: 'vscode', win: ['Windsurf/Windsurf.exe'], mac: ['Windsurf.app/Contents/Resources/app/bin/windsurf'], linux: ['windsurf'] },
  { id: 'vscodium', label: 'VSCodium', kind: 'vscode', win: ['VSCodium/VSCodium.exe'], mac: ['VSCodium.app/Contents/Resources/app/bin/codium'], linux: ['codium'] },
  { id: 'zed', label: 'Zed', kind: 'zed', win: ['Zed/zed.exe', 'Zed/Zed.exe'], mac: ['Zed.app/Contents/MacOS/cli'], linux: ['zed', 'zeditor'] }
];

function pathDirs(env) { return (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean); }

// JetBrains products describe themselves: <install dir>/product-info.json (macOS: Contents/Resources/product-info.json) names the product and its launcher.
function jetbrains({ platform, env, home }) {
  const found = [];
  const roots = [];
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    roots.push(path.join(local, 'Programs'));
    for (const base of [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter(Boolean)) roots.push(path.join(base, 'JetBrains'));
    // Toolbox keeps each product under apps/<Product>/<channel>/<build>/.
    const toolbox = path.join(local, 'JetBrains', 'Toolbox', 'apps');
    for (const product of list(toolbox)) for (const channel of list(path.join(toolbox, product))) roots.push(path.join(toolbox, product, channel));
  } else if (platform === 'darwin') {
    roots.push('/Applications', path.join(home, 'Applications'));
    const toolbox = path.join(home, 'Library', 'Application Support', 'JetBrains', 'Toolbox', 'apps');
    for (const product of list(toolbox)) for (const channel of list(path.join(toolbox, product))) roots.push(path.join(toolbox, product, channel));
  } else {
    roots.push('/opt', path.join(home, '.local', 'share', 'JetBrains'));
    const toolbox = path.join(home, '.local', 'share', 'JetBrains', 'Toolbox', 'apps');
    for (const product of list(toolbox)) for (const channel of list(path.join(toolbox, product))) roots.push(path.join(toolbox, product, channel));
  }
  for (const root of roots) for (const name of list(root)) {
    const dir = path.join(root, name);
    // Toolbox's channel folder holds the build folder one level lower.
    for (const install of [dir, ...list(dir).map(child => path.join(dir, child))]) {
      const infoFile = [path.join(install, 'product-info.json'), path.join(install, 'Contents', 'Resources', 'product-info.json')].find(isFile);
      if (!infoFile) continue;
      let info; try { info = JSON.parse(fs.readFileSync(infoFile, 'utf8')); } catch { continue; }
      const launcherPath = info.launch?.[0]?.launcherPath;
      if (typeof info.name !== 'string' || typeof launcherPath !== 'string' || /\.\./.test(launcherPath)) continue;
      const base = infoFile.endsWith(path.join('Resources', 'product-info.json')) ? path.join(install, 'Contents') : install;
      const exe = path.join(base, ...launcherPath.replace(/^\.?\//, '').split('/'));
      if (isFile(exe)) { found.push({ id: `jetbrains:${info.productCode || info.name}`, label: info.name, kind: 'jetbrains', file: exe, version: String(info.version || '') }); break; }
    }
  }
  // The same product can be installed twice (Toolbox and a standalone copy): keep the newest.
  const best = new Map();
  for (const item of found) { const old = best.get(item.id); if (!old || old.version.localeCompare(item.version, undefined, { numeric: true }) < 0) best.set(item.id, item); }
  return [...best.values()].sort((a, b) => a.label.localeCompare(b.label));
}

// Editors found on this machine, in a stable order: VS Code family and Zed first, then JetBrains products by name.
export function detectIdes({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const out = [];
  const dirs = pathDirs(env);
  const programRoots = platform === 'win32'
    ? [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter(Boolean)
    : platform === 'darwin' ? ['/Applications', path.join(home, 'Applications')] : [];
  for (const editor of EDITORS) {
    let file = null;
    if (platform === 'linux') for (const name of editor.linux) for (const dir of dirs) { const candidate = path.join(dir, name); if (!file && isFile(candidate)) file = candidate; }
    else for (const root of programRoots) for (const relative of platform === 'win32' ? editor.win : editor.mac) { const candidate = path.join(root, ...relative.split('/')); if (!file && isFile(candidate)) file = candidate; }
    // Installed somewhere unusual but on PATH (a `code.cmd` shim): the app's .exe sits a few folders above it.
    if (!file && platform === 'win32') for (const dir of dirs) for (const relative of editor.win) {
      const exe = path.basename(relative), shim = editor.linux[0] + '.cmd';
      if (!isFile(path.join(dir, shim))) continue;
      for (let up = dir, depth = 0; depth < 5 && !file; depth++, up = path.dirname(up)) { const candidate = path.join(up, exe); if (isFile(candidate)) file = candidate; }
    }
    if (file) out.push({ id: editor.id, label: editor.label, kind: editor.kind, file });
  }
  out.push(...jetbrains({ platform, env, home }));
  return out;
}

// The command line for opening `target` (an absolute path) in an editor. A folder opens as the project; a file opens inside
// `root` as the project, at `line`/`column` when given. Pure, so it is tested without starting anything.
export function ideCommand(ide, { root, target, directory, line, column }) {
  const at = Number.isInteger(line) && line > 0 ? line : 0, col = at && Number.isInteger(column) && column > 0 ? column : 0;
  if (directory || target === root) return { file: ide.file, args: [target] };
  if (ide.kind === 'vscode') return { file: ide.file, args: [root, '-g', `${target}${at ? `:${at}${col ? `:${col}` : ''}` : ''}`] };
  if (ide.kind === 'zed') return { file: ide.file, args: [root, `${target}${at ? `:${at}${col ? `:${col}` : ''}` : ''}`] };
  return { file: ide.file, args: [root, ...(at ? ['--line', String(at), ...(col ? ['--column', String(col)] : [])] : []), target] };
}

// The file manager for "show in folder": Explorer selects the file, Finder reveals it, other desktops open the containing folder.
export function revealCommand({ target, directory, platform = process.platform }) {
  if (platform === 'win32') return { file: path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args: directory ? [target] : ['/select,', target] };
  if (platform === 'darwin') return { file: '/usr/bin/open', args: directory ? [target] : ['-R', target] };
  return { file: 'xdg-open', args: [directory ? target : path.dirname(target)] };
}
export function fileManagerName(platform = process.platform) { return platform === 'win32' ? '탐색기' : platform === 'darwin' ? 'Finder' : '파일 관리자'; }

// "Open in the browser" and "open with the default program" (what the OS has registered for the file). Both start whatever the user's system chose, so the file's kind is checked first:
// a browser is offered for what it can show, and the default program is refused for anything that would run (an installer, a script, a program).
const BROWSER_VIEWABLE = new Set([
  'html', 'htm', 'xhtml', 'shtml', 'mhtml', 'pdf', 'svg', 'xml', 'json', 'txt',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'apng', 'bmp', 'ico',
  'mp4', 'm4v', 'webm', 'ogv', 'mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'm4a', 'aac', 'weba'
]);
const WOULD_RUN = new Set([
  'exe', 'com', 'bat', 'cmd', 'msi', 'msp', 'scr', 'pif', 'ps1', 'psm1', 'vbs', 'vbe', 'wsf', 'wsh', 'hta', 'lnk', 'reg', 'cpl', 'jar',
  'app', 'command', 'tool', 'workflow', 'action', 'pkg', 'mpkg', 'dmg',
  'sh', 'bash', 'zsh', 'desktop', 'appimage', 'run'
]);
const WOULD_RUN_WINDOWS = new Set(['js', 'jse']); // Windows Script Host runs them; elsewhere they open in an editor
const extensionOf = file => path.extname(file).slice(1).toLowerCase();
/** What a click may do with `target`: `browser` when a browser can show it, `program` when the OS may open it with its default program. */
export function openChoices(target, stat, platform = process.platform) {
  if (!stat?.isFile()) return { browser: false, program: false };
  const extension = extensionOf(target);
  const runs = WOULD_RUN.has(extension) || (platform === 'win32' && WOULD_RUN_WINDOWS.has(extension)) || (platform !== 'win32' && (stat.mode & 0o111) !== 0); // an executable file would be started
  return { browser: BROWSER_VIEWABLE.has(extension), program: !runs };
}

export function defaultProgramCommand({ target, platform = process.platform }) {
  if (platform === 'win32') return { file: path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args: [target] };
  return { file: platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', args: [target] };
}

const capture = (file, args) => new Promise((resolve, reject) => execFile(file, args, { timeout: 5000, windowsHide: true, maxBuffer: 1 << 20 }, (error, stdout) => error ? reject(error) : resolve(String(stdout))));
/** The browser the system has registered for web links, as the OS stores it. `run` is the command reader (replaced in tests). */
export async function defaultBrowser({ platform = process.platform, home = os.homedir(), run = capture } = {}) {
  if (platform === 'darwin') {
    // The user's choice is the handler for https in LaunchServices; no entry means Safari, which macOS ships.
    const plist = path.join(home, 'Library', 'Preferences', 'com.apple.LaunchServices', 'com.apple.launchservices.secure.plist');
    const handlers = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]).then(text => JSON.parse(text).LSHandlers, () => []);
    const entry = (Array.isArray(handlers) ? handlers : []).find(item => item?.LSHandlerURLScheme === 'https' && typeof item.LSHandlerRoleAll === 'string');
    return { kind: 'bundle', id: entry?.LSHandlerRoleAll || 'com.apple.Safari' };
  }
  if (platform === 'win32') {
    const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    const choice = await run(reg, ['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId']).catch(() => '');
    const progId = /ProgId\s+REG_SZ\s+(\S+)/.exec(choice)?.[1];
    if (!progId) return null;
    const command = await run(reg, ['query', `HKCR\\${progId}\\shell\\open\\command`, '/ve']).catch(() => '');
    const exe = /REG_(?:EXPAND_)?SZ\s+(?:"([^"]+)"|(\S+))/.exec(command);
    return exe ? { kind: 'exe', id: (exe[1] || exe[2]).replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all) } : null; // %ProgramFiles% and the like
  }
  const desktop = (await run('xdg-settings', ['get', 'default-web-browser']).catch(() => '')).trim();
  return /^[\w.-]+\.desktop$/.test(desktop) ? { kind: 'desktop', id: desktop } : { kind: 'open', id: '' };
}
export function browserCommand({ target, browser, platform = process.platform }) {
  const url = pathToFileURL(target).href;
  if (platform === 'darwin') return { file: '/usr/bin/open', args: ['-b', browser?.id || 'com.apple.Safari', url] };
  if (platform === 'win32') {
    if (browser?.kind !== 'exe') throw fault('NOT_FOUND', '기본 브라우저를 찾지 못했습니다. 기본 프로그램으로 열어 보세요.', 404);
    return { file: browser.id, args: [url] };
  }
  return browser?.kind === 'desktop' ? { file: 'gtk-launch', args: [browser.id, url] } : { file: 'xdg-open', args: [url] };
}

// What a started editor must not inherit: Electron's "run as plain Node" switch would turn a VS Code fork into a Node REPL, and
// ADE's own tokens have no business in the editor's terminals.
function cleanEnv(env) {
  const next = { ...env };
  for (const key of Object.keys(next)) if (key === 'ELECTRON_RUN_AS_NODE' || key === 'NODE_OPTIONS' || key.startsWith('ADE_')) delete next[key];
  return next;
}

// Starts a detached GUI process and resolves once it has started (or rejects when it cannot). Explorer exits with 1 on success, so the exit code is ignored.
export function launch({ file, args }, { spawnProcess = spawn, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawnProcess(file, args, { detached: true, stdio: 'ignore', env: cleanEnv(env) }); } catch (error) { reject(fault('LAUNCH_FAILED', `실행하지 못했습니다: ${error.message}`, 500)); return; }
    child.once('error', error => reject(fault('LAUNCH_FAILED', `실행하지 못했습니다: ${error.code === 'ENOENT' ? '프로그램을 찾을 수 없습니다.' : error.message}`, 500)));
    child.once('spawn', () => { child.unref(); resolve({}); });
  });
}

// Detection touches the disk a few dozen times, so a menu opened again soon reuses the last answer.
let cached = null;
export function listIdes(options = {}, now = Date.now()) {
  if (!options.force && cached && now - cached.at < 30_000) return cached.value;
  const ides = detectIdes(options);
  cached = { at: now, value: { ides: ides.map(({ id, label, kind }) => ({ id, label, kind })), fileManager: fileManagerName(options.platform) }, raw: ides };
  return cached.value;
}
export function findIde(id) {
  if (!cached || Date.now() - cached.at >= 30_000) listIdes({ force: true });
  return cached.raw.find(item => item.id === id);
}

// A chip can point outside the project (a sibling repo, a build output elsewhere on this PC): `requested` is then absolute or `../…` from `root`.
// Opening only shows the place in an editor or the file manager, so nothing is read or written, but a network share is refused (stat alone would reach out to it).
export function outsideTarget(root, requested) {
  if (typeof requested !== 'string' || requested.includes('\0')) throw fault('INVALID_INPUT', '경로를 확인하세요.');
  const target = path.resolve(root, requested);
  if (/^[\\/]{2}/.test(requested) || (process.platform === 'win32' && /^\\\\/.test(target))) throw fault('INVALID_INPUT', '네트워크 경로는 열 수 없습니다.');
  return target;
}

export async function resolveIdeTarget(requested, roots) {
  const [root] = roots;
  const target = outsideTarget(root, requested);
  if (path.isAbsolute(requested)) return { root, target };
  if (roots.length === 1 && await fs.promises.stat(target).then(() => true, () => false)) return { root, target };
  // A chat reply may use either its worktree or the original project as the base.
  for (const base of roots) {
    const candidate = base === root ? target : outsideTarget(base, requested);
    const found = await fs.promises.stat(candidate).then(() => true, error => error.code !== 'ENOENT' && error.code !== 'ENOTDIR');
    if (found) return { root: base, target: candidate };
  }
  return { root, target: (await findInSubfolder(roots, requested)) ?? target };
}

// A reply often names a file by its bare name while the file sits one folder down (a workspace of sibling repos). When no base holds it, look one level down
// and use the match only when it is unambiguous: two folders with the same file name leave the guess to the user.
async function findInSubfolder(roots, requested) {
  if (path.isAbsolute(requested) || requested.split(/[\\/]/).includes('..')) return null;
  const found = new Set();
  for (const base of roots) {
    const entries = await fs.promises.readdir(base, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const candidate = path.join(base, entry.name, requested);
      if (await fs.promises.stat(candidate).then(() => true, () => false)) found.add(candidate);
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

// Opens `target` (absolute; inside `root`, or outside the project, see outsideTarget) in editor `ideId`, in the file manager when `ideId` is 'files',
// in the default browser for 'browser', or with the program the OS has registered for it for 'default'.
export async function openPath({ ide: ideId, root, target, line, column }) {
  const stat = await fs.promises.stat(target).catch(() => null);
  if (!stat) throw fault('NOT_FOUND', `파일을 찾을 수 없습니다: ${target}`, 404);
  const directory = stat.isDirectory();
  if (ideId === 'files') return launch(revealCommand({ target, directory }));
  if (ideId === 'browser' || ideId === 'default') {
    const choices = openChoices(target, stat);
    if (ideId === 'browser') {
      if (!choices.browser) throw fault('INVALID_INPUT', '브라우저로 열 수 없는 파일입니다.');
      return launch(browserCommand({ target, browser: await defaultBrowser() }));
    }
    if (!choices.program) throw fault('INVALID_INPUT', '실행될 수 있는 파일이나 폴더는 기본 프로그램으로 열지 않습니다.');
    return launch(defaultProgramCommand({ target }));
  }
  const ide = findIde(ideId);
  if (!ide) throw fault('NOT_FOUND', '이 컴퓨터에서 해당 편집기를 찾을 수 없습니다. 설치를 확인하세요.', 404);
  if (!directory && !stat.isFile()) throw fault('INVALID_INPUT', '파일이나 폴더만 열 수 있습니다.');
  // A file outside the project opens with its own folder as the editor's project, not with the chat's folder added to the window.
  const relative = path.relative(root, target), inProject = relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  return launch(ideCommand(ide, { root: inProject ? root : path.dirname(target), target, directory, line, column }));
}
