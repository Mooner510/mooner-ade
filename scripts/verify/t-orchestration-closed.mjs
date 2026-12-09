// Finished work out of sight, removed on purpose (the real server, nothing answered by the page): `orch/task/remove` (one, all, an open one refused, the reports
// going with the task), the keep time (`config.tasks.keepDays`, saved and read back), and a task the server opens again (a follow-up within the day) coming back
// from the folded "끝난 작업" to the list. The ledger is seeded as t-orchestration-sidebar.mjs does; the session is left as found.
// Usage: VERIFY_TAB=<name> [CLOSED_SHOTS=<folder>] node scripts/verify/t-orchestration-closed.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); let body = null; try { body = JSON.parse(text); } catch {} return { status: r.status, body };`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `e.textContent.includes(${JSON.stringify(words)})` : 'true'}); if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]`);
  if (!at) return false; await c.click(...at); await sleep(500); return true;
};
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const SHOTS = process.env.CLOSED_SHOTS ?? '';
const shot = async name => { await sleep(400); const r = await c.send('Page.captureScreenshot', { format: 'png' }); if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); };
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state').then(r => r.body);
const name = `끝난 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [TA, TB, TC, TO, TR, RA, RB] = Array.from({ length: 7 }, id);
const FOLDER = join(dirname(e.repo), `closed-${Date.now().toString(36)}`);
let orchId = '', ledgerFile = '', reportsDir = '';
// The mode and the orchestrator in front, then its one topic open on its 작업 tab; after a restart the page loads again, so it is done again.
const openTopic = async (tab = '작업') => {
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${Date.now() + 5000}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.orch-nav.topic')`, 15000);
  await clickIn('.orch-nav.topic'); await waitFor(`document.querySelector('.tp-view')`, 10000); await clickIn('.tp-tabs [role=tab]', tab);
};
const ledgerNow = () => JSON.parse(readFileSync(ledgerFile, 'utf8'));
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const created = (await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] })).body;
  orchId = created.id; made.push(orchId);
  ledgerFile = join(e.data, 'orchestration', 'o', orchId, 'ledger.json'); reportsDir = join(e.data, 'orchestration', 'o', orchId, 'reports');
  mkdirSync(dirname(ledgerFile), { recursive: true });
  const now = Date.now(), H = 3600_000;
  const task = (tid, title, status, more = {}) => ({ id: tid, title, status, steps: [], runnerIds: [], reportIds: [], createdAt: now - 5 * H, updatedAt: now - H, topicId: 'ui', ...more });
  const report = (rid, tid, title) => ({ id: rid, taskId: tid, title, updatedAt: now - H, createdAt: now - H, blocks: [] });
  const seed = (extra = {}) => writeFileSync(ledgerFile, JSON.stringify({ rev: 0, asks: [], runners: [], reports: [report(RA, TA, '구현 보고서'), report(RB, TB, '병합 보고서')],
    tasks: [task(TA, '구현', 'done', { summary: '구현했어요.', closedAt: now - 2 * H, updatedAt: now - 2 * H }), task(TB, '병합', 'done', { summary: '병합했어요.', closedAt: now - 3 * H, updatedAt: now - 3 * H }),
      task(TC, '정리', 'done', { summary: '정리했어요.', closedAt: now - 4 * H, updatedAt: now - 4 * H }), task(TO, '검토', 'active')], ...extra }));
  seed();
  for (const rid of [RA, RB]) { mkdirSync(join(reportsDir, rid), { recursive: true }); writeFileSync(join(reportsDir, rid, 'report.json'), JSON.stringify({ id: rid, title: rid, blocks: [] })); }
  restart();
  const board = async () => (await call('orch/board', { id: orchId })).body;
  check('R1 the server reads the four tasks back', (await board()).tasks?.length === 4);

  // the screen: the three closed ones are one folded line; nothing of them is a card
  await openTopic();
  check('U2 the finished ones are one folded line (3), not open', await c.ev(`const f = document.querySelector('.tp-closed .tp-tg-fold'); return [f?.getAttribute('aria-expanded'), f?.querySelector('b')?.textContent, document.querySelectorAll('.tp-closed .tp-tr').length]`), ['false', '3', 0]);
  await shot('real-folded');

  // removing: one, the reports go with it
  const one = await call('orch/task/remove', { id: orchId, tasks: [TA] });
  check('R2 one closed task is removed and named back', [one.status, one.body?.removed], [200, [TA]]);
  const after = ledgerNow();
  check('R3 the task and its report are gone from the ledger, the other two stay', [after.tasks.map(t => t.id).sort(), after.reports.map(r => r.id)], [[TB, TC, TO].sort(), [RB]]);
  check('R4 the report folder is removed from disk, the other stays', [existsSync(join(reportsDir, RA)), existsSync(join(reportsDir, RB))], [false, true]);
  const open = await call('orch/task/remove', { id: orchId, tasks: [TO] });
  check('R5 an open task is refused (409) and stays', [open.status, ledgerNow().tasks.some(t => t.id === TO)], [409, true]);
  const mixed = await call('orch/task/remove', { id: orchId, tasks: [TB, TO] });
  check('R6 a list holding an open one removes nothing', [mixed.status, ledgerNow().tasks.length], [409, 3]);
  const bad = await call('orch/task/remove', { id: orchId });
  check('R7 no task named and not "closed" is refused (400)', bad.status, 400);

  // the screen follows the removal
  check('U3 the screen shows two finished ones after the removal', await waitFor(`document.querySelector('.tp-closed .tp-tg-fold b')?.textContent === '2'`, 10000));
  await shot('real-after-one');

  // removing all that are closed
  const all = await call('orch/task/remove', { id: orchId, closed: true });
  check('R8 "closed" removes every closed task, never the open one', [all.status, [...(all.body?.removed ?? [])].sort(), ledgerNow().tasks.map(t => t.id), ledgerNow().reports.length], [200, [TB, TC].sort(), [TO], 0]);
  check('R9 the report folder of the last one is gone too', existsSync(join(reportsDir, RB)), false);
  check('U4 the folded place disappears from the screen', await waitFor(`!document.querySelector('.tp-closed')`, 10000));
  await shot('real-after-all');

  // the keep time: saved by the orchestrator's own choice and read back; out of range is refused or clamped, never stored as given
  const saved = await call('orch/config/set', { id: orchId, config: { tasks: { keepDays: 7 } } });
  check('K1 the keep time 7 days is saved on the orchestrator', [saved.status, saved.body?.config?.tasks?.keepDays, saved.body?.effective?.tasks?.keepDays], [200, 7, 7]);
  const state = (await call('orch/state')).body, mine = (state.orchestrators ?? []).find(item => item.id === orchId);
  check('K2 it reads back after the server answers the state again', mine?.config?.tasks?.keepDays, 7);
  restart(); await c.waitFor(`!!document.querySelector('.mode-switch')`, 90000);
  const again = (await call('orch/state')).body.orchestrators.find(item => item.id === orchId);
  check('K3 and after a restart', again?.config?.tasks?.keepDays, 7);
  const wide = await call('orch/config/set', { id: orchId, config: { tasks: { keepDays: 99 } } });
  check('K4 99 days is not stored as given (the server clamps to 30 or refuses)', wide.status !== 200 || wide.body?.config?.tasks?.keepDays <= 30, true);
  const reset = await call('orch/config/set', { id: orchId, config: { tasks: null } });
  check('K5 following the app-wide default again (3 days)', [reset.status, reset.body?.effective?.tasks?.keepDays], [200, 3]);

  // a task the server opens again: back from the folded place to the list
  seed({ rev: 1 }); writeFileSync(ledgerFile, JSON.stringify({ ...ledgerNow(), reports: [] }));
  restart(); await c.waitFor(`!!document.querySelector('.mode-switch')`, 90000); await openTopic();
  check('T1 closed, the task is in the folded place and not among the live ones', await waitFor(`document.querySelector('.tp-closed') && ![...document.querySelectorAll('.tp-tg-g:not(.tp-closed) .tp-j-name')].some(e => e.textContent.includes('구현'))`, 10000));
  const reopened = ledgerNow(); const t = reopened.tasks.find(x => x.id === TA); t.status = 'active'; delete t.closedAt; delete t.summary; writeFileSync(ledgerFile, JSON.stringify(reopened));
  restart(); await c.waitFor(`!!document.querySelector('.mode-switch')`, 90000); await openTopic();
  check('T2 opened again by the server, it is back among the live ones and the folded place holds two', await waitFor(`[...document.querySelectorAll('.tp-tg-g:not(.tp-closed) .tp-j-name')].some(e => e.textContent.includes('구현')) && document.querySelector('.tp-closed .tp-tg-fold b')?.textContent === '2'`, 10000));
  await shot('real-reopened');
} finally {
  if (orchId) await c.ev(`localStorage.removeItem('ade.orch.seen.${orchId}'); return 1`).catch(() => {});
  for (const oid of made) await call('orch/delete', { id: oid }).catch(() => {});
  rmSync(FOLDER, { recursive: true, force: true, maxRetries: 5 });
  if (((before?.settings?.appMode) ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
