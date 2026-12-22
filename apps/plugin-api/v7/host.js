// API v7 = v6 plus panels of its own in the workspace (docs/PLUGINS.md "플러그인 패널 (API v7)"):
// - `ui.panels [{ id, name, entry }]`: screens the plugin draws, each opened as a tab or a split of the workspace (a `panel` leaf of the layout), in
//   the sandboxed frame of v6's page (apps/local-server/src/plugin-page-frame.js). A project's workspace has at most one of each.
// - `{ type: 'page', panel?, data }` from the plugin's process reaches one panel (`panel`), or without it every open page and panel; what a panel sent
//   arrives as `{ type: 'page', op: 'message', panel, projectId, data }`.
// - `read ["projects" | "chats"]`: lists its panels may read (`ade.read`): names, folders, titles and states, never what a chat says.
// v7 reuses v6's host: retiring v6 means moving what v7 uses here first.
import { fail, plainText, str, UNSAFE_TEXT } from '../metadata.js';
import * as v6 from '../v6/host.js';

export const { validView, validBadge, pluginTerminal, actionValues, consoleEvent, consoleRequest, SLASH_NAME, MAX_SLASH, MAX_PROMPT, MAX_PAGE_MESSAGE } = v6;

export const MAX_PANELS = 8;
export const READS = Object.freeze(['projects', 'chats']);
export const PANEL_ID = /^[a-z][a-z0-9-]{0,31}$/;
const ENTRY = /^(?![/\\:])(?:[\w-]+\/)+[\w.-]+\.js$/;

export function validManifest(value, identity) {
  const { ui, read, ...rest } = value ?? {};
  if (!ui || typeof ui !== 'object' || Array.isArray(ui) || ui.panels === undefined) {
    if (read !== undefined) throw fail('read는 ui.panels가 있을 때만 쓸 수 있습니다.');
    return v6.validManifest(value, identity);
  }
  if (read !== undefined && (!Array.isArray(read) || !read.length || read.some(item => !READS.includes(item)))) throw fail(`read는 ${READS.join(', ')} 중에서 고른 목록이어야 합니다.`);
  const { panels, ...screens } = ui, others = Object.keys(screens).length > 0;
  // v6 checks the rest; a plugin that is only panels borrows a main name, dropped right after (as v5 and v6 do for a screen).
  const borrow = rest.main === undefined && !others;
  const manifest = v6.validManifest({ ...rest, ...(borrow && { main: 'main.js' }), ...(others && { ui: screens }) }, identity);
  if (borrow) delete manifest.main;
  manifest.ui = { ...manifest.ui, panels: validPanels(panels) };
  if (read !== undefined) manifest.read = [...new Set(read)];
  return manifest;
}

function validPanels(panels) {
  if (!Array.isArray(panels) || !panels.length || panels.length > MAX_PANELS) throw fail(`ui.panels는 패널 1~${MAX_PANELS}개의 목록이어야 합니다.`);
  const seen = new Set();
  return panels.map(panel => {
    if (!panel || typeof panel !== 'object' || Array.isArray(panel) || Object.keys(panel).some(key => !['id', 'name', 'entry'].includes(key))) throw fail('ui.panels 항목이 올바르지 않습니다.');
    if (typeof panel.id !== 'string' || !PANEL_ID.test(panel.id)) throw fail('ui.panels의 id가 올바르지 않습니다.');
    if (seen.has(panel.id)) throw fail(`ui.panels의 id(${panel.id})가 겹칩니다.`);
    seen.add(panel.id);
    if (!str(panel.entry, 200) || !ENTRY.test(panel.entry) || panel.entry.split('/').some(part => part === '.' || part === '..')) throw fail('ui.panels의 entry는 하위 폴더 안의 .js 파일이어야 합니다.');
    if (!str(panel.name, 20) || UNSAFE_TEXT.test(panel.name) || !panel.name.trim()) throw fail('ui.panels의 name이 올바르지 않습니다.');
    return { id: panel.id, name: plainText(panel.name), entry: panel.entry };
  });
}

export function onMessage(host, message, context) {
  if (message?.type !== 'page') return v6.onMessage(host, message, context);
  const { page, panels = [] } = host.item.manifest.ui ?? {};
  if (message.panel === undefined ? page || panels.length : panels.some(panel => panel.id === message.panel)) context.relayPage?.(host, message.data, message.panel);
}

export function encode(message, context = {}) {
  const out = v6.encode(message, context);
  return out.type === 'init' ? { ...out, features: [...out.features, 'ui.panels', 'panel.read'] } : out;
}
