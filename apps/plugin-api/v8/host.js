// API v8 = v7 plus cards in the chat (docs/PLUGINS.md "플러그인 카드 (API v8)"):
// - `ui.cards [{ id, tool, name, entry }]`: while an agent's call of the plugin's own MCP tool `tool` runs, the chat shows this screen in place of the tool's
//   row, in the sandboxed frame of v7's panels. The call's input is `ade.card.input`; the frame is as tall as its content.
// - A card talks to the plugin's process as a panel does: its id is the `panel` of both `page` messages (so a card and a panel cannot share an id).
// - What the process asks with `confirm` after a card's message shows on the device the card was used on.
// - `mcp.waits [{ tool, label, by?, done?, expired? }]`: this tool waits for the user. While it runs the chat is marked as waiting for them and says `label`.
//   `by`: the argument that names what is waited for (calls for the same one are one request). `done`/`expired`: plain text in its answer that says it ended, or only ran out.
// - `host [...]`: what the plugin does for the app beyond a plugin's own reach (HOST_GRANTS), each shown in the approval and held by one plugin at a time.
// v8 reuses v7's host: retiring v7 means moving what v8 uses here first.
import { fail, plainText, str, UNSAFE_TEXT } from '../metadata.js';
import * as v7 from '../v7/host.js';

export const { validView, validBadge, pluginTerminal, actionValues, consoleEvent, consoleRequest, SLASH_NAME, MAX_SLASH, MAX_PROMPT, MAX_PAGE_MESSAGE, MAX_PANELS, READS, PANEL_ID } = v7;

// devices: its sessions are a person's own devices, with what the window can do. clipboard: the PC's clipboard to and from them. peers: messages between the
// agents of the user's PCs, and what those PCs arrange between themselves. console: the console tabs of other plugins on a device.
// self-update: a device may update this plugin, and the old version comes back when the new one does not connect.
export const HOST_GRANTS = Object.freeze(['devices', 'clipboard', 'peers', 'console', 'self-update']);
export const MAX_CARDS = 8;
const ENTRY = /^(?![/\\:])(?:[\w-]+\/)+[\w.-]+\.js$/, TOOL = /^[A-Za-z][\w-]{0,63}$/;

export function validManifest(value, identity) {
  const { host, ...own } = value ?? {}, { waits, rest: plain } = takeWaits(own), manifest = withCards(plain, identity);
  if (waits !== undefined) manifest.mcp = { ...manifest.mcp, waits: validWaits(waits) };
  if (host !== undefined) {
    if (!Array.isArray(host) || !host.length || new Set(host).size !== host.length || !host.every(grant => HOST_GRANTS.includes(grant))) throw fail(`host는 ${HOST_GRANTS.join(', ')} 중에서 고른 목록이어야 합니다.`);
    if (!manifest.main) throw fail('host는 main이 있을 때만 쓸 수 있습니다.');
    if (host.includes('devices') && !manifest.workspace) throw fail('host의 devices는 workspace가 있을 때만 쓸 수 있습니다.');
    manifest.host = [...host];
  }
  return manifest;
}

function takeWaits(value) {
  if (!value?.mcp || typeof value.mcp !== 'object' || value.mcp.waits === undefined) return { rest: value };
  const { waits, ...mcp } = value.mcp;
  return { waits, rest: { ...value, mcp } };
}

