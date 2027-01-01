// Plugins: folders dropped into <userData>/plugins that add a feature MoonerADE does not ship (docs/PLUGINS.md). Off by
// default. Turning plugins on and approving each one happens in native dialogs; an approval pins the folder's content hash,
// so a plugin that changes on disk (an update, or something in a terminal editing it) stops until it is approved again.
// Each approved plugin runs as its own Node process and talks to the main process over IPC only.
// A plugin .zip is installed only after one native dialog that shows what approving it shows (installZip).
// Kept free of Electron so it can be tested: `crypto` is safeStorage or a stand-in, `spawnHost`, `ask` and `extractZip` are injected.
import { observeSignature } from './release-signature.js';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pluginApi } from '../../plugin-api/active.js';
import { fail, ID, plainText, pluginIdentity, pluginSource, str } from '../../plugin-api/metadata.js';
import { validClip } from './clipboard-share.js';
import { readChangelog } from './release-notes.js';
import { HOST_GRANTS } from '../../plugin-api/v8/host.js';
import { legacyGrants } from './legacy-grants.js';
import { createPluginRemote, pluginOps } from './plugin-remote.js';
import { CHECK_EVERY_MS, DEFAULT_UPDATE_MODE, FIRST_CHECK_MS, HUB_CHECK_EVERY_MS, UPDATE_MODES, credentialLabel, isNewer, sourceKey, sourceKind, sourceLabel, versionText } from './plugin-updates.js';

// An MCP tool name as the agents see it (Claude: mcp__<server>__<tool>, Codex: disabled_tools). Also safe inside TOML literal strings.
export const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
export const MAX_FILES = 2000, MAX_BYTES = 32 * 1024 * 1024;
const MAX_MANIFEST = 64 * 1024;
// A development folder (approveDev): any folder on this PC that the user picked once. It runs without being approved again after an
// edit, so the folders a build or package manager fills are left out of its hash (they are neither watched nor listed).
export const DEV_PREFIX = 'dev:';
export const DEV_SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', '.cache']);
const MAX_DEV_PATH = 1024;
const MAX_STORAGE = 64 * 1024;
// A plugin's icon (plugin.json `icon`): one SVG file in its folder. The page draws it only as a CSS mask (an image: no script runs,
// nothing is fetched), in the colour of the text around it, so a plugin's icon sits with the app's own line icons.
const MAX_ICON = 32 * 1024;
const SVG_START = /^﻿?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i;
const RESTARTS = 3, RESTART_WINDOW_MS = 60_000, ACTION_TIMEOUT_MS = 5 * 60_000;
// Workspace relay: what a host may ask for, and how much output may wait for a host that stops reading before its session is closed.
const SESSION_ID = /^[\w-]{1,64}$/, WORKSPACE_BACKLOG = 8 * 1024 * 1024;
// Workspace requests MoonerADE answers itself instead of passing them to the local server (relayWorkspace).
const APP_ACTIONS = new Set(['app/update-status', 'app/update', 'app/update-prefs', 'app/update-prefs/set', 'app/activity', 'plugins/list', 'plugins/update-status', 'plugins/update', 'plugins/state', 'plugins/manage']);
// Feedback submission (plugins that declared `feedback`): how long an upload may take before MoonerADE gives up on the answer.
export const FEEDBACK_TIMEOUT_MS = 120_000;
export const FEEDBACK_STATUS_TIMEOUT_MS = 40_000;
const NO_FEEDBACK_PLUGIN = '원격 접속 플러그인을 설치하고 로그인하면 피드백을 제출할 수 있습니다.';

// These helpers are also used by the verification harness and contract tests.
export const validView = view => pluginApi.defaultContract?.host.validView(view);
export const validBadge = badge => pluginApi.defaultContract?.host.validBadge(badge);
export const pluginTerminal = (manifest, ...args) => pluginApi.get(manifest.apiVersion ?? pluginApi.defaultContract?.version)?.host.pluginTerminal(manifest, ...args);

export function validManifest(value, registry = pluginApi) {
  const identity = pluginIdentity(value);
  const contract = registry.get(identity.apiVersion);
  if (!contract) throw fail(registry.describe(identity.apiVersion), 'PLUGIN_API_UNSUPPORTED');
  return contract.host.validManifest(value, identity);
}

// SHA-256 over every file's relative path, size and bytes, in path order. Links are refused: what is hashed must be what runs.
// So is anything that is neither a file nor a folder: Node would read a FIFO or a device found at a module path, and the
// hash would not cover what it reads.
// `skip`: folder names left out at any depth (a development folder's DEV_SKIP).
export function treeHash(dir, { skip = null } = {}) {
  const files = [];
  let total = 0;
  const walk = (folder, prefix) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (skip?.has(entry.name) && entry.isDirectory()) continue;
      const full = path.join(folder, entry.name), rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw fail(`링크는 플러그인에 넣을 수 없습니다: ${rel}`);
      if (stat.isDirectory()) walk(full, rel);
      else if (stat.isFile()) {
        total += stat.size;
        if (files.push({ rel, full, size: stat.size }) > MAX_FILES || total > MAX_BYTES) throw fail('플러그인 파일이 너무 많거나 큽니다.');
      } else throw fail(`파일이나 폴더가 아닌 것은 플러그인에 넣을 수 없습니다: ${rel}`);
    }
  };
  walk(dir, '');
  const hash = createHash('sha256');
  for (const file of files) { hash.update(`${file.rel}\0${file.size}\0`); hash.update(fs.readFileSync(file.full)); }
  return hash.digest('hex');
}

// The checked plugin.json of one plugin folder.
function readManifestValue(folder) {
  const file = path.join(folder, 'plugin.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) throw fail('plugin.json이 없습니다.');
  if (!stat.isFile() || stat.size > MAX_MANIFEST) throw fail('plugin.json이 올바르지 않습니다.');
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error instanceof SyntaxError) throw fail('plugin.json을 읽을 수 없습니다.'); throw error; }
  return value;
}
export function readManifest(folder, registry = pluginApi) {
  return validManifest(readManifestValue(folder), registry);
}
// The plugin's icon as SVG text, or null when it has none or it cannot be used (too large, not an SVG): a bad icon only costs the
// icon (the generic one is drawn), never the plugin.
export function readIcon(folder, manifest) {
  if (!manifest.icon) return null;
  const file = path.join(folder, ...manifest.icon.split('/')), stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_ICON) return null;
  const text = fs.readFileSync(file, 'utf8');
  return SVG_START.test(text) && /<\/svg>\s*$/i.test(text) ? text.replace(/^﻿/, '') : null;
}
// The files and folder the manifest names must be there (and be a file / a folder, not a link).
export function checkPluginFiles(folder, manifest) {
  for (const target of [manifest.main, manifest.mcp?.script, manifest.ui?.orchestration?.entry, manifest.ui?.page?.entry, ...(manifest.ui?.panels ?? []).map(panel => panel.entry), ...(manifest.ui?.cards ?? []).map(card => card.entry), ...(manifest.slashCommands ?? []).map(command => command.prompt)].filter(Boolean)) if (!fs.lstatSync(path.join(folder, target), { throwIfNoEntry: false })?.isFile()) throw fail(`${target} 파일이 없습니다.`);
  if (manifest.terminal?.bin && !fs.lstatSync(path.join(folder, manifest.terminal.bin), { throwIfNoEntry: false })?.isDirectory()) throw fail(`${manifest.terminal.bin} 폴더가 없습니다.`);
}

// Every folder directly in `dir` that has a plugin.json. A folder that fails is listed with its error instead of dropped,
// so the settings page can say why. A second folder with an id already taken is refused.
// `builtin` marks the plugins that ship inside the app (their folder key is `builtin:<name>`); `seen` carries ids already taken,
// so a plugin in the user's folder can never shadow a built-in one.
export function scanPlugins(dir, { builtin = false, seen = new Set(), registry = pluginApi } = {}) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const list = [];
  for (const entry of entries.filter(item => item.isDirectory()).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const folder = path.join(dir, entry.name);
    if (!fs.lstatSync(path.join(folder, 'plugin.json'), { throwIfNoEntry: false })) continue;
    list.push(scanFolder(folder, builtin ? `builtin:${entry.name}` : entry.name, { builtin, seen, registry }));
  }
  return list;
}
// Watches the development folders (manager.devDirs()) and rescans shortly after an edit, which restarts an edited one (reconcile).
// `sync()` follows the list after it may have changed (a folder added or removed, plugins turned on or off). Edits inside DEV_SKIP are
// ignored, as are the editors' swap and backup files.
export function createDevWatchers({ manager, delayMs = 300, watch = (folder, listener) => fs.watch(folder, { recursive: true }, listener), log = console }) {
  const watchers = new Map();
  let timer = null;
  const ignored = file => !file || String(file).split(/[\\/]/).some(part => DEV_SKIP.has(part)) || /(^|[\\/])(\.#|#)|~$|\.sw[px]$|\.DS_Store$/.test(String(file));
  const kick = file => {
    if (ignored(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => { try { manager.rescan(); } catch (error) { log.warn(`개발 폴더를 다시 읽지 못했습니다: ${error.message}`); } }, delayMs);
    timer.unref?.();
  };
  function sync() {
    const want = new Set(manager.devDirs());
    for (const [folder, watcher] of watchers) if (!want.has(folder)) { watcher.close(); watchers.delete(folder); }
    for (const folder of want) {
      if (watchers.has(folder)) continue;
      try {
        const watcher = watch(folder, (_event, file) => kick(file));
        watcher.on?.('error', error => { watcher.close(); watchers.delete(folder); log.warn(`개발 폴더 감시 오류: ${error.message}`); });
        watchers.set(folder, watcher);
      } catch (error) { log.warn(`개발 폴더를 감시할 수 없습니다: ${error.message}`); }
    }
  }
  const close = () => { clearTimeout(timer); for (const watcher of watchers.values()) watcher.close(); watchers.clear(); };
  return { sync, close, get folders() { return [...watchers.keys()]; } };
}
// One plugin folder as a list item (scanPlugins). `dev` marks a development folder: its key is `dev:<absolute path>` and its hash
// leaves out DEV_SKIP.
export function scanFolder(folder, key, { builtin = false, dev = false, seen = new Set(), registry = pluginApi } = {}) {
  const item = { folder: key, dir: folder, manifest: null, hash: null, error: null, ...(builtin && { builtin: true }), ...(dev && { dev: true }) };
  try {
    const value = readManifestValue(folder);
    const identity = pluginIdentity(value);
    const contract = registry.get(identity.apiVersion);
    item.identity = identity;
    if (contract) item.manifest = contract.host.validManifest(value, identity);
    if (seen.has(identity.id)) throw fail(`같은 id(${identity.id})의 플러그인이 이미 있습니다.`);
    seen.add(identity.id);
    item.apiStatus = registry.status(identity.apiVersion);
    if (!contract) {
      try { identity.source = pluginSource(value, identity.id); } catch { /* The disabled item can still be replaced using a ZIP. */ }
      throw fail(registry.describe(identity.apiVersion), 'PLUGIN_API_UNSUPPORTED');
    }
    checkPluginFiles(folder, item.manifest);
    item.hash = folderHash(item);
    item.commands = binCommands(folder, item.manifest);
    item.icon = readIcon(folder, item.manifest);
    item.notes = readChangelog(folder);
    item.slash = readSlashCommands(folder, item.manifest);
  } catch (error) { item.error = error.message; }
  return item;
}
export const folderHash = item => treeHash(item.dir, item.dev ? { skip: DEV_SKIP } : undefined);
// The development folders the user added (approveDev), each scanned in place. Its id must still be the one it was added with:
// a folder whose plugin.json now names another id is listed with an error until it is added again.
export function scanDevPlugins(entries, { seen = new Set(), registry = pluginApi } = {}) {
  return entries.map(({ id, dir }) => {
    const item = fs.lstatSync(path.join(dir, 'plugin.json'), { throwIfNoEntry: false })
      ? scanFolder(dir, `${DEV_PREFIX}${dir}`, { dev: true, seen, registry })
      : { folder: `${DEV_PREFIX}${dir}`, dir, dev: true, manifest: null, hash: null, error: '개발 폴더에 plugin.json이 없습니다.' };
    const found = item.manifest?.id ?? item.identity?.id;
    if (!item.error && found !== id) item.error = `plugin.json의 id가 ${id}에서 ${found}(으)로 바뀌었습니다. 개발 폴더를 다시 추가하세요.`;
    if (!item.manifest && !item.identity) item.identity = { id, name: path.basename(dir), version: null };
    return item;
  });
}

// The chat slash commands of an API v3 plugin with their prompt text, read once at scan time (the tree hash covers the files, so what the
// chat sends is what was approved). A prompt file that is too large fails the plugin, like a missing one.
const MAX_PROMPT = 16 * 1024;
export function readSlashCommands(folder, manifest) {
  return (manifest.slashCommands ?? []).map(command => {
    const file = path.join(folder, ...command.prompt.split('/')), stat = fs.lstatSync(file);
    if (stat.size > MAX_PROMPT) throw fail(`${command.prompt} 파일이 너무 큽니다(16 KiB 이하).`);
    const prompt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\0/g, '').trim();
    if (!prompt) throw fail(`${command.prompt} 파일이 비어 있습니다.`);
    return { name: command.name, description: command.description, ...(command.hint && { hint: command.hint }), prompt };
  });
}

// The commands a plugin's terminal.bin folder puts on PATH, by name: `x`, `x.cmd` and `x.ps1` are one command. Script files
// (.js and the like) are what those launchers run, not commands of their own. Shown on the settings page only.
const LAUNCHER = /^[^.]+(\.(cmd|bat|ps1|exe|com|sh))?$/i;
export function binCommands(folder, manifest) {
  if (!manifest.terminal?.bin) return [];
  let entries;
  try { entries = fs.readdirSync(path.join(folder, ...manifest.terminal.bin.split('/')), { withFileTypes: true }); } catch { return []; }
  const names = new Set();
  for (const entry of entries) {
    if (!entry.isFile() || !LAUNCHER.test(entry.name)) continue;
    const name = plainText(entry.name.replace(/\.[^.]+$/, '')).slice(0, 60);
    if (name) names.add(name);
  }
  return [...names].sort().slice(0, 20);
}

// ---- plugin zips ----------------------------------------------------------------------------------------------------
// The OS's own bsdtar reads zips; no unzip code of our own. (GNU tar cannot, so elsewhere a `bsdtar` on PATH is used.)
export function systemTar(platform = process.platform, env = process.env) {
  if (platform === 'win32') return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'tar.exe');
  if (platform === 'darwin') return '/usr/bin/tar';
  return 'bsdtar';
}
const runFile = (file, args) => new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
  if (error) reject(fail(`zip을 풀 수 없습니다: ${String(stderr || error.message).trim().split(/\r?\n/)[0].slice(0, 300)}`, 'PLUGIN_ZIP'));
  else resolve(stdout);
}));
// What a zip may hold, from `tar -tf` (names) and `tar -tvf` (types and sizes), checked before anything is written:
// only files and folders, relative paths that stay inside, and no more than a plugin folder may hold.
export function checkZipListing(names, verbose) {
  const lines = text => text.split(/\r?\n/).filter(line => line.length > 0);
  const list = lines(names), detail = lines(verbose);
  if (list.length === 0) throw fail('zip이 비어 있습니다.', 'PLUGIN_ZIP');
  if (list.length !== detail.length) throw fail('zip 안의 이름을 읽을 수 없습니다.', 'PLUGIN_ZIP');
  let files = 0, bytes = 0;
  for (const [index, name] of list.entries()) {
    const parts = name.replace(/\/+$/, '').split(/[\\/]/);
    if (/^[\\/]/.test(name) || name.includes(':') || name.includes('\0') || parts.some(part => part === '..' || part === '')) throw fail(`zip 안에 플러그인 폴더 밖을 가리키는 경로가 있습니다: ${name.slice(0, 200)}`, 'PLUGIN_ZIP');
    const match = /^([-d])\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s/.exec(detail[index]);
    if (!match || / link to | -> /.test(detail[index])) throw fail(`링크나 파일이 아닌 것은 플러그인에 넣을 수 없습니다: ${name.slice(0, 200)}`, 'PLUGIN_ZIP');
    if (match[1] === '-') { files += 1; bytes += Number(match[2]); }
    if (files > MAX_FILES || bytes > MAX_BYTES) throw fail('플러그인 파일이 너무 많거나 큽니다.', 'PLUGIN_ZIP');
  }
}
// extractZip({ zip, dest }) fills the existing, empty folder `dest`.
export function createZipExtractor({ tar = systemTar(), run = runFile } = {}) {
  return async ({ zip, dest }) => {
    checkZipListing(await run(tar, ['-tf', zip]), await run(tar, ['-tvf', zip]));
    await run(tar, ['-xf', zip, '-C', dest]);
  };
}
// Finder adds these next to the folder it compressed.
const ZIP_EXTRAS = new Set(['__MACOSX', '.DS_Store']);
// plugin.json at the top of the zip, or inside its one top-level folder.
function zipPluginRoot(staging) {
  if (fs.lstatSync(path.join(staging, 'plugin.json'), { throwIfNoEntry: false })) return staging;
  const entries = fs.readdirSync(staging, { withFileTypes: true }).filter(entry => !ZIP_EXTRAS.has(entry.name));
  if (entries.length === 1 && entries[0].isDirectory() && fs.lstatSync(path.join(staging, entries[0].name, 'plugin.json'), { throwIfNoEntry: false })) return path.join(staging, entries[0].name);
  throw fail('zip 맨 위나 그 안의 폴더 하나에 plugin.json이 있어야 합니다.', 'PLUGIN_ZIP');
}
// Rename, or copy and remove when the plugin folder is on another volume.
function moveFolder(from, to) {
  try { fs.renameSync(from, to); return; } catch (error) { if (!['EXDEV', 'EPERM'].includes(error.code)) throw error; }
  try { fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true }); }
  catch (error) { fs.rmSync(to, { recursive: true, force: true }); throw error; }
  fs.rmSync(from, { recursive: true, force: true });
}

// A just-stopped process, a virus scanner or the file indexer can still hold a folder for a moment on Windows.
function renameRetry(from, to, tries = 10) {
  for (let attempt = 1; ; attempt++) {
    try { fs.renameSync(from, to); return; }
    catch (error) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code) || attempt >= tries) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

// ---- what a plugin is allowed, as the approval and install dialogs list it ------------------------------------------
// Keep old files on the same volume until the new contents and approval are committed.
function replaceInstalledFolders(dir, root, id, folders, commit, log) {
  const backup = fs.mkdtempSync(path.join(dir, '.ade-plugin-backup-'));
  const target = path.join(dir, id), saved = [];
  let moved = false, recoveryFailed = false;
  try {
    for (const folder of folders) {
      const location = path.join(backup, String(saved.length));
      renameRetry(folder, location);
      saved.push({ folder, location });
    }
    moveFolder(root, target);
    moved = true;
    commit();
  } catch (error) {
    try {
      if (moved) fs.rmSync(target, { recursive: true, force: true });
      for (const { folder, location } of saved.reverse()) fs.renameSync(location, folder);
    } catch (restoreError) {
      recoveryFailed = true;
      log.error?.(`플러그인 ${id} 복구 실패. 백업 위치: ${backup}`, restoreError);
      throw fail(`이전 플러그인을 복구하지 못했습니다. 백업 위치: ${backup}`, 'PLUGIN_RECOVERY');
    }
    throw error;
  } finally {
    if (!recoveryFailed) {
      try { fs.rmSync(backup, { recursive: true, force: true }); }
      catch (error) { log.warn(`플러그인 백업을 지우지 못했습니다: ${error.message}`); }
    }
  }
}

