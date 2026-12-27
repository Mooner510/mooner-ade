// API v2 = v1 plus the console tab: a plugin that declares `console` gets a tab in the desktop window where a person types
// commands for it and sees their output (docs/PLUGINS.md "콘솔 탭"). Nothing else changes, so the rest is v1's.
// v2 reuses v1's modules: retiring v1 means moving what v2 uses here first (apps/desktop/plugin-api-package.mjs drops v1/).
import { fail, plainText, str } from '../metadata.js';
import * as v1 from '../v1/host.js';

export const { validView, validBadge, pluginTerminal, actionValues } = v1;

const features = Object.freeze(['view.setup', 'view.lists', 'view.document', 'view.password', 'view.folder', 'header', 'updates', 'hub', 'console', 'console.pty']);
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_COMMAND = 64 * 1024, MAX_OUT = 64 * 1024, MAX_PASSWORD = 1024, MAX_INPUT = 64 * 1024, MAX_TERM = 500;
const SIGNALS = ['INT', 'TERM', 'KILL'];
const PHASES = ['confirm', 'connect'], LINK_STATES = ['connecting', 'ready', 'down', 'off'], RETRIES = ['wrong', 'saved-wrong'];

export function validManifest(value, identity) {
  const manifest = v1.validManifest(value, identity);
  if (value.console !== undefined) {
    if (typeof value.console !== 'boolean') throw fail('console 항목이 올바르지 않습니다.');
    if (value.console) manifest.console = true;
  }
  return manifest;
}

// What the plugin sends about one command run from its console tab. Only these reach the window, as plain text.
export function consoleEvent(message) {
  // The link to the server has no run: it is what the tab's header shows (connected as whom, until when the console is open).
  if (message?.op === 'link') {
    if (!LINK_STATES.includes(message.state)) return null;
    const who = plainText(String(message.who ?? '')).slice(0, 80), text = plainText(String(message.text ?? '')).slice(0, 300);
    // `pty`: the server can open a terminal (a pseudo terminal), so the tab may draw one instead of the command list.
    return { op: 'link', state: message.state, ...(who && { who }), ...(message.pty === true && { pty: true }), ...(text && { text }), ...(Number.isFinite(message.until) && message.until > 0 && { until: Math.round(message.until) }) };
  }
  if (!RUN_ID.test(message?.run ?? '')) return null;
  const run = message.run;
  switch (message.op) {
    case 'started': return { run, op: 'started' };
    // What the run waits for before it starts: the native confirm, or the connection to the server.
    case 'phase': return PHASES.includes(message.phase) ? { run, op: 'phase', phase: message.phase } : null;
    // `saved`: the plugin holds a password it can use. `retry`: the last one was refused (a saved one is dropped by the plugin).
    case 'prompt': return { run, op: 'prompt', ...(message.saved === true && { saved: true }), ...(RETRIES.includes(message.retry) && { retry: message.retry }) };
    case 'out': return typeof message.data === 'string' && message.data ? { run, op: 'out', fd: message.fd === 2 ? 2 : 1, data: message.data.slice(0, MAX_OUT) } : null;
    // A terminal picked up again (`attach`): what was printed from character `offset` on. The first one starts the screen over unless `append`.
    case 'replay': return typeof message.data === 'string' && Number.isSafeInteger(message.offset) && message.offset >= 0
      ? { run, op: 'replay', offset: message.offset, append: message.append === true, data: message.data.slice(0, MAX_OUT) } : null;
    case 'exit': return { run, op: 'exit', code: Number.isInteger(message.code) ? message.code : null,
      signal: typeof message.signal === 'string' && /^[A-Z]{2,10}$/.test(message.signal) ? message.signal : null,
      timedOut: message.timedOut === true, durationMs: Number.isFinite(message.durationMs) && message.durationMs >= 0 ? Math.round(message.durationMs) : null };
    case 'error': return { run, op: 'error', message: plainText(String(message.message ?? '')).slice(0, 500) || '명령을 실행하지 못했습니다.' };
    default: return null;
  }
}

const termSize = ({ cols, rows }) => {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > MAX_TERM || rows > MAX_TERM) throw fail('터미널 크기가 올바르지 않습니다.');
  return { cols, rows };
};

// What the console tab asks of the plugin. Typed by a person in the desktop window; nothing else can send it.
export function consoleRequest(request) {
  // Opens the connection ahead of the first command (no command, nothing is unlocked).
  if (request?.op === 'warm') return { type: 'console', op: 'warm' };
  // The tab says whether someone is looking at its screen, so a plugin can stop a quiet terminal and open it again on focus.
  if (request?.op === 'focus') {
    if (!RUN_ID.test(request.id ?? '') || typeof request.on !== 'boolean') throw fail('화면 상태가 올바르지 않습니다.');
    return { type: 'console', op: 'focus', id: request.id, on: request.on };
  }
  if (!RUN_ID.test(request?.run ?? '')) throw fail('잘못된 실행 id입니다.');
  const run = request.run;
  if (request.op === 'run') {
    if (!str(request.command, MAX_COMMAND) || Buffer.byteLength(request.command) > MAX_COMMAND) throw fail('명령이 비었거나 너무 깁니다.');
    return { type: 'console', op: 'run', run, command: request.command };
  }
  // The terminal mode: one long-lived run on a pseudo terminal. Every byte of `input` is what the person typed in the tab.
  if (request.op === 'pty') return { type: 'console', op: 'pty', run, ...termSize(request) };
  // A device whose link dropped comes back to its terminal; `since` is how many characters of its output it already has.
  if (request.op === 'attach') return { type: 'console', op: 'attach', run, ...(Number.isSafeInteger(request.since) && request.since >= 0 && { since: request.since }) };
  if (request.op === 'resize') return { type: 'console', op: 'resize', run, ...termSize(request) };
  if (request.op === 'input') {
    if (typeof request.data !== 'string' || !request.data || Buffer.byteLength(request.data) > MAX_INPUT) throw fail('입력이 비었거나 너무 깁니다.');
    return { type: 'console', op: 'input', run, data: request.data };
  }
  if (request.op === 'signal') {
    if (!SIGNALS.includes(request.signal)) throw fail('잘못된 신호입니다.');
    return { type: 'console', op: 'signal', run, signal: request.signal };
  }
  if (request.op === 'password') {
    const value = typeof request.value === 'string' && request.value ? request.value : undefined;
    if (value !== undefined && (value.length > MAX_PASSWORD || /[\r\n\0]/.test(value))) throw fail('비밀번호가 올바르지 않습니다.');
    return { type: 'console', op: 'password', run, ...(value !== undefined && { value }), ...(request.save === true && value !== undefined && { save: true }) };
  }
  throw fail('잘못된 콘솔 요청입니다.');
}

export function onMessage(host, message, context) {
  if (message.type !== 'console') return v1.onMessage(host, message, context);
  if (!host.item.manifest.console) return;
  const event = consoleEvent(message);
  if (event) context.emitConsole(host, event);
}

export function encode(message) {
  return message.type === 'init' ? { ...message, features: [...features] } : message;
}
