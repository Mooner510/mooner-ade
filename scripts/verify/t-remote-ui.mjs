// The phone UI (docs/REMOTE_UI.md) in a tab of the shared test Chrome, without a phone: this script stands in for the MoonerADE app
// and the remote-access plugin. It injects the app's `AdeRemoteNative` (main frame only, like the app's web message listener), loads
// the page with a hello of the chosen scope, and answers the page's requests through the real allowlist of the plugin
// (remote/lib/dispatch.js in mooner-ade-plugins) before they reach this session's server, the way a paired phone's would.
// Usage: VERIFY_TAB=<이름> node scripts/verify/t-remote-ui.mjs [control|view] [--plugins <mooner-ade-plugins>] [--seconds 600] [--csp] [--console] [--client desktop]
//   --client desktop: the window of another PC instead of a phone.
//   --update <plugin id>: pretend that plugin has an update (and answer its install); --self <plugin id>: which one stands in for the remote-access plugin.
//   --console: a pretend console plugin on the PC ("관리자 셸"), answered here the way MoonerADE and the remote plugin would (console tabs on a remote device).
//   --pty: that console plugin offers a terminal; `sudo` in it asks for the password (the saved one is offered).
//   --native: the app draws terminals itself (`nativeTerminal=1`); what the page hands over is logged as `open-terminal` / `open-console`.
//   Keeps answering for --seconds (default 600), then leaves the tab as it is. Every request and refusal is logged.
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect, env } from './cdp.mjs';
import { WebSocket } from './lib.mjs';

const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const scope = argv[0] === 'view' ? 'view' : 'control';
const plugins = resolve(opt('--plugins', join(import.meta.dirname, '../../../mooner-ade-plugins')));
const seconds = Number(opt('--seconds', 600));
const { remoteApi, remoteMessage, scopeSummary } = await import(pathToFileURL(join(plugins, 'remote/lib/dispatch.js')).href);
const e = env(), origin = e.origin ?? new URL(e.url).origin, cookie = e.cookie;
const c = await connect(p => p.url.includes('127.0.0.1'));
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