// What a draft's target says in a dialog (API v6 sched/draft/exec): the tool and its arguments, each cut short.
const draftTarget = target => {
  const value = target && typeof target === 'object' ? target : {};
  const args = Object.entries(value.args && typeof value.args === 'object' ? value.args : {}).slice(0, 8)
    .map(([key, item]) => `${plainText(key).slice(0, 40)}: ${plainText(typeof item === 'string' ? item : JSON.stringify(item) ?? '').slice(0, 80)}`);
  return [`대상: ${[value.server, value.tool].filter(item => typeof item === 'string').map(item => plainText(item).slice(0, 60)).join(' ') || '알 수 없음'}`, ...args].join('\n');
};
// What a plugin does for the app beyond a plugin's own reach (API v8 `host`).
export const hostGrants = manifest => manifest?.host ?? legacyGrants(manifest);
const HOST_LINES = {
  devices: '연결을 허용한 폰과 다른 PC가 이 PC 전체를 이 창에서처럼 쓰게 합니다. 프로젝트, 터미널, 채팅, 설정, 플러그인 관리가 모두 포함됩니다.',
  clipboard: '이 PC의 클립보드를 연결된 기기와 주고받습니다.',
  peers: '다른 PC의 에이전트와 메시지를 주고받고, 내 PC끼리 서로 연결하게 합니다.',
  console: '다른 플러그인의 콘솔 탭을 연결된 기기에서 쓰게 합니다.',
  'self-update': '연결된 기기에서 이 플러그인을 업데이트할 수 있게 합니다. 새 버전이 연결되지 않으면 이전 버전으로 되돌립니다.'
};
export function grantsFor(manifest) {
  return [
    manifest.main && '별도 프로세스로 실행되며 이 컴퓨터에서 MoonerADE와 같은 권한을 갖습니다.',
    // API v5: a screen in a sandboxed frame, with no network and nothing but what ADE hands it (apps/local-server/src/orch-stage-frame.js).
    manifest.ui?.orchestration && `오케스트레이션 화면에 보기(${manifest.ui.orchestration.name})를 더합니다. 이 보기는 격리된 창에서 돌며 네트워크와 파일에 닿지 못하고, 오케스트레이터의 현황만 받습니다.`,
    // API v6: a page of its own in the scheduler, as closed as the screen above, and the scheduler data it declared.
    manifest.ui?.page && `스케줄러에 화면(${manifest.ui.page.name})을 더합니다. 이 화면은 격리된 창에서 돌며 네트워크와 파일에 닿지 못하고, 아래에 선언한 스케줄러 데이터만 다룹니다.`,
    // API v7: panels in the workspace, in the same closed frame.
    manifest.ui?.panels && `작업 화면에 탭이나 분할 칸으로 여는 패널(${manifest.ui.panels.map(panel => panel.name).join(', ')})을 더합니다. 패널은 격리된 창에서 돌며 네트워크와 파일에 닿지 못합니다.`,
    // API v8: cards in the chat for the plugin's own tools, in the same closed frame.
    manifest.ui?.cards && `에이전트가 이 플러그인의 도구(${manifest.ui.cards.map(card => card.tool).join(', ')})를 실행하는 동안 채팅에 카드를 보여 줍니다. 카드는 격리된 창에서 돌며 그 도구의 입력만 받습니다.`,
    manifest.read && `패널이 ${[manifest.read.includes('projects') && '프로젝트 이름과 경로', manifest.read.includes('chats') && '열린 채팅의 제목과 상태'].filter(Boolean).join(', ')}를 읽습니다. 대화 내용은 읽지 않습니다.`,
    manifest.scheduler?.dbs.length && `스케줄러 DB(${manifest.scheduler.dbs.join(', ')})의 레코드를 읽고 쓰고, 그 초안과 질문을 사용자 대신 다룹니다. 초안을 보낼 때는 MoonerADE가 먼저 확인 창을 띄웁니다.`,
    manifest.scheduler?.workflows.length && `스케줄러 워크플로(${manifest.scheduler.workflows.join(', ')})를 실행하고 기록을 읽습니다.`,
    manifest.terminal && `새로 여는 MoonerADE 터미널에 명령${manifest.terminal.bin ? `(${manifest.terminal.bin} 폴더)` : ''}과 환경 변수${manifest.terminal.envPrefix ? `(${manifest.terminal.envPrefix}*)` : ''}를 추가합니다.`,
    manifest.mcp && `MoonerADE 터미널에서 실행한 Claude Code와 Codex에 MCP 도구(${manifest.mcp.name})를 줍니다. 에이전트가 그 도구를 직접 쓸 수 있습니다.`,
    manifest.workspace && '이 PC의 프로젝트와 터미널을 열고 조작할 수 있습니다.',
    ...hostGrants(manifest).map(grant => HOST_LINES[grant]),
    manifest.feedback && '피드백 요청에서 제출한 피드백(본문과 스크린샷)을 받아 개발자에게 전송합니다.',
    manifest.header && '앱 상단 바에 버튼을 추가하고, 누르면 플러그인 패널을 엽니다.',
    manifest.console && '작업 화면에 이 플러그인의 콘솔 탭을 열 수 있게 하고, 그 탭에서 입력한 명령을 받아 처리합니다.',
    manifest.slashCommands?.length && `채팅에 명령(${manifest.slashCommands.map(command => `/${command.name}`).join(', ')})을 추가합니다. 고르면 플러그인이 정한 지시문을 에이전트에게 보냅니다.`
  ].filter(Boolean);
}
// `place` is the folder or zip line.
const sourceLine = manifest => !manifest.source ? '' : sourceKind(manifest.source) === 'hub' ? `\n업데이트 출처: ${sourceLabel(manifest.source)}` : `\n업데이트 출처: ${sourceLabel(manifest.source)} (릴리스)`;
// The home folder as `~`: a long absolute path wraps badly in a native dialog and says nothing more.
const shortPath = file => { const home = os.homedir(); return file === home || file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file; };
const pluginDetail = (manifest, hash, place) => `${manifest.description ? `${manifest.description}\n\n` : ''}요청하는 권한\n${grantsFor(manifest).map(line => `• ${line}`).join('\n')}\n\n정보\nid: ${manifest.id} · 플러그인 API v${manifest.apiVersion ?? pluginApi.defaultContract.version}${sourceLine(manifest)}\n${place}\nSHA-256: ${hash}`;
// What a remote device's plugin page shows, read only, from the window's snapshot (`self`: the remote-access plugin that asks). `detail`: also what the page
// draws like the PC's own (icon, tools, how far the setup got, notes). Never a folder, env names, sign-in state or what a plugin's own settings
// hold (its view can carry accounts, pairing links and field values): only that it has some.
export function remotePluginList(state, self, detail = false) {
  return {
    ...(detail && { enabled: state.enabled }),
    plugins: state.plugins.filter(item => item.id).map(item => ({
      id: item.id, name: item.name, version: item.version, description: item.description, state: item.state, error: item.error, builtin: item.builtin,
      enabled: item.builtin ? item.builtinEnabled !== false : item.state === 'running', self: item.id === self,
      // A console tab it offers (running, API v2 `console`), with its icon for the tab: a remote device opens it like the window does.
      ...(item.console && { console: true, icon: item.icon ?? null }),
      update: item.update ? { available: Boolean(item.update.available), latest: item.update.latest ?? null, status: item.update.status ?? null } : null,
      ...(detail && {
        icon: item.icon, apiVersion: item.apiVersion, apiStatus: item.apiStatus, terminal: item.terminal, mcp: item.mcp, mcpChatOnly: item.mcpChatOnly, workspace: item.workspace,
        commands: item.commands, slash: item.slash, tools: item.tools, setup: item.setup, notes: item.notes,
        ...(item.dev && { dev: true }), ...(item.builtinUpdate && { builtinUpdate: item.builtinUpdate }),
        // A step's own text (`detail`) is the plugin's and may name an account; the guide falls back to plugin.json's.
        steps: item.view?.setup?.map(({ id, status, label, optional }) => ({ id, status, label, optional })) ?? null,
        settings: Boolean(item.view && (item.view.fields?.length || item.view.actions?.length || item.view.info?.length || item.view.lists?.length || item.view.qr))
      })
    }))
  };
}
// What an update asks for that the installed version did not: new grants, or updates from another place (another repository,
// or the Hub instead of GitHub). An update that asks for more is never installed without the user seeing it, even in automatic mode.
// `managed`: the update came from the Hub for a plugin the Hub serves to this signed-in account (it is the place updates come from now,
// whatever the old manifest said), so moving to the Hub is not a change of source.
export function updateReview(before, after, { managed = false } = {}) {
  const had = new Set(grantsFor(before)), review = grantsFor(after).filter(line => !had.has(line)).map(line => `새 권한: ${line}`);
  // A plugin that carries the user's devices already reaches all an API version can open, and a device updating it has nobody at the PC to ask.
  const all = manifest => hostGrants(manifest).includes('devices');
  if (before.apiVersion !== after.apiVersion && !(all(before) && all(after))) review.unshift(`플러그인 API가 바뀝니다: v${before.apiVersion} → v${after.apiVersion}`);
  if (!(managed && sourceKind(after.source) === 'hub') && sourceKey(before.source) !== sourceKey(after.source)) review.push(`업데이트 출처가 바뀝니다: ${sourceLabel(before.source)} → ${sourceLabel(after.source)}`);
  return review;
}

// ---- sealed settings ------------------------------------------------------------------------------------------------
// `mcp[id]` is what the user turned off of a plugin's MCP server: all of it (`off`) or single tools (`disabled`).
// `builtin[id]` is the on/off choice for a plugin that ships with the app (on until the user turns it off).
// `updateMode` applies to all installed plugins; `updates[id]` keeps the newest version already announced.
// `github` is the GitHub account connected in MoonerADE for private plugin repositories: { token, login, via: 'pat'|'oauth' }.
// `hub` is the sign-in to MoonerADE Hub (hub-client.js): { account, at, deviceId, access, refresh, accessExpiresAt }.
// Where MoonerADE's own plugins are released.
const OFFICIAL_REPO = 'Mooner510/mooner-ade-plugins';
export const emptyPluginState = () => ({ version: 1, enabled: false, approved: {}, data: {}, mcp: {}, builtin: {}, updateMode: DEFAULT_UPDATE_MODE, updates: {}, github: null, ghAccount: null, hub: null });
export function validPluginState(value) {
  const state = emptyPluginState();
  if (!value || typeof value !== 'object' || value.version !== 1) return state;
  state.enabled = value.enabled === true;
  if (typeof value.ghAccount === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(value.ghAccount)) state.ghAccount = value.ghAccount;
  for (const [id, entry] of Object.entries(value.approved ?? {})) {
    if (!ID.test(id) || !entry || !/^[a-f0-9]{64}$/.test(entry.hash) || !Number.isFinite(entry.approvedAt)) continue;
    // A development folder (approveDev) is pinned to its absolute path, not its content.
    const dev = entry.dev === true && typeof entry.folder === 'string' && entry.folder.startsWith(DEV_PREFIX) && entry.folder.length <= MAX_DEV_PATH + DEV_PREFIX.length && path.isAbsolute(entry.folder.slice(DEV_PREFIX.length));
    if (dev || (str(entry.folder, 200) && !entry.folder.startsWith(DEV_PREFIX))) state.approved[id] = { hash: entry.hash, folder: entry.folder, version: String(entry.version ?? '').slice(0, 32), approvedAt: entry.approvedAt, ...(dev && { dev: true, ...(Array.isArray(entry.host) && { host: HOST_GRANTS.filter(grant => entry.host.includes(grant)) }) }), ...(typeof entry.from === 'string' && /^(hub|file|github:[\w.\/-]{1,140})$/.test(entry.from) && { from: entry.from }) };
  }
  for (const [id, data] of Object.entries(value.data ?? {})) if (ID.test(id) && typeof data === 'string' && data.length <= MAX_STORAGE) state.data[id] = data;
  for (const [id, entry] of Object.entries(value.builtin && typeof value.builtin === 'object' && !Array.isArray(value.builtin) ? value.builtin : {})) if (ID.test(id) && entry && typeof entry.enabled === 'boolean') state.builtin[id] = { enabled: entry.enabled };
  const mcp = value.mcp && typeof value.mcp === 'object' && !Array.isArray(value.mcp) ? value.mcp : {};
  for (const [id, entry] of Object.entries(mcp)) {
    if (!ID.test(id) || !entry || typeof entry !== 'object') continue;
    const disabled = [...new Set(Array.isArray(entry.disabled) ? entry.disabled.filter(name => typeof name === 'string' && TOOL_NAME.test(name)) : [])].slice(0, 200);
    if (entry.off === true || disabled.length || typeof entry.autoApprove === 'boolean') state.mcp[id] = { off: entry.off === true, disabled, ...(typeof entry.autoApprove === 'boolean' && { autoApprove: entry.autoApprove }) };
  }
  const hasGlobalMode = UPDATE_MODES.includes(value.updateMode);
  if (hasGlobalMode) state.updateMode = value.updateMode;
  const updates = value.updates && typeof value.updates === 'object' && !Array.isArray(value.updates) ? value.updates : {};
  for (const [id, entry] of Object.entries(updates)) {
    if (!ID.test(id) || !entry || typeof entry !== 'object') continue;
    // Preserve an opt-out from background checks. Automatic updates need fresh consent for the wider scope.
    if (!hasGlobalMode && entry.mode === 'manual') state.updateMode = 'manual';
    const notified = typeof entry.notified === 'string' ? versionText(entry.notified) : null;
    if (notified) state.updates[id] = { notified };
  }
  const github = value.github;
  if (github && typeof github === 'object' && typeof github.token === 'string' && /^[\x21-\x7e]{20,255}$/.test(github.token) && typeof github.login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(github.login)) {
    state.github = { token: github.token, login: github.login, via: github.via === 'oauth' ? 'oauth' : 'pat', at: Number.isFinite(github.at) ? github.at : 0 };
  }
  const hub = value.hub, tokenText = token => typeof token === 'string' && /^[\x21-\x7e]{20,400}$/.test(token);
  if (hub && typeof hub === 'object' && tokenText(hub.access) && tokenText(hub.refresh) && Number.isFinite(hub.accessExpiresAt) && typeof hub.deviceId === 'string' && /^[\w.-]{1,64}$/.test(hub.deviceId) && str(hub.account, 100)) {
    state.hub = { account: hub.account, at: Number.isFinite(hub.at) ? hub.at : 0, deviceId: hub.deviceId, access: hub.access, refresh: hub.refresh, accessExpiresAt: hub.accessExpiresAt };
  }
  return state;
}
// A built-in plugin's storage is a plain file (0600) in its data folder, not sealed: it ships with the app and needs no approval,
// and on macOS sealing it asked for the Keychain password on every start (agent-bus saves its bus address each time).
const storageFile = dir => path.join(dir, 'storage.json');
const readStorageFile = dir => { try { return fs.readFileSync(storageFile(dir), 'utf8'); } catch { return null; } };
function writeStorageFile(dir, text) {
  if (readStorageFile(dir) === text) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${storageFile(dir)}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, storageFile(dir)); } finally { fs.rmSync(tmp, { force: true }); }
}

// Two files. `plugins.json` holds the settings that are not secret (plugins on/off, the built-ins' on/off, MCP and update choices, which
// GitHub account is connected) and is read at every start. `plugins.bin` is sealed with safeStorage and holds what must not be read or
// swapped by anything else: the approvals, the plugins' own storage and the GitHub token. It is opened only when one of those is asked for.
// On macOS the main process disables Keychain dialogs before using safeStorage. If its key is unavailable,
// leave the encrypted data on disk and keep plugins that need saved approval off.
const SEALED = ['approved', 'data'];
const githubMeta = github => github && /^[A-Za-z0-9-]{1,39}$/.test(github.login) ? { login: github.login, via: github.via === 'oauth' ? 'oauth' : 'pat', at: Number.isFinite(github.at) ? github.at : 0 } : null;
// What of the Hub sign-in is not secret: the account's name (shown on the settings page) and when it was made.
const hubMeta = hub => hub && str(hub.account, 100) ? { account: hub.account, at: Number.isFinite(hub.at) ? hub.at : 0 } : null;
const HUB_SECRET = ['access', 'refresh', 'accessExpiresAt', 'deviceId'];
function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, file); } finally { fs.rmSync(tmp, { force: true }); }
}
// A file that cannot be read is copied aside before anything replaces it (the last few are kept).
function keepBadCopy(file) {
  try {
    fs.copyFileSync(file, `${file}.bad-${Date.now()}`);
    const base = path.basename(file) + '.bad-';
    const old = fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(base)).sort();
    for (const name of old.slice(0, -3)) fs.rmSync(path.join(path.dirname(file), name), { force: true });
  } catch { /* the copy is a courtesy: the write goes on */ }
}
// Whether this device ever made an orchestrator (the server's `<dataRoot>/orchestration/index.json` lists one, archived ones too): the first state of
// the built-in `orchestrator` (createPluginManager `builtinFirst`). A list that is there but cannot be read counts as made: such a device keeps it on.
export function orchestratorMade(dataRoot) {
  let text;
  try { text = fs.readFileSync(path.join(dataRoot, 'orchestration', 'index.json'), 'utf8'); } catch (error) { return error?.code !== 'ENOENT'; }
  try { const list = JSON.parse(text); return !Array.isArray(list) || list.length > 0; } catch { return true; }
}
export function createPluginStore({ file, crypto }) {
  const plainFile = path.join(path.dirname(file), 'plugins.json');
  // Why the sealed part is not usable: 'unavailable' (the key cannot be read now: locked or not approved yet) and 'io' (the file could not be
  // read now) both end by themselves, so nothing is written meanwhile; 'corrupt' (the key works and the file does not open) never ends, so
  // the next write replaces it after keeping a copy. `plainBad`: plugins.json did not parse. `plainPending`: what plugins.json should say
  // is not known yet (it could not be read, or an older version's settings wait inside plugins.bin that cannot be opened).
  let plain = emptyPluginState(), sealed = null, sealedIssue = null, plainBad = false, plainPending = false, available = null;
  const probe = quiet => (available = crypto.isEncryptionAvailable(quiet ? { quiet: true } : undefined));
  const waiting = () => sealedIssue === 'unavailable' || sealedIssue === 'io';
  // The sealed part, read once; what cannot be read counts as empty (and `problem` says why).
  function openSealed() {
    if (sealed) return sealed;
    sealed = { approved: {}, data: {}, token: null, hub: null, all: emptyPluginState() };
    sealedIssue = null;
    let blob;
    try { blob = fs.readFileSync(file); } catch (error) { if (error.code !== 'ENOENT') sealedIssue = 'io'; return sealed; }
    // A normal read doesn't need a separate availability check.
    try { const all = validPluginState(JSON.parse(crypto.decryptString(blob))); sealed = { approved: all.approved, data: all.data, token: all.github?.token ?? null, hub: all.hub, all }; }
    catch { sealedIssue = probe() ? 'corrupt' : 'unavailable'; }
    return sealed;
  }
  // The state as callers see it. approved and data are not enumerable, so `{ ...state }` never opens the sealed file; reading them does.
  // So are the tokens: `github.token` and `hub.secret` ({ access, refresh, accessExpiresAt, deviceId }).
  function view() {
    const value = { version: 1, enabled: plain.enabled, mcp: plain.mcp, builtin: plain.builtin, updateMode: plain.updateMode, updates: plain.updates, github: null, ghAccount: plain.ghAccount, hub: null };
    if (plain.github) value.github = Object.defineProperty({ ...plain.github }, 'token', { get: () => openSealed().token });
    if (plain.hub) value.hub = Object.defineProperty({ ...plain.hub }, 'secret', { get: () => { const hub = openSealed().hub; return hub ? Object.fromEntries(HUB_SECRET.map(key => [key, hub[key]])) : null; } });
    for (const key of SEALED) Object.defineProperty(value, key, { get: () => openSealed()[key] });
    return value;
  }
  const store = {
    get state() { return view(); },
    get problem() { return sealedIssue === 'unavailable' ? 'unavailable' : sealedIssue || plainBad || plainPending ? 'unreadable' : null; },
    get available() { return available ?? true; },
    // The saved sign-ins and approvals exist but cannot be opened right now (and will be, once the key or the file is back).
    // Opens the sealed file when a Hub sign-in is saved (its tokens are in there and are needed for anything the Hub is asked).
    get blocked() { if (plain.hub) openSealed(); return waiting() || plainPending; },
    // Reads again what could not be read. True once nothing is blocked any more. A probe here never asks the user anything.
    retryUnavailable() {
      if (!(waiting() || plainPending)) return false;
      if (sealedIssue === 'unavailable' && !probe(true)) return false;
      this.load();
      return !(waiting() || plainPending);
    },
    load() {
      sealedIssue = null; plainBad = false; plainPending = false; sealed = null; plain = emptyPluginState();
      let text, unreadable = false;
      try { text = fs.readFileSync(plainFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') unreadable = true; }
      let broken = false;
      if (text !== undefined) {
        try { const value = JSON.parse(text); plain = { ...validPluginState({ ...value, github: null, hub: null }), github: githubMeta(value.github), hub: hubMeta(value.hub) }; } catch { broken = true; }
      }
      if (unreadable) plainPending = true; // plugins.json is there but could not be read now: not known, and not to be replaced by defaults
      else if (broken) {
        // plugins.json is lost. The account's names live in plugins.bin too: take them from there, keep the broken file, write a new one.
        plainBad = true;
        keepBadCopy(plainFile);
        if (fs.existsSync(file)) {
          const { all } = openSealed();
          if (waiting()) plainPending = true;
          else if (sealedIssue === null) plain = { ...emptyPluginState(), github: githubMeta(all.github), hub: hubMeta(all.hub) };
        }
        if (!plainPending) { try { writePlain(); plainBad = false; } catch { /* shown as unreadable */ } }
      } else if (text === undefined && fs.existsSync(file)) {
        // Settings of an earlier version, all inside plugins.bin: opened this once, and written out as plugins.json.
        const { all } = openSealed();
        if (waiting()) plainPending = true;
        else if (sealedIssue === null) { plain = { ...all, github: githubMeta(all.github), hub: hubMeta(all.hub) }; writePlain(); }
      }
      return view();
    },
    save(next) { return this.update(() => next, true); },
    update(change, forceSealed = false) {
      if (plainPending) throw fail('저장된 플러그인 설정을 아직 열 수 없어 수정할 수 없습니다. 보안 저장소 접근을 허용한 뒤 다시 시도하세요.', 'ENCRYPTION_UNAVAILABLE');
      const current = view(), next = change(current), value = validPluginState({ ...next, github: null, hub: null });
      const github = githubMeta(next.github);
      const touchesSealed = forceSealed || SEALED.some(key => Object.hasOwn(next, key)) || (next.github ?? null) !== current.github || (next.hub ?? null) !== current.hub;
      let nextSealed = null, blob = null;
      if (touchesSealed) {
        const old = openSealed();
        // Nothing is written over what could not be read: it would turn "not opened yet" into "empty" for good.
        if (waiting()) throw fail(sealedIssue === 'io' ? '저장된 플러그인 설정을 읽지 못해 수정할 수 없습니다. 잠시 뒤 다시 시도하세요.' : '보안 저장소를 열 수 없어 저장된 플러그인 설정을 수정할 수 없습니다.', 'ENCRYPTION_UNAVAILABLE');
        const token = next.github === current.github ? old.token : next.github?.token ?? null;
        // A new Hub sign-in arrives flat ({ account, at, deviceId, access, refresh, accessExpiresAt }); an unchanged one keeps what was sealed.
        const hub = (next.hub ?? null) === current.hub ? old.hub : next.hub ?? null;
        const all = validPluginState({ ...value, approved: Object.hasOwn(next, 'approved') ? next.approved : old.approved, data: Object.hasOwn(next, 'data') ? next.data : old.data, github: github && token ? { ...github, token } : null, hub });
        try { blob = crypto.encryptString(JSON.stringify(all)); available = true; }
        catch { available = false; throw fail('이 컴퓨터에서는 설정을 안전하게 암호화할 수 없어 플러그인을 쓸 수 없습니다.', 'ENCRYPTION_UNAVAILABLE'); }
        nextSealed = { approved: all.approved, data: all.data, token: all.github?.token ?? null, hub: all.hub, all };
      }
      const nextPlain = { ...value, github: nextSealed && !nextSealed.token ? null : github, hub: nextSealed && !nextSealed.hub ? null : hubMeta(next.hub) };
      if (nextSealed) {
        let previous;
        try { previous = fs.readFileSync(file); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (sealedIssue === 'corrupt') keepBadCopy(file);
        writeAtomic(file, blob);
        try { writePlain(nextPlain); }
        catch (error) {
          if (previous) writeAtomic(file, previous);
          else fs.rmSync(file, { force: true });
          throw error;
        }
        sealed = nextSealed;
        sealedIssue = null; plainBad = false;
      } else { writePlain(nextPlain); plainBad = false; }
      plain = nextPlain;
      return view();
    }
  };
  const writePlain = (state = plain) => writeAtomic(plainFile, JSON.stringify({ ...state, approved: {}, data: {} }));
  return store;
}

// What an MCP server's tools/list said, as the settings page shows it: plain text, limited in size.
export function validTools(tools) {
  const seen = new Set(), list = [];
  const text = (value, max) => typeof value === 'string' ? plainText(value).slice(0, max) : '';
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!tool || typeof tool !== 'object' || !TOOL_NAME.test(tool.name ?? '') || seen.has(tool.name)) continue;
    seen.add(tool.name);
    const annotations = tool.annotations && typeof tool.annotations === 'object' ? tool.annotations : {};
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : {};
    const properties = schema.properties && typeof schema.properties === 'object' ? Object.keys(schema.properties) : [];
    const required = Array.isArray(schema.required) ? schema.required : [];
    list.push({
      name: tool.name, title: text(tool.title ?? annotations.title, 80), description: text(tool.description, 1000),
      readOnly: annotations.readOnlyHint === true, destructive: annotations.readOnlyHint !== true && annotations.destructiveHint === true,
      params: properties.filter(name => /^[\w.-]{1,64}$/.test(name)).slice(0, 20).map(name => ({ name, required: required.includes(name) }))
    });
    if (list.length >= 200) break;
  }
  return list;
}
// Asks a plugin's MCP server (stdio, one JSON-RPC message per line) which tools it has, the way an agent would, then ends it.
export function probeMcpTools({ command, args, cwd, env = process.env, timeoutMs = 15_000, spawnProcess = spawn, clientVersion = '0.0.0' }) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawnProcess(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); }
    catch (error) { reject(fail(`MCP 서버를 시작하지 못했습니다: ${error.message}`, 'MCP_PROBE')); return; }
    let buffer = '', done = false;
    const tools = [];
    const finish = (error, value) => {
      if (done) return;
      done = true; clearTimeout(timer);
      // A server that answered gets to end on its own when its input closes; one that failed is ended now.
      try { child.stdin.end(); } catch {}
      const kill = () => { if (child.exitCode === null && child.signalCode == null) child.kill(); };
      if (error) kill(); else setTimeout(kill, 1000).unref?.();
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => finish(fail('MCP 서버가 응답하지 않습니다.', 'MCP_TIMEOUT')), timeoutMs);
    const send = message => { try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); } catch {} };
    const rpcError = error => fail(`MCP 서버가 오류로 답했습니다: ${String(error?.message ?? '').slice(0, 200)}`, 'MCP_PROBE');
    child.on('error', error => finish(fail(`MCP 서버를 시작하지 못했습니다: ${error.message}`, 'MCP_PROBE')));
    child.on('exit', code => finish(fail(`MCP 서버가 도구 목록을 주기 전에 종료되었습니다 (exit ${code}).`, 'MCP_PROBE')));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024) return finish(fail('MCP 서버의 응답이 너무 큽니다.', 'MCP_PROBE'));
      let end;
      while (!done && (end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (!message || typeof message !== 'object') continue;
        // A request from the server (roots/list, sampling, ...): this client offers none of them.
        if (typeof message.method === 'string') { if (message.id !== undefined && message.id !== null) send({ id: message.id, error: { code: -32601, message: 'Method not found' } }); continue; }
        if (message.id === 1) {
          if (message.error) return finish(rpcError(message.error));
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/list', params: {} });
        } else if (Number.isInteger(message.id) && message.id >= 2) {
          if (message.error) return finish(rpcError(message.error));
          if (Array.isArray(message.result?.tools)) tools.push(...message.result.tools);
          const cursor = message.result?.nextCursor;
          if (typeof cursor === 'string' && cursor && message.id < 10 && tools.length < 200) send({ id: message.id + 1, method: 'tools/list', params: { cursor } });
          else finish(null, tools);
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mooner-ade', version: clientVersion } } });
  });
}

