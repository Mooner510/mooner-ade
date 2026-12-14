// API v5 = v4 plus a view of the orchestration screen (docs/PLUGINS.md "오케스트레이션 화면 (API v5)"):
// - `ui.orchestration { entry, name, icon? }` in plugin.json: a script (and the files beside it) that MoonerADE runs in a sandboxed frame
//   as one more view of the orchestration screen ("무대"). The frame has no network, cookies or storage; it gets the board through
//   ADE's bridge (apps/local-server/src/orch-stage-frame.js, apps/web/src/orchestration/stage-bridge.ts) and can only ask ADE to focus or open something.
// - `main` becomes optional: a plugin may be only such a screen, with no host process.
// v5 reuses v4's host as it is: retiring v4 means moving what v5 uses here first (apps/desktop/plugin-api-package.mjs drops it).
import { fail, plainText, str, UNSAFE_TEXT } from '../metadata.js';
import * as v4 from '../v4/host.js';

export const { validView, validBadge, pluginTerminal, actionValues, consoleEvent, consoleRequest, onMessage, SLASH_NAME, MAX_SLASH, MAX_PROMPT } = v4;

// The screen's files are the entry's folder (plugin-ui.js sends them), so the entry may not sit at the plugin's root next to plugin.json and main.
const ENTRY = /^(?![/\\:])(?:[\w-]+\/)+[\w.-]+\.js$/;

export function validManifest(value, identity) {
  const ui = value?.ui;
  if (value.main === undefined && ui === undefined) throw fail('main이나 ui 중 하나는 있어야 합니다.');
  // v1's checks of every other field need a main; a screen-only plugin borrows a name that is dropped right after.
  const manifest = v4.validManifest(value.main === undefined ? { ...value, main: 'main.js' } : value, identity);
  if (value.main === undefined) delete manifest.main;
  if (ui !== undefined) manifest.ui = validUi(ui);
  return manifest;
}

function validUi(ui) {
  if (!ui || typeof ui !== 'object' || Array.isArray(ui) || Object.keys(ui).some(key => key !== 'orchestration')) throw fail('ui 항목이 올바르지 않습니다.');
  const screen = ui.orchestration;
  if (!screen || typeof screen !== 'object' || Array.isArray(screen)) throw fail('ui.orchestration 항목이 올바르지 않습니다.');
  if (!str(screen.entry, 200) || !ENTRY.test(screen.entry) || screen.entry.split('/').some(part => part === '.' || part === '..')) throw fail('ui.orchestration.entry는 하위 폴더 안의 .js 파일이어야 합니다.');
  if (!str(screen.name, 20) || UNSAFE_TEXT.test(screen.name)) throw fail('ui.orchestration.name이 올바르지 않습니다.');
  return { orchestration: { entry: screen.entry, name: plainText(screen.name) } };
}

export function encode(message, context = {}) {
  const out = v4.encode(message, context);
  return out.type === 'init' ? { ...out, features: [...out.features, 'ui.orchestration'] } : out;
}