const LABEL_MAX = 30, MARK_MAX = 80, ARGUMENT = /^[A-Za-z_][\w-]{0,63}$/;
function validWaits(waits) {
  if (!Array.isArray(waits) || !waits.length || waits.length > MAX_CARDS) throw fail(`mcp.waits는 도구 1~${MAX_CARDS}개의 목록이어야 합니다.`);
  const tools = new Set(), mark = text => str(text, MARK_MAX) && text.trim() && !/[\r\n]/.test(text);
  return waits.map(rule => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) || Object.keys(rule).some(key => !['tool', 'label', 'by', 'done', 'expired'].includes(key))) throw fail('mcp.waits 항목이 올바르지 않습니다.');
    if (typeof rule.tool !== 'string' || !TOOL.test(rule.tool) || tools.has(rule.tool)) throw fail('mcp.waits의 tool이 올바르지 않거나 겹칩니다.');
    if (!str(rule.label, LABEL_MAX) || UNSAFE_TEXT.test(rule.label) || !rule.label.trim()) throw fail('mcp.waits의 label이 올바르지 않습니다.');
    if (rule.by !== undefined && (typeof rule.by !== 'string' || !ARGUMENT.test(rule.by))) throw fail('mcp.waits의 by가 올바르지 않습니다.');
    if (rule.done !== undefined && !mark(rule.done)) throw fail('mcp.waits의 done이 올바르지 않습니다.');
    if (rule.expired !== undefined && (!Array.isArray(rule.expired) || !rule.expired.length || rule.expired.length > 8 || !rule.expired.every(mark))) throw fail('mcp.waits의 expired가 올바르지 않습니다.');
    tools.add(rule.tool);
    return { tool: rule.tool, label: plainText(rule.label), ...(rule.by && { by: rule.by }), ...(rule.done && { done: rule.done }), ...(rule.expired && { expired: [...rule.expired] }) };
  });
}

function withCards(value, identity) {
  const { ui, ...rest } = value ?? {};
  if (!ui || typeof ui !== 'object' || Array.isArray(ui) || ui.cards === undefined) return v7.validManifest(value, identity);
  const { cards, ...screens } = ui, others = Object.keys(screens).length > 0;
  const manifest = v7.validManifest({ ...rest, ...(others && { ui: screens }) }, identity);
  // A card is drawn for a tool of the plugin itself, and its process answers what the card asks.
  if (!manifest.mcp || !manifest.main) throw fail('ui.cards는 mcp와 main이 있을 때만 쓸 수 있습니다.');
  manifest.ui = { ...manifest.ui, cards: validCards(cards, manifest.ui?.panels ?? []) };
  return manifest;
}

function validCards(cards, panels) {
  if (!Array.isArray(cards) || !cards.length || cards.length > MAX_CARDS) throw fail(`ui.cards는 카드 1~${MAX_CARDS}개의 목록이어야 합니다.`);
  const ids = new Set(panels.map(panel => panel.id)), tools = new Set();
  return cards.map(card => {
    if (!card || typeof card !== 'object' || Array.isArray(card) || Object.keys(card).some(key => !['id', 'tool', 'name', 'entry'].includes(key))) throw fail('ui.cards 항목이 올바르지 않습니다.');
    if (typeof card.id !== 'string' || !v7.PANEL_ID.test(card.id)) throw fail('ui.cards의 id가 올바르지 않습니다.');
    if (ids.has(card.id)) throw fail(`ui.cards의 id(${card.id})가 다른 카드나 패널과 겹칩니다.`);
    if (typeof card.tool !== 'string' || !TOOL.test(card.tool)) throw fail('ui.cards의 tool이 올바르지 않습니다.');
    if (tools.has(card.tool)) throw fail(`ui.cards의 tool(${card.tool})이 겹칩니다.`);
    if (!str(card.entry, 200) || !ENTRY.test(card.entry) || card.entry.split('/').some(part => part === '.' || part === '..')) throw fail('ui.cards의 entry는 하위 폴더 안의 .js 파일이어야 합니다.');
    if (!str(card.name, 20) || UNSAFE_TEXT.test(card.name) || !card.name.trim()) throw fail('ui.cards의 name이 올바르지 않습니다.');
    ids.add(card.id); tools.add(card.tool);
    return { id: card.id, tool: card.tool, name: plainText(card.name), entry: card.entry };
  });
}

export function onMessage(host, message, context) {
  const { page, panels = [], cards = [] } = host.item.manifest.ui ?? {};
  if (message?.type !== 'page' || !cards.length) return v7.onMessage(host, message, context);
  if (message.panel === undefined ? page || panels.length || cards.length : [...panels, ...cards].some(item => item.id === message.panel)) context.relayPage?.(host, message.data, message.panel);
}

export function encode(message, context = {}) {
  const out = v7.encode(message, context);
  return out.type === 'init' ? { ...out, features: [...out.features, 'mcp.waits', 'ui.cards', 'host'] } : out;
}
