// A phone-width screen: the top new result's 확인함 checks it (it is not only folded). Seeds an orchestrator with three finished tasks (three work items),
// opens it at 390px with touch, taps 확인함 on each card from the top, and looks at the server's `unread` and the board after every tap.
// RACE=1 holds the board's answers back by 3s and makes the server's state change just before each tap (a slow phone link: the board that was read before the
// tap arrives after the tap's own answer).
// FAIL=1|2 makes the first tap's check request fail once (FAIL=1: the link recovers for the retry) or for good (FAIL=2), and stops after that tap: a result whose
// check did not reach the PC must come back open as a new result (it used to come back folded to a line, looking as if the tap only folded it).
// Usage: VERIFY_OUT=tmp/ade-<name> node scripts/verify/t-orchestration-mobile-ack.mjs   (AFTER=1 names the pictures "after")
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const e = env(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), results = [], tag = (process.env.AFTER ? 'after' : 'before') + (process.env.FAIL ? '-fail' + process.env.FAIL : '');
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const a = await connect(p => p.url.includes('127.0.0.1'));
const call = (action, input = {}) => a.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json();`);
const name = `폰 ${Date.now().toString(36)}`, T = [randomUUID(), randomUUID(), randomUUID()];
let orchId = ''; const extra = [];
const until = async (read, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(250); } return null; };
const fresh = () => a.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .tp-res[data-t=review]:not([data-done])')].map(el => el.querySelector('.tp-res-title')?.textContent)`);
const lines = () => a.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .tp-line')].map(el => el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 40))`);
const FAIL = Number(process.env.FAIL ?? 0), RACE = process.env.RACE === '1';
const unread = () => call('orch/board', { id: orchId }).then(answer => answer.unread.tasks.length);
const tap = async (x, y) => { for (const type of ['touchStart', 'touchEnd']) await a.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x, y }] : [] }); };
try {
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  orchId = orch.id;
  const now = Date.now(), dir = join(e.data, 'orchestration', 'o', orchId);
  mkdirSync(dir, { recursive: true });
  const task = (id, title, closedAt) => ({ id, title, status: 'done', steps: [{ text: '고치기', state: 'done' }], runnerIds: [], reportIds: [], summary: `${title}을 끝냈어요.`, check: ['화면에서 확인'], createdAt: closedAt - 5000, updatedAt: closedAt, closedAt });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0, asks: [], runners: [], reports: [], tasks: [task(T[0], '로그인 버튼 정렬', now - 3000), task(T[1], '결제 화면 조사', now - 2000), task(T[2], '의존성 올리기', now - 1000)] }));
  writeFileSync(join(dir, 'seen.json'), JSON.stringify({ since: now - 86_400_000, reports: {}, tasks: {} }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  await until(async () => (await call('orch/board', { id: orchId })).tasks?.length === 3);
  await a.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${now - 86_400_000}, at: {} })); location.reload(); return 1`).catch(() => {});
  await sleep(3000);
  await a.waitFor(`!!document.querySelector('.mode-switch') || document.body.innerText.includes('최근 프로젝트')`, 60000);
  if (!await a.ev(`return !!document.querySelector('.mode-switch')`)) {
    await a.clickSel('button', '건너뛰기').catch(() => {}); await sleep(300);
    const at = await a.ev(`const el = [...document.querySelectorAll('*')].find(item => item.children.length === 0 && item.textContent.trim() === 'repo' && item.getClientRects().length); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    if (at) await a.click(...at);
  }
  await a.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000);
  if (await a.ev(`return !!document.querySelector('.shell.compact')`)) { await a.clickSel('.projects-head button', '펼치기').catch(() => {}); await sleep(300); }
  await a.clickSel('.mode-switch [role=tab]', '오케스트레이션');
  await a.waitFor(`!!document.querySelector('.orch:not([hidden]) .orch-body') || !!document.querySelector('.orch-card .primary')`, 20000);
  if (!await a.ev(`return !!document.querySelector('.orch:not([hidden]) .orch-body')`)) {
    await a.waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300);
    await a.clickSel('.orch-card .primary'); await a.waitFor(`!!document.querySelector('.orch:not([hidden]) .orch-body')`, 15000);
  }
  await a.waitFor(`!!document.querySelector('.orch-list .folder-head')`, 20000);
  await a.clickSel('.orch-list .folder-head', name); await sleep(1500);
  // Entered at desktop width (the first-run dialog differs on a phone); then the window becomes a phone.
  await a.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1400, deviceScaleFactor: 2, mobile: true });
  await a.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await sleep(1500);
  if (RACE) await a.ev(`const real = window.fetch.bind(window); window.fetch = async (...args) => { const out = await real(...args); if (String(args[0]).includes('orch/board')) await new Promise(r => setTimeout(r, 3000)); return out; }; return 1`);
  if (FAIL) await a.ev(`const real = window.fetch.bind(window); let tries = 0; window.fetch = (...args) => String(args[0]).includes('orch/seen') && ++tries <= ${FAIL === 1 ? 1 : 99} ? Promise.reject(new TypeError('Failed to fetch')) : real(...args); return 1`);
  check('M0 three new results are on the board', (await fresh()).length, 3);
  await a.shot(`mobile-ack-${tag}-0`);
  for (const [index, left] of FAIL === 2 ? [[1, 3]] : [[1, 2], [2, 1], [3, 0]]) {
    // the topmost 확인함 button on the screen
    const at = await a.ev(`const b = [...document.querySelectorAll('.orch:not([hidden]) .tp-res:not([data-done]) .tp-dec-acts .tp-btn.pri')].find(el => el.getClientRects().length); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, b.closest('.tp-res').querySelector('.tp-res-title').textContent]`);
    check(`T${index} a 확인함 button is there`, Boolean(at));
    if (!at) break;
    await a.shot(`mobile-ack-${tag}-${index}-before`);
    if (RACE) { await call('orch/create', { title: `x${index}`, access: 'manual', projects: [] }).then(made => extra.push(made.id)); await sleep(1300); }
    await tap(at[0], at[1]);
    await sleep(FAIL ? 4500 : 2500);
    check(`T${index} "${at[2]}": ${left} new results left on the screen`, await fresh().then(list => list.length), left);
    check(`T${index} …and the server counts ${left}`, await unread(), left);
    check(`T${index} …and the tapped one is ${FAIL === 2 ? 'still shown as a new, open card (the check did not take)' : 'not shown as new again'}`, (await fresh()).includes(at[2]), FAIL === 2);
    console.log('  lines:', JSON.stringify(await lines()));
    await a.shot(`mobile-ack-${tag}-${index}-after`);
  }
} finally {
  await a.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
  await a.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  for (const id of [orchId, ...extra]) if (id) await call('orch/delete', { id }).catch(() => {});
  a.close();
}
console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED');
process.exit(results.every(Boolean) ? 0 : 1);
