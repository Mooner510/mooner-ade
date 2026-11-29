// Data saving on the phone page (docs/REMOTE_UI.md, "데이터 절약"), without a phone. Like t-remote-ui.mjs this stands in for the
// MoonerADE app and the remote-access plugin (real allowlist from the plugin checkout), and in addition applies what the server does for a session opened with
// `lazyOutput` (apps/local-server/src/lazy-output.js): long tool output leaves the chat events, `chat/tool-output` answers from the real route.
// The window's HTTP API cannot be a lazy session, so `chat/shell-watch` is answered here (the server side of it is tests/plugin-workspace.test.mjs).
// Usage: VERIFY_OUT=<session> node scripts/verify/t-lazy-output.mjs [--plugins <mooner-ade-plugins checkout>] [--step setup|look|cards|shell]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect, env } from './cdp.mjs';
import { WebSocket, S, sleep } from './lib.mjs';
import { createLazyOutput, filledMessage, head } from '../../apps/local-server/src/lazy-output.js';
import { terminalTitle } from '../../apps/local-server/src/terminal-question.js';
import { cachedReply, CACHED_ACTIONS } from '../../apps/local-server/src/remote-ui.js';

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
// --git: the folder is a repository with one commit, so the page reads Git status (counted in the call list)
if (argv.includes('--git')) for (const args of [['init', '-q'], ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', args, { cwd: folder });
const project = await api('project/open', { path: folder }), projectId = project.id, chat = 'lazy1';
await api('chat/open', { projectId, id: chat, agent: 'claude' });
await api('chat/send', { projectId, id: chat, text: 'bigbash' });
for (let i = 0; i < 40; i++) { const replay = await api('chat/open', { projectId, id: chat, agent: 'claude' }); if (replay.events.some(x => x.kind === 'tool_result' && x.toolUseId === 'toolu_small')) break; await sleep(250); }
// --turns n: n earlier turns before it, so the first screen has older turns to scroll up to (each answer about 600 characters)
for (let turn = 0; turn < Number(opt('--turns', 0)); turn++) {
  await api('chat/send', { projectId, id: chat, text: `e2e-echo turn ${turn + 1}: ${'이전 대화 내용입니다. '.repeat(40)}` });
  for (let i = 0; i < 40; i++) { const replay = await api('chat/open', { projectId, id: chat, agent: 'claude' }); if (replay.events.filter(x => x.kind === 'result').length > turn + 1) break; await sleep(250); }
}
const node = JSON.stringify(process.execPath);
const long = (await api('chat/shell', { projectId, id: chat, command: `${node} -e "process.stdout.write(Array.from({length:300},(_, i)=>'build step '+(i+1)).join('\\n'))"` })).id;
await api('app/state', { state: { version: 1, openProjects: [{ id: projectId, root: folder }], activeProjectId: projectId, settings: { theme: 'dark', onboarded: true, tourVersion: 2, tipsVersion: 1, tips: false, defaultMode: 'chat', chatTipPending: false, gitTipPending: false } } });
// the chat as a tab (a chat leaf's id is the chat's id)
// --tabs: a second chat and a terminal in tabs of their own, hidden behind the first (the `pc:` steps below make them busy)
const tabs = argv.includes('--tabs'), chat2 = 'lazy2', term = tabs ? (await api('terminal/open', { projectId })).id : null;
if (tabs) await api('chat/open', { projectId, id: chat2, agent: 'claude' });
await api('ui/layout', { projectId, activeTab: 'tab-lazy', paneTabs: [{ id: 'tab-lazy', title: 'lazy', pane: { id: chat, kind: 'chat', agent: 'claude' }, focus: chat },
  ...(tabs ? [{ id: 'tab-chat2', pane: { id: chat2, kind: 'chat', agent: 'claude' }, focus: chat2 }, { id: 'tab-term', pane: { id: term, kind: 'terminal' }, focus: term }] : [])] });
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
  { kind: 'tool_result', seq: base + 4, toolUseId: 'toolu_small', isError: false, content: 'hi' },
  { kind: 'message', seq: base + 5, role: 'assistant', id: 'msg-synth-end', blocks: [{ type: 'text', text: '세 명령을 실행했습니다.' }] },
  { kind: 'result', seq: base + 6, status: 'success' }];
const synthInputs = { toolu_synth: { command: 'seq 1 500' }, toolu_err: { command: 'make' }, toolu_small: { command: 'echo hi' } };
const held = new Map(); // each terminal's output as the window's stream gave it: what the server replays on `terminal/watch` (index.js)
const titles = new Map(); // what the server reads off a terminal's output (index.js terminalInfo), read here off the window's stream
const seen = {}; // what reached the page: `type id` -> [messages, bytes]
const lazy = createLazyOutput({ out: value => { const text = JSON.stringify(value); const key = `${value.type} ${value.chatId ?? value.id ?? ''}`; seen[key] = [(seen[key]?.[0] ?? 0) + 1, (seen[key]?.[1] ?? 0) + text.length]; deliver({ k: 'message', text }); }, terminalInfo: (_, id) => ({ title: titles.get(id) }) }), scope = 'control', summary = scopeSummary(scope);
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
      calls.push(message.action + (typeof request.input.cache === 'string' ? '(cache)' : '') + (request.input.limit !== undefined ? `(limit ${request.input.limit})` : ''));
      let value;
      // what the server answers itself for a plugin session (index.js pluginApi), the window's HTTP API has not
      if (request.action === 'chat/shell-watch') { lazy.watch(request.input.runId, request.input.on === true); value = {}; }
      else if (request.action === 'session/lazy') { lazy.enable(request.input.on === true); value = { on: lazy.enabled }; }
      else if (request.action === 'chat/unwatch') { lazy.unwatch(request.input.id); value = {}; }
      else if (request.action === 'chat/tool-output' && synthInputs[request.input.ref]) {
        const text = synth[request.input.ref] ?? (request.input.ref === 'toolu_err' ? 'error: '.padEnd(2500, 'boom ') : 'hi');
        value = { content: head(text, request.input.limit ?? Infinity), contentSize: text.length, ...(request.input.input && { input: synthInputs[request.input.ref] }) };
      } else if (request.action === 'chat/blocks' && request.input.messages.includes('msg-synth')) {
        const rest = request.input.messages.filter(id => id !== 'msg-synth'), real = rest.length ? await api('chat/blocks', { ...request.input, messages: rest }) : { events: [] };
        value = { ...real, events: [...real.events.map(filledMessage), ...synthEvents(0).filter(event => event.id === 'msg-synth').map(filledMessage)] };
      } else {
        value = await api(request.action, request.input);
        if (request.action === 'chat/open' && Array.isArray(value?.events)) {
          const top = Math.max(0, ...value.events.map(event => event.seq ?? 0));
          value = { ...value, seq: top + 6, events: lazy.events(request.input.since ? value.events : [...value.events, ...synthEvents(top)]) };
          lazy.opened(request.input.id, value.state);
        }
        if (request.action === 'chat/history' && Array.isArray(value?.events)) value = { ...value, events: lazy.events(value.events) };
        if (CACHED_ACTIONS.has(request.action) && typeof request.input.cache === 'string') value = cachedReply(value, request.input);
        if (value?.unchanged === true) calls.push('=unchanged');
        if (request.action === 'chat/blocks' && Array.isArray(value?.events)) value = { ...value, events: value.events.map(filledMessage) };
      }
      deliver({ k: 'result', id: message.id, ok: true, value });
    } catch (error) { log('api FAIL', message.action, error.code, error.message); deliver({ k: 'result', id: message.id, ok: false, error: { code: error.code, message: error.message } }); }
  } else if (message.k === 'connect') {
    const previous = socket; socket = null; previous?.close();
    const mine = socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } });
    mine.on('open', () => { if (socket === mine) deliver({ k: 'state', open: true }); });
    mine.on('message', data => {
      const text = String(data); if (socket !== mine || text.startsWith('{"type":"fs",')) return;
      const value = JSON.parse(text);
      if (value.type === 'terminal' && value.data.includes('\x1b]')) titles.set(value.id, terminalTitle(value.data) ?? titles.get(value.id));
      if (value.type === 'terminal/replay') held.set(value.id, { ...value, data: value.append ? (held.get(value.id)?.data ?? '') + value.data : value.data });
      if (value.type === 'terminal' && held.has(value.id)) { const before = held.get(value.id); held.set(value.id, { ...before, data: before.data + value.data, offset: before.offset + value.data.length, sequence: value.sequence }); }
      lazy.message(value);
    });
    mine.on('close', () => { if (socket === mine) deliver({ k: 'state', open: false }); });
  } else if (message.k === 'send') {
    // the window's socket is no data-saving session, so `terminal/watch` is answered here as the server does for one
    if (message.message?.type === 'terminal/watch') { remoteMessage(message.message, scope); lazy.watchTerminal(message.message.id, message.message.on === true); const replay = held.get(message.message.id); if (message.message.on === true && replay) lazy.message({ ...replay, append: undefined }); }
    else try { socket?.send(JSON.stringify(remoteMessage(message.message, scope))); } catch (error) { log('send FAIL', message.message?.type, error.code); }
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
// --do "mark:<name>;click:<text>;clicksel:<css>|<text>;wait:<ms>;shot:<name>;eval:<js>;text:<css>" runs in order (the page is a phone: one action at a time)
for (const step of (opt('--do', '') || 'shot:lazy-start').split(';').filter(Boolean)) {
  const at = step.indexOf(':'), kind = step.slice(0, at), arg = step.slice(at + 1);
  try {
    if (kind === 'click') await c.clickSel('button, [role=button], a, summary', arg);
    else if (kind === 'clicksel') { const [sel, text] = arg.split('|'); await c.clickSel(sel, text); }
    else if (kind === 'type') { await c.ev("document.querySelector('textarea')?.focus()"); await c.type(arg); }
    else if (kind === 'enter') await c.key('Enter', 'Enter', 0, '\r');
    else if (kind === 'wait') await sleep(Number(arg));
    else if (kind === 'mark') calls.push(`-- ${arg}`); // splits the call list into phases
    else if (kind === 'shot') log('shot', await c.shot(arg));
    else if (kind === 'eval') log('eval', JSON.stringify(await c.ev(`return (${arg})`)));
    else if (kind === 'text') log('text', JSON.stringify(await c.ev(`return [...document.querySelectorAll(${JSON.stringify(arg)})].map(e => e.innerText.slice(0, 300))`)));
    else if (kind === 'pc' && arg === 'chat2') await api('chat/send', { projectId, id: chat2, text: 'e2e-echo hidden ' + '숨은 채팅 답변입니다. '.repeat(30) });
    else if (kind === 'pc' && arg === 'term') { const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } }); await new Promise(done => ws.on('open', done)); ws.send(JSON.stringify({ type: 'subscribe', projectId })); await sleep(300); ws.send(JSON.stringify({ type: 'terminal/input', projectId, id: term, data: "printf '\\033]0;hidden-title\\007'; seq 1 2000\r" })); await sleep(500); ws.close(); }
    else if (kind === 'seen') log('seen', JSON.stringify(seen));
    else if (kind === 'ls') log('buttons', JSON.stringify(await c.ev(`return [...document.querySelectorAll('button, [role=button], summary')].filter(e => e.offsetParent).map(e => (e.getAttribute('aria-label') || e.innerText || '').trim().slice(0, 40)).filter(Boolean).slice(0, 60)`)));
  } catch (error) { log('STEP FAIL', step, error.message); }
}
if (c.problems.length) log('PAGE PROBLEMS', JSON.stringify(c.problems.slice(0, 6)).slice(0, 1200));
console.log(JSON.stringify({ projectId, chat, long, calls }));
c.close(); socket?.close(); process.exit(0);
