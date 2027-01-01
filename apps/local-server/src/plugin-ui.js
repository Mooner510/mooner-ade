// The orchestration screens of plugins (API v5 `ui.orchestration`, docs/PLUGINS.md). The main process sends the approved plugins that are on
// (plugin-core.js emitTerminal `ui`: id, folder, entry, name); a window asks for one screen's files with `plugins/ui-files` and hands them to
// a sandboxed frame (orch-stage-frame.js), which runs them with no network. The files are read here, not served by URL: a window of another
// PC reaches them through the same request, and the frame needs no route, token or cookie of its own.
// The scheduler pages (API v6) and the workspace panels (API v7, several per plugin: `panel` names one; a chat card of API v8 is one with a `tool`) are read the same way from lists of their own.
// What is sent is the entry's folder (without `skip`, the entries of the plugin's other screens: every script sent runs): scripts and styles as text, pictures as data URLs, nothing that is not one of TYPES, no links.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fault } from './files.js';

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const TEXT = new Set(['.js', '.css', '.json']);
// A remote message holds at most 32 MiB and base64 adds a third: the whole screen stays well below.
export const MAX_FILES = 400, MAX_TOTAL = 16 * 1024 * 1024;
const ID = /^[a-z0-9][a-z0-9-]{1,39}$/, PANEL = /^[a-z][a-z0-9-]{0,31}$/, TOOL = /^mcp__[\w-]{1,110}$/;
const keyOf = item => item?.panel === undefined ? String(item?.id) : `${item.id}/${item.panel}`;
const shown = ({ id, panel, tool, name, hash }) => ({ id, ...(panel !== undefined && { panel }), ...(tool !== undefined && { tool }), name, version: hash.slice(0, 12) });

export function createPluginUi({ max = 16 } = {}) {
  let screens = [];
  const held = new Map(); // id (and panel) -> { key, value }: the last read, again while the plugin's tree hash is the same
  return {
    // Returns whether the list the windows see changed (they are told, and ask again).
    configure(list) {
      const before = JSON.stringify(screens.map(shown));
      screens = (Array.isArray(list) ? list : []).filter(item => item && ID.test(item.id ?? '') && typeof item.dir === 'string' && path.isAbsolute(item.dir)
        && typeof item.entry === 'string' && typeof item.name === 'string' && typeof item.hash === 'string' && (item.panel === undefined || PANEL.test(item.panel)) && (item.tool === undefined || TOOL.test(item.tool))).slice(0, max)
        .map(({ id, panel, tool, dir, entry, name, hash, skip }) => ({ id, ...(panel !== undefined && { panel }), ...(tool !== undefined && { tool }), dir, entry, name: name.slice(0, 20), hash, skip: Array.isArray(skip) ? skip.filter(item => typeof item === 'string') : [] }));
      for (const id of held.keys()) if (!screens.some(screen => keyOf(screen) === id)) held.delete(id);
      return JSON.stringify(screens.map(shown)) !== before;
    },
    // For the window's view switch: which screens there are (never a folder).
    list: () => screens.map(shown),
    async files(input) {
      const screen = screens.find(item => keyOf(item) === keyOf(input));
      if (!screen) throw fault('PLUGIN_UI_UNAVAILABLE', '이 화면을 쓸 수 있는 플러그인이 없습니다.', 404);
      const before = held.get(keyOf(screen));
      if (before?.key === screen.hash) return before.value;
      const value = await readScreen(screen);
      held.set(keyOf(screen), { key: screen.hash, value });
      return value;
    }
  };
}

async function readScreen({ id, dir, entry, name, hash, skip }) {
  const root = await fs.realpath(dir).catch(() => null);
  if (!root) throw fault('PLUGIN_UI_UNAVAILABLE', '플러그인 폴더가 없습니다.', 404);
  const parts = entry.split('/');
  if (parts.length < 2 || parts.some(part => !part || part === '.' || part === '..' || part.includes('\\') || part.includes(':'))) throw fault('INVALID_PATH', '잘못된 경로입니다.', 403);
  const base = path.join(root, ...parts.slice(0, -1));
  const folder = parts.slice(0, -1).join('/'), left = new Set(skip.filter(item => item !== entry && item.startsWith(`${folder}/`)).map(item => item.slice(folder.length + 1)));
  const files = [];
  let total = 0;
  async function walk(folder, prefix) {
    for (const item of (await fs.readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(folder, item.name), rel = prefix ? `${prefix}/${item.name}` : item.name;
      // No links (the tree hash refuses them too) and nothing else that is not a plain file or folder.
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) { await walk(full, rel); continue; }
      const ext = path.extname(item.name).toLowerCase();
      if (!item.isFile() || !TYPES[ext] || left.has(rel)) continue;
      if (files.length >= MAX_FILES) throw fault('PAYLOAD_TOO_LARGE', '화면 파일이 너무 많습니다.', 413);
      const content = await fs.readFile(full);
      total += content.length;
      if (total > MAX_TOTAL) throw fault('PAYLOAD_TOO_LARGE', '화면 파일이 너무 큽니다.', 413);
      files.push(TEXT.has(ext) ? { path: rel, type: TYPES[ext], text: content.toString('utf8') } : { path: rel, type: TYPES[ext], data: `data:${TYPES[ext]};base64,${content.toString('base64')}` });
    }
  }
  const real = await fs.realpath(base).catch(() => null);
  if (!real || !(real === root || real.startsWith(root + path.sep))) throw fault('INVALID_PATH', '잘못된 경로입니다.', 403);
  await walk(real, '');
  const main = parts.at(-1);
  if (!files.some(file => file.path === main)) throw fault('NOT_FOUND', `${entry} 파일이 없습니다.`, 404);
  return { id, name, version: hash.slice(0, 12), entry: main, files };
}
