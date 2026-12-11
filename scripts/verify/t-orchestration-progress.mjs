// The 진행판 of a piece of work (web orchestration/Progress.tsx) on a ledger that is already in the session (a copy of a real one: no AI is called).
// Opens the orchestration screen, opens the work named, and saves its 내용 and 단계 tabs as pictures. PROGRESS_STEP=open: only gets past the first screens.
// Usage: VERIFY_OUT=<session> PROGRESS_TOPIC="<work title>" PROGRESS_NAME=<prefix> [PROGRESS_W=1280] [PROGRESS_H=1500] node scripts/verify/t-orchestration-progress.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TOPIC = process.env.PROGRESS_TOPIC ?? '', NAME = process.env.PROGRESS_NAME ?? 'progress', W = Number(process.env.PROGRESS_W ?? 1280), H = Number(process.env.PROGRESS_H ?? 1500);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const tryClick = async (selector, words) => { try { await c.clickSel(selector, words); await sleep(500); return true; } catch { return false; } };
const texts = selector => c.ev(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map(e => e.textContent.trim().replace(/\s+/g, ' '))`);
await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await sleep(2500);
// The first screens of a fresh session: the welcome dialog (twice), then the recent project.
for (let i = 0; i < 3 && !(await has('.mode-switch')); i++) { await tryClick('button', '건너뛰기'); await tryClick('button', 'repo'); await sleep(600); }
await c.waitFor(`!!document.querySelector('.mode-switch')`, 30000);
if (!(await has('.orch-dash'))) { const tabs = await c.ev(`return [...document.querySelectorAll('.mode-switch [role=tab], .mode-switch button')].map(b => b.textContent.trim())`); console.log('mode tabs', JSON.stringify(tabs)); await c.ev(`const b = [...document.querySelectorAll('.mode-switch [role=tab], .mode-switch button')][1]; b?.click(); return 1`); await sleep(1500); }
if (TOPIC && !(await has('.tp-view'))) {
  const opened = await c.ev(`const el = [...document.querySelectorAll('button, [role=button], a, h3, h4')].filter(e => e.getClientRects().length && e.textContent.includes(${JSON.stringify(TOPIC)})).sort((a, b) => a.textContent.length - b.textContent.length)[0]; if (!el) return null; el.click(); return el.className || el.tagName`);
  console.log('opened by', opened); await sleep(1500);
}
// A view narrowed to one task of the work: back to the whole work (its 전체 button).
await c.ev(`document.querySelector('.tp-view .tp-tasks button')?.click(); return 1`); await sleep(800);
console.log('view', await has('.tp-view'), 'strip', await texts('.pg-cell'));
if (await has('.tp-view')) {
  for (const [tab, label] of [['ov', 'content'], ['tk', 'steps']]) {
    await c.ev(`document.querySelector('.tp-view [data-tab="${tab}"]')?.click(); return 1`); await sleep(2500);
    console.log(label, 'nodes', (await texts('.pg-node')).length, 'pictures', await c.ev(`return [...document.querySelectorAll('.pg-chain img')].filter(i => i.naturalWidth > 0).length`));
    await c.shot(`${NAME}-${label}`);
  }
} else await c.shot(`${NAME}-where`);
// PROGRESS_ANSWER=<option label>: answer the open card from this screen and read the cells again (the answer must reach the ledger).
if (process.env.PROGRESS_ANSWER) {
  console.log('answered', await c.ev(`const b = [...document.querySelectorAll(".tp-view button, .tp-view [role=button], .tp-view label, .tp-view li")].filter(e => e.getClientRects().length).sort((x, y) => x.textContent.length - y.textContent.length).find(e => e.textContent.includes(${JSON.stringify(process.env.PROGRESS_ANSWER)})); b?.click(); return !!b`));
  await sleep(3000); console.log('strip after', await texts('.pg-cell')); await c.shot(`${NAME}-answered`);
}
if (c.problems.length) console.log('problems', c.problems.slice(0, 5));
c.close();
