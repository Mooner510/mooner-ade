// A plugin's patch notes in the isolated session: the market row's folding "변경 내역", the installed plugin's own notes (the changelog.json in its package),
// and the update case (the versions the installed copy has not seen open first). Fixture notes only; the fake Hub is driven through /__test/*.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-plugin-notes.mjs   (needs a running verify session: node scripts/verify/session.mjs up)
import { connect, env } from './cdp.mjs'; import { check, eq, getResults, ok, sleep } from './lib.mjs'; import { writeFileSync } from 'node:fs'; import { join } from 'node:path'; import { S } from './lib.mjs';
const hub = env().hub, c = await connect(p => p.url.includes('127.0.0.1'));
const test = (path, body = {}) => fetch(`${hub}/__test/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const clickExact = async (sel, text) => {
  const at = await c.ev(`const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>e.textContent.replace(/\\s+/g,' ').trim().endsWith(${JSON.stringify(text)})&&e.getClientRects().length&&!e.disabled); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return [r.x+r.width/2,r.y+r.height/2]`);
  if (!at) throw new Error(`no ${sel} "${text}"`); await c.click(...at);
};
const confirmText = async () => { await c.waitFor(`!!document.querySelector('dialog.verify-plugin-confirm[open]')`, 15000); return c.ev(`const d=document.querySelector('dialog.verify-plugin-confirm'); return {title:d.querySelector('h2').textContent, body:d.querySelector('pre').textContent}`); };
const answer = async accept => { await c.ev(`const b=[...document.querySelectorAll('dialog.verify-plugin-confirm button')]; (${accept}?b.at(-1):b[0]).click(); return 1`); await c.waitFor(`!document.querySelector('dialog.verify-plugin-confirm[open]')`, 15000); };
const tab = async label => { const at = await c.ev(`const e=[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent.trim().startsWith(${JSON.stringify(label)})); if(!e) return null; const r=e.getBoundingClientRect(); return [r.x+r.width/2,r.y+r.height/2]`); if (!at) throw new Error(`no tab ${label}`); await c.click(...at); };
const section = label => clickExact('.settings-nav button', label);
const marketTab = `[...document.querySelectorAll('[role=tab]')].some(b=>b.textContent.startsWith('마켓'))`;
const row = name => `[...document.querySelectorAll('.plugin-market-row')].find(r=>r.querySelector('.plugin-row-name strong')?.textContent===${JSON.stringify(name)})`;
const note = (version, date, items) => ({ version, date, items });
// The notes: a list of versions (one selected) and the selected version's pane. In the market they are in a dialog, on the plugin page inline.
const DLG = 'dialog.plugin-notes-dialog[open]';
const rail = (root = DLG) => c.ev(`return [...document.querySelectorAll('${root} .plugin-notes-rail [role=tab]')].map(b=>[b.querySelector('strong').textContent, b.getAttribute('aria-selected')==='true'])`);
const pane = (root = DLG) => c.ev(`const p=document.querySelector('${root} .plugin-notes-pane'); return [p.querySelector('header strong').textContent, [...p.querySelectorAll('.plugin-notes-kind')].map(e=>e.textContent)]`);
const closeDialog = async () => { await c.ev(`document.querySelector('${DLG} > header button').click(); return 1`); await c.waitFor(`!document.querySelector('${DLG}')`, 5000); };
const tag = Date.now().toString(36).slice(-4), ID = `notes-${tag}`, BARE = `bare-${tag}`, D = `노트 데모 ${tag}`, B = `노트 없음 ${tag}`; // new ids every run: the fake Hub and the installed plugins outlive a run
const NOTES_1 = [note('1.0.0', '2026-11-20', [{ kind: '신규 기능', title: '첫 기능', text: '처음 나온 기능이에요.' }]), note('0.9.0', '2026-11-01', [{ kind: '개선', title: '다듬었어요', text: '속도를 다듬었어요.' }])];
const NOTES_2 = [note('1.1.0', '2026-12-01', [{ kind: '버그 수정', title: '멈춤을 고쳤어요', text: '가끔 멈추던 문제를 고쳤어요.' }, { kind: '신규 기능', title: '새 버튼', text: '새 버튼이 생겼어요.' }]), ...NOTES_1];
const skipTour = async () => {
  for (let i = 0; i < 10 && await c.ev(`return !!document.querySelector('.tour')`); i++) {
    const skip = await c.ev(`return [...document.querySelectorAll('.tour button')].some(b=>b.textContent.trim()==='건너뛰기')`);
    if (skip) await clickExact('.tour button', '건너뛰기'); else await c.ev(`const b=[...document.querySelectorAll('.tour button')].find(b=>/다음/.test(b.textContent)); b?.click(); return 1`);
    await sleep(900);
  }
};
await check('notes.open', '설정 → 플러그인을 연다', async () => {
  await c.ev(`location.reload(); return 1`); await sleep(4000); await c.shot("notes-0-reloaded"); // a page left open by an earlier run keeps its own state; a hidden tab draws a frame only for a screenshot
  await c.waitFor(`!!document.querySelector('.tour, button[aria-label^="설정"], button.recent-open')`, 20000);
  // A session that runs a newer version than it last saw opens the 변경 내역 window over everything.
  for (let i = 0; i < 4 && await c.ev(`return !!document.querySelector('.changelog[open]:not(.closing)')`); i++) { await c.ev(`document.querySelector('.changelog').dispatchEvent(new Event('cancel', { cancelable: true })); return 1`); await sleep(400); }
  await skipTour();
  if (!await c.ev(`return !!document.querySelector('button[aria-label^="설정"]')`)) {
    for (let i = 0; i < 5 && !await c.ev(`return !!document.querySelector('button[aria-label^="설정"]')`); i++) { await sleep(1000); await c.clickSel('button.recent-open').catch(() => {}); await sleep(2500); }
    await c.waitFor(`!!document.querySelector('button[aria-label^="설정"]')`, 20000);
  }
  await c.ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='알겠어요')?.click(); return 1`);
  const navOpen = `[...document.querySelectorAll('button')].some(b=>/플러그인$/.test(b.textContent.trim()))`;
  for (let i = 0; i < 4 && !await c.ev(`return ${navOpen}`); i++) {
    await c.ev(`document.querySelector('.changelog[open]:not(.closing)')?.dispatchEvent(new Event('cancel', { cancelable: true })); return 1`); await sleep(500);
    await c.clickSel('button[aria-label^="설정"]'); await sleep(2000);
  }
  await c.waitFor(navOpen, 10000);
  await section('플러그인');
  await c.waitFor(`!!document.querySelector('button[aria-label="플러그인 업데이트 방식"]')`, 10000);
});
await check('notes.market', '마켓 줄에 변경 내역이 접혀 있고, 펼치면 최신 버전이 열린다. 노트가 없는 플러그인은 버튼이 없다', async () => {
  await test('publish', { id: ID, version: '1.0.0', name: D, description: '패치노트가 있는 플러그인', notes: NOTES_1 });
  await test('publish', { id: BARE, version: '0.1.0', name: B, description: '패치노트가 없는 플러그인' });
  // The session may already be signed in (an earlier run): the market tab is there then.
  if (!await c.ev(`return ${marketTab}`)) {
    await test('state', { approval: 'manual' });
    await section('정보'); await clickExact('button', 'Hub 로그인');
    await c.waitFor(`/BCDF-GHJK/.test(document.querySelector('.settings-body')?.textContent||'')`, 10000);
    await test('state', { approve: true });
    await c.waitFor(`document.querySelector('.settings-body')?.textContent.includes('시험 계정')`, 15000);
    await section('플러그인');
  }
  await c.waitFor(marketTab); await tab('마켓');
  await c.clickSel('button[aria-label="목록 새로고침"]');
  await c.waitFor(`!!${row(D)} && !!${row(B)}`, 15000);
  ok(await c.ev(`return !!${row(D)}?.querySelector('.plugin-market-notes-toggle')`), 'toggle on the plugin with notes');
  ok(!await c.ev(`return !!${row(B)}?.querySelector('.plugin-market-notes-toggle')`), 'no toggle without notes');
  ok(!await c.ev(`return !!document.querySelector('${DLG}')`), 'no dialog at first');
  await c.ev(`${row(D)}.querySelector('.plugin-market-notes-toggle').click(); return 1`);
  await c.waitFor(`!!document.querySelector('${DLG} .plugin-notes')`, 5000);
  eq(await rail(), [['v1.0.0', true], ['v0.9.0', false]]);
  eq(await pane(), ['v1.0.0', ['신규 기능']]);
  // One at a time: picking the other version swaps the pane and closes nothing else.
  await c.ev(`[...document.querySelectorAll('${DLG} .plugin-notes-rail [role=tab]')][1].click(); return 1`);
  eq(await rail(), [['v1.0.0', false], ['v0.9.0', true]]);
  eq(await pane(), ['v0.9.0', ['개선']]);
  await sleep(500); await c.shot('notes-1-market');
  await closeDialog();
});
await check('notes.installed', '설치하면 상세 페이지의 변경 내역이 패키지 안의 changelog.json에서 나온다', async () => {
  await c.ev(`${row(D)}.querySelector('button.primary').click(); return 1`);
  await confirmText(); await answer(true);
  await c.waitFor(`${row(D)}?.textContent.includes('설치됨')`, 20000);
  await tab('설치한 플러그인'); await c.waitFor(`!!document.querySelector('.plugin-row[aria-label="${D} 열기"]')`, 15000);
  await c.clickSel(`.plugin-row[aria-label="${D} 열기"]`);
  await c.waitFor(`!!document.querySelector('.plugin-detail-head')`);
  await c.waitFor(`[...document.querySelectorAll('.plugin-section h4')].some(h=>h.textContent.trim()==='변경 내역')`, 5000);
  const versions = await c.ev(`return [...document.querySelectorAll('.plugin-notes-rail [role=tab]')].map(b=>[b.querySelector('strong').textContent, b.getAttribute('aria-selected')==='true'])`);
  eq(versions, [['v1.0.0', true], ['v0.9.0', false]]);
  ok(await c.ev(`return document.querySelector('.plugin-notes-pane header').textContent.includes('지금 버전')`), 'the installed version is tagged');
  const kinds = await c.ev(`return [...document.querySelectorAll('.plugin-notes-items > li')].map(li=>li.querySelector('.plugin-notes-kind').textContent)`);
  eq(kinds, ['신규 기능']);
  await c.shot('notes-2-detail');
  await c.clickSel('button.plugin-back');
});
await check('notes.update', '새 버전이 있으면 마켓 줄이 새 소식을 알리고 새 버전만 먼저 열려 있다. 상세에서도 같다', async () => {
  await test('publish', { id: ID, version: '1.1.0', name: D, description: '패치노트가 있는 플러그인', notes: NOTES_2 });
  await tab('마켓'); await c.clickSel('button[aria-label="목록 새로고침"]');
  await c.waitFor(`${row(D)}?.textContent.includes('새 소식 1')`, 15000);
  await c.ev(`${row(D)}.querySelector('.plugin-market-notes-toggle').click(); return 1`);
  await c.waitFor(`!!document.querySelector('${DLG} .plugin-notes')`, 5000);
  const state = await c.ev(`return [...document.querySelectorAll('${DLG} .plugin-notes-rail [role=tab]')].map(b=>[b.querySelector('strong').textContent, b.getAttribute('aria-selected')==='true', b.hasAttribute('data-new')])`);
  eq(state, [['v1.1.0', true, true], ['v1.0.0', false, false], ['v0.9.0', false, false]]);
  eq(await pane(), ['v1.1.0', ['신규 기능', '버그 수정']]);
  await sleep(500); await c.shot('notes-3-market-update');
  await closeDialog();
  await tab('설치한 플러그인'); await c.clickSel(`.plugin-row[aria-label="${D} 열기"]`);
  await c.waitFor(`[...document.querySelectorAll('.plugin-section h4')].some(h=>h.textContent.trim()==='변경 내역')`, 5000);
  const detail = await c.ev(`return [...document.querySelectorAll('.plugin-notes-rail [role=tab]')].map(b=>[b.querySelector('strong').textContent, b.getAttribute('aria-selected')==='true'])`);
  eq(detail, [['v1.1.0', true], ['v1.0.0', false], ['v0.9.0', false]]);
  await c.shot('notes-4-detail-update');
  await c.clickSel('button.plugin-back');
});
await check('notes.unsafe', '글은 텍스트로만 그려진다', async () => {
  await test('publish', { id: ID, version: '1.1.0', name: D, description: '패치노트가 있는 플러그인', notes: [note('1.1.0', '2026-12-01', [{ kind: '개선', title: '<img src=x onerror=alert(1)>', text: '<b>굵게</b>' }])] });
  await tab('마켓'); await c.clickSel('button[aria-label="목록 새로고침"]'); await sleep(4000);
  await c.waitFor(`!!${row(D)}?.querySelector('.plugin-market-notes-toggle')`, 10000);
  await c.ev(`${row(D)}.querySelector('.plugin-market-notes-toggle').click(); return 1`);
  await c.waitFor(`!!document.querySelector('${DLG} .plugin-notes')`, 5000);
  const html = await c.ev(`return document.querySelector('${DLG} .plugin-notes').innerHTML`);
  ok(!/<img/.test(html) && html.includes('&lt;b&gt;'), html);
  await closeDialog();
});
console.log('problems', JSON.stringify(c.problems));
writeFileSync(join(S, 'results-plugin-notes.json'), JSON.stringify(getResults(), null, 1));
c.close();
process.exit(getResults().every(r => r.ok) && !c.problems.length ? 0 : 1);
