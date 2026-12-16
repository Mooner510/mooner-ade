// A built-in plugin's downloaded copy in the isolated session (docs/PLUGINS.md "내장 플러그인"): nothing is fetched; a copy of the scheduler with a higher
// version is dropped into the session's builtin-updates folder, and the plugin's page shows it waiting, running ("지금 적용"), and gone ("되돌리기").
// Usage: VERIFY_OUT=<session> node scripts/verify/t-builtin-updates.mjs   (a session with this checkout as its source: session.mjs new …)
import { connect, env } from './cdp.mjs'; import { check, eq, ok, sleep } from './lib.mjs'; import fs from 'node:fs'; import path from 'node:path';
const c = await connect(p => p.url.includes('127.0.0.1'));
const seed = path.resolve(import.meta.dirname, '../../apps/desktop/builtin-plugins/scheduler');
const store = path.join(env().data, 'verify-plugins', 'builtin-updates', 'scheduler');
const seedVersion = JSON.parse(fs.readFileSync(path.join(seed, 'plugin.json'), 'utf8')).version;
// A version no earlier run used: a copy that was reverted is remembered as bad for as long as the session's server runs.
const newer = seedVersion.replace(/\d+$/, () => String(Math.floor(Date.now() / 1000) % 1_000_000 + 1));
fs.rmSync(store, { recursive: true, force: true });
const clickText = async (sel, text) => {
  const at = await c.ev(`const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>e.textContent.replace(/\\s+/g,' ').trim().includes(${JSON.stringify(text)})&&e.getClientRects().length&&!e.disabled); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2]`);
  if (!at) throw new Error(`no ${sel} "${text}"`); await c.click(...at);
};
// A new session opens the first-run setup dialog (themes, fonts) and then the tour: both are skipped.
const skipTour = async () => {
  for (let i = 0; i < 4 && await c.ev(`return !!document.querySelector('.setup')`); i++) { await c.ev(`[...document.querySelectorAll('.setup button')].find(b=>b.textContent.trim()==='건너뛰기')?.click(); return 1`); await sleep(900); }
  for (let i = 0; i < 10 && await c.ev(`return !!document.querySelector('.tour')`); i++) {
    const skip = await c.ev(`return [...document.querySelectorAll('.tour button')].some(b=>b.textContent.trim()==='건너뛰기')`);
    if (skip) await clickText('.tour button', '건너뛰기'); else await c.ev(`const b=[...document.querySelectorAll('.tour button')].find(b=>/다음/.test(b.textContent)); b?.click(); return 1`);
    await sleep(900);
  }
};
// The page of the built-in scheduler, from a fresh load of the window.
const openPage = async () => {
  await c.ev(`location.reload(); return 1`); await sleep(4000);
  await c.waitFor(`!!document.querySelector('.setup, .tour, button[aria-label^="설정"], button.recent-open')`, 20000);
  for (let i = 0; i < 4 && await c.ev(`return !!document.querySelector('.changelog[open]:not(.closing)')`); i++) { await c.ev(`document.querySelector('.changelog').dispatchEvent(new Event('cancel', { cancelable: true })); return 1`); await sleep(600); }
  await skipTour();
  if (!await c.ev(`return !!document.querySelector('button[aria-label^="설정"]')`)) { await c.clickSel('button.recent-open').catch(() => {}); await sleep(2500); }
  await c.waitFor(`!!document.querySelector('button[aria-label^="설정"]')`, 20000);
  await c.ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='알겠어요')?.click(); return 1`);
  for (let i = 0; i < 4 && !await c.ev(`return [...document.querySelectorAll('.settings-nav button')].some(b=>/플러그인$/.test(b.textContent.trim()))`); i++) { await c.clickSel('button[aria-label^="설정"]'); await sleep(2000); }
  await clickText('.settings-nav button', '플러그인');
  await c.waitFor(`!!document.querySelector('.plugin-row')`, 10000);
  await clickText('.plugin-row', '스케줄러');
  await c.waitFor(`!!document.querySelector('.plugin-detail, .plugin-guide, .plugin-detail-head, h3')`, 10000);
  await sleep(800);
};
const update = () => c.ev(`const s=document.querySelector('.plugin-builtin-update'); return s ? { rows: [...s.querySelectorAll('.plugin-builtin-update-row')].map(r => ({ text: r.querySelector('span').textContent.trim(), button: r.querySelector('button')?.textContent.trim().replace(/^refresh/, '') ?? null })), width: Math.round(s.getBoundingClientRect().width), overflow: s.scrollWidth > s.clientWidth + 1 } : null`);
const version = () => c.ev(`return (document.querySelector('.plugin-version')?.textContent ?? '').trim()`);
const copyInto = v => {
  const target = path.join(store, v); fs.mkdirSync(target, { recursive: true }); fs.cpSync(seed, target, { recursive: true });
  const file = path.join(target, 'plugin.json'); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), version: v }, null, 2));
  // As scripts/build-builtin-plugins.mjs makes a zip: the shared files the plugin imports from `../` come along and the imports point at them.
  for (const name of fs.readdirSync(target).filter(name => name.endsWith('.mjs'))) {
    const at = path.join(target, name), text = fs.readFileSync(at, 'utf8');
    fs.writeFileSync(at, text.replace(/(['"])\.\.\/([\w.-]+\.mjs)\1/g, (_, quote, shared) => { fs.copyFileSync(path.join(seed, '..', shared), path.join(target, shared)); return `${quote}./${shared}${quote}`; }));
  }
};

await check('bu.none', '받은 복사본이 없으면 업데이트 줄이 없다', async () => {
  await openPage();
  eq(await update(), null);
  await c.shot('bu-1-none');
});
await check('bu.waiting', `높은 판(${newer})이 생기면 "다음 앱 시작 때 적용" 줄과 "지금 적용"이 보인다`, async () => {
  copyInto(newer);
  await openPage();
  const shown = await update();
  ok(shown && shown.rows.length === 1, '업데이트 줄 하나');
  ok(shown.rows[0].text.includes(`v${newer}`) && shown.rows[0].text.includes('다음 앱 시작'), shown.rows[0].text);
  eq(shown.rows[0].button, '지금 적용');
  ok(!shown.overflow, '줄이 넘치지 않는다');
  await c.shot('bu-2-waiting');
});
await check('bu.apply', '"지금 적용"을 누르면 새 판으로 다시 시작하고 "앱 안 버전으로 되돌리기"가 보인다', async () => {
  await clickText('.plugin-builtin-update button', '지금 적용');
  await c.waitFor(`!!document.querySelector('.plugin-builtin-update') && /되돌리기/.test(document.querySelector('.plugin-builtin-update').textContent)`, 15000);
  const shown = await update();
  eq(shown.rows.length, 1);
  ok(shown.rows[0].text.includes(`v${seedVersion}`) && shown.rows[0].text.includes(`v${newer}`), shown.rows[0].text);
  eq(shown.rows[0].button, '앱 안 버전으로 되돌리기');
  eq(await version(), `v${newer}`);
  await c.shot('bu-3-running');
});
await check('bu.narrow', '좁은 폭(420px)에서도 문장이 줄바꿈되고 버튼이 잘리거나 밖으로 나가지 않는다', async () => {
  await c.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });
  try {
    await sleep(900);
    const box = await c.ev(`const s=document.querySelector('.plugin-builtin-update'); if(!s) return null; const b=s.querySelector('button').getBoundingClientRect(), r=s.getBoundingClientRect(); return { sectionRight: Math.round(r.right), buttonRight: Math.round(b.right), buttonLeft: Math.round(b.left), buttonHeight: Math.round(b.height), buttonWidth: Math.round(b.width), view: innerWidth, overflowX: s.scrollWidth > s.clientWidth + 1 }`);
    ok(box, '업데이트 줄이 있다');
    await c.shot('bu-3-narrow');
    ok(box.buttonRight <= box.sectionRight + 1 && box.buttonLeft >= 0 && !box.overflowX, JSON.stringify(box));
    return JSON.stringify(box);
  } finally { await c.send('Emulation.clearDeviceMetricsOverride'); await sleep(500); }
});
await check('bu.revert', '"되돌리기"를 누르면 앱 안 판으로 돌아가고 줄이 사라진다', async () => {
  await clickText('.plugin-builtin-update button', '되돌리기');
  await c.waitFor(`!document.querySelector('.plugin-builtin-update')`, 15000);
  eq(await version(), `v${seedVersion}`);
  await c.shot('bu-4-reverted');
});
await check('bu.bad', '되돌린 판은 다시 "받음"으로 보이지 않는다(나쁨으로 기록)', async () => {
  await openPage();
  eq(await update(), null);
  const state = JSON.parse(fs.readFileSync(path.join(env().data, 'verify-plugins', 'builtin-updates', 'state.json'), 'utf8'));
  ok(state.bad.scheduler.includes(newer), JSON.stringify(state.bad));
});
process.exit(0);