// The same question to a server the plugin's own host serves over HTTP (a built-in: mcp-shared.mjs): no process is started for it.
export async function probeMcpHttp({ url, token, timeoutMs = 15_000, fetchImpl = fetch }) {
  const tools = [];
  for (let id = 1, cursor = null; id < 10; id++) {
    let response;
    try {
      response = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: cursor ? { cursor } : {} }), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) { throw fail(error?.name === 'TimeoutError' ? 'MCP 서버가 응답하지 않습니다.' : `MCP 서버에 연결하지 못했습니다: ${error.message}`, error?.name === 'TimeoutError' ? 'MCP_TIMEOUT' : 'MCP_PROBE'); }
    const text = await response.text();
    if (!response.ok || text.length > 4 * 1024 * 1024) throw fail(`MCP 서버가 오류로 답했습니다: HTTP ${response.status}`, 'MCP_PROBE');
    let message;
    try { message = JSON.parse(text); } catch { throw fail('MCP 서버의 응답을 읽지 못했습니다.', 'MCP_PROBE'); }
    if (message?.error) throw fail(`MCP 서버가 오류로 답했습니다: ${String(message.error.message ?? '').slice(0, 200)}`, 'MCP_PROBE');
    if (Array.isArray(message?.result?.tools)) tools.push(...message.result.tools);
    cursor = message?.result?.nextCursor;
    if (typeof cursor !== 'string' || !cursor || tools.length >= 200) break;
  }
  return tools;
}

