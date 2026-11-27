// Lazy tool output on the phone page (docs/REMOTE_UI.md, "도구 출력은 카드를 열 때 받는다"), without a phone. Like t-remote-ui.mjs this stands in for the
// MoonerADE app and the remote-access plugin (real allowlist from the plugin checkout), and in addition applies what the server does for a session opened with
// `lazyOutput` (apps/local-server/src/lazy-output.js): long tool output leaves the chat events, `chat/tool-output` answers from the real route.
// The window's HTTP API cannot be a lazy session, so `chat/shell-watch` is answered here (the server side of it is tests/plugin-workspace.test.mjs).
// Usage: VERIFY_OUT=<session> node scripts/verify/t-lazy-output.mjs [--plugins <mooner-ade-plugins checkout>] [--step setup|look|cards|shell]
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect, env } from './cdp.mjs';
import { WebSocket, S, sleep } from './lib.mjs';
import { createLazyOutput, head } from '../../apps/local-server/src/lazy-output.js';

const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const plugins = resolve(opt('--plugins', join(import.meta.dirname, '../../../mooner-ade-plugins-lazy-tool-output')));
const { remoteApi, remoteMessage, scopeSummary } = await import(pathToFileURL(join(plugins, 'remote/lib/dispatch.js')).href);
const e = env(), origin = e.origin ?? new URL(e.url).origin, cookie = e.cookie;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
async function api(action, input) {
  const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(input ?? {}) });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error?.message ?? 'failed'), { code: value.error?.code ?? 'ERROR' });
  return value;
}

// ---- the PC side: a project with a chat that has a long and a short Bash result, and a long `!` run
const folder = mkdtempSync(join(tmpdir(), 'ade-lazy-'));
const project = await api('project/open', { path: folder }), projectId = project.id, chat = 'lazy1';
await api('chat/open', { projectId, id: chat, agent: 'claude' });
await api('chat/send', { projectId, id: chat, text: 'bigbash' });
for (let i = 0; i < 40; i++) { const replay = await api('chat/open', { projectId, id: chat, agent: 'claude' }); if (replay.events.some(x => x.kind === 'tool_result' && x.toolUseId === 'toolu_small')) break; await sleep(250); }
const node = JSON.stringify(process.execPath);
const long = (await api('chat/shell', { projectId, id: chat, command: `${node} -e "process.stdout.write(Array.from({length:300},(_, i)=>'build step '+(i+1)).join('\\n'))"` })).id;
await api('app/state', { state: { version: 1, openProjects: [{ id: projectId, root: folder }], activeProjectId: projectId, settings: { theme: 'dark', onboarded: true, tourVersion: 2, tipsVersion: 1, tips: false, defaultMode: 'chat', chatTipPending: false, gitTipPending: false } } });
// the chat as a tab (a chat leaf's id is the chat's id)
await api('ui/layout', { projectId, paneTabs: [{ id: 'tab-lazy', title: 'lazy', pane: { id: chat, kind: 'chat', agent: 'claude' }, focus: chat }] });
// --slow: a `!` run that is still going while the page opens (first now, second after 30s, third after 40s)
const slow = argv.includes('--slow') ? (await api('chat/shell', { projectId, id: chat, command: `${node} -e "console.log('first'); setTimeout(() => console.log('second'), 30000); setTimeout(() => console.log('third'), 40000)"` })).id : null;
log('PC side ready', { projectId, chat, long });
if (opt('--step') === 'setup') process.exit(0);

// ---- the phone side
// The session's agent is the real one (--agent-dirs), so the agent's own tool calls are made up here: a long Bash result, a long failing one, a short one.
// Their text is answered by this script (the server's route for a real chat is tests/plugin-workspace.test.mjs).
const synth = { toolu_synth: Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join('\n') };
const synthEvents = base => [
  { kind: 'message', seq: base + 1, role: 'assistant', id: 'msg-synth', blocks: [
    { type: 'tool_use', id: 'toolu_synth', name: 'Bash', input: { command: 'seq 1 500' } },
    { type: 'tool_use', id: 'toolu_err', name: 'Bash', input: { command: 'make' } },
    { type: 'tool_use', id: 'toolu_small', name: 'Bash', input: { command: 'echo hi' } }] },
  { kind: 'tool_result', seq: base + 2, toolUseId: 'toolu_synth', isError: false, content: synth.toolu_synth },
  { kind: 'tool_result', seq: base + 3, toolUseId: 'toolu_err', isError: true, content: 'error: '.padEnd(2500, 'boom ') },
  { kind: 'tool_result', seq: base + 4, toolUseId: 'toolu_small', isError: false, content: 'hi' }];
