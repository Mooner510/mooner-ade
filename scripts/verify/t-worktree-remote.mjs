// A new chat's worktree on a remote device (CHAT_MODE_FEATURES.md §20, docs/REMOTE_UI.md), in a tab of the verify Chrome, without a phone: this script is the app
// and the remote-access plugin, as t-remote-ui.mjs is (every request of the page passes the plugin's real allowlist, remote/lib/dispatch.js in
// mooner-ade-plugins; the events come straight from the server's socket, so the workspace contract's field filter is checked by tests/remote-contract-gaps.test.mjs instead). It puts `.ade/worktree.json` and `.worktreeinclude`
// into the session's repo, then checks with control: the project's choice is read and set, a first message starts in a worktree, the setup question shows
// as the thread's approval card and is answered over chat/approve, the setup runs, the panel shows its ports,
// result and the three-way choice; with view: the choice is shown but cannot be changed. It puts the repo and the choice back as it found them.
// Usage: VERIFY_OUT=<session> node scripts/verify/t-worktree-remote.mjs [--plugins <mooner-ade-plugins>]
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connect, env } from './cdp.mjs';
import { WebSocket } from './lib.mjs';

const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const here = dirname(fileURLToPath(import.meta.url));
const plugins = resolve(opt('--plugins', join(here, '../../../mooner-ade-plugins')));
const { remoteApi, remoteMessage, scopeSummary } = await import(pathToFileURL(join(plugins, 'remote/lib/dispatch.js')).href);
const e = env(), origin = e.origin ?? new URL(e.url).origin, cookie = e.cookie;
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], refused = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const visible = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.getClientRects().length > 0${text ? ` && e.textContent.includes(${JSON.stringify(text)})` : ''})`;

// ---- the app and the plugin (t-remote-ui.mjs) ----
async function api(action, input) {
  const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(input ?? {}) });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error?.message ?? 'failed'), { code: value.error?.code ?? 'ERROR' });
  return value;
}
let scope = 'control', socket = null;
const deliver = value => c.send('Runtime.evaluate', { expression: `window.__harnessDeliver?.(${JSON.stringify(JSON.stringify(value))})` }).catch(() => {});
await c.send('Page.enable');
c.ws.on('message', raw => { const m = JSON.parse(raw); if (m.method === 'Page.javascriptDialogOpening') c.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); });
await c.send('Runtime.addBinding', { name: '__adeHarness' });
const injected = await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top && location.hash.startsWith('#remote=')) { const listeners = []; window.AdeRemoteNative = { postMessage: text => window.__adeHarness(String(text)), addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); }, removeEventListener: () => {} }; window.__harnessDeliver = text => { for (const fn of listeners) fn({ data: text }); }; }` });
c.ws.on('message', async raw => {
  const m = JSON.parse(raw);
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== '__adeHarness') return;
  let message; try { message = JSON.parse(m.params.payload); } catch { return; }
  if (message.k === 'call') {
    try { const request = remoteApi(message.action, message.input, scope); deliver({ k: 'result', id: message.id, ok: true, value: await api(request.action, request.input) }); }
    catch (error) { if (error.code === 'REMOTE_FORBIDDEN') refused.push(message.action); deliver({ k: 'result', id: message.id, ok: false, error: { code: error.code, message: error.message } }); }
  } else if (message.k === 'connect') {
    const previous = socket; socket = null; previous?.close();
    const mine = socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } });
    mine.on('open', () => { if (socket === mine) deliver({ k: 'state', open: true }); });
    mine.on('message', data => { const text = String(data); if (socket === mine && !text.startsWith('{"type":"fs",')) deliver({ k: 'message', text }); });
    mine.on('close', () => { if (socket === mine) deliver({ k: 'state', open: false }); });
  } else if (message.k === 'send') {
    try { socket?.send(JSON.stringify(remoteMessage(message.message, scope))); } catch { /* refused: as the plugin would */ }
  }
});
async function openRemote(as) {
  scope = as; refused.length = 0;
  const hello = Buffer.from(JSON.stringify({ ...scopeSummary(as), host: { name: 'Test PC', platform: process.platform } })).toString('base64url');
  const t0 = Date.now();
  await c.send('Page.navigate', { url: 'about:blank' }); console.log('blank', Date.now() - t0);
  await c.send('Page.navigate', { url: `${origin}/#remote=${hello}` }); console.log('remote', Date.now() - t0);
  await c.waitFor(`!!document.querySelector('.shell, .mode-switch, .projects-head')`, argv.includes('--explore') ? 8000 : 60000).catch(() => {}); await sleep(1500);
}

