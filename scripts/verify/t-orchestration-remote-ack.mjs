// 확인함 on a remote device (a phone or another PC's window), through the remote-access plugin's real allowlist: this script is the app and the plugin
// (as t-orchestration-remote.mjs is), and every request of the page passes `remoteApi` of the plugin found under --plugins before it reaches the server.
// Seeds an orchestrator with three finished tasks, opens the remote page at phone width, taps 확인함 on each card from the top and reads, after each tap,
// the cards still shown as new, the server's `unread`, and the toast. Then reloads the page (the app reopened) and reads them again.
// With a plugin whose allowlist has no `orch/seen` (0.15.0 as it was installed before 2026-12-07) the check cannot reach the PC: the device keeps it.
// Usage: VERIFY_OUT=tmp/ade-<name> node scripts/verify/t-orchestration-remote-ack.mjs --plugins <folder with remote/lib/dispatch.js> [--tag <name>] [--expect pc|device]
//   --expect pc: the checks must reach the PC (server unread goes down); device: they stay on this device (server unread stays, the screen still clears).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connect, env } from './cdp.mjs';
import { WebSocket } from './lib.mjs';

const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const here = dirname(fileURLToPath(import.meta.url));
const plugins = resolve(opt('--plugins', join(here, '../../../mooner-ade-plugins'))), tag = opt('--tag', 'run'), expect = opt('--expect', 'pc');
const { remoteApi, remoteMessage, scopeSummary } = await import(pathToFileURL(join(plugins, 'remote/lib/dispatch.js')).href);
const e = env(), origin = e.origin ?? new URL(e.url).origin, cookie = e.cookie;
const c = await connect(p => p.url.includes('127.0.0.1'));
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], calls = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const until = async (read, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(250); } return null; };
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);