const lazy = createLazyOutput(), scope = 'control', summary = scopeSummary(scope);
const hello = { ...summary, host: { name: 'Test PC', platform: process.platform } };
const c = await connect(p => p.url.includes('127.0.0.1') || p.url === 'about:blank');
await c.send('Runtime.addBinding', { name: '__adeHarness' });
await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top) { const listeners = []; window.AdeRemoteNative = { postMessage: text => window.__adeHarness(String(text)), addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } }; window.__harnessDeliver = text => listeners.forEach(fn => fn({ data: text })); }` });
const deliver = value => c.send('Runtime.evaluate', { expression: `window.__harnessDeliver?.(${JSON.stringify(JSON.stringify(value))})` }).catch(() => {});
const calls = [];
let socket = null;
c.ws.on('message', async raw => {
  const m = JSON.parse(raw);
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== '__adeHarness') return;
  let message; try { message = JSON.parse(m.params.payload); } catch { return; }
  if (message.k === 'call') {
    try {
      const request = remoteApi(message.action, message.input, scope);
      calls.push(message.action + (request.input.limit !== undefined ? `(limit ${request.input.limit})` : ''));
      let value;
      if (request.action === 'chat/shell-watch') { lazy.watch(request.input.runId, request.input.on === true); value = {}; }
      else if (request.action === 'chat/tool-output' && synth[request.input.ref]) {
        const text = synth[request.input.ref]; value = { content: head(text, request.input.limit ?? Infinity), contentSize: text.length };
      } else {
        value = await api(request.action, request.input);
        if (request.action === 'chat/open' && Array.isArray(value?.events)) {
          const top = Math.max(0, ...value.events.map(event => event.seq ?? 0));
          value = { ...value, seq: top + 4, events: lazy.events([...value.events, ...synthEvents(top)]) };
        }
      }
      deliver({ k: 'result', id: message.id, ok: true, value });
    } catch (error) { log('api FAIL', message.action, error.code, error.message); deliver({ k: 'result', id: message.id, ok: false, error: { code: error.code, message: error.message } }); }
  } else if (message.k === 'connect') {
    const previous = socket; socket = null; previous?.close();
    const mine = socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } });
    mine.on('open', () => { if (socket === mine) deliver({ k: 'state', open: true }); });
    mine.on('message', data => {
      const text = String(data); if (socket !== mine || text.startsWith('{"type":"fs",')) return;
      const shown = text.startsWith('{"type":"chat/event"') ? lazy.message(JSON.parse(text)) : text;
      if (shown) deliver({ k: 'message', text: typeof shown === 'string' ? shown : JSON.stringify(shown) });
    });
    mine.on('close', () => { if (socket === mine) deliver({ k: 'state', open: false }); });
  } else if (message.k === 'send') {
    try { socket?.send(JSON.stringify(remoteMessage(message.message, scope))); } catch (error) { log('send FAIL', message.message?.type, error.code); }
  }
});
// the previous run's page may still be alive and slow to leave: a navigation that does not answer is tried again
for (let i = 0; i < 3; i++) { try { await c.send('Page.navigate', { url: 'about:blank' }); break; } catch { await sleep(1500); } }
const phoneUrl = `${origin}/#remote=${Buffer.from(JSON.stringify(hello)).toString('base64url')}`;
// the page asks for app/state at once; one that has not by then did not load (a hung navigation), so it is loaded again
for (let i = 0; i < 4 && !calls.length; i++) { const nav = await c.send('Page.navigate', { url: i % 2 ? 'about:blank' : phoneUrl }).catch(error => ({ error: error.message })); if (nav?.errorText || nav?.error) log('navigate', i, JSON.stringify(nav)); await sleep(5000); }
await c.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 800, deviceScaleFactor: 2, mobile: true });
mkdirSync(join(S, 'shots'), { recursive: true });
log('phone page loaded; allowed:', summary.api.includes('chat/tool-output'), summary.api.includes('chat/shell-watch'));
await sleep(4000);
// --do "click:<text>;clicksel:<css>|<text>;wait:<ms>;shot:<name>;eval:<js>;text:<css>" runs in order (the page is a phone: one action at a time)
for (const step of (opt('--do', '') || 'shot:lazy-start').split(';').filter(Boolean)) {
  const at = step.indexOf(':'), kind = step.slice(0, at), arg = step.slice(at + 1);
  try {
    if (kind === 'click') await c.clickSel('button, [role=button], a, summary', arg);
    else if (kind === 'clicksel') { const [sel, text] = arg.split('|'); await c.clickSel(sel, text); }
    else if (kind === 'type') { await c.ev("document.querySelector('textarea')?.focus()"); await c.type(arg); }
    else if (kind === 'enter') await c.key('Enter', 'Enter', 0, '\r');
    else if (kind === 'wait') await sleep(Number(arg));
    else if (kind === 'shot') log('shot', await c.shot(arg));
    else if (kind === 'eval') log('eval', JSON.stringify(await c.ev(`return (${arg})`)));
    else if (kind === 'text') log('text', JSON.stringify(await c.ev(`return [...document.querySelectorAll(${JSON.stringify(arg)})].map(e => e.innerText.slice(0, 300))`)));
    else if (kind === 'ls') log('buttons', JSON.stringify(await c.ev(`return [...document.querySelectorAll('button, [role=button], summary')].filter(e => e.offsetParent).map(e => (e.getAttribute('aria-label') || e.innerText || '').trim().slice(0, 40)).filter(Boolean).slice(0, 60)`)));
  } catch (error) { log('STEP FAIL', step, error.message); }
}
if (c.problems.length) log('PAGE PROBLEMS', JSON.stringify(c.problems.slice(0, 6)).slice(0, 1200));
console.log(JSON.stringify({ projectId, chat, long, calls }));
c.close(); socket?.close(); process.exit(0);
