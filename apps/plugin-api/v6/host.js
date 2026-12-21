// API v6 = v5 plus a page of its own and the scheduler's data (docs/PLUGINS.md "플러그인 페이지 (API v6)", "스케줄러 데이터 (API v6)"):
// - `ui.page { entry, name }`: a screen the plugin draws in the scheduler (its sidebar lists it under 화면), in a sandboxed frame like v5's
//   (apps/local-server/src/plugin-page-frame.js). The frame asks the scheduler for the declared data itself (`ade.sched`) and talks to the plugin's
//   process (`ade.send` → `{ type: 'page', op: 'message', data }` here; `{ type: 'page', data }` from here reaches every open page).
// - `scheduler { dbs, workflows }`: the DBs (id or name) and workflows the plugin may read, write and run; the approval dialog lists them.
//   A plugin with `scheduler` and no `workspace` gets workspace sessions for the scheduler alone.
// v6 reuses v5's host: retiring v5 means moving what v6 uses here first.
import { fail, plainText, str, UNSAFE_TEXT } from '../metadata.js';
import * as v5 from '../v5/host.js';

export const { validView, validBadge, pluginTerminal, actionValues, consoleEvent, consoleRequest, SLASH_NAME, MAX_SLASH, MAX_PROMPT } = v5;

const ENTRY = /^(?![/\\:])(?:[\w-]+\/)+[\w.-]+\.js$/;
const NAME = /^[^\u0000-\u001f]{1,60}$/;
export const MAX_PAGE_MESSAGE = 256 * 1024;
const SCREENS = ['orchestration', 'page'];

export function validManifest(value, identity) {
  const { ui, scheduler, ...rest } = value ?? {};
  const orchestration = ui && typeof ui === 'object' && !Array.isArray(ui) ? ui.orchestration : undefined;
  if (ui !== undefined && (!ui || typeof ui !== 'object' || Array.isArray(ui) || Object.keys(ui).some(key => !SCREENS.includes(key)) || !Object.keys(ui).length)) throw fail('ui 항목이 올바르지 않습니다.');
  // v5 checks the rest (and an orchestration screen); a plugin that is only a page borrows a main name, dropped right after (as v5 does for a screen).
  const borrow = rest.main === undefined && orchestration === undefined && ui !== undefined;
  const manifest = v5.validManifest({ ...rest, ...(borrow && { main: 'main.js' }), ...(orchestration !== undefined && { ui: { orchestration } }) }, identity);
  if (borrow) delete manifest.main;
  if (ui?.page !== undefined) manifest.ui = { ...manifest.ui, page: validPage(ui.page) };
  if (scheduler !== undefined) manifest.scheduler = validScheduler(scheduler);
  return manifest;
}

function validPage(page) {
  if (!page || typeof page !== 'object' || Array.isArray(page) || Object.keys(page).some(key => !['entry', 'name'].includes(key))) throw fail('ui.page 항목이 올바르지 않습니다.');
  if (!str(page.entry, 200) || !ENTRY.test(page.entry) || page.entry.split('/').some(part => part === '.' || part === '..')) throw fail('ui.page.entry는 하위 폴더 안의 .js 파일이어야 합니다.');
  if (!str(page.name, 20) || UNSAFE_TEXT.test(page.name)) throw fail('ui.page.name이 올바르지 않습니다.');
  return { entry: page.entry, name: plainText(page.name) };
}
function validScheduler(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['dbs', 'workflows'].includes(key))) throw fail('scheduler 항목이 올바르지 않습니다.');
  const list = (items, label) => {
    if (items === undefined) return [];
    if (!Array.isArray(items) || items.length > 32 || items.some(item => typeof item !== 'string' || !NAME.test(item) || UNSAFE_TEXT.test(item))) throw fail(`scheduler.${label}는 이름 32개까지의 목록이어야 합니다.`);
    return [...new Set(items.map(item => plainText(item)))];
  };
  const out = { dbs: list(value.dbs, 'dbs'), workflows: list(value.workflows, 'workflows') };
  if (!out.dbs.length && !out.workflows.length) throw fail('scheduler에 dbs나 workflows가 있어야 합니다.');
  return out;
}

const COMMAND_ID = /^[a-z][a-z0-9-]{0,31}$/, MAX_COMMANDS = 20; // an action id (v1 actionValues)
// What a plugin's process may send besides v5's:
// - `{ type: 'page', data }` for its open pages;
// - `{ type: 'commands', commands: [{ id, label }] }`: its entries in the command palette (replacing the last list); one picked comes back as
//   `{ type: 'action', id, action: <command id> }`, answered with `action-result` as a view's button is;
// - `notify` with `push: true`: the notice reaches the person's phone too (through the remote-access plugin, its quiet hours apply).
export function onMessage(host, message, context) {
  if (message?.type === 'page') {
    if (host.item.manifest.ui?.page) context.relayPage?.(host, message.data);
    return;
  }
  if (message?.type === 'commands') {
    const list = Array.isArray(message.commands) ? message.commands : [];
    host.palette = list.filter(item => item && COMMAND_ID.test(String(item.id ?? '')) && typeof item.label === 'string' && item.label.trim() && !UNSAFE_TEXT.test(item.label)).slice(0, MAX_COMMANDS)
      .map(item => ({ id: item.id, label: plainText(item.label).trim().slice(0, 60) }));
    context.changed?.();
    return;
  }
  const notices = host.notices?.length ?? 0;
  v5.onMessage(host, message, context);
  // Only a notice v1 let through (its limit per minute) goes to the phone.
  if (message?.type === 'notify' && message.push === true && (host.notices?.length ?? 0) > notices) {
    const title = plainText(String(message.title ?? '')).slice(0, 100), body = plainText(String(message.body ?? '')).slice(0, 300);
    context.pushNotice?.(host, { title: `${host.item.manifest.name}${title ? `: ${title}` : ''}`, body, ...(message.level === 'attention' && { level: 'attention' }) });
  }
}

export function encode(message, context = {}) {
  const out = v5.encode(message, context);
  return out.type === 'init' ? { ...out, features: [...out.features, 'ui.page', 'scheduler.data', 'palette', 'notify.push'] } : out;
}
