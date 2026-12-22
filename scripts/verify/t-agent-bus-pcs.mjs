// The other PCs on the agent bus' settings page (docs/AGENT_BUS.md "설정 화면의 PC 목록"), with made-up PCs from the session's `peers.json` (plugins.mjs):
// a row in every state it can be in, that a button acts at once and shows in the row, that saving the form leaves the PCs alone, and that nothing runs over
// on a narrow window. The session's own setting of the PCs is made of these names only and is cleared at the end.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-agent-bus-pcs.mjs   (shots in <session>/shots/bus-pcs-*.png)
import { connect, env } from './cdp.mjs'; import { check as run, eq, getResults, ok, sleep } from './lib.mjs'; import fs from 'node:fs'; import path from 'node:path';
// Each step needs the one before: the first failure ends the run instead of waiting every later step out.
const check = async (...step) => { if (getResults().every(item => item.ok)) await run(...step); };
const c = await connect(p => p.url.includes('127.0.0.1')), file = path.join(env().data, 'verify-plugins', 'peers.json');
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });
const set = value => fs.writeFileSync(file, JSON.stringify(value));
const at = (sel, text, within = '') => c.ev(`const root=${within ? `[...document.querySelectorAll('.plugin-items > li')].find(li=>li.querySelector('strong')?.textContent===${JSON.stringify(within)})` : 'document'}; const e=[...(root?.querySelectorAll(${JSON.stringify(sel)})??[])].find(e=>e.textContent.replace(/\\s+/g,' ').trim().endsWith(${JSON.stringify(text)})&&e.getClientRects().length&&!e.disabled); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2]`);
const press = async (sel, text, within) => { const point = await at(sel, text, within); if (!point) throw new Error(`no ${sel} "${text}" ${within ?? ''}`); await c.click(...point); };
const rows = () => c.ev(`return [...document.querySelectorAll('.plugin-items > li')].map(li=>({ name: li.querySelector('strong').textContent, tag: li.querySelector('.plugin-tag')?.textContent, detail: li.querySelector('small')?.textContent, buttons: [...li.querySelectorAll('button')].map(b=>b.textContent.trim()) }))`);
const row = async name => (await rows()).find(item => item.name === name);
const tagged = async (name, tag) => { for (let i = 0; i < 60; i++) { const found = await row(name); if (found?.tag === tag) return found; await sleep(200); } throw new Error(`${name}: ${JSON.stringify(await row(name))}, expected ${tag}`); };
const LONG = 'DESKTOP-WITH-A-VERY-LONG-HOST-NAME-01234';
const pcs = [
  { id: 'h:good', name: 'DESKTOP-8FG8NE7', scope: 'peer' }, { id: 'h:offthere', name: 'OFFICE-PC', scope: 'peer' }, { id: 'h:silent', name: LONG, scope: 'peer' }, { id: 'h:older', name: 'OLD-PC', scope: 'peer' }, { id: 'h:window', name: 'LAPTOP', scope: 'control' }
];
const links = [...pcs.slice(0, 4).map(pc => ({ id: pc.id, name: pc.name, state: 'open', reason: '' })), { id: 'h:ended', name: 'HOME-PC', state: 'ended', reason: '그 PC에서 이 기기의 접속을 허용하지 않습니다. 다시 페어링하세요.' }, { id: 'h:trying', name: 'STUDIO', state: 'connecting', reason: '' }];
const answers = { 'h:offthere': 'REMOTE_OFF', 'h:silent': 'hang', 'h:older': 'old' };