// ---- the manager --------------------------------------------------------------------------------------------------
// spawnHost({ id, dir, main, builtin }) returns a ChildProcess-like object (send, kill, connected, exitCode, on('message'|'exit')). The built-ins
// (`builtin: true`) share one process (builtin-host.js).
// ask({ title, message, detail, buttons, defaultId, cancelId }) resolves the chosen button index.
// builtinDir holds the plugins that ship with the app: they need no approval and no "plugins on" switch, only their own on/off (setBuiltin).
// toServer(message) hands a `plugin/workspace` message to the local server and returns false when there is none to take it.
// extractZip({ zip, dest }) unpacks a plugin zip into `dest` (default: the OS's bsdtar); zips are unpacked under `stagingRoot`.
// probeMcp({ command, args, cwd, env, http }) resolves the raw tools/list of a plugin's MCP server: over HTTP when its host serves one (`http`,
// probeMcpHttp), else by starting the stdio command (probeMcpTools).
// github: the release client (plugin-updates.js createGithub) for plugins that declared `source`; null turns updates off.
// hub: the MoonerADE Hub client (hub-client.js) for the plugin market and for plugins whose `source.hub` is true; null turns both off.
// probeCredential() resolves which login this PC has for GitHub ({ via } or null), for the settings page only.
// clientId: the GitHub App / OAuth App MoonerADE signs in with (device flow); null offers token connection only.
// openExternal(url) opens GitHub's sign-in page in the browser.
export function createPluginManager({ dir, builtinDir = null, dataRoot, stagingRoot = path.join(dataRoot, '..', 'plugin-staging'), store, spawnHost: spawnProcess, ask: askWindow, extractZip = createZipExtractor(), nodeBinary, terminalNode = nodeBinary, appVersion = '0.0.0', onChange = () => {}, onTerminal = () => {}, onFeedback = () => {}, onConsole = () => {}, onClipboard = () => {}, remoteLinks = null, circle = null, toServer = () => false, notify = () => {}, probeMcp = options => options.http ? probeMcpHttp(options.http) : probeMcpTools({ ...options, clientVersion: appVersion }), github = null, hub = null, probeCredential = async () => null, appActions = async () => { throw fail('이 MoonerADE에서는 쓸 수 없는 요청입니다.', 'UNSUPPORTED'); }, clientId = null, openExternal: openWindow = () => {}, stateError = () => null, onRemoteStep = () => {}, firstCheckMs = FIRST_CHECK_MS, checkEveryMs = CHECK_EVERY_MS, hubEveryMs = HUB_CHECK_EVERY_MS, selfUpdateWaitMs = 2 * 60_000, log = console, registry = pluginApi, builtinUpdates = null, builtinBadAfterMs = RESTART_WINDOW_MS + 2000, builtinFirst = {} }) {
  let list = [], closing = false;
  const hosts = new Map(); // id -> running host
  // The same steps from a device connected through the plugin with `devices` (plugin-remote.js): what they confirm is asked there. `ask` and
  // `openExternal` go to the device that started the step, or to this PC's window; a process a step started belongs to no device.
  const remote = createPluginRemote({
    selfId: () => holderId('devices'),
    ops: { ...pluginOps({
      setEnabled: on => setEnabled(on), setBuiltin: (id, on) => setBuiltin(id, on), rescan: () => { rescan(); return snapshot(); }, approve: folder => approve(folder), revoke: (id, options) => revoke(id, options),
      restart: id => restart(id), revertBuiltin: id => revertBuiltin(id), action: (id, name, values, item) => action(id, name, values, item), setMcp: (id, change) => setMcp(id, change), refreshTools: id => refreshTools(id),
      checkUpdates: id => checkUpdates(id), installUpdate: (id, options) => installUpdate(id, options), setUpdateMode: mode => setUpdateMode(mode), connectGithub: token => connectGithub(token), disconnectGithub: () => disconnectGithub(),
      signInGithub: () => signInGithub(), cancelSignIn: () => cancelSignIn(), probeGithub: () => probeGithub(), selectGithubAccount: login => selectGithubAccount(login), signInHub: () => signInHub(),
      cancelHubSignIn: () => cancelHubSignIn(), signOutHub: () => signOutHub(), hubCatalog: options => hubCatalog(options), installFromHub: (id, expected) => installFromHub(id, expected), reloadDev: id => reloadDev(id)
    }), addDev: folder => approveDev(folder), installZip: file => installZip(file, { picked: true, origin: 'device' }) },
    snapshot: () => ({ ...snapshot(), error: stateError() }), ask: options => askWindow(options), openExternal: url => openWindow(url), tell: () => toServer({ type: 'plugins/changed' }), stagingRoot, maxZip: MAX_BYTES, after: () => onRemoteStep()
  });
  const ask = remote.ask, openExternal = remote.openExternal, spawnHost = options => remote.outside(() => spawnProcess(options));
  const crashes = new Map(); // id -> recent crash times, kept across restarts
  // id -> what its MCP server said it has: { key, status: 'loading'|'ok'|'error', list, error, at }. Kept while the plugin is
  // stopped, so its tools can still be looked at and turned off.
  const tools = new Map();
  const mcpPrefs = id => store.state.mcp?.[id] ?? { off: false, disabled: [] };
  // A plugin of ADE's own (MoonerADE Hub, or the plugin repository MoonerADE's own plugins are released from). Where the approved copy came from was noted when it
  // was installed (`from`); a zip picked by hand is not one, whatever its plugin.json says. An approval from before the note goes by the declared source.
  const official = id => {
    // The approvals are sealed: they are read only for a plugin that is installed.
    const item = list.find(entry => !entry.builtin && !entry.dev && entry.manifest?.id === id), approval = item && store.state.approved?.[id];
    if (!approval) return false;
    return approval.from ? approval.from === 'hub' || approval.from === `github:${OFFICIAL_REPO}` : item.manifest.source?.github === OFFICIAL_REPO;
  };
  // Whether the agents use the plugin's tools without asking: what the person chose, else yes for ADE's own plugins.
  const toolsApproved = id => mcpPrefs(id).autoApprove ?? official(id);

  const identityOf = item => item.manifest ?? item.identity;
  const approvedFor = item => item.manifest && store.state.approved[item.manifest.id];
  // A built-in is on unless the user turned it off, except the ones in `builtinFirst` (id -> () => boolean): their first state on this device is what
  // that answers (the orchestrator: on only where one was ever made, docs/ORCHESTRATOR.md "V1 동결"). It is saved once as if the user had chosen it
  // (settleBuiltins), so it never flips later; until it can be saved (plugins.json not read yet) the answer is asked once and kept.
  const firstAnswers = new Map();
  const firstOf = id => { if (!firstAnswers.has(id)) { let on = true; try { on = builtinFirst[id]() === true; } catch { /* unreadable: as before, on */ } firstAnswers.set(id, on); } return firstAnswers.get(id); };
  const builtinOn = item => { const id = item.manifest?.id, set = store.state.builtin?.[id]?.enabled; return typeof set === 'boolean' ? set : Object.hasOwn(builtinFirst, id) ? firstOf(id) : true; };
  function settleBuiltins() {
    for (const id of Object.keys(builtinFirst)) {
      if (typeof store.state.builtin?.[id]?.enabled === 'boolean') continue;
      const on = firstOf(id);
      try { store.update(state => ({ ...state, builtin: { ...state.builtin, [id]: { enabled: on } } })); } catch { /* plugins.json cannot be written yet: the next scan saves it */ }
    }
  }
  // A development folder is pinned to its path only: an edit restarts it (reconcile) instead of stopping it.
  // It is not asked about an edit, so an edit that asks for more of the app (`host`) is: the approval keeps what was granted.
  const matches = (approval, item) => Boolean(approval) && approval.folder === item.folder
    && (item.dev ? approval.dev === true && hostGrants(item.manifest).every(grant => (approval.host ?? legacyGrants(item.manifest)).includes(grant)) : approval.hash === item.hash);
  // Each `host` grant has one holder: the plugin that was approved first. Another one that asks for the same does not start, and says why.
  const takenBy = item => {
    const wanted = item.builtin ? [] : hostGrants(item.manifest);
    if (!wanted.length) return null;
    const mine = approvedFor(item), since = matches(mine, item) ? mine.approvedAt : Infinity;
    return list.find(other => {
      if (other === item || other.builtin || other.error || !other.manifest || other.manifest.id === item.manifest.id || !hostGrants(other.manifest).some(grant => wanted.includes(grant))) return false;
      const theirs = approvedFor(other);
      return matches(theirs, other) && (theirs.approvedAt < since || (theirs.approvedAt === since && other.manifest.id < item.manifest.id));
    }) ?? null;
  };
  const takenText = other => `“${other.manifest.name}” 플러그인이 같은 권한을 쓰고 있습니다. 그 플러그인의 승인을 해제하면 쓸 수 있습니다.`;
  const eligible = item => Boolean(item.manifest) && !item.error && (item.builtin ? builtinOn(item) : store.state.enabled && matches(approvedFor(item), item) && !takenBy(item));
  // The holder of a `host` grant, by id (running or not) and as a host that runs.
  const can = (host, grant) => hostGrants(host.item.manifest).includes(grant);
  const holderId = grant => list.find(item => !item.builtin && item.manifest && hostGrants(item.manifest).includes(grant) && matches(approvedFor(item), item) && !takenBy(item))?.manifest.id ?? null;
  const holder = grant => [...hosts.values()].find(host => can(host, grant));
  function stateOf(item) {
    if (item.apiStatus === 'removed' || item.apiStatus === 'unsupported') return 'incompatible';
    if (item.error) return 'invalid';
    if (item.builtin) return builtinOn(item) ? hosts.get(item.manifest.id)?.status ?? 'stopped' : 'off';
    const approval = approvedFor(item);
    if (!approval) return 'new';
    if (!matches(approval, item)) return 'changed';
    if (takenBy(item)) return 'invalid';
    if (!store.state.enabled) return 'off';
    // A screen-only plugin (API v5 without main) has no process: approved and on, its screen is offered.
    if (!item.manifest.main) return 'ready';
    return hosts.get(item.manifest.id)?.status ?? 'stopped';
  }
  function snapshot() {
    return {
      available: store.available, problem: store.problem, enabled: store.state.enabled, dir, updateMode: store.state.updateMode, supportedApiVersions: registry.versions,
      // The GitHub account for private plugin repositories. Never the token itself.
      github: {
        available: Boolean(github), login: store.state.github?.login ?? null, via: store.state.github?.via ?? null, machine: machineVia, machineChecked, signIn: Boolean(clientId), error: githubError,
        ghAvailable, accounts: machineAccounts, ghAccount: store.state.ghAccount,
        device: device ? { userCode: device.userCode, verifyUrl: device.verifyUrl, expiresAt: device.expiresAt } : null
      },
      // MoonerADE Hub: the sign-in (the account's name, never a token) and the plugin market it serves.
      hub: {
        available: Boolean(hub?.available), host: hub?.host ?? null, signedIn: Boolean(hub && store.state.hub), account: hub ? store.state.hub?.account ?? null : null, locked: hubBlocked(), error: hubBlocked() ? null : currentHubError(),
        device: hubDevice ? { userCode: hubDevice.userCode, verifyUrl: hubDevice.verifyUrl, expiresAt: hubDevice.expiresAt } : null,
        catalog: hubCatalogView()
      },
      plugins: list.map(item => {
        const host = item.manifest && hosts.get(item.manifest.id);
        const identity = identityOf(item);
        return {
          folder: item.folder, id: identity?.id ?? null, name: identity?.name ?? item.folder, version: identity?.version ?? null,
          apiVersion: identity?.apiVersion ?? null, apiStatus: item.apiStatus ?? null,
          builtin: item.builtin === true, ...(item.builtin && { builtinEnabled: builtinOn(item) }), ...(item.dev && { dev: true, devDir: item.dir }),
          description: identity?.description ?? '', icon: item.icon ?? null, hash: item.hash, state: stateOf(item), error: item.error ?? host?.error ?? (takenBy(item) && approvedFor(item) ? takenText(takenBy(item)) : null),
          // The `host` grants (API v8) it holds now.
          host: !item.builtin && hostGrants(item.manifest).length && eligible(item) ? [...hostGrants(item.manifest)] : [],
          terminal: Boolean(item.manifest?.terminal), mcp: item.manifest?.mcp?.name ?? null, mcpChatOnly: item.manifest?.mcp?.chatOnly === true, workspace: Boolean(item.manifest?.workspace), feedback: Boolean(item.manifest?.feedback), view: host?.status === 'running' ? host.view : null,
          badge: host?.status === 'running' ? host.badge : null,
          header: host?.status === 'running' && item.manifest?.header === true,
          console: host?.status === 'running' && item.manifest?.console === true,
          // What the plugin adds, for the settings page: command names, env names (never values) and its MCP tools.
          commands: item.commands ?? [], slash: (item.slash ?? []).map(command => command.name), envPrefix: item.manifest?.terminal?.envPrefix ?? null,
          env: host?.status === 'running' && host.terminal ? Object.keys(host.terminal.env) : [],
          tools: item.manifest?.mcp ? toolsView(item.manifest.id, host) : null,
          // The setup guide from plugin.json (the running plugin's view.setup says how far it got).
          setup: item.manifest?.setup ?? [],
          // The plugin's own history (its changelog.json), newest first; the page shows it as "변경 내역".
          notes: item.notes ?? [],
          // The view it adds to the orchestration screen (API v5), offered while it is approved and on.
          orchestration: item.manifest?.ui?.orchestration && eligible(item) ? { name: item.manifest.ui.orchestration.name } : null,
          // The page it adds to the scheduler (API v6), offered while it is approved and on.
          page: item.manifest?.ui?.page && eligible(item) ? { name: item.manifest.ui.page.name } : null,
          // The panels it adds to the workspace (API v7), offered the same way.
          panels: item.manifest?.ui?.panels && eligible(item) ? item.manifest.ui.panels.map(({ id, name }) => ({ id, name })) : [],
          // The commands it puts in the command palette while it runs (API v6 `commands`); one picked comes back to it as an `action`.
          palette: host?.status === 'running' ? host.palette ?? [] : [],
          update: identity && !item.builtin && !item.dev ? updateView(item) : null,
          // A built-in that runs from a downloaded copy, or has one waiting for the next start (builtin-updates.js).
          ...(item.builtin && builtinUpdates && identity && { builtinUpdate: { ...builtinUpdates.view(identity.id), from: item.updatedFrom ?? null } })
        };
      })
    };
  }
  function toolsView(id, host) {
    const prefs = mcpPrefs(id), found = tools.get(id);
    return {
      enabled: !prefs.off, autoApprove: toolsApproved(id),
      // The plugin hands its server to new terminals and chats now (one that is not set up yet may hold it back).
      offered: host?.status === 'running' && Boolean(host.terminal?.mcp),
      status: found?.status ?? 'idle', error: found?.error ?? null, checkedAt: found?.at ?? null,
      list: found?.list ? found.list.map(tool => ({ ...tool, enabled: !prefs.disabled.includes(tool.name) })) : null,
      disabled: [...prefs.disabled]
    };
  }
  // What the window and the watchers make of a change is theirs: a failure there is logged, never the outcome of the install, check or
  // start that changed something (a throwing clipboard watcher failed every plugin update a phone asked for, and left checks at "checking").
  const changed = () => {
    try { onChange(snapshot()); } catch (error) { log.warn?.(`플러그인 상태를 알리지 못했습니다: ${error?.message ?? error}`); }
    remote.changed();
    emitFeedback();
  };
  // Whether feedback can be submitted now, and through which plugin's account. Pushed to the server only when it changes.
  let lastFeedback = '', feedbackSequence = 0;
  function feedbackStatus() {
    const declared = [...hosts.values()].filter(host => host.item.manifest.feedback && host.status === 'running');
    const ready = declared.find(host => host.feedback?.available);
    if (ready) return { ok: true, ...(ready.feedback.account && { account: ready.feedback.account }), ...(ready.feedback.statusQuery && { statusQuery: true }), plugin: ready.id };
    const reason = declared.find(host => host.feedback?.reason)?.feedback.reason;
    return { ok: false, reason: reason || NO_FEEDBACK_PLUGIN };
  }
  function emitFeedback() {
    const status = feedbackStatus(), text = JSON.stringify(status);
    if (text === lastFeedback) return;
    lastFeedback = text;
    onFeedback(status);
  }
  // Hands one submission to the plugin that can send it now and resolves its answer. Never rejects and never leaves a request hanging.
  function sendHost(host, message, done) {
    const sent = host.contract.host.encode(message, { apiVersions: registry.versions });
    // `circle`: this app takes part in what the plugin that connects the user's PCs (`peers`) arranges between the user's own PCs (onCircle). Between the two of them, so no part of the plugin API.
    host.child.send(message.type === 'init' && can(host, 'peers') && circle ? { ...sent, features: [...sent.features, 'circle'] } : sent, done);
  }
  function submitFeedback({ meta, images }) {
    const status = feedbackStatus(), host = status.ok ? hosts.get(status.plugin) : null;
    if (!host?.child?.connected) return Promise.resolve({ ok: false, error: { code: 'FEEDBACK_UNAVAILABLE', message: status.reason || NO_FEEDBACK_PLUGIN } });
    const id = ++feedbackSequence;
    return new Promise(resolve => {
      const timer = setTimeout(() => { host.feedbackPending.delete(id); resolve({ ok: false, error: { code: 'PLUGIN_TIMEOUT', message: '플러그인이 제때 응답하지 않았습니다. 잠시 뒤 다시 제출하세요.' } }); }, FEEDBACK_TIMEOUT_MS);
      timer.unref?.();
      host.feedbackPending.set(id, value => { clearTimeout(timer); resolve(value); });
      sendHost(host, { type: 'feedback/submit', id, meta, images });
    });
  }
  // Asks the signed-in plugin how far some feedback has come (`feedback/status` → `feedback/status-result`). Only plugins that said `statusQuery: true` are asked,
  // and every failure resolves to an answer the caller treats as "not now": it never rejects and never hangs.
  function queryFeedbackStatus({ keys, have }) {
    const status = feedbackStatus(), host = status.ok && status.statusQuery ? hosts.get(status.plugin) : null;
    if (!host?.child?.connected) return Promise.resolve({ ok: false, error: { code: 'unsupported' } });
    const id = ++feedbackSequence;
    return new Promise(resolve => {
      const timer = setTimeout(() => { host.feedbackStatusPending.delete(id); resolve({ ok: false, error: { code: 'network_error', message: '플러그인이 제때 응답하지 않았습니다.' } }); }, FEEDBACK_STATUS_TIMEOUT_MS);
      timer.unref?.();
      host.feedbackStatusPending.set(id, value => { clearTimeout(timer); resolve(value); });
      // `have`: the comment counts the app already holds (key → count), so the Hub reads a thread's comments again only when its count changed.
      const held = Object.fromEntries(Object.entries(have && typeof have === 'object' ? have : {}).filter(([key, count]) => /^[A-Za-z0-9_-]{8,64}$/.test(key) && Number.isSafeInteger(count) && count >= 0 && count <= 1_000_000).slice(0, 50));
      sendHost(host, { type: 'feedback/status', id, keys: keys.slice(0, 50), have: held });
    });
  }
  // What the user turned off stays out: a server turned off is not given at all, single tools are named for the agents to leave out.
  function withPrefs(terminal) {
    if (!terminal.mcp) return terminal;
    const prefs = mcpPrefs(terminal.id);
    if (prefs.off) return { ...terminal, mcp: null };
    const mcp = { ...terminal.mcp, ...(prefs.disabled.length && { disabledTools: [...prefs.disabled] }), ...(toolsApproved(terminal.id) && { autoApprove: true }) };
    return { ...terminal, mcp };
  }
  function emitTerminal() {
    const running = [...hosts.values()].filter(host => host.status === 'running');
    onTerminal({ node: terminalNode, plugins: running.filter(host => host.terminal).map(host => withPrefs(host.terminal)),
      // The chat commands of the running plugins (API v3), for the chat's `/` menu (local server `chat/commands`).
      slash: running.flatMap(host => (host.item.slash ?? []).map(command => ({ ...command, plugin: host.id }))),
      // The built-ins that are on (running or not): the server leaves the orchestration mode alone while `orchestrator` is not among them.
      builtins: list.filter(item => item.builtin && eligible(item)).map(item => item.manifest.id),
      // The orchestration screens of approved plugins that are on (API v5): the server reads their files when a window asks (plugin-ui.js).
      // They need no running host, so a screen-only plugin is here too.
      ui: list.filter(item => !item.builtin && item.manifest?.ui?.orchestration && eligible(item))
        .map(item => ({ id: item.manifest.id, dir: item.dir, hash: item.hash, entry: item.manifest.ui.orchestration.entry, name: item.manifest.ui.orchestration.name })),
      // The scheduler pages (API v6 `ui.page`), read the same way, and what each plugin of API v6 declared of the scheduler: the server refuses the rest.
      pages: list.filter(item => !item.builtin && item.manifest?.ui?.page && eligible(item))
        .map(item => ({ id: item.manifest.id, dir: item.dir, hash: item.hash, entry: item.manifest.ui.page.entry, name: item.manifest.ui.page.name })),
      // The workspace panels (API v7 `ui.panels`). `skip`: the entries of the plugin's other screens, which may share the panel's folder and must not run in it.
      // A chat card (API v8 `ui.cards`) is one of them with a `tool`: the call it is drawn for, by the name every agent's call has in the chat.
      panels: list.filter(item => !item.builtin && (item.manifest?.ui?.panels || item.manifest?.ui?.cards) && eligible(item)).flatMap(item => {
        const { orchestration, page, panels = [], cards = [] } = item.manifest.ui, entries = [orchestration?.entry, page?.entry, ...panels.map(panel => panel.entry), ...cards.map(card => card.entry)].filter(Boolean);
        return [...panels, ...cards].map(screen => ({ id: item.manifest.id, panel: screen.id, ...(screen.tool && { tool: `mcp__${item.manifest.mcp.name}__${screen.tool}` }), dir: item.dir, hash: item.hash, entry: screen.entry, name: screen.name, skip: entries.filter(entry => entry !== screen.entry) }));
      }),
      // The tools that wait for the user (API v8 `mcp.waits`): the chat marks itself while one runs (wait-tools.js).
      waits: list.filter(item => !item.builtin && item.manifest?.mcp?.waits && eligible(item)).flatMap(item => item.manifest.mcp.waits.map(rule => ({ server: item.manifest.mcp.name, ...rule }))),
      grants: Object.fromEntries(list.filter(item => !item.builtin && item.manifest?.apiVersion >= 6 && eligible(item))
        .map(item => [item.manifest.id, { dbs: item.manifest.scheduler?.dbs ?? [], workflows: item.manifest.scheduler?.workflows ?? [], workspace: item.manifest.workspace === true, apiVersion: item.manifest.apiVersion, ...(item.manifest.read && { read: item.manifest.read }) }])) });
  }
  // Runs the plugin's MCP server once, as the agents would get it, to list its tools. Again only when what would run changes.
  function discoverTools(host, force = false) {
    const mcp = host.terminal?.mcp;
    if (!mcp) return;
    const key = JSON.stringify([host.item.hash, mcp.command, mcp.args, mcp.http?.url ?? null]), before = tools.get(host.id);
    if (before?.key === key && (!force || before.status === 'loading')) return;
    const run = { key, status: 'loading', list: before?.list ?? null, error: null, at: before?.at ?? null };
    tools.set(host.id, run);
    Promise.resolve().then(() => probeMcp({ command: mcp.command, args: [...mcp.args], cwd: host.item.dir, env: { ...host.terminal.env }, ...(mcp.http && { http: { ...mcp.http } }) })).then(raw => {
      if (tools.get(host.id) !== run) return;
      Object.assign(run, { status: 'ok', list: validTools(raw), error: null, at: Date.now() });
      changed();
    }, error => {
      if (tools.get(host.id) !== run) return;
      Object.assign(run, { status: 'error', error: String(error?.message ?? error).slice(0, 300) });
      changed();
    });
  }

  // ---- hosts ------------------------------------------------------------------------------------------------------
  function start(item) {
    const { manifest } = item;
    // Hashed again right before it runs: what starts is what was approved.
    let hash;
    try { hash = folderHash(item); } catch (error) { item.error = error.message; return; }
    if (hash !== item.hash) { item.hash = hash; return; }
    const dataDir = path.join(dataRoot, manifest.id);
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const host = { id: manifest.id, item, contract: registry.get(manifest.apiVersion), generation: randomUUID(), child: null, status: 'starting', error: null, view: null, badge: null, badgeSeen: false, notices: [], terminal: null, pending: new Map(), feedback: null, feedbackPending: new Map(), feedbackStatusPending: new Map(), confirms: Promise.resolve(), stopping: false, backlog: 0 };
    hosts.set(manifest.id, host);
    let child;
    try { child = spawnHost({ id: manifest.id, dir: item.dir, main: path.join(item.dir, ...manifest.main.split('/')), builtin: item.builtin === true }); }
    catch (error) { host.status = 'error'; host.error = error.message; return; }
    host.child = child;
    child.on('message', message => { try { remote.asking(host.askFrom ?? null, host.askAt ?? 0, () => onHostMessage(host, message)); } catch (error) { log.warn(`[plugin ${host.id}] 메시지 처리 실패: ${error.message}`); } });
    child.on('exit', code => remote.outside(() => onHostExit(host, code)));
    child.on('error', error => { host.error = error.message; });
    let storage = null;
    // A built-in never reads the sealed data (that would open the Keychain at every start); it keeps its own file.
    try { const text = item.builtin ? readStorageFile(dataDir) : store.state.data[manifest.id]; storage = text ? JSON.parse(text) : null; } catch { storage = null; }
    sendHost(host, { type: 'init', apiVersion: manifest.apiVersion, id: manifest.id, appVersion, dataDir, storage });
  }
  function stop(host) {
    host.stopping = true;
    for (const { reject } of host.pending.values()) reject(fail('플러그인이 멈췄습니다.', 'PLUGIN_STOPPED'));
    host.pending.clear();
    endFeedback(host, '플러그인이 멈췄습니다.');
    closeWorkspace(host);
    const child = host.child;
    if (child && child.exitCode === null) {
      if (child.connected) sendHost(host, { type: 'shutdown' });
      setTimeout(() => { if (child.exitCode === null) child.kill(); }, 2000).unref?.();
    }
    if (hosts.get(host.id) === host) hosts.delete(host.id);
  }
  function endFeedback(host, message) {
    for (const answer of host.feedbackPending.values()) answer({ ok: false, error: { code: 'PLUGIN_STOPPED', message } });
    host.feedbackPending.clear();
    for (const answer of host.feedbackStatusPending.values()) answer({ ok: false, error: { code: 'network_error', message } });
    host.feedbackStatusPending.clear();
    host.feedback = null;
  }
  function onHostExit(host, code) {
    if (hosts.get(host.id) === host) {
      if (can(host, 'peers')) { busDevices.clear(); pushPeers(); remoteLinked = false; }
      if (can(host, 'console')) { remoteConsole.watching = false; dropRemoteConfirms(); }
      if (can(host, 'devices')) remote.dropAll();
    }
    for (const { reject } of host.pending.values()) reject(fail('플러그인이 종료되었습니다.', 'PLUGIN_STOPPED'));
    host.pending.clear();
    endFeedback(host, '플러그인이 종료되었습니다.');
    // A host replaced by a newer one for the same plugin already closed its sessions when it was stopped; the newer one's stay.
    if (!hosts.has(host.id) || hosts.get(host.id) === host) closeWorkspace(host);
    const wasRunning = host.terminal !== null;
    if (hosts.get(host.id) !== host) { if (wasRunning) emitTerminal(); return; }
    host.terminal = null;
    if (host.stopping || closing) { hosts.delete(host.id); emitTerminal(); changed(); return; }
    host.status = 'error'; host.error = `플러그인 프로세스가 종료되었습니다 (exit ${code}).`;
    emitTerminal();
    const now = Date.now();
    const recent = [...(crashes.get(host.id) ?? []).filter(at => now - at < RESTART_WINDOW_MS), now];
    crashes.set(host.id, recent);
    if (recent.length <= RESTARTS) setTimeout(() => { if (hosts.get(host.id) === host && !closing) { hosts.delete(host.id); reconcile(); } }, 1000 * recent.length).unref?.();
    else if (host.item.updatedFrom && builtinUpdates) {
      // A downloaded copy of a built-in that keeps crashing: the seed (or an older copy) starts in its place. All built-ins share one process, so the exit
      // may as well be another plugin's; the version is written off for good only if the plugin then runs steadily from the seed.
      const version = host.item.manifest.version;
      builtinUpdates.suspend(host.id, version);
      crashes.delete(host.id);
      setTimeout(() => { if (hosts.get(host.id) === host && !closing) { hosts.delete(host.id); rescan(); } }, 1000).unref?.();
      setTimeout(() => { const now = hosts.get(host.id); if (!closing && now && !now.stopping && !now.item.updatedFrom && now.child?.exitCode === null) builtinUpdates.markBad(host.id, version); }, builtinBadAfterMs).unref?.();
    } else host.error = `${host.error} 계속 종료되어 다시 시작하지 않습니다.`;
    changed();
  }
  // Output of a command run from a console tab: straight to the window, never through snapshot(), and to the remote devices that have one open.
  const emitConsole = (host, event) => { const full = { plugin: host.id, ...event }; onConsole(full); toRemoteConsole(full); };
  const hostContext = { ask, changed, dataRoot, discoverTools, emitConsole, emitFeedback, emitTerminal, log, notify,
    relayWorkspace, relayPage, pushNotice, sendHost, store, terminalNode, writeStorageFile };

  function onHostMessage(host, message) {
    if (hosts.get(host.id) !== host || !message || typeof message.type !== 'string') return;
    if (message.type === 'badge') host.badgeSeen = true;
    // Only a plugin with `clipboard` may move one, and only a clip that passes the same checks as the link.
    // The bytes go to the system clipboard (plugins.js); they are not kept here and not shown to any other plugin.
    if (message.type === 'clipboard' && can(host, 'clipboard')) { onClipboard(message); return; }
    // The agent bus across PCs: only the built-in agent bus and the plugin with `peers` take part, each with its own messages.
    if (message.type === 'peerbus' && host.id === 'agent-bus' && host.item.builtin) { onBusMessage(host, message); return; }
    if (can(host, 'peers') && (message.type === 'bus/devices' || message.type === 'bus/in' || message.type === 'bus/out-result')) { onRemotePluginBus(host, message); return; }
    if (can(host, 'peers') && CIRCLE_MESSAGES.has(message.type)) { onCircle(host, message); return; }
    // The plugin says it reached its server: an update of it asked from a phone stays (see selfUpdate).
    if (message.type === 'remote/online' && can(host, 'self-update')) { selfUpdateOnline(host); return; }
    // Console tabs on a remote device: whether one is open, and what it asks of a console plugin.
    if (can(host, 'console') && message.type === 'console/watch') { remoteConsole.watching = message.on === true; if (!remoteConsole.watching) dropRemoteConfirms(); return; }
    if (can(host, 'console') && message.type === 'console/request') { remoteConsoleRequest(host, message); return; }
    // A console plugin asks to confirm something its last request (from a remote device) set off: the device answers it, not a dialog nobody sits at.
    if (message.type === 'confirm' && host.item.manifest.console && remoteConfirm(host, message)) return;
    host.contract.host.onMessage(host, message, hostContext);
    if (message.type === 'ready' && host.id === 'agent-bus') pushPeers();
  }
  // Whether the remote plugin has a device (a phone or another PC) connected right now: true or false, or null when that is not known (the plugin is
  // not running, or it is a version that never sends the status-bar badge it keeps while a device is connected). A caller treats null as "maybe".
  const remoteDevices = () => {
    const host = holder('devices');
    return host?.status === 'running' && host.badgeSeen ? host.badge !== null : null;
  };
  // The PC's clipboard, to one connected device (or every one when `deviceId` is empty). The plugin frames it onto the link.
  function sendClipboard(clip, deviceId) {
    const clean = validClip(clip);
    if (!clean) throw fail('클립보드를 보낼 수 없습니다.', 'INVALID_INPUT');
    const host = holder('clipboard');
    if (host?.status !== 'running' || !host.child?.connected) throw fail('원격 접속이 연결되어 있지 않습니다.', 'NOT_CONNECTED');
    const id = typeof deviceId === 'string' && /^[\w-]{1,64}$/.test(deviceId) ? deviceId : '';
    sendHost(host, { type: 'clipboard/send', clip: clean, ...(id && { deviceId: id }) });
    return { ok: true };
  }
  // What the PC copied, ready for a device to ask for from its own menu (auto-detect): a preview line and the clip (null for a file,
  // which is shown but never sent), or null to clear it. The plugin keeps it in memory only. False when the plugin is not running.
  function stageClipboard(item) {
    const host = holder('clipboard');
    if (host?.status !== 'running' || !host.child?.connected) return false;
    const summary = typeof item?.summary === 'string' ? item.summary.slice(0, 200) : '';
    const clip = item?.clip ? validClip(item.clip) : null;
    sendHost(host, { type: 'clipboard/stage', item: summary && (clip || !item.clip) ? { summary, clip } : null });
    return true;
  }
  // ---- the agent bus across PCs (docs/AGENT_BUS.md) -------------------------------------------------------------------------
  // The agent bus plugin (`agent-bus`) never talks to another PC itself: it asks here, and only for two things, `peers` and `send`.
  // A PC this one connected to is a link (`remoteLinks`, peer id `h:<host>`); a PC that connected to this one is a device of a plugin
  // (the one with `peers`, peer id `d:<device>`). What a PC asks of this one comes in through the same two doors and goes to the bus with the peer
  // set here, from the connection, never from the request.
  const BUS_ACTIONS = new Set(['peers', 'send']), BUS_TIMEOUT_MS = 30_000;
  const busPending = new Map(), busDevices = new Map();
  let busSequence = 0;
  const cleanName = value => String(value ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 60);
  const liveHolder = grant => { const host = holder(grant); return host ? liveHost(host.id) : null; };
  const liveHost = id => { const host = hosts.get(id); return host?.status === 'running' && host.child?.connected ? host : null; };
  const busError = (message, code) => Object.assign(new Error(message), { code });
  // `scope`: what the other PC gave this one (`h:`, from its hello) or this PC gave it (`d:`): 'control', or 'peer' (message only). The bus trusts what a
  // controlling PC quotes of its user; from a message-only PC nothing counts as the user's word.
  const peerScope = value => value === 'peer' ? 'peer' : 'control';
  const peerList = () => [...(remoteLinks?.list() ?? []).map(link => ({ id: `h:${link.id}`, name: cleanName(link.name), scope: peerScope(link.scope) })), ...[...busDevices].map(([id, device]) => ({ id: `d:${id}`, name: device.name, scope: device.scope }))];
  // `links`: how the message links this PC keeps are doing, connected or not (the settings page says why a PC is not there). A bus that gets it knows
  // that this app also answers `retry` and `keep`.
  const linkStates = () => (remoteLinks?.states?.() ?? []).map(link => ({ id: `h:${link.id}`, name: cleanName(link.name), state: ['connecting', 'open', 'ended'].includes(link.state) ? link.state : 'ended', reason: plainText(String(link.reason ?? '')).slice(0, 200) }));
  function pushPeers() { const host = liveHost('agent-bus'); if (host) sendHost(host, { type: 'peerbus', op: 'pcs', pcs: peerList(), ...(remoteLinks?.states && { links: linkStates() }) }); }
  // The person pressed a button in the bus settings about a PC this one connected to: start its message link over, or turn one on (remote.js).
  async function linkAction(op, peer) {
    const id = /^h:([\w-]{1,64})$/.exec(String(peer))?.[1], run = { retry: remoteLinks?.retry, keep: remoteLinks?.keep }[op];
    if (!id || !run) throw busError('이 PC에서 할 수 없는 작업입니다.', 'UNSUPPORTED');
    await run(id);
    return null;
  }
  function busWait(id, start) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { busPending.delete(id); reject(busError('다른 PC가 제때 응답하지 않았습니다.', 'TIMEOUT')); }, BUS_TIMEOUT_MS);
      timer.unref?.();
      busPending.set(id, { resolve, reject, timer });
      try { start(); } catch (error) { busPending.delete(id); clearTimeout(timer); reject(error); }
    });
  }
  const busSettle = (message, fallback) => {
    const pending = busPending.get(message.id);
    if (!pending) return;
    busPending.delete(message.id); clearTimeout(pending.timer);
    if (message.ok === true) pending.resolve(message.value ?? null);
    else pending.reject(busError(String(message.error?.message ?? fallback).slice(0, 300), typeof message.error?.code === 'string' ? message.error.code : 'ERROR'));
  };
  // The agent bus asks a connected PC.
  function callPeer(peer, action, input) {
    if (!BUS_ACTIONS.has(action)) return Promise.reject(busError('허용되지 않은 요청입니다.', 'FORBIDDEN'));
    const [kind, ...rest] = String(peer).split(':'), id = rest.join(':');
    if (kind === 'h' && remoteLinks && peerList().some(item => item.id === peer)) return remoteLinks.call(id, action, input);
    if (kind === 'd' && busDevices.has(id)) {
      const host = liveHolder('peers');
      if (!host) return Promise.reject(busError('원격 접속이 연결되어 있지 않습니다.', 'NOT_CONNECTED'));
      const call = ++busSequence;
      return busWait(call, () => sendHost(host, { type: 'bus/out', id: call, deviceId: id, action, input }));
    }
    return Promise.reject(busError('그 PC와 연결되어 있지 않습니다.', 'NOT_CONNECTED'));
  }
  // Another PC asks the agent bus of this one. `peer` is { id, name } from the connection.
  function peerIn(peer, action, input) {
    if (!BUS_ACTIONS.has(action)) return Promise.reject(busError('허용되지 않은 요청입니다.', 'FORBIDDEN'));
    const host = liveHost('agent-bus');
    if (!host) return Promise.reject(busError('이 PC에서 에이전트 버스가 꺼져 있습니다.', 'BUS_OFF'));
    const call = ++busSequence;
    return busWait(call, () => sendHost(host, { type: 'peerbus', op: 'incoming', id: call, peer: { id: peer.id, name: cleanName(peer.name), scope: peerScope(peer.scope) }, action, input }));
  }
  function onBusMessage(host, message) {
    if (message.op === 'reply') { busSettle(message, '에이전트 버스가 요청을 거절했습니다.'); return; }
    if (!Number.isSafeInteger(message.id)) return;
    const answer = (ok, rest) => { if (host.child?.connected) sendHost(host, { type: 'peerbus', op: 'result', id: message.id, ok, ...rest }); };
    if (message.op === 'list') answer(true, { value: peerList() });
    else if (message.op === 'retry' || message.op === 'keep') linkAction(message.op, message.peer).then(value => answer(true, { value }), error => answer(false, { error: { message: String(error?.message ?? error).slice(0, 300), code: error?.code ?? 'ERROR' } }));
    else if (message.op === 'call') callPeer(message.peer, message.action, message.input ?? {}).then(value => answer(true, { value }), error => answer(false, { error: { message: String(error?.message ?? error).slice(0, 300), code: error?.code ?? 'ERROR' } }));
  }
  function onRemotePluginBus(host, message) {
    if (message.type === 'bus/devices') {
      busDevices.clear();
      for (const item of Array.isArray(message.devices) ? message.devices.slice(0, 32) : []) if (typeof item?.id === 'string' && /^[\w-]{1,64}$/.test(item.id)) busDevices.set(item.id, { name: cleanName(item.name) || item.id, scope: peerScope(item.scope) });
      pushPeers();
    } else if (message.type === 'bus/out-result') {
      // A remote plugin before 0.22 says NOT_CONNECTED also when the PC went away after it was asked. A message may have arrived then, so it must not be
      // taken for "never sent" and go out again.
      if (message.error?.code === 'NOT_CONNECTED' && /끊어졌/.test(String(message.error.message))) message = { ...message, error: { ...message.error, code: 'REMOTE_DISCONNECTED' } };
      busSettle(message, '다른 PC가 요청을 거절했습니다.');
    }
    else if (message.type === 'bus/in' && Number.isSafeInteger(message.id) && typeof message.deviceId === 'string' && busDevices.has(message.deviceId)) {
      const answer = (ok, rest) => { if (host.child?.connected) sendHost(host, { type: 'bus/in-result', id: message.id, ok, ...rest }); };
      peerIn({ id: `d:${message.deviceId}`, ...busDevices.get(message.deviceId) }, message.action, message.input ?? {}).then(value => answer(true, { value }), error => answer(false, { error: { message: String(error?.message ?? error).slice(0, 300), code: error?.code ?? 'ERROR' } }));
    }
  }
  // ---- the user's own PCs, and one sign-in per PC (docs/REMOTE_UI.md "내 PC끼리 자동 연결") ------------------------------------
  // Only the remote-access plugin, which holds the phones' pairings. `circle` (remote-circle.js through plugins.js) is this app's half: it connects to the
  // PCs the user's phone vouched for. A sign-in made in one role of this PC (that plugin, "다른 PC에 접속", the plugin market) gives the others theirs.
  const CIRCLE_MESSAGES = new Set(['circle/link', 'circle/card', 'circle/hosts', 'sibling/enroll', 'sibling/result']);
  const HUB_ID = /^[\w-]{1,64}$/, NOISE_KEY = /^[A-Za-z0-9+/]{43}=$/, SIBLING_WAIT_MS = 20_000;
  const siblingAsks = new Map();
  let siblingId = 0, remoteLinked = false;
  function onCircle(host, message) {
    if (!circle) return;
    const answer = (type, work) => {
      if (!Number.isSafeInteger(message.id)) return;
      Promise.resolve().then(work).catch(() => null).then(value => { if (host.child?.connected) sendHost(host, { type, id: message.id, ok: Boolean(value), ...(value ? { value } : { error: { code: 'FAILED' } }) }); });
    };
    if (message.type === 'circle/link') {
      remoteLinked = message.linked === true;
      circle.link({ linked: remoteLinked, fresh: message.fresh === true, account: typeof message.account === 'string' ? message.account.slice(0, 64) : null });
      if (remoteLinked && message.fresh === true) void marketSignIn();
    } else if (message.type === 'circle/card') answer('circle/card', () => circle.card());
    else if (message.type === 'circle/hosts') {
      const hosts = (Array.isArray(message.hosts) ? message.hosts.slice(0, 16) : []).filter(item => HUB_ID.test(item?.hostId ?? '') && NOISE_KEY.test(item?.hostKey ?? ''))
        .map(item => ({ hostId: item.hostId, hostKey: item.hostKey, name: cleanName(item.name) || 'PC' }));
      circle.hosts(hosts, (Array.isArray(message.gone) ? message.gone.slice(0, 64) : []).filter(id => typeof id === 'string' && HUB_ID.test(id)));
    } else if (message.type === 'sibling/enroll') {
      const input = { kind: 'host', name: cleanName(message.name), key: String(message.key ?? '') };
      answer('sibling/result', async () => NOISE_KEY.test(input.key) ? await circle.sibling(input).catch(() => null) ?? await marketSibling(input) : null);
    } else {
      const waiting = siblingAsks.get(message.id);
      if (!waiting) return;
      siblingAsks.delete(message.id); clearTimeout(waiting.timer);
      waiting.resolve(message.ok === true && message.value && typeof message.value === 'object' ? message.value : null);
    }
  }
  // null when the plugin is not there, not linked, or answers no.
  function askRemoteSibling(input) {
    const host = liveHolder('peers');
    if (!host || !remoteLinked) return Promise.resolve(null);
    return new Promise(resolve => {
      const id = ++siblingId, timer = setTimeout(() => { siblingAsks.delete(id); resolve(null); }, SIBLING_WAIT_MS);
      timer.unref?.();
      siblingAsks.set(id, { resolve, timer });
      sendHost(host, { type: 'sibling/enroll', id, ...input });
    });
  }
  const marketSibling = input => hub?.available && hubSignedIn() && !hubBlocked() ? hub.enrollSibling(input).catch(() => null) : Promise.resolve(null);
  // A sign-in for "다른 PC에 접속" (kind `desktop`) from whichever other role of this PC has one.
  const sibling = async input => await askRemoteSibling(input) ?? await marketSibling(input);
  // The plugin market, the same way. true when it is signed in afterwards.
  async function marketSignIn() {
    if (!hub?.available || !store.available || hubBlocked()) return false;
    if (hubSignedIn()) return true;
    try {
      if (!await hub.signInWith(async input => await askRemoteSibling(input) ?? await circle?.sibling(input).catch(() => null))) return false;
    } catch { return false; }
    hubDevice = null; hubError = null; changed();
    void hubCatalog({ force: true }).catch(() => {});
    void runRound();
    return true;
  }
  const circleChanged = () => { const host = liveHolder('peers'); if (circle && host) sendHost(host, { type: 'circle/changed' }); };
  // ---- workspace sessions (plugins that declared `workspace`) --------------------------------------------------------
  // The server owns the sessions. The host identity and API come from the approved package.
  // A plugin of API v6 that declared only `scheduler` gets sessions too; the server keeps them to the scheduler (local-server pluginApi).
  const sessionsOf = manifest => Boolean(manifest.workspace || (manifest.apiVersion >= 6 && manifest.scheduler));
  function relayWorkspace(host, message) {
    const { manifest } = host.item;
    if (!sessionsOf(manifest) || !SESSION_ID.test(message.session ?? '')) return;
    const { op, session } = message, base = { ...workspaceAddress(host), op, session };
    const reply = value => { if (host.child?.connected) sendHost(host, { type: 'workspace', session, ...value }); };
    if (op === 'close' && can(host, 'devices')) remote.drop(session);
    if (op === 'open' || op === 'close') { if (!toServer(op === 'open' ? { ...base, ...(can(host, 'devices') && { device: true }), ...(message.quiet === true && { quiet: true }), ...(message.lazyOutput === true && { lazyOutput: true }) } : base) && op === 'open') reply({ op: 'closed' }); }
    else if (op === 'send') { if (message.message && typeof message.message === 'object') toServer({ ...base, message: message.message }); }
    else if (op === 'api') {
      if (!Number.isSafeInteger(message.id)) return;
      if (typeof message.action !== 'string' || message.action.length > 100) return reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'INVALID_INPUT', message: '잘못된 요청입니다.' } });
      // A feedback proposal (API v3): the person sees it in MoonerADE's own dialog first. Only after 제출 does it reach the server, marked
      // `confirmed` outside the plugin's input, so no plugin can make the server submit feedback nobody looked at.
      if (message.action === 'feedback/propose') {
        const input = host.contract.workspace?.request?.(message.action, message.input ?? {});
        if (!input) return reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'NOT_FOUND', message: '이 플러그인 API 버전에서는 지원하지 않는 작업입니다.' } });
        const title = typeof input.title === 'string' ? plainText(input.title).replace(/\s+/g, ' ').slice(0, 120) : '', body = typeof input.body === 'string' ? plainText(input.body).slice(0, 20_000) : '';
        if (!title || !body) return reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'INVALID_INPUT', message: '제목과 본문이 필요합니다.' } });
        host.confirms = host.confirms.then(async () => {
          const answer = await ask({
            type: 'question', title: `플러그인: ${manifest.name}`, message: '이 피드백을 MoonerADE 개발자에게 제출할까요?',
            detail: `${title}\n\n${body.length > 1200 ? `${body.slice(0, 1200)}…` : body}\n\n이 확인 창은 플러그인 “${manifest.name}”(${manifest.id})이 요청했습니다. 제출하면 피드백 요청에 남고 개발자에게 보내집니다.`,
            buttons: ['제출', '취소'], defaultId: 1, cancelId: 1
          }).catch(() => 1);
          if (answer !== 0) return reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'CANCELLED', message: '사용자가 제출하지 않았습니다.' } });
          if (!toServer({ ...base, id: message.id, action: 'feedback/propose', input: { ...input, title, body }, confirmed: true })) reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'SERVER_UNAVAILABLE', message: '로컬 서버가 실행 중이 아닙니다.' } });
        });
        return;
      }
      // A draft a plugin of API v6 runs (sends a Teams message, posts to Jira): the person sees what goes where in MoonerADE's own dialog first.
      // Only after 보내기 does it reach the server, marked `confirmed`, with what the dialog showed as `reviewed` (the server refuses it if the draft changed since).
      if (message.action === 'sched/draft/exec' && host.contract.version >= 6) {
        const input = host.contract.workspace.request(message.action, message.input ?? {});
        const reviewed = input?.reviewed && typeof input.reviewed === 'object' ? input.reviewed : null;
        if (!input || !reviewed || typeof reviewed.body !== 'string') return reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'INVALID_INPUT', message: '보낼 본문(reviewed.body)과 대상(reviewed.target)이 필요합니다.' } });
        host.confirms = host.confirms.then(async () => {
          const answer = await ask({
            type: 'question', title: `플러그인: ${manifest.name}`, message: '이 초안을 보낼까요?',
            detail: `${draftTarget(reviewed.target)}\n\n${reviewed.body.length > 1500 ? `${reviewed.body.slice(0, 1500)}…` : reviewed.body}\n\n이 확인 창은 플러그인 “${manifest.name}”(${manifest.id})이 요청했습니다.`,
            buttons: ['보내기', '취소'], defaultId: 1, cancelId: 1
          }).catch(() => 1);
          if (answer !== 0) return reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'CANCELLED', message: '사용자가 보내지 않았습니다.' } });
          if (!toServer({ ...base, id: message.id, action: message.action, input, confirmed: true })) reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'SERVER_UNAVAILABLE', message: '로컬 서버가 실행 중이 아닙니다.' } });
        });
        return;
      }
      // A restart without an update: only the built-in ADE control plugin (its agents), outside the plugin API's frozen request list.
      if (message.action === 'app/restart' && host.id === 'ade-control' && host.item.builtin) {
        appActions(message.action, {}, { pluginId: host.id, apiVersion: host.contract.version }).then(
          value => reply({ op: 'api-result', id: message.id, ok: true, value: value ?? null }),
          error => reply({ op: 'api-result', id: message.id, ok: false, error: { code: typeof error?.code === 'string' ? error.code : 'FAILED', message: String(error?.message ?? error).slice(0, 300) } }));
        return;
      }
      if (APP_ACTIONS.has(message.action)) {
        const input = host.contract.workspace?.request?.(message.action, message.input ?? {});
        if (!input) return reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'INVALID_INPUT', message: '잘못된 요청입니다.' } });
        appAction(host, message.action, input, session).then(
          value => reply({ op: 'api-result', id: message.id, ok: true, value: value ?? null }),
          error => reply({ op: 'api-result', id: message.id, ok: false, error: { code: typeof error?.code === 'string' ? error.code : 'FAILED', message: String(error?.message ?? error).slice(0, 300) } }));
        return;
      }
      if (!toServer({ ...base, id: message.id, action: message.action, input: message.input ?? {} })) reply({ op: 'api-result', id: message.id, ok: false, error: { code: 'SERVER_UNAVAILABLE', message: '로컬 서버가 실행 중이 아닙니다.' } });
    }
  }
  // Asked of MoonerADE itself rather than of the local server: updates, for a remote device (so no dialog on the PC). A plugin that asks
  // cannot update itself from afar, except the remote-access plugin: a phone may update it (the plugin refuses a PC from 0.9.0 on), and
  // the old version comes back unless the new one reaches the Hub within selfUpdateWaitMs, so a broken one never locks the user out.
  // Every plugin is checked against GitHub and the Hub (the catalog refreshed too) for each ask of a phone's info page: kept for a few minutes,
  // asked once at a time. The periodic round and installUpdate keep the snapshot itself current, so the answer in between is the snapshot.
  const REMOTE_CHECK_TTL_MS = 5 * 60_000;
  let remoteChecked = 0, remoteChecking = null;
  const checkForRemote = () => {
    if (remoteChecking) return remoteChecking;
    if (Date.now() - remoteChecked < REMOTE_CHECK_TTL_MS) return Promise.resolve(snapshot());
    remoteChecking = checkUpdates().then(state => { remoteChecked = Date.now(); return state; }, () => snapshot()).finally(() => { remoteChecking = null; });
    return remoteChecking;
  };
  async function appAction(host, action, input, session) {
    // The plugins page of a device with control: the state as the window has it, and its steps. Only a plugin with `devices` asks for a person;
    // any other plugin could approve itself.
    if (action === 'plugins/state' || action === 'plugins/manage') {
      if (!can(host, 'devices')) throw fail('기기 연결 권한이 있는 플러그인만 쓸 수 있는 요청입니다.', 'FORBIDDEN');
      return action === 'plugins/state' ? remote.state(session, input.have) : remote.manage(session, String(input.op ?? ''), input.args);
    }
    // Instant (no check): the update fields are the last known ones, and `plugins/update-status` is what asks the sources.
    if (action === 'plugins/list') return remotePluginList(snapshot(), host.id, input.detail === true);
    if (action === 'plugins/update-status') {
      const state = (github || hub) ? await checkForRemote() : snapshot();
      return {
        plugins: state.plugins.filter(item => !item.builtin && item.id && item.update?.source).map(item => ({
          id: item.id, name: item.name, version: item.version, latest: item.update.latest, available: item.update.available, status: item.update.status,
          error: item.update.error, expected: { version: item.update.latest, apiVersion: item.update.apiVersion, sha256: item.update.sha256 }, self: item.id === host.id
        }))
      };
    }
    if (action === 'plugins/update') {
      const self = input.id === host.id;
      if (self && !can(host, 'self-update')) throw fail('이 플러그인은 PC에서만 업데이트할 수 있습니다.', 'SELF_UPDATE');
      const expected = input.expected && typeof input.expected === 'object' ? input.expected : undefined;
      const keep = self ? keepForRollback(host.id) : null;
      try {
        const { message } = await installUpdate(String(input.id ?? ''), { auto: true, asked: true, expected });
        if (keep) watchSelfUpdate(keep);
        return { message: message ?? null };
      } catch (error) {
        if (keep) fs.rmSync(keep.saved, { recursive: true, force: true });
        if (error?.code === 'NEEDS_REVIEW') throw Object.assign(fail('새 권한을 요청하는 업데이트라 PC에서 확인해야 합니다.', 'NEEDS_REVIEW'), { review: error.review });
        throw error;
      }
    }
    return appActions(action, input, { pluginId: host.id, device: can(host, 'devices'), apiVersion: host.contract.version });
  }
  // ---- a plugin that carries devices (`self-update`) updated from one of them ----------------------------------------------------------------
  // A copy of the approved version, taken before the update. Only one at a time.
  let selfUpdate = null;
  function keepForRollback(id) {
    const item = list.find(entry => !entry.builtin && identityOf(entry)?.id === id), approval = store.state.approved?.[id];
    if (!item || !approval || item.hash !== approval.hash) return null;
    const saved = path.join(stagingRoot, `rollback-${id}`);
    fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    fs.rmSync(saved, { recursive: true, force: true });
    fs.cpSync(item.dir, saved, { recursive: true, verbatimSymlinks: true });
    return { id, saved, approval, version: identityOf(item).version };
  }
  // ponytail: the watch lives in memory; quitting MoonerADE within the wait keeps the new version (the copy is left in plugin-staging).
  function watchSelfUpdate(keep) {
    const installed = store.state.approved?.[keep.id];
    // Already the latest: nothing was installed.
    if (!installed || installed.hash === keep.approval.hash) { fs.rmSync(keep.saved, { recursive: true, force: true }); return; }
    if (selfUpdate) { clearTimeout(selfUpdate.timer); if (selfUpdate.saved !== keep.saved) fs.rmSync(selfUpdate.saved, { recursive: true, force: true }); }
    const watch = { ...keep, hash: installed.hash };
    watch.timer = setTimeout(() => rollBack(watch).catch(error => log.error?.(`[plugin ${keep.id}] 이전 버전으로 되돌리지 못했습니다`, error)), selfUpdateWaitMs);
    watch.timer.unref?.();
    selfUpdate = watch;
  }
  function selfUpdateOnline(host) {
    if (selfUpdate?.id !== host.id || store.state.approved?.[host.id]?.hash !== selfUpdate.hash) return;
    clearTimeout(selfUpdate.timer);
    fs.rmSync(selfUpdate.saved, { recursive: true, force: true });
    selfUpdate = null;
  }
  async function rollBack(watch) {
    if (selfUpdate !== watch || closing) return;
    selfUpdate = null;
    const { id } = watch;
    // Installed again by hand in the meantime: that one stays.
    if (store.state.approved?.[id]?.hash !== watch.hash) { fs.rmSync(watch.saved, { recursive: true, force: true }); return; }
    const host = hosts.get(id), child = host?.child;
    if (host) stop(host);
    await exited(child);
    crashes.delete(id);
    const folders = list.filter(entry => !entry.builtin && !entry.dev && (identityOf(entry)?.id === id || entry.folder === id)).map(entry => entry.dir);
    try {
      replaceInstalledFolders(dir, watch.saved, id, folders, () => {
        store.update(state => ({ ...state, approved: { ...state.approved, [id]: { ...watch.approval, folder: id } } }));
      }, log);
    } finally { rescan(); }
    notify({ id, title: '플러그인 업데이트', body: `원격 접속 플러그인이 업데이트 뒤 Hub에 연결되지 않아 ${watch.version}(으)로 되돌렸습니다.` });
  }
  // stop() only asks the process to quit. Windows will not rename a folder a live process still holds (EBUSY), so wait for it to exit.
  function exited(child) {
    if (!child || child.exitCode !== null) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } setTimeout(resolve, 1000).unref?.(); }, 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  function workspaceAddress(host) {
    return { type: 'plugin/workspace', plugin: host.id, apiVersion: host.contract.version, generation: host.generation };
  }
  function closeWorkspace(host) {
    if (sessionsOf(host.item.manifest)) toServer({ ...workspaceAddress(host), op: 'close-all' });
  }
  // A message from the server for a plugin's session.
  function fromServer(message) {
    if (message?.type === 'plugin/page') return pageMessage(message);
    const host = hosts.get(message?.plugin);
    if (!host || !sessionsOf(host.item.manifest) || host.generation !== message.generation || host.contract.version !== message.apiVersion || !host.child?.connected || !SESSION_ID.test(message.session ?? '')) return;
    const { op, session } = message;
    if (op === 'message' && typeof message.text === 'string') {
      // A host that stops reading would otherwise pile its output up in this process.
      if (host.backlog > WORKSPACE_BACKLOG) { toServer({ ...workspaceAddress(host), op: 'close', session }); return; }
      const size = message.text.length;
      host.backlog += size;
      sendHost(host, { type: 'workspace', op, session, text: message.text }, () => { host.backlog -= size; });
    } else if (op === 'closed') { if (can(host, 'devices')) remote.drop(session); sendHost(host, { type: 'workspace', op, session }); }
    else if (op === 'api-result' && Number.isSafeInteger(message.id)) sendHost(host, { type: 'workspace', op, session, id: message.id, ok: message.ok === true, ...(message.ok === true ? { value: message.value ?? null } : { error: message.error ?? null }) });
  }
  // ---- pages (API v6 `ui.page`) and panels (API v7 `ui.panels`) -------------------------------------------------------------------------------------
  // What the plugin's process sends its open pages goes to the server, which hands it to every window that shows one (local-server fromApp).
  function relayPage(host, data, panel) {
    let size = 0;
    try { size = JSON.stringify(data ?? null).length; } catch { return; }
    if (size > host.contract.host.MAX_PAGE_MESSAGE) { log.warn(`[plugin ${host.id}] 화면에 보낼 메시지가 너무 큽니다.`); return; }
    toServer({ type: 'plugin/page', plugin: host.id, ...(panel !== undefined && { panel }), data: data ?? null });
  }
  // A notice the plugin wants on the person's phone too (API v6 `notify { push: true }`): the server hands it to the remote-access plugin,
  // as it does the scheduler's notices (its quiet hours apply).
  function pushNotice(host, notice) { toServer({ type: 'plugin/push', plugin: host.id, ...notice }); }
  // What a page sent with ade.send(data): to its plugin's process, if it runs.
  function pageMessage(message) {
    const host = hosts.get(message.plugin);
    if (!host?.child?.connected || host.status !== 'running' || message.op !== 'message') return;
    const ui = host.item.manifest.ui, panel = message.panel;
    if (panel === undefined ? !ui?.page : ![...(ui?.panels ?? []), ...(ui?.cards ?? [])].some(item => item.id === panel)) return;
    // What the plugin asks because of it (`confirm`) is asked where the person is: this PC, or the device whose session sent it.
    host.consoleFrom = 'pc'; host.askAt = Date.now();
    host.askFrom = typeof message.device === 'string' ? remote.device(message.device) : null;
    sendHost(host, { type: 'page', op: 'message', ...(panel !== undefined && { panel, projectId: message.projectId ?? '' }), data: message.data ?? null });
  }
  // The server started again: every session is gone, so the hosts open what they need again.
  function serverReset() {
    for (const host of hosts.values()) if (sessionsOf(host.item.manifest) && host.child?.connected) sendHost(host, { type: 'workspace', op: 'reset' });
  }

  // Starts what should run and stops what should not.
  function reconcile() {
    // A running plugin whose files changed no longer matches its approval and stops; one approved again with new files
    // restarts on them.
    for (const host of [...hosts.values()]) {
      const item = list.find(entry => entry.manifest?.id === host.id);
      if (!item || !eligible(item) || item.hash !== host.item.hash || item.folder !== host.item.folder) {
        // An edited development folder starts again below; it starts with a clean slate even if the last version kept crashing.
        if (item?.dev && eligible(item)) crashes.delete(host.id);
        stop(host);
      } else host.item = item;
    }
    for (const item of list) if (eligible(item) && item.manifest.main && !hosts.has(item.manifest.id)) start(item);
    emitTerminal();
    changed();
  }
  function rescan() {
    // Built-in ones first: their ids are taken, so a plugin of the same id in the user's folder shows up as a duplicate.
    const seen = new Set();
    // A built-in with a newer, compatible downloaded copy starts from that copy (builtin-updates.js); the copy in the app stays as the seed.
    const seed = builtinDir ? scanPlugins(builtinDir, { builtin: true, seen, registry }) : [];
    // Then the development folders: one takes its id ahead of an installed copy in the user's folder.
    list = [...(builtinUpdates ? builtinUpdates.pick(seed) : seed), ...scanDevPlugins(devEntries(), { seen, registry }), ...scanPlugins(dir, { seen, registry })];
    settleBuiltins();
    reconcile();
    return snapshot();
  }
  // The development folders the user added. Read only while plugins are on (the approvals are sealed).
  function devEntries() {
    if (!store.state.enabled) return [];
    return Object.entries(store.state.approved ?? {}).filter(([, entry]) => entry.dev).map(([id, entry]) => ({ id, dir: entry.folder.slice(DEV_PREFIX.length) }));
  }
  const devDirs = () => devEntries().map(entry => entry.dir);
  // A built-in that runs from a downloaded copy goes back to the copy in the app; that version is not taken again.
  function revertBuiltin(id) {
    const item = list.find(entry => entry.builtin && entry.manifest?.id === id);
    if (!builtinUpdates || !item?.updatedFrom) throw fail('앱에 들어 있는 버전으로 실행 중입니다.', 'PLUGIN_INVALID');
    builtinUpdates.markBad(id, item.manifest.version);
    return restart(id);
  }
  // Starts a plugin that kept crashing once more.
  function restart(id) {
    remote.guard(id);
    const host = hosts.get(id);
    crashes.delete(id);
    builtinUpdates?.apply(id);
    if (host) stop(host);
    rescan();
    return snapshot();
  }

  // ---- steps the settings page can start (each grant goes through `ask`) ------------------------------------------
  async function setEnabled(on) {
    if (!on) { remote.guard(holderId('devices')); store.update(state => ({ ...state, enabled: false })); reconcile(); return snapshot(); }
    if (store.state.enabled) return snapshot();
    const answer = await ask({
      type: 'warning', title: '플러그인 켜기', message: '플러그인 기능을 켤까요?',
      detail: `플러그인은 MoonerADE와 같은 권한으로 이 컴퓨터에서 실행되는 프로그램입니다. 켜도 플러그인 폴더의 플러그인은 하나씩 직접 승인해야 실행됩니다. 믿을 수 있는 곳(MoonerADE 릴리스)에서 받은 플러그인만 승인하세요.\n\n플러그인 폴더: ${shortPath(dir)}`,
      buttons: ['켜기', '취소'], defaultId: 1, cancelId: 1
    });
    if (answer !== 0) return snapshot();
    store.update(state => ({ ...state, enabled: true }));
    rescan();
    return snapshot();
  }
  async function approve(folder) {
    if (!store.state.enabled) throw fail('먼저 플러그인 기능을 켜세요.', 'PLUGINS_OFF');
    rescan();
    const item = list.find(entry => entry.folder === folder);
    if (!item) throw fail('플러그인을 찾을 수 없습니다.', 'NOT_FOUND');
    if (item.builtin) throw fail('내장 플러그인은 승인하지 않아도 됩니다.', 'PLUGIN_INVALID');
    if (item.dev) return approveDev(item.dir);
    if (item.error) throw fail(item.error);
    const { manifest } = item;
    remote.guard(manifest.id);
    if (takenBy(item)) throw fail(takenText(takenBy(item)), 'GRANT_TAKEN');
    const answer = await ask({
      type: 'warning', title: '플러그인 승인', message: `“${manifest.name}” ${manifest.version} 플러그인을 실행할까요?`,
      detail: `${pluginDetail(manifest, item.hash, `폴더: ${shortPath(item.dir)}`)}\n\n파일이 바뀌면 다시 승인할 때까지 실행되지 않습니다.`,
      buttons: ['승인하고 실행', '취소'], defaultId: 1, cancelId: 1
    });
    if (answer !== 0) return snapshot();
    // What the user saw is what gets pinned: a change during the dialog voids it.
    if (treeHash(item.dir) !== item.hash) throw fail('확인하는 동안 플러그인 파일이 바뀌었습니다. 다시 시도하세요.');
    store.update(state => ({ ...state, approved: { ...state.approved, [manifest.id]: { hash: item.hash, folder: item.folder, version: manifest.version, approvedAt: Date.now(), from: 'file' } } }));
    reconcile();
    return snapshot();
  }
  // A development folder: any folder with a plugin.json, approved once. From then on an edit restarts it at once, with no dialog,
  // until the user turns it off (revoke). It goes ahead of a copy of the same id in the plugin folder; a built-in id is refused.
  async function approveDev(folder) {
    if (!store.state.enabled) throw fail('먼저 플러그인 기능을 켜세요.', 'PLUGINS_OFF');
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.length > MAX_DEV_PATH || folder.includes('\0')) throw fail('폴더 경로가 올바르지 않습니다.');
    let real;
    try { real = fs.realpathSync(folder); } catch { throw fail('폴더를 찾을 수 없습니다.', 'NOT_FOUND'); }
    if (!fs.statSync(real).isDirectory()) throw fail('폴더를 골라 주세요.');
    if (!fs.lstatSync(path.join(real, 'plugin.json'), { throwIfNoEntry: false })) throw fail('고른 폴더에 plugin.json이 없습니다.');
    let base = dir;
    try { base = fs.realpathSync(dir); } catch { /* not made yet: nothing can be inside it */ }
    if (real === base || real.startsWith(base + path.sep)) throw fail('플러그인 폴더 안의 폴더는 개발 폴더로 추가하지 않아도 됩니다. 목록에서 승인하세요.');
    const builtinIds = new Set(list.filter(entry => entry.builtin).map(entry => identityOf(entry)?.id).filter(Boolean));
    const item = scanFolder(real, `${DEV_PREFIX}${real}`, { dev: true, seen: builtinIds, registry });
    if (item.error) throw fail(item.error);
    const { manifest } = item;
    remote.guard(manifest.id);
    if (takenBy(item)) throw fail(takenText(takenBy(item)), 'GRANT_TAKEN');
    const other = store.state.approved[manifest.id];
    const answer = await ask({
      type: 'warning', title: '개발 폴더 추가', message: `“${manifest.name}” 플러그인을 개발 폴더에서 실행할까요?`,
      detail: `${pluginDetail(manifest, item.hash, `폴더: ${shortPath(real)}`)}\n\n이 폴더의 파일이 바뀌면 확인 없이 다시 실행합니다. 에이전트나 다른 프로그램이 이 폴더를 고쳐도 바로 실행됩니다. 직접 만들고 있는 플러그인만 추가하세요.${other && !other.dev ? '\n\n플러그인 폴더에 설치한 같은 id의 플러그인 대신 실행됩니다.' : ''}`,
      buttons: ['추가하고 실행', '취소'], defaultId: 1, cancelId: 1
    });
    if (answer !== 0) return snapshot();
    store.update(state => ({ ...state, approved: { ...state.approved, [manifest.id]: { hash: item.hash, folder: item.folder, version: manifest.version, approvedAt: Date.now(), dev: true, host: [...hostGrants(manifest)] } } }));
    crashes.delete(manifest.id);
    rescan();
    return snapshot();
  }
  // Starts a development folder's plugin again now (an edit does it by itself; this is for a change the watcher cannot see, like node_modules).
  function reloadDev(id) {
    remote.guard(id);
    if (!store.state.approved[id]?.dev) throw fail('개발 폴더 플러그인이 아닙니다.', 'NOT_FOUND');
    const host = hosts.get(id);
    crashes.delete(id);
    if (host) stop(host);
    rescan();
    return snapshot();
  }
  // Keeps the plugin's saved data (its keys and settings) unless `forget` is set.
  function revoke(id, { forget = false } = {}) {
    remote.guard(id);
    // A development folder leaves the list with its approval, so the list is read again.
    const dev = store.state.approved[id]?.dev === true;
    store.update(state => {
      const approved = { ...state.approved }, data = { ...state.data }, mcp = { ...state.mcp };
      delete approved[id]; if (forget) { delete data[id]; delete mcp[id]; }
      return { ...state, approved, data, mcp };
    });
    if (dev) rescan(); else reconcile();
    return snapshot();
  }
  // Turns a plugin's whole MCP server (no `tool`) or one of its tools on or off for agents started from now on. Turning off
  // needs no dialog, and turning back on gives no more than the plugin's approval already did.
  // `autoApprove`: whether the agents use this plugin's tools without asking each time. Only the person changes it, in settings; either choice is kept,
  // since ADE's own plugins start with it on (toolsApproved).
  function setMcp(id, { tool, enabled, autoApprove } = {}) {
    remote.guard(id);
    const item = list.find(entry => entry.manifest?.id === id);
    if (!item?.manifest?.mcp) throw fail('MCP 도구를 주는 플러그인이 아닙니다.', 'NOT_FOUND');
    if (tool !== undefined && !TOOL_NAME.test(String(tool))) throw fail('잘못된 도구 이름입니다.');
    const on = enabled === true;
    store.update(state => {
      const current = state.mcp?.[id] ?? { off: false, disabled: [] };
      const next = autoApprove !== undefined ? { ...current, autoApprove: autoApprove === true }
        : tool === undefined ? { ...current, off: !on }
        : { ...current, disabled: on ? current.disabled.filter(name => name !== tool) : [...new Set([...current.disabled, String(tool)])] };
      const mcp = { ...state.mcp };
      if (next.off || next.disabled.length || typeof next.autoApprove === 'boolean') mcp[id] = next; else delete mcp[id];
      return { ...state, mcp };
    });
    emitTerminal();
    changed();
    return snapshot();
  }
  // Turns a plugin that ships with the app on or off. No dialog: it is part of the app, and turning it off only removes things.
  function setBuiltin(id, on) {
    const item = list.find(entry => entry.builtin && entry.manifest?.id === id);
    if (!item || item.error) throw fail('내장 플러그인이 아닙니다.', 'NOT_FOUND');
    store.update(state => ({ ...state, builtin: { ...state.builtin, [id]: { enabled: on === true } } }));
    reconcile();
    return snapshot();
  }
  // Lists a running plugin's tools again (e.g. after the plugin was set up or its server changed what it offers).
  function refreshTools(id) {
    const host = hosts.get(id);
    if (!host || host.status !== 'running') throw fail('플러그인이 실행 중일 때 도구 목록을 불러올 수 있습니다.', 'PLUGIN_STOPPED');
    if (!host.terminal?.mcp) throw fail('플러그인이 아직 에이전트 도구를 주고 있지 않습니다. 플러그인 설정을 먼저 마치세요.', 'MCP_NOT_OFFERED');
    discoverTools(host, true);
    return snapshot();
  }
  // A request from the plugin's console tab (API v2 `console`): run a command, signal it, or answer its password prompt.
  // `from`: the window ('pc') or a remote device ('remote'); a confirmation the request sets off goes back the same way.
  function consoleRequest(id, request, from = 'pc') {
    const host = hosts.get(id);
    if (!host || host.status !== 'running' || !host.child?.connected) throw fail('플러그인이 실행 중이 아닙니다.', 'PLUGIN_STOPPED');
    if (!host.item.manifest.console || !host.contract.host.consoleRequest) throw fail('이 플러그인은 콘솔 탭을 쓰지 않습니다.', 'PLUGIN_NO_CONSOLE');
    const message = host.contract.host.consoleRequest(request);
    host.consoleFrom = from; host.askFrom = null;
    sendHost(host, message);
    // A remote device's tab shows the commands run from anywhere (a viewer starts none of its own), so the command line goes to it too.
    if (message.op === 'run') toRemoteConsole({ plugin: id, op: 'command', run: message.run, command: message.command });
  }
  // ---- console tabs on a remote device (the remote-access plugin carries them; docs/PLUGINS.md "콘솔 탭") ---------------------
  // The events go to that plugin only while a device has a console tab open (`console/watch`), and it hands them to those devices.
  const REMOTE_CONFIRM_MS = 2 * 60_000;
  const remoteConsole = { watching: false, confirms: new Map() }; // `${plugin}\n${id}` -> timer: a confirmation a device answers
  function toRemoteConsole(event) {
    if (!remoteConsole.watching) return;
    const remote = liveHolder('console');
    if (remote) sendHost(remote, { type: 'console/event', event });
  }
  function remoteConsoleRequest(remote, message) {
    if (!Number.isSafeInteger(message.id)) return;
    const answer = (ok, error) => { if (remote.child?.connected) sendHost(remote, { type: 'console/result', id: message.id, ok, ...(error && { error }) }); };
    try {
      const id = String(message.plugin ?? ''), request = message.request;
      if (id === remote.id) throw fail('이 플러그인은 콘솔 탭을 쓰지 않습니다.', 'PLUGIN_NO_CONSOLE');
      if (request?.op === 'confirm') answerRemoteConfirm(id, request);
      else consoleRequest(id, request, 'remote');
      answer(true);
    } catch (error) { answer(false, { code: typeof error?.code === 'string' ? error.code : 'FAILED', message: String(error?.message ?? error).slice(0, 300) }); }
  }
  function remoteConfirm(host, message) {
    if (host.consoleFrom !== 'remote' || !remoteConsole.watching || !liveHolder('console') || typeof message.id !== 'string' || !/^[\w-]{1,64}$/.test(message.id)) return false;
    const key = `${host.id}\n${message.id}`;
    // Unanswered (the device went away): refused, so the plugin never waits on it for good.
    const timer = setTimeout(() => settleRemoteConfirm(key, false), REMOTE_CONFIRM_MS);
    timer.unref?.();
    remoteConsole.confirms.set(key, timer);
    toRemoteConsole({ plugin: host.id, op: 'confirm', id: message.id, message: String(message.message ?? '').slice(0, 300) || '계속할까요?',
      detail: String(message.detail ?? '').slice(0, 2000), confirmLabel: String(message.confirmLabel ?? '').slice(0, 30) || '확인' });
    return true;
  }
  function settleRemoteConfirm(key, ok) {
    const timer = remoteConsole.confirms.get(key);
    if (timer === undefined) return false;
    clearTimeout(timer); remoteConsole.confirms.delete(key);
    const [id, confirm] = key.split('\n'), host = hosts.get(id);
    if (host?.child?.connected) sendHost(host, { type: 'confirm-result', id: confirm, ok });
    toRemoteConsole({ plugin: id, op: 'confirmed', id: confirm });
    return true;
  }
  function answerRemoteConfirm(id, request) {
    if (typeof request.id !== 'string' || !settleRemoteConfirm(`${id}\n${request.id}`, request.ok === true)) throw fail('이미 끝난 확인 요청입니다.', 'NOT_FOUND');
  }
  function dropRemoteConfirms() { for (const key of [...remoteConsole.confirms.keys()]) settleRemoteConfirm(key, false); }
  // `item` is the id of a view.lists item whose button was pressed.
  async function action(id, actionId, values, item) {
    remote.guard(id);
    const host = hosts.get(id);
    if (!host || host.status !== 'running' || !host.child?.connected) throw fail('플러그인이 실행 중이 아닙니다.', 'PLUGIN_STOPPED');
    const clean = host.contract.host.actionValues(actionId, values, item);
    host.consoleFrom = 'pc'; // what this sets off is confirmed here, in the window
    host.askFrom = remote.current(); host.askAt = Date.now(); // …or on the device that asked
    const requestId = randomUUID();
    const message = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { host.pending.delete(requestId); reject(fail('플러그인이 응답하지 않습니다.', 'PLUGIN_TIMEOUT')); }, ACTION_TIMEOUT_MS);
      timer.unref?.();
      host.pending.set(requestId, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      sendHost(host, { type: 'action', id: requestId, action: String(actionId), values: clean, ...(item != null && { item: String(item) }) });
    });
    return { ...snapshot(), message: typeof message === 'string' ? message.slice(0, 500) : null };
  }
  // ---- installing a zip: one dialog unpacks, turns plugins on, approves and runs it --------------------------------
  const zipKey = (file, stat) => `${file}\0${stat.mtimeMs}\0${stat.size}`;
  const handled = new Set(); // zips cancelled or failed during this run: not asked again
  const queued = new Set(); // zip paths waiting for their turn
  let installs = Promise.resolve();
  // Zips directly in the plugin folder that have not been asked about yet.
  function droppedZips() {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    return entries.filter(entry => entry.isFile() && /\.zip$/i.test(entry.name)).map(entry => path.join(dir, entry.name)).filter(file => {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      return stat && !queued.has(path.resolve(file)) && !handled.has(zipKey(path.resolve(file), stat));
    });
  }
  // One at a time. `picked` (chosen in the settings page) asks again even about a zip cancelled before.
  function installZip(file, { picked = false, update = null, origin = null } = {}) {
    const zip = path.resolve(String(file));
    queued.add(zip);
    const run = installs.then(() => install(zip, { picked, update, origin })).finally(() => queued.delete(zip));
    installs = run.catch(() => {});
    return run;
  }
  // Folders the install replaces: every folder holding this id, and the folder named after it if its plugin.json is broken.
  // A folder of that name holding another plugin, or something that is not a plugin, is left alone and the install refused.
  function replaced(id) {
    // A development folder is the user's own source and never something an install replaces or removes.
    const own = list.filter(item => !item.dev && identityOf(item)?.id === id), named = list.find(item => item.folder === id);
    if (named && identityOf(named) && identityOf(named).id !== id) throw fail(`플러그인 폴더의 ${id} 폴더에 다른 플러그인(${identityOf(named).id})이 있습니다.`);
    if (!named && fs.lstatSync(path.join(dir, id), { throwIfNoEntry: false })) throw fail(`플러그인 폴더에 플러그인이 아닌 ${id}이(가) 이미 있습니다. 옮기거나 지운 뒤 다시 시도하세요.`);
    const folders = own.map(item => item.dir);
    if (named && !folders.includes(named.dir)) folders.push(named.dir);
    const current = own.find(item => !item.error) ?? own[0];
    return { folders, current: folders.length ? (current && identityOf(current)?.version) ?? '알 수 없음' : null };
  }
  // `update` ({ id, version, auto }) is a release downloaded by the updater: the zip must be that plugin at that version.
  // With `auto`, an update that asks for nothing new is installed without the dialog; one that does throws NEEDS_REVIEW.
  // `origin: 'hub'` says the zip was downloaded from MoonerADE Hub (the dialog names it as the source instead of a file).
  async function install(zip, { picked = false, update = null, origin = null } = {}) {
    const before = fs.lstatSync(zip, { throwIfNoEntry: false });
    if (!before) { if (picked) throw fail('zip 파일을 찾을 수 없습니다.', 'NOT_FOUND'); return snapshot(); }
    const key = zipKey(zip, before);
    if (!picked && handled.has(key)) return snapshot();
    const staging = path.join(stagingRoot, randomUUID()), copy = `${staging}.zip`;
    try {
      if (!before.isFile()) throw fail('zip 파일이 아닙니다.', 'PLUGIN_ZIP');
      if (before.size > MAX_BYTES) throw fail('플러그인 zip이 너무 큽니다.', 'PLUGIN_ZIP');
      if (!store.available) throw fail('이 컴퓨터에서는 설정을 안전하게 암호화할 수 없어 플러그인을 쓸 수 없습니다.', 'ENCRYPTION_UNAVAILABLE');
      fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
      // The checked listing and the extraction read the same bytes: a private copy, not a file that can be swapped between them.
      fs.copyFileSync(zip, copy, fs.constants.COPYFILE_EXCL);
      if (fs.statSync(copy).size > MAX_BYTES) throw fail('플러그인 zip이 너무 큽니다.', 'PLUGIN_ZIP');
      await extractZip({ zip: copy, dest: staging });
      // Everything that came out, not only the plugin folder: no links, nothing but files and folders, within the limits.
      treeHash(staging);
      const root = zipPluginRoot(staging), manifest = readManifest(root, registry);
      checkPluginFiles(root, manifest);
      if (update && (manifest.id !== update.id || versionText(manifest.version) !== update.version || (update.apiVersion !== undefined && manifest.apiVersion !== update.apiVersion))) throw fail(`받은 플러그인(${manifest.id} ${manifest.version}, API v${manifest.apiVersion})이 업데이트 정보(${update.id} ${update.version}${update.apiVersion ? `, API v${update.apiVersion}` : ''})와 다릅니다. 설치하지 않았습니다.`, 'PLUGIN_ZIP');
      remote.guard(manifest.id);
      const hash = treeHash(root), wasOn = store.state.enabled;
      rescan();
      if (list.some(entry => entry.builtin && identityOf(entry)?.id === manifest.id)) throw fail(`이 id(${manifest.id})는 MoonerADE에 들어 있는 플러그인이 쓰고 있습니다.`, 'PLUGIN_ZIP');
      const { current, folders: beforeFolders } = replaced(manifest.id);
      const installKey = () => JSON.stringify(list.filter(entry => identityOf(entry)?.id === manifest.id || entry.folder === manifest.id).map(entry => [entry.folder, entry.hash, entry.error, identityOf(entry)?.apiVersion]));
      const beforeInstall = installKey();
      const installed = list.find(entry => !entry.builtin && identityOf(entry)?.id === manifest.id);
      const installedIdentity = installed && identityOf(installed);
      const review = installedIdentity ? updateReview(installedIdentity, manifest, { managed: update?.managed === true }) : [];
      // Automatic: only an approved, running-eligible plugin whose update asks for nothing new goes in without a dialog.
      // `asked`: a person on a remote device asked for this one update, whatever the background mode; it still installs only without the dialog.
      if (update?.auto && !update.asked && store.state.updateMode !== 'auto') throw fail('플러그인 업데이트 방식이 바뀌었습니다.', 'UPDATE_MODE_CHANGED');
      const silent = update?.auto === true && installed && eligible(installed) && review.length === 0;
      if (update?.auto && !silent) throw Object.assign(fail(review.length ? '새 권한을 요청하는 업데이트라 자동으로 설치하지 않았습니다.' : '승인된 플러그인만 자동으로 업데이트합니다.', 'NEEDS_REVIEW'), { review });
      const running = Boolean(hosts.get(manifest.id)?.child && hosts.get(manifest.id).child.exitCode === null);
      if (!silent) {
        const source = installedIdentity?.source ?? manifest.source;
        const from = origin === 'hub' ? '받은 곳: MoonerADE Hub' : origin === 'device' ? '받은 곳: 접속한 기기에서 고른 파일' : update ? `${source?.github ? `github.com/${source.github}` : ''} 릴리스` : `파일: ${shortPath(zip)}`;
        const answer = await ask({
          type: 'warning', title: current ? '플러그인 업데이트' : '플러그인 설치',
          message: running ? `“${manifest.name}” 플러그인이 실행 중입니다. 중단하고 ${current ? '업데이트' : '설치'}하시겠습니까?` : current ? `“${manifest.name}” 플러그인을 업데이트하고 실행할까요?` : `“${manifest.name}” ${manifest.version} 플러그인을 설치하고 실행할까요?`,
          detail: `${running ? '플러그인을 안전하게 종료한 뒤 새 버전으로 바꾸고 다시 실행합니다. 작업 중인 내용이 있으면 먼저 마무리하세요.\n\n' : ''}${current ? `업데이트 (${current} → ${manifest.version})\n\n` : ''}${review.length ? `이 업데이트는 전에 없던 것을 요청합니다:\n${review.map(line => `• ${line}`).join('\n')}\n\n` : ''}${pluginDetail(manifest, hash, from)}${wasOn ? '' : '\n\n플러그인 기능도 켭니다. 믿을 수 있는 곳(MoonerADE 릴리스)에서 받은 플러그인만 설치하세요.'}\n\n설치한 뒤 파일이 바뀌면 다시 승인할 때까지 실행되지 않습니다.`,
          buttons: [running ? '중단하고 설치' : '설치', '취소'], defaultId: 1, cancelId: 1
        });
        if (answer !== 0) { handled.add(key); return snapshot(); }
      }
      // What the user saw is what gets installed: a change to the zip or the unpacked files during the dialog voids it.
      const after = fs.lstatSync(zip, { throwIfNoEntry: false });
      if (!after || zipKey(zip, after) !== key || treeHash(root) !== hash) throw fail('확인하는 동안 플러그인 파일이 바뀌었습니다. 다시 시도하세요.');
      rescan();
      if (installKey() !== beforeInstall) throw fail('확인하는 동안 설치된 플러그인이 바뀌었습니다. 다시 시도하세요.', 'CHANGED');
      const host = hosts.get(manifest.id);
      const child = host?.child;
      if (host) stop(host);
      await exited(child);
      crashes.delete(manifest.id);
      try {
        replaceInstalledFolders(dir, root, manifest.id, beforeFolders, () => {
          store.update(state => ({ ...state, enabled: true, approved: { ...state.approved, [manifest.id]: { hash, folder: manifest.id, version: manifest.version, approvedAt: Date.now(), from: origin === 'hub' ? 'hub' : update && (installedIdentity?.source ?? manifest.source)?.github ? `github:${(installedIdentity?.source ?? manifest.source).github}` : 'file' } } }));
        }, log);
      } catch (error) {
        rescan();
        throw error;
      }
      // A zip picked from elsewhere (e.g. Downloads) is the user's; only one dropped into the plugin folder is removed.
      if (path.relative(path.resolve(dir), path.dirname(zip)) === '') {
        try { fs.rmSync(zip, { force: true }); } catch (error) { handled.add(key); log.warn(`플러그인 zip을 지우지 못했습니다: ${error.message}`); }
      }
      rescan();
      return { ...snapshot(), message: current ? `“${manifest.name}” 플러그인을 ${manifest.version}(으)로 업데이트했습니다.` : `“${manifest.name}” ${manifest.version} 플러그인을 설치했습니다.` };
    } catch (error) {
      handled.add(key);
      throw error;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      fs.rmSync(copy, { force: true });
    }
  }

  // ---- updates from the plugin's Hub or GitHub releases (plugin.json `source`) -------------------------------------
  // id -> { status: 'checking'|'latest'|'available'|'downloading'|'installing'|'error', found, kind, checkedAt, error, review }
  const updates = new Map(), checking = new Map();
  let updateTimers = [], round = null, machineVia = null, machineChecked = false, device = null, githubError = null, ghAvailable = false, machineAccounts = [];
  // The client a source is served by (the Hub when the source is the Hub, else GitHub), or null when this app has none.
  const clientFor = source => sourceKind(source) === 'hub' ? hub : sourceKind(source) === 'github' ? github : null;
  const hubSignedIn = () => Boolean(hub && store.state.hub);
  // Signed in (the account's name is saved in plain text), but the tokens inside plugins.bin cannot be opened now: the keychain is locked or
  // not approved yet. It ends by itself; until then the Hub is not asked (it would only answer "not signed in") and nothing is forgotten.
  const hubBlocked = () => Boolean(hubSignedIn() && store.blocked);
  const HUB_LOCKED = '보안 저장소를 열 수 없어 저장된 Hub 로그인 정보를 쓸 수 없습니다. 키체인 접근을 허용하거나 잠금을 푼 뒤 다시 시도하세요.';
  // Where THIS plugin's updates come from right now. A plugin the Hub serves (plugin.json says `source.hub`, or the Hub's list has its id:
  // installed from the market, an internal one) comes only from the Hub, signed in or not: GitHub is never asked for it. Signed out it waits
  // for the sign-in. Only a plugin that names just GitHub is updated from a release.
  const hubListed = id => Boolean(hubCatalogRaw && (hubCatalogRaw.managedIds?.includes(id) || hubCatalogRaw.plugins.some(entry => entry.id === id)));
  function sourceOf(item) {
    const { source: declared = null, id } = identityOf(item);
    if (declared?.hub || (hubSignedIn() && hubListed(id))) return { hub: true };
    return declared?.github ? { github: declared.github, asset: declared.asset } : null;
  }
  // Signed in, a plugin that only names GitHub is only left on GitHub once the Hub's list says it does not serve it. Until the list is
  // known (it is asked for here) nothing is checked, and a Hub that cannot be reached is not a reason to go to GitHub.
  async function settledSource(item) {
    if (hubSignedIn() && !hubCatalogRaw) await hubCatalog().catch(() => {});
    if (hubBlocked() && !identityOf(item).source?.hub) throw fail(HUB_LOCKED, 'ENCRYPTION_UNAVAILABLE');
    if (hubSignedIn() && !hubCatalogRaw && !identityOf(item).source?.hub) throw fail('MoonerADE Hub의 플러그인 목록을 받지 못해 이 플러그인이 Hub에서 오는지 알 수 없습니다. 잠시 뒤 다시 시도하세요.', 'HUB_BUSY');
    return sourceOf(item);
  }
  function updateView(item) {
    const { id, version } = identityOf(item), source = sourceOf(item);
    if (!source) return { source: null };
    const kind = sourceKind(source), raw = updates.get(id), entry = raw?.kind === kind ? raw : null;
    // The Hub's list already says what is newest, so an update shows (and flags) before the plugin itself was checked.
    const cached = entry?.status !== 'error' ? entry?.found : null;
    const listed = kind === 'hub' ? hubCatalogRaw?.plugins.find(candidate => candidate.id === id) : null;
    const candidate = listed && (!cached || !isNewer(cached.version, listed.version)) ? listed : cached;
    const latest = candidate?.version ?? null;
    const available = Boolean(latest && (isNewer(latest, version) || stateOf(item) === 'incompatible'));
    let status = !entry ? (available ? 'available' : 'idle') : ['latest', 'available'].includes(entry.status) ? (available ? 'available' : 'latest') : entry.status;
    // A Hub plugin cannot be checked until the Hub sign-in is back: the page says so instead of showing an old answer.
    if (kind === 'hub' && !hubSignedIn() && !['checking', 'downloading', 'installing'].includes(status)) status = 'needs-login';
    // Signed in, a plugin that names only GitHub is not checked while the Hub's list cannot be read (checkAll, checkUpdates). Without this it
    // looks checked and up to date (`idle`, no newer version), here and on a remote device: say that it could not be checked, and why.
    let error = entry?.error ?? null;
    if (kind === 'github' && hubSignedIn() && !hubCatalogRaw && hubCatalogStatus === 'error' && !available && ['idle', 'latest'].includes(status)) {
      status = 'error';
      error = `MoonerADE Hub의 플러그인 목록을 받지 못해 업데이트를 확인하지 못했습니다.${hubCatalogError ? ` (${hubCatalogError})` : ''}`;
    }
    return {
      source: kind === 'hub' ? { kind } : { kind, github: source.github, asset: source.asset },
      status, current: version, latest, available, apiVersion: candidate?.apiVersion ?? null, sha256: candidate?.sha256 ?? null,
      checkedAt: entry?.checkedAt ?? null, error, via: entry?.found?.via ?? null, viaLabel: credentialLabel(entry?.found?.via ?? null),
      review: available ? entry?.review ?? [] : []
    };
  }
  function sourceItem(id) {
    if (!github && !hub) throw fail('이 MoonerADE에서는 플러그인 업데이트를 쓸 수 없습니다.', 'UPDATES_UNAVAILABLE');
    const item = list.find(entry => !entry.builtin && identityOf(entry)?.id === id);
    if (!item || !identityOf(item) || (item.error && stateOf(item) !== 'incompatible')) throw fail('플러그인을 찾을 수 없습니다.', 'NOT_FOUND');
    if (!sourceOf(item)) throw fail('이 플러그인은 업데이트 출처(source)를 알려 주지 않아 새 zip으로만 업데이트할 수 있습니다.', 'NO_SOURCE');
    if (!clientFor(sourceOf(item))) throw fail('이 MoonerADE에서는 이 플러그인의 업데이트 출처를 쓸 수 없습니다.', 'UPDATES_UNAVAILABLE');
    return item;
  }
  // One check at a time per plugin; a check started while one runs gets the running one's answer.
  async function inspectUpdateArchive(data) {
    const zip = writeStagingZip(data);
    const staging = fs.mkdtempSync(path.join(stagingRoot, 'inspect-'));
    try {
      await extractZip({ zip, dest: staging });
      treeHash(staging);
      return pluginIdentity(readManifestValue(zipPluginRoot(staging)));
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      fs.rmSync(zip, { force: true });
    }
  }

  const compatible = entry => entry.apiVersion === undefined ? registry.versions.includes(1) : Boolean(registry.get(entry.apiVersion));
  const requiredApiError = () => fail('이 MoonerADE가 지원하는 플러그인 API 버전의 패키지가 없습니다.', 'PLUGIN_API_UNSUPPORTED');
  const findUpdate = async (client, source, id) => {
    const entry = await client.latest(source, id, { apiVersions: registry.versions, inspect: inspectUpdateArchive });
    if (!compatible(entry)) throw requiredApiError();
    return entry;
  };

  async function checkUpdate(id) {
    if (checking.has(id)) return checking.get(id);
    const item = sourceItem(id), source = await settledSource(item);
    if (!source) throw fail('이 플러그인은 업데이트 출처(source)를 알려 주지 않아 새 zip으로만 업데이트할 수 있습니다.', 'NO_SOURCE');
    // Another caller may have started the check while the Hub's list was being read.
    if (checking.has(id)) return checking.get(id);
    const client = clientFor(source), kind = sourceKind(source);
    if (!client) throw fail('이 MoonerADE에서는 이 플러그인의 업데이트 출처를 쓸 수 없습니다.', 'UPDATES_UNAVAILABLE');
    if (kind === 'hub' && !hubSignedIn()) throw fail('MoonerADE Hub에 로그인해야 업데이트를 확인할 수 있습니다. 설정 → 정보에서 로그인하세요.', 'NOT_SIGNED_IN');
    if (kind === 'hub' && hubBlocked()) throw fail(HUB_LOCKED, 'ENCRYPTION_UNAVAILABLE');
    const entry = updates.get(id) ?? {};
    updates.set(id, entry);
    // An answer from the other place (the plugin moved from GitHub to the Hub) is not an answer for this one.
    if (entry.kind !== kind) { entry.found = null; entry.review = []; }
    Object.assign(entry, { kind, status: 'checking', error: null });
    changed();
    const run = findUpdate(client, source, id).then(found => {
      if (entry.found?.version !== found.version || entry.found?.apiVersion !== found.apiVersion || entry.found?.sha256 !== found.sha256) entry.review = [];
      Object.assign(entry, { status: 'latest', found, checkedAt: Date.now(), error: null });
      if (found.via === 'gh' || found.via === 'git') { machineVia = found.via; machineChecked = true; }
      return found;
    }, error => {
      Object.assign(entry, { status: 'error', error: String(error?.message ?? error).slice(0, 300), checkedAt: Date.now() });
      throw error;
    }).finally(() => { checking.delete(id); changed(); });
    checking.set(id, run);
    return run;
  }
  // A downloaded zip, in the private staging folder, for installZip to read.
  function writeStagingZip(data) {
    fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    const zip = path.join(stagingRoot, `${randomUUID()}.update.zip`);
    fs.writeFileSync(zip, data, { flag: 'wx', mode: 0o600 });
    return zip;
  }
  // Downloads the newest release (or the Hub's newest), checks it against the checksum it was announced with and installs it the
  // way a zip is installed (the dialog, unless `auto` and the update asks for nothing new). A check within the last minute is reused.
  function checkSelected(found, expected) {
    if (expected && (found?.sha256 !== expected.sha256 || found?.version !== expected.version ||
        (found?.apiVersion ?? null) !== (expected.apiVersion ?? null))) {
      throw fail('플러그인 목록이 바뀌었습니다. 새로고침하고 다시 시도하세요.', 'CHANGED');
    }
  }

  async function installUpdate(id, { auto = false, asked = false, expected } = {}) {
    remote.guard(id);
    const item = sourceItem(id), source = await settledSource(item), entry = updates.get(id), kind = sourceKind(source);
    if (!source) throw fail('이 플러그인은 업데이트 출처(source)를 알려 주지 않아 새 zip으로만 업데이트할 수 있습니다.', 'NO_SOURCE');
    const found = entry?.found && entry.kind === kind && entry.checkedAt > Date.now() - 60_000 && entry.status !== 'error' ? entry.found : await checkUpdate(id);
    checkSelected(found, expected);
    const now = updates.get(id);
    const { version, name, apiVersion } = identityOf(item);
    if (!isNewer(found.version, version) && stateOf(item) !== 'incompatible') return { ...snapshot(), message: `“${name}” 플러그인은 이미 최신(${version})입니다.` };
    let zip = null;
    try {
      if (auto && found.apiVersion !== undefined && found.apiVersion !== apiVersion) {
        throw Object.assign(fail('플러그인 API가 바뀌어 확인이 필요합니다.', 'NEEDS_REVIEW'), {
          review: [`플러그인 API가 바뀝니다: v${apiVersion} → v${found.apiVersion}`]
        });
      }
      now.status = 'downloading'; changed();
      const { data, signature, sha256 } = await clientFor(source).download(found);
      observeSignature(signature, { kind: 'plugin', id, version: found.version, platform: 'any', variant: 'zip', sha256, size: data.length });
      zip = writeStagingZip(data);
      now.status = 'installing'; changed();
      const result = await installZip(zip, { picked: true, update: { id, version: found.version, apiVersion: found.apiVersion, auto, asked, ...(kind === 'hub' && { managed: true }) }, ...(kind === 'hub' && { origin: 'hub' }) });
      now.status = 'latest';
      return { ...snapshot(), message: result.message };
    } catch (error) {
      if (error.code === 'UPDATE_MODE_CHANGED') now.status = 'available';
      else if (error.code === 'NEEDS_REVIEW') { now.status = 'available'; now.review = error.review ?? []; }
      else { now.status = 'error'; now.error = String(error?.message ?? error).slice(0, 300); }
      throw error;
    } finally {
      if (zip) fs.rmSync(zip, { force: true });
      if (['downloading', 'installing'].includes(now.status)) now.status = 'available';
      changed();
    }
  }
  // Once per version and plugin, kept across restarts.
  function announce(id, version, body) {
    if (store.state.updates?.[id]?.notified === version) return;
    try { store.update(state => ({ ...state, updates: { ...state.updates, [id]: { ...state.updates?.[id], notified: version } } })); } catch { return; }
    notify({ id, title: '플러그인 업데이트', body });
  }
  // The background round checks installed plugins under the shared policy.
  // Signed in to the Hub, its list is read first (one request); a plugin it serves is only asked about when the list shows a newer version,
  // and one that no list entry has a newer version of is just marked checked. `hubOnly` is the frequent round: GitHub plugins wait for the 6-hourly one.
  async function checkAll({ hubOnly = false } = {}) {
    if (store.state.updateMode === 'manual') return;
    if (hubSignedIn()) await hubCatalog({ force: true }).catch(() => {});
    for (const item of [...list]) {
      const identity = identityOf(item), id = identity?.id;
      if (closing || store.state.updateMode === 'manual') return;
      if (!id || item.builtin || (item.error && stateOf(item) !== 'incompatible') || !identity.source && !hubListed(id)) continue;
      const source = sourceOf(item), kind = sourceKind(source);
      // Without the client (an app build without the Hub) or the Hub sign-in there is nothing to ask; the settings page says so.
      if (!source || !clientFor(source) || (kind === 'hub' && !hubSignedIn())) continue;
      // Not asked while the saved sign-in cannot be opened: no warning per plugin per round, the page says why.
      if (hubBlocked() && (kind === 'hub' || !identityOf(item).source?.hub)) continue;
      if (hubOnly && kind !== 'hub') continue;
      // Signed in but the Hub's list could not be read: a plugin that only names GitHub may be one the Hub serves, so it is not asked of GitHub.
      if (hubSignedIn() && !hubCatalogRaw && !identityOf(item).source?.hub) continue;
      if (kind === 'hub' && hubCatalogRaw) {
        const listed = hubCatalogRaw.plugins.find(entry => entry.id === id);
        if (!listed) continue;
        if (!isNewer(listed.version, identity.version) && stateOf(item) !== 'incompatible') {
          const quiet = updates.get(id);
          if (!quiet || !['checking', 'downloading', 'installing'].includes(quiet.status)) { updates.set(id, Object.assign(quiet ?? {}, { kind, status: 'latest', checkedAt: Date.now(), error: null })); changed(); }
          continue;
        }
      }
      let found;
      try { found = await checkUpdate(id); } catch (error) { log.warn(`[plugin ${id}] 업데이트를 확인하지 못했습니다: ${error.message}`); continue; }
      const mode = store.state.updateMode;
      if (mode === 'manual') return;
      const { name, version } = identity;
      if (!isNewer(found.version, version) && stateOf(item) !== 'incompatible') continue;
      if (mode === 'auto' && eligible(item)) {
        try {
          await installUpdate(id, { auto: true });
          notify({ id, title: '플러그인 업데이트', body: `${name} 플러그인을 ${version}에서 ${found.version}(으)로 자동 업데이트했습니다.` });
          continue;
        } catch (error) {
          if (error.code === 'NEEDS_REVIEW') {
            const reason = error.review?.some(line => line.startsWith('플러그인 API')) ? '플러그인 API가 바뀌어' : '새 권한을 요청해';
            announce(id, found.version, `${name} ${found.version}은(는) ${reason} 자동으로 설치하지 않았습니다. 설정 → 플러그인의 설치한 목록에서 확인하고 설치하세요.`);
            continue;
          }
          if (error.code !== 'UPDATE_MODE_CHANGED') { log.warn(`[plugin ${id}] 자동 업데이트하지 못했습니다: ${error.message}`); continue; }
          if (store.state.updateMode === 'manual') return;
        }
      }
      announce(id, found.version, `${name} ${found.version} 업데이트가 있습니다(지금 ${version}). 설정 → 플러그인의 설치한 목록에서 설치하세요.`);
    }
  }
  const runRound = options => { round ??= checkAll(options).catch(error => log.warn(`플러그인 업데이트 확인 실패: ${error.message}`)).finally(() => { round = null; }); return round; };
  function startUpdates() {
    if ((!github && !hub) || updateTimers.length) return;
    const first = setTimeout(() => {
      void runRound();
      const every = setInterval(() => void runRound(), checkEveryMs); every.unref?.(); updateTimers.push(every);
      // The Hub is looked at often (a new version should arrive like a new MoonerADE does); signed out there is nothing to ask it.
      if (hub) { const often = setInterval(() => { if (hubSignedIn()) void runRound({ hubOnly: true }); }, hubEveryMs); often.unref?.(); updateTimers.push(often); }
    }, firstCheckMs);
    first.unref?.();
    updateTimers.push(first);
  }
  // From the settings page: one plugin, or (no id) every plugin with a source, whatever its mode. Only checks.
  async function checkUpdates(id) {
    if (id) {
      const item = sourceItem(id), found = await checkUpdate(id);
      return { ...snapshot(), message: isNewer(found.version, identityOf(item).version) || stateOf(item) === 'incompatible' ? `${identityOf(item).name} ${found.version} 업데이트가 있습니다.` : `${identityOf(item).name} 플러그인은 최신(${identityOf(item).version})입니다.` };
    }
    if (hubSignedIn()) await hubCatalog({ force: true }).catch(() => {});
    // A plugin that only names GitHub is left alone while the Hub, which may serve it, cannot be read.
    const usable = item => { const source = sourceOf(item); return source && clientFor(source) && (sourceKind(source) !== 'hub' || hubSignedIn()) && (!hubSignedIn() || hubCatalogRaw || identityOf(item).source?.hub); };
    const targets = list.filter(item => !item.builtin && !item.dev && identityOf(item) && (!item.error || stateOf(item) === 'incompatible') && usable(item));
    if (!targets.length) {
      const waiting = list.some(item => !item.builtin && !item.error && identityOf(item) && sourceKind(sourceOf(item)) === 'hub' && !hubSignedIn());
      return { ...snapshot(), message: hubBlocked() ? HUB_LOCKED : waiting ? 'Hub에서 받은 플러그인을 확인하려면 설정 → 정보에서 MoonerADE Hub에 로그인하세요.' : '업데이트 출처를 알려 주는 플러그인이 없습니다.' };
    }
    const results = await Promise.allSettled(targets.map(item => checkUpdate(identityOf(item).id)));
    const newer = targets.filter((item, index) => results[index].status === 'fulfilled' && (isNewer(results[index].value.version, identityOf(item).version) || stateOf(item) === 'incompatible'));
    const failed = results.filter(result => result.status === 'rejected').length;
    return { ...snapshot(), message: `${newer.length ? `업데이트 ${newer.length}개: ${newer.map(item => identityOf(item).name).join(', ')}` : '모두 최신입니다'}${failed ? `, ${failed}개는 확인하지 못했습니다` : ''}.` };
  }
  // Automatic updates run new code without a dialog, so turning them on is confirmed natively; manual and notify only take away.
  async function setUpdateMode(mode) {
    if (!UPDATE_MODES.includes(mode)) throw fail('알 수 없는 업데이트 방식입니다.');
    if (mode === store.state.updateMode) return snapshot();
    if (mode === 'auto') {
      const answer = await ask({
        type: 'warning', title: '플러그인 자동 업데이트', message: '설치한 모든 플러그인을 자동으로 업데이트할까요?',
        detail: '앞으로 설치하는 플러그인에도 적용됩니다. 승인된 플러그인의 새 버전을 MoonerADE Hub 또는 GitHub 릴리스에서 받아 체크섬을 확인하고, 확인 창 없이 설치한 뒤 다시 시작합니다.\n\n플러그인 API, 권한 또는 업데이트 출처가 바뀌면 설치 전에 확인이 필요합니다.\n\n업데이트를 올릴 수 있는 사람은 이 PC에서 MoonerADE와 같은 권한으로 코드를 실행할 수 있습니다. 믿을 수 있는 플러그인만 설치하세요.',
        buttons: ['자동 업데이트 켜기', '취소'], defaultId: 1, cancelId: 1
      });
      if (answer !== 0) return snapshot();
    }
    store.update(state => ({ ...state, updateMode: mode }));
    changed();
    return snapshot();
  }

  // ---- the GitHub account for private plugin repositories -------------------------------------------------------------
  // A token pasted on the settings page: checked with GitHub, then confirmed natively with the account it belongs to.
  async function connectGithub(token) {
    if (!github) throw fail('이 MoonerADE에서는 플러그인 업데이트를 쓸 수 없습니다.', 'UPDATES_UNAVAILABLE');
    const value = String(token ?? '').trim();
    const { login } = await github.whoami(value);
    const answer = await ask({
      type: 'question', title: 'GitHub 연결', message: `GitHub 계정 ${login}을(를) 연결할까요?`,
      detail: '플러그인 업데이트를 확인하고 받을 때 이 계정으로 GitHub에 접속합니다(비공개 저장소의 플러그인용).\n\n토큰은 이 PC에 암호화해 저장하고 GitHub API에만 보냅니다. 플러그인에는 주지 않습니다. 저장소 읽기 권한(Contents: Read-only)만 있는 토큰을 쓰세요.',
      buttons: ['연결', '취소'], defaultId: 0, cancelId: 1
    });
    if (answer !== 0) return snapshot();
    store.update(state => ({ ...state, ghAccount: null, github: { token: value, login, via: 'pat', at: Date.now() } }));
    githubError = null;
    changed();
    return { ...snapshot(), message: `GitHub 계정 ${login}을(를) 연결했습니다.` };
  }
  function disconnectGithub() {
    const login = store.state.github?.login;
    store.update(state => ({ ...state, github: null }));
    changed();
    return { ...snapshot(), message: login ? `GitHub 계정 ${login}의 연결을 해제했습니다.` : null };
  }
  // Sign in with GitHub (device flow): the browser opens GitHub's page, the user enters the code shown here and approves.
  async function signInGithub() {
    if (!github || !clientId) throw fail('GitHub 로그인을 쓸 수 없습니다. 토큰으로 연결하세요.', 'SIGN_IN_UNAVAILABLE');
    if (device && device.expiresAt > Date.now()) { openExternal(device.verifyUrl); return snapshot(); }
    const started = await github.deviceStart(clientId), current = { ...started };
    device = current; githubError = null;
    openExternal(current.verifyUrl);
    remote.outside(() => void pollDevice(current));
    changed();
    return { ...snapshot(), message: `브라우저에서 코드 ${current.userCode}를 입력하고 승인하세요.` };
  }
  async function pollDevice(current) {
    let wait = current.interval;
    while (device === current && !closing && Date.now() < current.expiresAt) {
      await new Promise(resolve => { const timer = setTimeout(resolve, wait * 1000); timer.unref?.(); });
      if (device !== current || closing) return;
      try {
        const answer = await github.devicePoll(clientId, current.deviceCode);
        if (device !== current) return;
        if (answer.token) {
          const { login } = await github.whoami(answer.token);
          store.update(state => ({ ...state, ghAccount: null, github: { token: answer.token, login, via: 'oauth', at: Date.now() } }));
          device = null; changed();
          return;
        }
        wait += answer.wait ?? 0;
      } catch (error) { if (device === current) { device = null; githubError = error.message; changed(); } return; }
    }
    if (device === current) { device = null; githubError = 'GitHub 로그인 시간이 지났습니다. 다시 시도하세요.'; changed(); }
  }
  function cancelSignIn() { device = null; changed(); return snapshot(); }
  // Which login this PC itself has for GitHub (gh / git), for the settings page. The token is not kept.
  async function probeGithub() {
    try {
      const found = await probeCredential();
      machineVia = found?.via ?? null;
      ghAvailable = found?.ghAvailable === true;
      machineAccounts = found?.accounts ?? [];
      githubError = null;
    } catch (error) { machineVia = null; machineAccounts = []; githubError = error.message; }
    machineChecked = true;
    changed();
    return snapshot();
  }

  async function selectGithubAccount(login) {
    await probeGithub();
    if (githubError || !ghAvailable || !machineAccounts.some(account => account.login === login && account.valid)) throw fail('사용할 수 있는 gh 계정을 선택하세요. 계정 목록을 새로고침하고 다시 시도하세요.', 'GH_AUTH_FAILED');
    if (checking.size || [...updates.values()].some(entry => ['downloading', 'installing'].includes(entry.status))) throw fail('플러그인 조회 또는 업데이트가 끝난 뒤 계정을 변경하세요.', 'BUSY');
    device = null;
    store.update(state => ({ ...state, github: null, ghAccount: login }));
    updates.clear();
    changed();
    return { ...snapshot(), message: `gh 계정 ${login}으로 플러그인을 조회합니다.` };
  }

  // ---- MoonerADE Hub: the sign-in and the plugin market ---------------------------------------------------------------
  // The market is the list the Hub serves to this account (hub-client.js); installing from it is installing a zip, with the
  // same dialog. `hubDevice` is a sign-in waiting for the user to approve its code in the browser.
  let hubDevice = null, hubError = null, hubCatalogRaw = null, hubCatalogStatus = 'idle', hubCatalogError = null, hubCatalogLoading = null;
  const HUB_SIGN_IN_ERRORS = ['UNAUTHORIZED', 'NOT_SIGNED_IN', 'FORBIDDEN'];
  // `hubUnsealedError` is the "not signed in" text that came only from the saved tokens not being readable (the keychain was not approved yet).
  let hubUnsealedError = null;
  const noteHubError = error => {
    if (!HUB_SIGN_IN_ERRORS.includes(error?.code)) return;
    hubError = String(error.message).slice(0, 300);
    hubUnsealedError = error.code === 'NOT_SIGNED_IN' ? hubError : null;
  };
  // That text goes away by itself once the tokens can be read again, even if nothing asks the Hub (the settings page shows it too).
  function currentHubError() {
    if (hubError && hubError === hubUnsealedError && store.state.hub?.secret) hubError = hubUnsealedError = null;
    return hubError;
  }
  const needHub = () => { if (!hub?.available) throw fail('이 MoonerADE에서는 MoonerADE Hub를 쓸 수 없습니다.', 'HUB_UNAVAILABLE'); };
  const needSignIn = () => { needHub(); if (!hubSignedIn()) throw fail('MoonerADE Hub에 로그인하지 않았습니다. 설정 → 플러그인 → 마켓에서 로그인하세요.', 'NOT_SIGNED_IN'); };
  // The Hub's list merged with what is installed here. The Hub's words are shown as plain text, cleaned like a plugin.json's.
  function hubCatalogView() {
    if (!hub) return null;
    return {
      status: hubCatalogStatus, error: hubCatalogError, checkedAt: hubCatalogRaw?.checkedAt ?? null,
      plugins: [...(hubCatalogRaw?.plugins ?? []), ...(hubCatalogRaw?.incompatible ?? [])].map(entry => {
        const installedItem = list.find(item => !item.builtin && identityOf(item)?.id === entry.id);
        const installed = installedItem ? identityOf(installedItem) : null;
        return {
          id: entry.id, name: plainText(entry.name).slice(0, 60) || entry.id, description: plainText(entry.description), version: entry.version, apiVersion: entry.apiVersion ?? null, apiStatus: registry.status(entry.apiVersion ?? 1), sha256: entry.sha256, size: entry.size, grants: entry.grants, publishedAt: entry.publishedAt, notes: entry.notes ?? [],
          installed: installed ? { version: installed.version, apiVersion: installed.apiVersion } : null,
          updateAvailable: Boolean(installed && compatible(entry) && (isNewer(entry.version, installed.version) || stateOf(installedItem) === 'incompatible')),
          // A plugin that ships with the app owns its id: the Hub's one cannot be installed.
          reserved: list.some(item => item.builtin && identityOf(item)?.id === entry.id)
        };
      })
    };
  }
  // Asks the Hub for its list (an answer from the last minute is reused unless `force`). A failure is shown in the list, not thrown.
  async function hubCatalog({ force = false } = {}) {
    needHub();
    if (!hubSignedIn() || hubBlocked()) return snapshot();
    if (hubCatalogLoading) { await hubCatalogLoading; return snapshot(); }
    if (!force && hubCatalogRaw && Date.now() - hubCatalogRaw.checkedAt < 60_000) return snapshot();
    hubCatalogStatus = 'loading'; changed();
    hubCatalogLoading = hub.catalog(registry.versions).then(raw => {
      hubCatalogRaw = { ...raw, plugins: raw.plugins.filter(compatible),
        incompatible: [...(raw.incompatible ?? []), ...raw.plugins.filter(entry => !compatible(entry))],
        managedIds: raw.managedIds ?? raw.plugins.map(entry => entry.id) };
      hubCatalogStatus = 'ok'; hubCatalogError = null;
      // A sign-in error from before (the saved tokens could not be opened yet) ends once the Hub has answered this account.
      hubError = null;
    }, error => {
      hubCatalogStatus = 'error'; hubCatalogError = String(error?.message ?? error).slice(0, 300);
      if (HUB_SIGN_IN_ERRORS.includes(error?.code)) { hubCatalogRaw = null; noteHubError(error); }
    }).finally(() => { hubCatalogLoading = null; changed(); });
    await hubCatalogLoading;
    return snapshot();
  }
  // Installs the Hub's newest version of a plugin: downloaded, checked against the Hub's checksum, then the zip install dialog.
  async function installFromHub(id, expected) {
    remote.guard(id);
    needSignIn();
    if (!ID.test(String(id))) throw fail('플러그인 id가 올바르지 않습니다.', 'NOT_FOUND');
    if (list.some(item => item.builtin && identityOf(item)?.id === id)) throw fail(`이 id(${id})는 MoonerADE에 들어 있는 플러그인이 쓰고 있습니다.`, 'PLUGIN_ZIP');
    let found, zip = null;
    try {
      await hubCatalog();
      const shown = hubCatalogRaw?.plugins.find(entry => entry.id === id);
      if (expected) checkSelected(shown, expected);
      if (hubCatalogRaw?.incompatible?.some(entry => entry.id === id)) throw requiredApiError();
      found = shown ? { ...shown, via: 'hub', asset: { name: `${id}-${shown.version}.zip` } } : await findUpdate(hub, null, id);
      const installedItem = list.find(item => !item.builtin && identityOf(item)?.id === id);
      const installed = installedItem && identityOf(installedItem);
      if (installed && !isNewer(found.version, installed.version) && stateOf(installedItem) !== 'incompatible') return { ...snapshot(), message: `“${installed.name}” 플러그인은 이미 최신(${installed.version})입니다.` };
      const { data, signature, sha256 } = await hub.download(found);
      observeSignature(signature, { kind: 'plugin', id, version: found.version, platform: 'any', variant: 'zip', sha256, size: data.length });
      zip = writeStagingZip(data);
      return await installZip(zip, { picked: true, update: { id, version: found.version, apiVersion: found.apiVersion }, origin: 'hub' });
    } catch (error) { noteHubError(error); changed(); throw error; }
    finally { if (zip) fs.rmSync(zip, { force: true }); changed(); }
  }
  // Sign in with the browser: the page the Hub shows takes the account's login and asks to approve the code shown here.
  async function signInHub() {
    needHub();
    if (!store.available) throw fail('이 컴퓨터에서는 설정을 안전하게 암호화할 수 없어 로그인을 저장할 수 없습니다.', 'ENCRYPTION_UNAVAILABLE');
    if (hubBlocked()) throw fail(HUB_LOCKED, 'ENCRYPTION_UNAVAILABLE');
    if (hubSignedIn()) return snapshot();
    // A browser on another device cannot come back to this PC (loop): there the code is typed. A sign-in this PC's own browser holds is given up for it.
    const away = Boolean(remote.current());
    if (await marketSignIn()) return { ...snapshot(), message: 'MoonerADE Hub에 로그인했습니다.' };
    if (hubDevice && hubDevice.expiresAt > Date.now() && !(away && hubDevice.loop)) { openExternal(hubDevice.verifyUrl); return snapshot(); }
    const started = await hub.deviceStart({ code: away });
    hubDevice = started; hubError = null;
    openExternal(started.verifyUrl);
    remote.outside(() => void pollHub(started));
    changed();
    return { ...snapshot(), message: started.userCode ? `브라우저에서 로그인하고 코드 ${started.userCode}를 입력해 승인하세요.` : '브라우저에서 로그인하고 승인하세요.' };
  }
  async function pollHub(current) {
    try { await pollHubUntilDone(current); } finally { current.loop?.close(); }
  }
  async function pollHubUntilDone(current) {
    let wait = current.interval;
    while (hubDevice === current && !closing && Date.now() < current.expiresAt) {
      await new Promise(resolve => { const timer = setTimeout(resolve, wait * 1000); timer.unref?.(); });
      if (hubDevice !== current || closing) return;
      try {
        const answer = await hub.devicePoll(current);
        if (hubDevice !== current) return;
        if (answer.account) {
          hubDevice = null; hubError = null; changed();
          // Signed in: the list, and the Hub plugins that could not be checked until now.
          void hubCatalog({ force: true }).catch(() => {});
          void runRound();
          return;
        }
        wait += answer.wait ?? 0;
      } catch (error) {
        if (['NETWORK', 'TIMEOUT', 'HUB_BUSY', 'RATE_LIMITED'].includes(error.code)) continue;
        if (hubDevice === current) { hubDevice = null; hubError = error.message; changed(); }
        return;
      }
    }
    if (hubDevice === current) { hubDevice = null; hubError = '로그인 시간이 지났습니다. 다시 시도하세요.'; changed(); }
  }
  function cancelHubSignIn() { hubDevice?.loop?.close(); hubDevice = null; changed(); return snapshot(); }
  async function signOutHub() {
    needHub();
    if (hubBlocked()) throw fail(HUB_LOCKED, 'ENCRYPTION_UNAVAILABLE');
    const account = store.state.hub?.account;
    hubDevice = null;
    await hub.signOut();
    hubError = null; hubCatalogRaw = null; hubCatalogStatus = 'idle'; hubCatalogError = null;
    for (const [id, entry] of updates) if (entry.kind === 'hub') updates.delete(id);
    changed();
    return { ...snapshot(), message: account ? `MoonerADE Hub(${account})에서 로그아웃했습니다.` : null };
  }

  // The saved data can be opened again (the keychain was approved or unlocked): what was answered while it could not is not true any more.
  function storageRecovered() {
    hubError = hubUnsealedError = null; hubCatalogRaw = null; hubCatalogStatus = 'idle'; hubCatalogError = null;
    for (const [id, entry] of updates) if (entry.kind === 'hub' && entry.status === 'error') updates.delete(id);
    changed();
    if (hubSignedIn() && !hubBlocked()) void hubCatalog({ force: true }).catch(() => {});
  }

  function close() {
    closing = true; device = null; hubDevice = null;
    for (const timer of updateTimers) { clearTimeout(timer); clearInterval(timer); }
    updateTimers = [];
    clearTimeout(selfUpdate?.timer);
    for (const host of [...hosts.values()]) stop(host);
  }

  // `remotePlugins`: the plugins page of a device, for the verification session, whose driver stands in for the remote-access plugin.
  return { holderId, sibling, circleChanged, remotePlugins: remote, snapshot, rescan, refresh: () => changed(), storageRecovered, restart, revertBuiltin, setEnabled, setBuiltin, approve, revoke, action, consoleRequest, setMcp, refreshTools, installZip, droppedZips, close, emitTerminal, fromServer, serverReset, feedbackStatus, submitFeedback, queryFeedbackStatus, sendClipboard, stageClipboard, remoteDevices, peerIn, linksChanged: pushPeers,
    startUpdates, checkUpdates, installUpdate: id => installUpdate(id), setUpdateMode, connectGithub, disconnectGithub, signInGithub, cancelSignIn, probeGithub, selectGithubAccount, runUpdateRound: runRound,
    hubCatalog, installFromHub, signInHub, cancelHubSignIn, signOutHub, approveDev, reloadDev, devDirs };
}