const summary = scopeSummary(scope);
const hello = { ...summary, host: { name: 'Test PC', platform: process.platform } };
const encoded = Buffer.from(JSON.stringify(hello)).toString('base64url');
await c.send('Runtime.addBinding', { name: '__adeHarness' });
await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top) { const listeners = []; window.AdeRemoteNative = { ${opt('--client', 'phone') === 'desktop' ? "client: 'desktop', " : ''}postMessage: text => window.__adeHarness(String(text)), addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } }; window.__harnessDeliver = text => listeners.forEach(fn => fn({ data: text })); }` });
// --csp: the page gets the CSP the phone app would give it (REMOTE_PAGE_CSP, which the real manifest carries) instead of the server's own,
// so a blocked blob: picture or video shows up here the way it would on a phone.
if (argv.includes('--csp')) {
  const { REMOTE_PAGE_CSP } = await import(pathToFileURL(join(import.meta.dirname, '../../apps/local-server/src/remote-ui.js')).href);
  await c.send('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Response' }] });
  c.ws.on('message', async raw => {
    const m = JSON.parse(raw);
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, responseStatusCode, responseHeaders = [] } = m.params;
    try {
      const body = await c.send('Fetch.getResponseBody', { requestId });
      const headers = responseHeaders.filter(h => h.name.toLowerCase() !== 'content-security-policy').concat({ name: 'Content-Security-Policy', value: REMOTE_PAGE_CSP });
      await c.send('Fetch.fulfillRequest', { requestId, responseCode: responseStatusCode, responseHeaders: headers, body: body.base64Encoded ? body.body : Buffer.from(body.body).toString('base64') });
    } catch { await c.send('Fetch.continueRequest', { requestId }).catch(() => {}); }
  });
}
const deliver = value => c.send('Runtime.evaluate', { expression: `window.__harnessDeliver?.(${JSON.stringify(JSON.stringify(value))})` }).catch(() => {});

// --console: listed by plugins/list; its first command asks to be unlocked (the confirmation the device answers), then every command echoes.
// A viewer cannot send, so the PC's window "runs" one command a second after the viewer starts watching.
const fakeConsole = argv.includes('--console');
const shell = { watching: false, unlocked: false, waiting: null, confirms: 0 };
const shellEvent = event => { if (shell.watching) deliver({ k: 'message', text: JSON.stringify({ type: 'plugin/console', event: { plugin: 'admin-shell', ...event } }) }); };
function shellRun(run, command) {
  shellEvent({ run, op: 'started' });
  setTimeout(() => { shellEvent({ run, op: 'out', fd: 1, data: `${command} 결과\n` }); shellEvent({ run, op: 'exit', code: 0, signal: null, timedOut: false, durationMs: 12 }); }, 200);
}
function shellLocal(action, input) {
  if (action === 'plugins/list') return { plugins: [{ id: 'admin-shell', name: '관리자 셸', version: '1.0.0', description: '', state: 'running', error: null, builtin: false, enabled: true, self: false, update: null, console: true, icon: null }] };
  if (action === 'console/watch') {
    const first = input.on && !shell.watching;
    shell.watching = input.on;
    if (first) { shellEvent({ op: 'link', state: 'ready', who: 'root@test', ...(argv.includes('--pty') && { pty: true }) }); if (scope === 'view') setTimeout(() => { shellEvent({ op: 'command', run: 'pc-1', command: 'uptime' }); shellRun('pc-1', 'uptime'); }, 1000); }
    return { on: input.on };
  }
  const request = input.request;
  if (request.op === 'pty') {
    shell.line = '';
    shellEvent({ run: request.run, op: 'started' });
    shellEvent({ run: request.run, op: 'out', fd: 1, data: `터미널 ${request.cols}x${request.rows}\r\nroot@test:~$ ` });
    return { ok: true };
  }
  if (request.op === 'password') { shellEvent({ run: request.run, op: 'out', fd: 1, data: '\r\nroot\r\nroot@test:~$ ' }); return { ok: true }; }
  if (request.op === 'input') {
    if (request.data !== '\r') { shell.line += request.data; shellEvent({ run: request.run, op: 'out', fd: 1, data: request.data }); return { ok: true }; }
    const asks = shell.line.startsWith('sudo');
    shell.line = '';
    shellEvent({ run: request.run, op: 'out', fd: 1, data: asks ? '\r\n[sudo] password for root: ' : '\r\nroot@test:~$ ' });
    if (asks) setTimeout(() => shellEvent({ run: request.run, op: 'prompt', saved: true }), 120);
    return { ok: true };
  }
  if (request.op === 'warm') { shellEvent({ op: 'link', state: 'ready', who: 'root@test', ...(argv.includes('--pty') && { pty: true }) }); return { ok: true }; }
  if (request.op === 'run') {
    shellEvent({ op: 'command', run: request.run, command: request.command });
    if (shell.unlocked) shellRun(request.run, request.command);
    else {
      const id = `c${++shell.confirms}`;
      shell.waiting = { id, run: request.run, command: request.command };
      shellEvent({ run: request.run, op: 'phase', phase: 'confirm' });
      shellEvent({ op: 'confirm', id, message: '관리자 셸을 열까요?', detail: 'root@test에서 관리자 계정으로 명령을 실행합니다.\n직접 입력한 명령인지 확인하세요.', confirmLabel: '열기' });
    }
    return { ok: true };
  }
  if (request.op === 'confirm') {
    const waiting = shell.waiting;
    if (!waiting || waiting.id !== request.id) throw Object.assign(new Error('이미 끝난 확인 요청입니다.'), { code: 'NOT_FOUND' });
    shell.waiting = null;
    shellEvent({ op: 'confirmed', id: request.id });
    if (request.ok) { shell.unlocked = true; shellRun(waiting.run, waiting.command); } else shellEvent({ run: waiting.run, op: 'error', message: '취소했습니다.' });
    return { ok: true };
  }
  if (request.op === 'signal') { shellEvent({ run: request.run, op: 'exit', code: null, signal: `SIG${request.signal}`, timedOut: false, durationMs: 5 }); return { ok: true }; }
  return { ok: true };
}

// MoonerADE's main process answers these for a real device (plugin-core.js appAction): the session's own plugins, in the shape it would send.
const { remotePluginList } = await import('../../apps/desktop/src/plugin-core.js');
const self = opt('--self', 'mooner-remote');
let pretend = opt('--update', null);
// Whole: the page and its steps go to the session's plugin manager, which asks this device (not the PC's test dialog) what a step has to confirm.
const session = `harness-${process.pid}`;
let changes = null;
setInterval(() => void api('verify/plugins/remote', { action: 'changes' }).then(value => { if (changes !== null && value.changes !== changes) deliver({ k: 'message', text: '{"type":"plugins/changed"}' }); changes = value.changes; }, () => {}), 500).unref();
async function pluginAction(action, input) {
  if (action === 'plugins/state' || action === 'plugins/manage') return api('verify/plugins/remote', { action, session, input });
  if (action === 'plugins/update') { await new Promise(done => setTimeout(done, 800)); pretend = null; return { message: '업데이트했습니다.' }; }
  const state = await api('verify/plugins/state', {}), row = state.plugins.find(item => item.id === pretend);
  if (row) row.update = { source: { kind: 'hub' }, status: 'available', available: true, latest: '9.9.9' };
  if (action === 'plugins/list') return remotePluginList(state, self, input.detail === true);
  return { plugins: state.plugins.filter(item => !item.builtin && item.id && item.update?.source).map(item => ({ id: item.id, name: item.name, version: item.version, latest: item.update.latest, available: item.update.available, status: item.update.status, error: item.update.error, expected: {}, self: item.id === self })) };
}

let socket = null;
async function api(action, input) {
  const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(input ?? {}) });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error?.message ?? 'failed'), { code: value.error?.code ?? 'ERROR' });
  return value;
}
c.ws.on('message', async raw => {
  const m = JSON.parse(raw);
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== '__adeHarness') return;
  let message; try { message = JSON.parse(m.params.payload); } catch { return; }
  if (message.k === 'call') {
    try {
      const request = remoteApi(message.action, message.input, scope);
      const value = fakeConsole && (request.action === 'plugins/list' || request.action.startsWith('console/')) ? shellLocal(request.action, request.input) : ['plugins/list', 'plugins/update-status', 'plugins/update', 'plugins/state', 'plugins/manage'].includes(request.action) ? await pluginAction(request.action, request.input) : await api(request.action, request.input);
      log('api ok  ', message.action); deliver({ k: 'result', id: message.id, ok: true, value });
    } catch (error) {
      log('api FAIL', message.action, error.code, error.message); deliver({ k: 'result', id: message.id, ok: false, error: { code: error.code, message: error.message } });
    }
  } else if (message.k === 'connect') {
    // A reloaded page connects again; the old stream belongs to the page that is gone and must not speak to the new one.
    const previous = socket; socket = null; previous?.close();
    const mine = socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } });
    mine.on('open', () => { if (socket === mine) { log('events open'); deliver({ k: 'state', open: true }); } });
    // The plugin keeps file change events on the PC (PHONE_SKIPS).
    mine.on('message', data => { const text = String(data); if (socket === mine && !text.startsWith('{"type":"fs",')) deliver({ k: 'message', text }); });
    mine.on('close', () => { if (socket === mine) { log('events closed'); deliver({ k: 'state', open: false }); } });
  } else if (message.k === 'send') {
    try { const clean = remoteMessage(message.message, scope); socket?.send(JSON.stringify(clean)); if (clean.type !== 'terminal/input' && clean.type !== 'terminal/resize') log('send    ', clean.type); }
    catch (error) { log('send FAIL', message.message?.type, error.code); }
  } else log('app     ', message.k, message.k.startsWith('open-') ? JSON.stringify(message) : message.text ?? message.handled ?? '');
});
// A hash-only change would not load a new document, and the injected script runs only for new ones.
await c.send('Page.navigate', { url: 'about:blank' });
await c.send('Page.navigate', { url: `${origin}/#remote=${encoded}${argv.includes('--native') ? '&nativeTerminal=1' : ''}` });
log(`phone mode (${scope}) on ${origin}; ${summary.api.length} actions allowed; answering for ${seconds}s`);
setTimeout(() => { socket?.close(); c.close(); process.exit(0); }, seconds * 1000);
