// What the user checked on one device is checked on every device (docs/ORCHESTRATOR.md "확인하지 않은 것"): two windows with storage of their own (a browser context
// each, like a PC and a phone) open the same orchestrator; a result checked in one is checked in the other, and "모두 읽음" in either clears both.
// Seeds an orchestrator with three finished tasks and two reports the server has not been told were seen (seen.json), restarts the server to read them, and
// puts the pictures in $VERIFY_OUT/shots (A = the first window, B = the second).
// Usage: VERIFY_OUT=tmp/ade-<name> node scripts/verify/t-orchestration-seen-sync.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const e = env(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const a = await connect(p => p.url.includes('127.0.0.1'));
await a.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const call = (c, action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json();`);
const name = `읽음 ${Date.now().toString(36)}`, T = [randomUUID(), randomUUID(), randomUUID()], R = [randomUUID(), randomUUID()];
let orchId = '';
const until = async (read, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(250); } return null; };

// The second window: its own storage (a context of its own), the same server.
const browser = new (await import('./lib.mjs')).WebSocket((await (await fetch(`${e.cdp}/json/version`)).json()).webSocketDebuggerUrl);
await new Promise((resolve, reject) => { browser.once('open', resolve); browser.once('error', reject); });
let seq = 0; const waiting = new Map();
browser.on('message', raw => { const m = JSON.parse(raw); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); } });
const browserSend = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); browser.send(JSON.stringify({ id, method, params })); });
let context = '', b = null;
const enter = async c => { // a fresh session opens on "프로젝트 추가": the sample project is opened, then the orchestration mode and the orchestrator
  await c.waitFor(`!!document.querySelector('.mode-switch') || document.body.innerText.includes('최근 프로젝트')`, 60000);
  if (!await c.ev(`return !!document.querySelector('.mode-switch')`)) {
    await c.clickSel('button', '건너뛰기').catch(() => {}); await sleep(300);
    const at = await c.ev(`const el = [...document.querySelectorAll('*')].find(item => item.children.length === 0 && item.textContent.trim() === 'repo' && item.getClientRects().length); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    if (at) await c.click(...at);
  }
  await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await c.clickSel('.projects-head button', '펼치기').catch(() => {}); await sleep(300); }
  await c.clickSel('.mode-switch [role=tab]', '오케스트레이션');
  // With no orchestrator of its own in this window the mode shows its first page: started from there as it stands, then the seeded one is picked.
  await c.waitFor(`!!document.querySelector('.orch:not([hidden]) .orch-body') || !!document.querySelector('.orch-card .primary')`, 20000);
  if (!await c.ev(`return !!document.querySelector('.orch:not([hidden]) .orch-body')`)) {
    await c.waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300);
    await c.clickSel('.orch-card .primary'); await c.waitFor(`!!document.querySelector('.orch:not([hidden]) .orch-body')`, 15000);
  }
  await c.waitFor(`!!document.querySelector('.orch-list .folder-head')`, 20000);
  await c.clickSel('.orch-list .folder-head', name); await sleep(800);
};
const text = (c, selector) => c.ev(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map(el => el.textContent.replace(/\\s+/g, ' ').trim())`);
const board = c => text(c, '.orch:not([hidden]) .tp-unread');
// The cards that say "새 결과" (one per topic with a result not checked), the same in every version of the screen.
const cards = c => c.ev(`return document.querySelectorAll('.orch:not([hidden]) .tp-blk .tp-bh .tp-state[data-state=fresh]').length`);
const BEFORE = process.env.BEFORE === '1'; // the screen before the change has no 모두 읽음: only what a check in A does to B is looked at
const unread = c => call(c, 'orch/board', { id: orchId }).then(answer => [answer.unread.reports.length, answer.unread.tasks.length]);
try {
  const orch = await call(a, 'orch/create', { title: name, access: 'manual', projects: [] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  orchId = orch.id;
  const now = Date.now(), dir = join(e.data, 'orchestration', 'o', orchId);
  mkdirSync(dir, { recursive: true });
  const task = (id, title, closedAt) => ({ id, title, status: 'done', steps: [{ text: '고치기', state: 'done' }], runnerIds: [], reportIds: [], summary: `${title}을 끝냈어요.`, check: ['화면에서 확인'], createdAt: closedAt - 5000, updatedAt: closedAt, closedAt });
  const head = (id, taskId, title, at) => ({ id, taskId, title, by: { kind: 'orchestrator' }, createdAt: at, updatedAt: at, blocks: 1 });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0, asks: [], runners: [], tasks: [task(T[0], '로그인 버튼 정렬', now - 3000), task(T[1], '결제 화면 조사', now - 2000), task(T[2], '의존성 올리기', now - 1000)], reports: [head(R[0], T[0], '정렬 결과', now - 2500), head(R[1], T[1], '조사 결과', now - 1500)] }));
  writeFileSync(join(dir, 'seen.json'), JSON.stringify({ since: now - 86_400_000, reports: {}, tasks: {} }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  await until(async () => (await call(a, 'orch/board', { id: orchId })).tasks?.length === 3);
  await a.ev('location.reload(); return 1').catch(() => {});
  await sleep(2500);
  context = (await browserSend('Target.createBrowserContext')).browserContextId;
  const target = (await browserSend('Target.createTarget', { url: `${e.origin}/#token=${e.token}`, browserContextId: context })).targetId;
  await sleep(1500);
  b = await connect(p => p.id === target);
  await b.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await b.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  // Both windows were used before the results came (what a PC and a phone that have shown this orchestrator for days have kept): each knows only its own checks.
  for (const c of [a, b]) await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${now - 86_400_000}, at: {} })); return 1`);
  for (const c of [a, b]) { await c.ev('location.reload(); return 1').catch(() => {}); }
  await sleep(3000);
  for (const [label, c] of [['A', a], ['B', b]]) await enter(c).catch(async cause => { console.log('%s:', label, await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 300) ?? document.body.innerText.slice(0, 300)`), JSON.stringify(await call(c, 'orch/state'))?.slice(0, 600)); await c.shot(`seen-${label}-stuck`); throw cause; });
  if (BEFORE) {
    await until(async () => (await cards(a)) === 3 && (await cards(b)) === 3);
    console.log('cards', await cards(a), await cards(b)); await a.shot('seen-before-A0');
    await a.clickSel('.orch:not([hidden]) .tp-btn', '확인하고 치우기'); await sleep(1500);
    check('X0 before: A shows 2 new results, B (nothing sent from it) still shows 3', [await cards(a), await cards(b)], [2, 2]);
    await a.shot('seen-before-A'); await b.shot('seen-before-B');
    throw new Error('BEFORE run: stopped here');
  }
  check('S1 the server counts three new results and two unread reports for every window', await unread(a), [2, 3]);
  check('A1 window A shows the numbers and the 모두 읽음 button', await until(async () => (await board(a)).some(line => line.includes('새 결과 3') && line.includes('읽지 않은 보고서 2') && line.includes('모두 읽음'))), true);
  check('B1 window B, with storage of its own, shows the same', await until(async () => (await board(b)).some(line => line.includes('새 결과 3') && line.includes('읽지 않은 보고서 2'))), true);
  await a.shot('seen-A-before');
  // A result checked in window A (확인하고 치우기) is checked in window B, which sent nothing.
  await a.clickSel('.orch:not([hidden]) .tp-btn', '확인하고 치우기'); await sleep(600);
  check('X1 a result checked in A is checked in B', [await cards(a), await until(async () => (await cards(b)) === 2 ? 2 : null)], [2, 2]);
  check('X2 …and on the server', await unread(b), [2, 2]);
  await b.shot('seen-B-after-A-checked-one');
  // 모두 읽음 in window B clears window A.
  await b.clickSel('.orch:not([hidden]) .tp-unread .tp-all', '모두 읽음'); await sleep(600);
  check('X3 모두 읽음 in B: nothing is new on the server', await unread(b), [0, 0]);
  check('X4 …and in A, which sent nothing', await until(async () => (await board(a)).length === 0), true);
  check('X5 the sidebar of A shows no count for the orchestrator', await a.ev(`const row = [...document.querySelectorAll('.orch-list .folder-head')].find(el => el.textContent.includes(${JSON.stringify(name)})); return !row?.querySelector('.orch-unread-count, .orch-fresh-dot')`));
  await a.shot('seen-A-after-B-all-read');
  await b.shot('seen-B-after-all-read');
  // A reload of either window (storage and all) shows the same: nothing comes back.
  await a.ev('location.reload(); return 1').catch(() => {}); await sleep(2500); await enter(a);
  check('R1 after a reload nothing is new again', await board(a), []);
} finally {
  if (orchId) await call(a, 'orch/delete', { id: orchId }).catch(() => {});
  if (context) await browserSend('Target.disposeBrowserContext', { browserContextId: context }).catch(() => {});
  browser.close(); b?.close(); a.close();
}
console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED');
process.exit(results.every(Boolean) ? 0 : 1);