try {
  set({ pcs, links, answers });
  await check('pcs.open', '설정 → 플러그인 → 에이전트 버스에 PC 목록이 나온다', async () => {
    await c.ev(`location.reload(); return 1`); await sleep(3500);
    await c.waitFor(`!!document.querySelector('.setup, .tour, button[aria-label^="설정"], button.recent-open')`, 20000);
    for (let i = 0; i < 4 && await c.ev(`return !!document.querySelector('.changelog[open]:not(.closing)')`); i++) { await c.ev(`document.querySelector('.changelog').dispatchEvent(new Event('cancel', { cancelable: true })); return 1`); await sleep(600); }
    if (!await c.ev(`return !!document.querySelector('button[aria-label^="설정"]')`)) { await c.clickSel('button.recent-open').catch(() => {}); await sleep(2500); }
    for (let i = 0; i < 4 && !await at('.settings-nav button', '플러그인'); i++) { await c.clickSel('button[aria-label^="설정"]'); await sleep(1500); }
    await press('.settings-nav button', '플러그인');
    await c.waitFor(`!!document.querySelector('.plugin-row')`, 10000);
    if (!await at('.plugin-row strong, .plugin-row b, .plugin-row span', '에이전트 버스')) { await c.ev(`[...document.querySelectorAll('.settings-modal [role="tab"], .settings-modal button')].find(b=>/^내장/.test(b.textContent.trim()))?.click(); return 1`); await sleep(500); }
    await c.ev(`[...document.querySelectorAll('.plugin-row')].find(e=>e.textContent.includes('에이전트 버스')).click(); return 1`);
    await c.waitFor(`document.querySelectorAll('.plugin-items > li').length >= 7`, 15000);
  });
  await check('pcs.states', '연결 상태와 막힌 이유가 PC마다 한 줄로 나온다', async () => {
    eq((await tagged('DESKTOP-8FG8NE7', '사용 가능')).buttons, ['연결 확인', '끄기']);
    ok(/그 PC의 설정/.test((await tagged('OFFICE-PC', '그 PC에서 꺼짐')).detail));
    await tagged('OLD-PC', '사용 가능');
    eq((await tagged('LAPTOP', '꺼짐')).buttons, ['메시지 연결 켜기', '켜기']);
    ok((await tagged('HOME-PC', '연결 끊김')).buttons.includes('다시 연결'));
    await tagged('STUDIO', '연결 중');
    await tagged(LONG, '응답 없음');
    await c.ev(`document.querySelector('.plugin-list-group').scrollIntoView({block:'start'}); return 1`); await sleep(400);
    await c.shot('bus-pcs-1-states');
  });
  await check('pcs.buttons', '끄기와 켜기는 저장 없이 바로 적용되고, 양식을 저장해도 PC 상태는 그대로다', async () => {
    await press('button', '끄기', 'DESKTOP-8FG8NE7');
    eq((await tagged('DESKTOP-8FG8NE7', '꺼짐')).buttons, ['켜기']);
    await sleep(500); await press('.plugin-actions button', '저장'); await sleep(1500);
    await tagged('DESKTOP-8FG8NE7', '꺼짐');
    await press('button', '켜기', 'DESKTOP-8FG8NE7');
    await tagged('DESKTOP-8FG8NE7', '사용 가능');
    await sleep(500); await press('button', '다시 연결', 'HOME-PC'); await sleep(800);
    await press('button', '메시지 연결 켜기', 'LAPTOP'); await sleep(800);
    eq(await c.ev(`const r = await fetch('/api/verify/plugins/peerCalls', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); return await r.json()`), [{ op: 'retry', id: 'ended' }, { op: 'keep', id: 'window' }]);
    await c.ev(`document.querySelector('.plugin-list-group').scrollIntoView({block:'start'}); return 1`); await sleep(400);
    await c.shot('bus-pcs-2-after');
  });
  await check('pcs.follow', '그 PC에서 켜면 연결 확인 한 번으로 상태가 바뀐다', async () => {
    set({ pcs, links, answers: { ...answers, 'h:offthere': 'ok' } }); await sleep(600);
    await press('button', '연결 확인', 'OFFICE-PC');
    await tagged('OFFICE-PC', '사용 가능');
  });
  await check('pcs.narrow', '좁은 폭(420px)에서도 글과 버튼이 잘리지 않는다', async () => {
    await c.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });
    try {
      await sleep(900); await c.ev(`document.querySelector('.plugin-list-group')?.scrollIntoView({block:'start'}); return 1`); await sleep(400);
      await c.shot('bus-pcs-3-narrow');
      const bad = await c.ev(`return [...document.querySelectorAll('.plugin-items > li')].map(li=>{ const r=li.getBoundingClientRect(), t=li.querySelector('.plugin-item-text').getBoundingClientRect(); return { name: li.querySelector('strong').textContent, text: Math.round(t.width), over: [...li.querySelectorAll('button')].some(b=>b.getBoundingClientRect().right>r.right+1)||li.scrollWidth>li.clientWidth+1 }; }).filter(x=>x.over||x.text<150)`);
      eq(bad, []);
    } finally { await c.send('Emulation.clearDeviceMetricsOverride'); await sleep(300); }
  });
} finally {
  // Not connected any more: every made-up PC can be taken off the list, so the shared session is left as it was.
  set({ pcs: [], links: [] }); await sleep(1500);
  for (let i = 0; i < 12 && await at('button', '목록에서 지우기'); i++) { await press('button', '목록에서 지우기'); await sleep(900); }
  console.log('남은 PC 행', (await rows().catch(() => [])).length);
  fs.rmSync(file, { force: true });
}
process.exit(0);
