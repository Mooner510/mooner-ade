// A development folder (settings → 플러그인 → 개발 폴더 추가): added once through the confirmation, then every edit restarts the plugin
// with no confirmation, an edit under node_modules does not, and turning it off takes it out of the list.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-plugin-dev.mjs <absolute folder of a plugin with id dev-sample and a status "버전 A">
import { connect } from './cdp.mjs'; import { check, eq, getResults, ok, sleep } from './lib.mjs'; import fs from 'node:fs'; import path from 'node:path';
const DIR = process.argv[2];
if (!DIR || !path.isAbsolute(DIR)) throw new Error('개발 폴더의 절대 경로를 주세요.');
const HOST = path.join(DIR, 'host.js'), original = fs.readFileSync(HOST, 'utf8');
const c = await connect(p => p.url.includes('127.0.0.1'));
const clickExact = async (sel, text) => {
  const at = await c.ev(`const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>e.textContent.replace(/\\s+/g,' ').trim().endsWith(${JSON.stringify(text)})&&e.getClientRects().length&&!e.disabled); if(!e) return null; const r=e.getBoundingClientRect(); return [r.x+r.width/2,r.y+r.height/2]`);
  if (!at) throw new Error(`no ${sel} "${text}"`); await c.click(...at);
};
const confirmOpen = `!!document.querySelector('dialog.verify-plugin-confirm[open]')`;
const confirmText = async () => { await c.waitFor(confirmOpen, 15000); return c.ev(`const d=document.querySelector('dialog.verify-plugin-confirm'); return d.textContent`); };
const answer = async accept => { await c.ev(`const b=[...document.querySelectorAll('dialog.verify-plugin-confirm button')]; (${accept}?b.at(-1):b[0]).click(); return 1`); await c.waitFor(`!${confirmOpen}`, 5000); };
const row = `[...document.querySelectorAll('.plugin-row')].find(r=>r.querySelector('.plugin-row-name strong')?.textContent==='개발 시험')`;
const status = () => c.ev(`return document.querySelector('.plugin-status, .plugin-status-line, [class*=status]')?.closest('section, div')?.textContent ?? ''`);
const pageText = () => c.ev(`return document.querySelector('.settings-modal')?.textContent ?? ''`);

await check('dev.open', '설정 → 플러그인 → 설치됨을 연다', async () => {
  await c.ev(`location.reload(); return 1`); await sleep(4000);
  await c.waitFor(`!!document.querySelector('.tour, button[aria-label^="설정"], button.recent-open')`, 20000);
  for (let i = 0; i < 10 && await c.ev(`return !!document.querySelector('.tour')`); i++) { await c.ev(`const b=[...document.querySelectorAll('.tour button')].find(b=>/건너뛰기|다음/.test(b.textContent)); b?.click(); return 1`); await sleep(700); }
  if (!await c.ev(`return !!document.querySelector('button[aria-label^="설정"]')`)) { await c.clickSel('button.recent-open').catch(() => {}); await sleep(2500); }
  await c.ev(`document.querySelector('.changelog[open]:not(.closing)')?.dispatchEvent(new Event('cancel', { cancelable: true })); return 1`); await sleep(500);
  for (let i = 0; i < 4 && !await c.ev(`return !!document.querySelector('.settings-modal')`); i++) { await sleep(1500); await c.ev(`[...document.querySelectorAll('button[aria-label="설정"]')].find(b=>b.getClientRects().length&&b.getBoundingClientRect().width)?.click(); return 1`); await sleep(1500); }
  await c.waitFor(`!!document.querySelector('.settings-modal')`, 5000);
  await sleep(800);
  await c.ev(`[...document.querySelectorAll('.settings-modal button')].find(b=>b.textContent.trim().endsWith('플러그인'))?.click(); return 1`);
  await sleep(800);
  await c.ev(`[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent.trim().startsWith('설치됨'))?.click(); return 1`);
  await c.waitFor(`!!document.querySelector('button[aria-label="개발 폴더 추가"]')`, 10000);
});

await check('dev.add', '개발 폴더 추가: 확인 창 한 번, 목록에 개발 중 태그와 실행 중', async () => {
  // A run left over from before is taken out first.
  if (await c.ev(`return !!${row}`)) { await c.ev(`${row}.querySelector('.plugin-row-switch').click(); return 1`); await c.waitFor(`!${row}`, 10000); }
  await c.ev(`window.prompt = () => ${JSON.stringify(DIR)}; return 1`);
  await c.ev(`document.querySelector('button[aria-label="개발 폴더 추가"]').click(); return 1`);
  // Plugins may still be off in this session: that confirmation comes first.
  let text = await confirmText();
  if (/플러그인 기능을 켤까요/.test(text)) { await answer(true); text = await confirmText(); }
  ok(/확인 없이 다시 실행/.test(text), `dialog: ${text.slice(0, 120)}`);
  await c.shot('dev-1-confirm');
  await answer(true);
  await c.waitFor(`${row}?.textContent.includes('개발 중') && /실행 중/.test(${row}?.textContent)`, 15000);
  await sleep(400); await c.shot('dev-2-list');
});

await check('dev.edit', '파일을 고치면 확인 없이 새 코드로 다시 실행된다', async () => {
  await c.ev(`${row}.click(); return 1`);
  await c.waitFor(`document.querySelector('.settings-modal')?.textContent.includes('버전 A')`, 10000);
  ok((await pageText()).includes('개발 폴더'), 'dev folder line on the detail page');
  await c.shot('dev-3-detail-a');
  fs.writeFileSync(HOST, original.replace('버전 A', '버전 B'));
  await c.waitFor(`document.querySelector('.settings-modal')?.textContent.includes('버전 B')`, 10000);
  ok(!await c.ev(`return ${confirmOpen}`), 'no confirmation for an edit');
  await sleep(400); await c.shot('dev-4-detail-b');
});

await check('dev.skip', 'node_modules 안의 변경은 다시 시작하지 않는다', async () => {
  const before = (await pageText()).match(/시작 [^\s]+ [^\s]+/)?.[0];
  fs.writeFileSync(path.join(DIR, 'node_modules', 'x', 'index.js'), `// ${Date.now()}`);
  await sleep(1500);
  eq((await pageText()).match(/시작 [^\s]+ [^\s]+/)?.[0], before);
});

await check('dev.off', '끄면 목록에서 빠진다', async () => {
  await c.ev(`document.querySelector('input.plugin-master').click(); return 1`);
  await sleep(1500);
  await c.ev(`document.querySelector('.plugin-back')?.click(); return 1`);
  await c.waitFor(`!${row}`, 10000);
  await c.shot('dev-5-off');
});

fs.writeFileSync(HOST, original);
c.close();
const results = getResults(); console.log(JSON.stringify(results, null, 1)); process.exit(results.some(r => !r.ok) ? 1 : 0);