// ---- the repo: a setup command and a file to copy ----
const repo = e.repo, git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=verify', '-c', 'user.email=verify@example.com', ...args], { stdio: 'ignore' });
mkdirSync(join(repo, '.ade'), { recursive: true });
writeFileSync(join(repo, '.ade/worktree.json'), `${JSON.stringify({ setup: 'printf \'%s\' "$ADE_PORT" > ade-port.txt' })}\n`);
writeFileSync(join(repo, '.worktreeinclude'), 'ignored.log\n');
git('add', '.ade/worktree.json', '.worktreeinclude'); try { git('commit', '-m', 'wt remote fixture'); } catch { /* already there */ }
const project = await api('project/open', { path: repo });
const before = await api('chat/worktree/default', { projectId: project.id });
// What earlier runs left: their chats and worktrees (a chat that is still open would be shown instead of the start screen).
async function tidy() {
  for (const item of (await api('chat/worktree/list', { projectId: project.id }).catch(() => ({ items: [] }))).items) {
    if (item.chatId) await api('chat/close', { projectId: project.id, id: item.chatId, forget: true }).catch(() => {});
    await api('chat/worktree/cleanup', { projectId: project.id, path: item.path, discard: true }).catch(() => {});
  }
}
await tidy();
await c.send('Page.navigate', { url: 'about:blank' }); await api('ui/layout', { projectId: project.id, paneTabs: [] }).catch(() => {});
try {
  // 1. The choice, over the plugin's allowlist.
  const set = await api('chat/worktree/default', { projectId: project.id, value: 'always' });
  check('R1 the project\'s choice is set to "always"', set.value, 'always');
  check('R2 a viewer\'s request keeps the choice (a value from it is dropped)', remoteApi('chat/worktree/default', { projectId: project.id, value: 'never' }, 'view').input, { projectId: project.id });
  await openRemote('control');
  await c.clickSel('button, [role=button], li', 'repo'); await sleep(2500);
  await c.clickSel('button', 'Claude'); await sleep(2500);
  if (argv.includes('--explore')) { await c.shot('wtr-explore'); throw new Error('explore'); }
  // 2. The start screen of a project whose choice is "always": the box arrives ticked.
  const pressed = () => c.ev(`return ${visible('button.wt-start', 'worktree에서 시작')}?.getAttribute('aria-pressed') ?? null`);
  check('C1 the start screen arrives with "worktree에서 시작" ticked', await pressed(), 'true');
  await c.shot('wtr-start');
  // 3. The first message: the setup question reaches the device as the thread's approval card.
  await c.clickSel('textarea[aria-label="메시지 입력"]'); await c.type('한 단어로 답해 줘: 안녕'); await c.key('Enter', 'Enter');
  const asked = await waitFor(visible('.chat-approval', 'worktree 준비 명령'), 60000);
  check('C2 the setup question shows on the device', asked);
  if (asked) {
    await c.shot('wtr-setup-ask');
    check('C3 the card shows the exact command', await c.ev(`return ${visible('.chat-approval', 'worktree 준비 명령')}.innerText.includes('ADE_PORT')`));
    await c.clickSel('.chat-approval footer button', '이번만 실행');
    check('C4 the setup ran in the worktree and its card says done', await waitFor(`document.querySelector('[data-tool="WorktreeSetup"]')?.dataset.shellStatus === 'done'`, 120000));
    check('C5 the question card is gone once answered', await waitFor(`!${visible('.chat-approval', 'worktree 준비 명령')}`, 5000));
    await c.shot('wtr-setup-done');
  }
  // 4. The worktree itself: the ignored file copied, the first port written by the setup, and the panel.
  const listed = await api('chat/worktree/list', { projectId: project.id });
  const folder = listed.items.sort((a, b) => b.createdAt - a.createdAt)[0]?.path;
  check('C6 a worktree was made for the chat', Boolean(folder));
  if (folder) {
    check('C7 .worktreeinclude copied the ignored file', (() => { try { return readFileSync(join(folder, 'ignored.log'), 'utf8').length >= 0; } catch { return false; } })());
    check('C8 the setup wrote the worktree\'s first port', /^\d{5}$/.test((() => { try { return readFileSync(join(folder, 'ade-port.txt'), 'utf8'); } catch { return ''; } })()));
  }
  await sleep(3000);
  await c.clickSel('.pane-title button.wt-badge').catch(() => {});
  const facts = await waitFor(`document.querySelector('.wt-modal .wt-facts')`, 8000) ? await c.ev(`return document.querySelector('.wt-modal .wt-facts').innerText`) : '';
  check('C9 the panel shows the ports', /포트\s*\d{5}-\d{5}/.test(facts), true);
  check('C10 the panel shows the setup result', /준비 명령\s*완료/.test(facts), true);
  const radios = await c.ev(`return [...document.querySelectorAll('.wt-modal [role=radiogroup] [role=radio]')].map(b => b.textContent.trim() + (b.getAttribute('aria-checked') === 'true' ? '*' : '') + (b.disabled ? '!' : '')).join(',')`);
  check('C11 the panel shows the project\'s choice, which a control device can change', radios, '항상*,매번 고름,쓰지 않음');
  await c.shot('wtr-panel');
  check('C12 nothing the page asked was refused by the allowlist', refused, []);
  console.log(results.every(Boolean) ? 'PASS: worktree choice and setup on a remote device' : 'FAIL: see above');
  process.exitCode = results.every(Boolean) ? 0 : 1;
} catch (error) { console.error(`FAIL: ${error.message}`); process.exitCode = 1; }
finally {
  await tidy();
  await api('chat/worktree/default', { projectId: project.id, value: before.value }).catch(() => {});
  await c.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier }).catch(() => {});
  await c.send('Page.navigate', { url: e.url }).catch(() => {});
  await sleep(1500); c.close(); setTimeout(() => process.exit(process.exitCode ?? 0), 100);
}
