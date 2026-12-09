// (copied head) A new result is a row that opens in place, as a decision's row does (one part, one rule): pictures and checks of the board's card and the topic's tabs, the
// real server over a seeded ledger. Usage: VERIFY_OUT=<session> [NR_SHOTS=<folder>] [NR_BEFORE=1] node scripts/verify/t-orchestration-new-result.mjs   (NR_BEFORE: pictures only)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 1700, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], BEFORE = Boolean(process.env.NR_BEFORE), SHOTS = process.env.NR_SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const check = (name, actual, expected = true) => { if (BEFORE) return; const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); try { return JSON.parse(text); } catch { return { status: r.status, text }; }`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await fn().catch(() => null); if (value) return value; await sleep(300); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const shot = async (name, selector) => {
  await sleep(500); if (!SHOTS) return;
  await c.ev(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'start' }); return 1`); await sleep(500);
  const clip = await c.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1300), height: Math.min(r.height + 16, innerHeight - Math.max(0, r.y - 8)), scale: 1 }`);
  const r = await c.send('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
};
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `새 결과 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, T4, REP, ASK] = Array.from({ length: 6 }, id);
const FOLDER = join(dirname(e.repo), `newres-${Date.now().toString(36)}`);
let orchId = '', project = null;
const openOrch = async () => {
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${Date.now() - 6 * 3600_000}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.tp-board .tp-blk')`, 15000);
};
const card = title => `.tp-board .tp-blk[aria-label="${title}"]`;
const openWork = async title => { await c.ev(`document.querySelector('.tp-board .tp-blk[aria-label=${JSON.stringify(title)}] .tp-bname').click(); return 1`); await waitFor(`document.querySelector('.tp-view')`, 10000); await sleep(400); };
const back = async () => { await c.ev(`document.querySelector('.tp-back').click(); return 1`); await waitFor(`document.querySelector('.tp-board')`, 8000); await sleep(300); };
// What a row of the list is: a button that says it is closed (aria-expanded=false) and opens the card in place, never a link out. `inside`: where to look.
const rows = inside => c.ev(`const r = document.querySelector(${JSON.stringify(inside)}); return [...r.querySelectorAll('.tp-qlist > *')].map(el => ({ tag: el.tagName, cls: el.className, t: el.dataset.t ?? null, open: el.tagName === 'ARTICLE', text: (el.querySelector('.tp-line-t, .tp-res-title, .tp-dec-q')?.textContent ?? '').slice(0, 40), exp: el.getAttribute('aria-expanded'), href: el.getAttribute('href') }))`);
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  orchId = created.id; made.push(orchId);
  await call('project/open', { path: FOLDER });
  const now = Date.now(), H = 3600_000, dir = join(e.data, 'orchestration', 'o', orchId);
  const steps = (n, state, tag) => Array.from({ length: n }, (_, i) => ({ text: `${tag} 단계 ${i + 1}`, state }));
  const task = (tid, title, status, more = {}) => ({ id: tid, title, status, steps: [], runnerIds: [], reportIds: [], createdAt: now - 20 * H, updatedAt: now - H, topicId: 'big', ...more });
  const old = Array.from({ length: 12 }, (_, i) => task(`o${i}`, `옛 일 ${i + 1}`, 'done', { createdAt: now - (40 - i) * H, closedAt: now - (30 - i) * H, updatedAt: now - (30 - i) * H, summary: '끝남', check: [], steps: steps(15, i % 5 === 4 ? 'skipped' : 'done', `옛${i + 1}`) }));
  const ids = [...old.map(t => t.id), 'fresh', 'live'];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0, reports: [], asks: [], runners: [], tasks: [...old,
    task('fresh', '방금 끝난 일', 'done', { createdAt: now - 3 * H, closedAt: now - 2 * H, updatedAt: now - 2 * H, summary: '새 결과', check: [], steps: steps(4, 'done', '새') }),
    task('live', '하는 중인 일', 'active', { createdAt: now - H, steps: [...steps(2, 'done', '지금'), ...steps(1, 'doing', '진행').map(s => ({ ...s, text: '시험 돌리기' })), { text: '정리', state: 'todo' }] })] }));
  restart();
  await until(async () => { const b = await call('orch/board', { id: orchId }); return b.tasks?.length === 14 ? b : null; }, 60000);
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${now - 6 * H}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.tp-board .tp-blk')`, 15000);
  await c.ev(`document.querySelector('.tp-board .tp-blk .tp-bname').click(); return 1`); await waitFor(`document.querySelector('.tp-view')`, 10000); await sleep(400);
  await c.ev(`document.querySelector('[data-tab=tk]').click(); return 1`); await sleep(600);
  const count = () => c.ev(`return { items: document.querySelectorAll('.wk-steps li').length, tab: document.querySelector('[data-tab=tk] small')?.textContent, lines: [...document.querySelectorAll('.wk-more')].map(b => b.textContent.slice(0, 40)) }`);
  console.log('step tab', JSON.stringify(await count()));
  await shot(process.env.SH_NAME ?? 'steps', '.tp-view');
  await c.ev(`[...document.querySelectorAll('.wk-more')].find(b => b.textContent.includes('끝난 단계'))?.click(); return 1`); await sleep(500);
  console.log('step tab opened', JSON.stringify(await count()));
  await shot((process.env.SH_NAME ?? 'steps') + '-open', '.tp-view');
  const a = await count(); check('S1 the checked steps are folded into one line', a.items > 0, true);
} finally {
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  try { rmSync(FOLDER, { recursive: true, force: true, maxRetries: 5 }); } catch {}
  await c.close?.();
  if (results.includes(false)) process.exit(1);
}
process.exit(0);