async function api(action, input) {
  const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(input ?? {}) });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error?.message ?? 'failed'), { code: value.error?.code ?? 'ERROR' });
  return value;
}
// ---- the app and the plugin ----
let socket = null;
const deliver = value => c.send('Runtime.evaluate', { expression: `window.__harnessDeliver?.(${JSON.stringify(JSON.stringify(value))})` }).catch(() => {});
await c.send('Runtime.addBinding', { name: '__adeHarness' });
const injected = await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top && location.hash.startsWith('#remote=')) { const listeners = []; window.AdeRemoteNative = { postMessage: text => window.__adeHarness(String(text)), addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } }; window.__harnessDeliver = text => listeners.forEach(fn => fn({ data: text })); }` });
c.ws.on('message', async raw => {
  const m = JSON.parse(raw);
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== '__adeHarness') return;
  let message; try { message = JSON.parse(m.params.payload); } catch { return; }
  if (message.k === 'call') {
    if (message.action.startsWith('orch/seen')) calls.push(message.action);
    try { const request = remoteApi(message.action, message.input, 'control'); deliver({ k: 'result', id: message.id, ok: true, value: await api(request.action, request.input) }); }
    catch (error) { deliver({ k: 'result', id: message.id, ok: false, error: { code: error.code, message: error.message } }); }
  } else if (message.k === 'connect') {
    const previous = socket; socket = null; previous?.close();
    const mine = socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } });
    mine.on('open', () => { if (socket === mine) deliver({ k: 'state', open: true }); });
    mine.on('message', data => { const text = String(data); if (socket === mine && !text.startsWith('{"type":"fs",')) deliver({ k: 'message', text }); });
    mine.on('close', () => { if (socket === mine) deliver({ k: 'state', open: false }); });
  } else if (message.k === 'send') {
    try { socket?.send(JSON.stringify(remoteMessage(message.message, 'control'))); } catch { /* refused: as the plugin would */ }
  }
});
const summary = scopeSummary('control');
const hello = Buffer.from(JSON.stringify({ ...summary, host: { name: 'Test PC', platform: process.platform } })).toString('base64url');
console.log(`plugin allowlist: orch/seen ${summary.api.includes('orch/seen') ? 'allowed' : 'NOT allowed'} (${plugins})`);

const name = `원격확인 ${Date.now().toString(36)}`, T = [randomUUID(), randomUUID(), randomUUID()];
let orchId = '';
const fresh = () => c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .tp-res[data-t=review]:not([data-done])')].map(el => el.querySelector('.tp-res-title')?.textContent)`);
const toasts = () => c.ev(`return [...document.querySelectorAll('.toast, [role=status], [role=alert]')].map(el => el.textContent.trim()).filter(Boolean)`);
const unread = () => api('orch/board', { id: orchId }).then(answer => answer.unread.tasks.length);
const tap = async (x, y) => { for (const type of ['touchStart', 'touchEnd']) await c.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x, y }] : [] }); };
async function openRemote(again = false) {
  if (again) await c.ev('location.reload(); return 1').catch(() => {});
  else { await c.send('Page.navigate', { url: 'about:blank' }); await c.send('Page.navigate', { url: `${origin}/#remote=${hello}` }); }
  await sleep(1500);
  await c.waitFor(`!!document.querySelector('.mode-switch') || document.body.innerText.includes('최근 프로젝트')`, 60000); await sleep(800);
  if (!await has('.mode-switch')) {
    await c.clickSel('button', '건너뛰기').catch(() => {}); await sleep(300);
    const at = await c.ev(`const el = [...document.querySelectorAll('*')].find(item => item.children.length === 0 && item.textContent.trim() === 'repo' && item.getClientRects().length); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    if (at) await c.click(...at);
    await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000);
  }
  if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기').catch(() => {}); await sleep(300); }
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(1500); }
  if (!await has('.orch:not([hidden]) .orch-body')) {
    await c.waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000).catch(() => {}); await sleep(300);
    await c.clickSel('.orch-card .primary').catch(() => {}); await c.waitFor(`!!document.querySelector('.orch:not([hidden]) .orch-body')`, 15000);
  }
  await c.waitFor(`!!document.querySelector('.orch-list .folder-head')`, 20000);
  await c.clickSel('.orch-list .folder-head', name); await sleep(1500);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1400, deviceScaleFactor: 2, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await sleep(1500);
}
try {
  const orch = await api('orch/create', { title: name, access: 'manual', projects: [] });
  orchId = orch.id;
  const now = Date.now(), dir = join(e.data, 'orchestration', 'o', orchId);
  mkdirSync(dir, { recursive: true });
  const task = (id, title, closedAt) => ({ id, title, status: 'done', steps: [{ text: '고치기', state: 'done' }], runnerIds: [], reportIds: [], summary: `${title}을 끝냈어요.`, check: ['화면에서 확인'], createdAt: closedAt - 5000, updatedAt: closedAt, closedAt });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0, asks: [], runners: [], reports: [], tasks: [task(T[0], '로그인 버튼 정렬', now - 3000), task(T[1], '결제 화면 조사', now - 2000), task(T[2], '의존성 올리기', now - 1000)] }));
  writeFileSync(join(dir, 'seen.json'), JSON.stringify({ since: now - 86_400_000, reports: {}, tasks: {} }));
  execFileSync(process.execPath, [join(here, 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  await until(async () => (await api('orch/board', { id: orchId })).tasks?.length === 3, 60000);
  await openRemote();
  check('R0 three new results on the remote screen', (await fresh()).length, 3);
  await c.shot(`remote-ack-${tag}-0`);
  const tapped = [];
  for (const [index, left] of [[1, 2], [2, 1], [3, 0]]) {
    const at = await c.ev(`const b = [...document.querySelectorAll('.orch:not([hidden]) .tp-res:not([data-done]) .tp-dec-acts .tp-btn.pri')].find(el => el.getClientRects().length); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, b.closest('.tp-res').querySelector('.tp-res-title').textContent]`);
    check(`T${index} a 확인함 button is there`, Boolean(at));
    if (!at) break;
    tapped.push(at[2]);
    await tap(at[0], at[1]);
    // what the screen does right after the tap and over the next seconds (a card that comes back is seen here)
    const seenAt = [];
    for (const ms of [300, 1200, 3000]) { await sleep(ms - (seenAt.length ? [300, 1200, 3000][seenAt.length - 1] : 0)); seenAt.push((await fresh()).includes(at[2])); }
    console.log(`  "${at[2]}" shown as new at 0.3s/1.2s/3s: ${JSON.stringify(seenAt)}  toasts: ${JSON.stringify(await toasts())}`);
    check(`T${index} "${at[2]}" stays cleared on the screen (no close-and-open)`, seenAt, [false, false, false]);
    check(`T${index} …${left} new results left on the screen`, (await fresh()).length, left);
    check(`T${index} …the server counts ${expect === 'pc' ? left : 3}`, await unread(), expect === 'pc' ? left : 3);
    await c.shot(`remote-ack-${tag}-${index}`);
  }
  // The app reopened (a reload of the page): what was checked here is still checked.
  await openRemote(true);
  check('R9 after the page reloads, nothing checked comes back as new', (await fresh()).filter(title => tapped.includes(title)), []);
  console.log(`  orch/seen requests the page sent: ${calls.length}`);
  await c.shot(`remote-ack-${tag}-reload`);
} finally {
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
  await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await c.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier }).catch(() => {});
  if (orchId) await api('orch/delete', { id: orchId }).catch(() => {});
  socket?.close();
  await c.send('Page.navigate', { url: `${origin}/` }).catch(() => {}); // back to the normal page
  c.close();
}
console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED');
process.exit(results.every(Boolean) ? 0 : 1);
