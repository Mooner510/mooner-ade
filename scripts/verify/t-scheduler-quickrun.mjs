// Quick run (docs/SCHEDULER.md "빠른 실행"): placing a Command's button from its page (top bar, status bar, sidebar, chat composer, pane header,
// the board, a floating widget), running it from each, a service toggled from the top bar, the button's menu, moving, folding and resizing a
// widget, a board tile's size, the command palette, and a phone-width window that shows the board only. It deletes its Commands at the end.
// Needs the shared session with a project open (a chat and a terminal pane in it). Usage: VERIFY_TAB=<name> node scripts/verify/t-scheduler-quickrun.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const tag = `빠른 ${Date.now().toString(36)}`, ONCE = `${tag} 인사`, SERVICE = `${tag} 서버`;
const runs = async id => (await call('sched/runs', { id })).runs ?? [];
const mine = async id => ((await call('sched/placements')).placements ?? []).filter(item => item.ref === id);
// The test's own widget: a session may float others too.
const W = `.quick-widget[aria-label="${ONCE} 위젯"]`;
const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(`${scope} .quick-run`)})].find(e => e.getClientRects().length && (e.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(name)}))`;
const clickEl = async expr => { const at = await c.ev(`const e = ${expr}; if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`); if (!at) throw new Error(`no element: ${expr}`); await c.click(...at); };

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
await c.ev(`localStorage.removeItem('ade.sched.widgetsHidden')`); // widgets hidden on this device would hide the one under test
const once = (await call('sched/command/upsert', { command: { kind: 'shell', name: ONCE, shell: { source: 'inline', script: 'echo quick hello' }, once: { concurrent: true, cooldownSec: 0 } } })).command;
const service = (await call('sched/command/upsert', { command: { kind: 'service', name: SERVICE, service: { source: 'inline', script: 'echo serving; sleep 120', multi: false, on: { confirm: false }, off: { confirm: false } } } })).command;
try {
  await sleep(800);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await c.clickSel('.projects-head button', '펼치기'); await sleep(300); }
  // ---- placing from the Command's page ----
  await c.clickSel('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  await c.clickSel('.sched-list-row', ONCE);
  await c.clickSel('.sched-tabs [role=tab]', '버튼 위치');
  check('A1 its page lists the places', await waitFor(`document.querySelectorAll('.quick-places button').length === 7`));
  for (const where of ['상단 바', '상태 바', '사이드바', '채팅 입력부', 'pane 머리', '버튼 보드', '떠 있는 위젯']) { await c.clickSel('.quick-places button', where); await sleep(250); }
  check('A2 each pick is pressed and stored', await waitFor(`[...document.querySelectorAll('.quick-places button')].every(e => e.getAttribute('aria-pressed') === 'true')`) && (await mine(once.id)).map(item => item.where).sort(), ['board', 'composer', 'pane', 'sidebar', 'status', 'top', 'widget']);
  await c.shot('quick-1-places');
  await call('sched/placement/upsert', { placement: { kind: 'command', ref: service.id, where: 'top' } });

  // ---- the ADE screen: every place shows it ----
  await c.clickSel('.mode-switch [role=tab][aria-label="ADE"]');
  await waitFor(`document.querySelector('main.app:not([hidden]) .bar-tools')`);
  check('B1 the top bar has both buttons', await waitFor(`${button('.quick-top', ONCE)} && ${button('.quick-top', SERVICE)}`));
  check('B2 the status bar, the sidebar and the widget have it', await waitFor(`${button('.quick-status', ONCE)} && ${button('.quick-sidebar', ONCE)} && document.querySelector('${W}')`));
  check('B3 a chat composer and a pane header have it', await waitFor(`${button('.chat-foot .quick-composer', ONCE)} && ${button('.pane-actions .quick-pane', ONCE)}`));
  await c.shot('quick-2-placed');
  const before = (await runs(once.id)).length;
  await clickEl(button('.quick-top', ONCE));
  check('R1 the top bar runs it', await waitFor(`true`, 10) && await (async () => { for (let i = 0; i < 30; i++) { const list = await runs(once.id); if (list.length > before && list[0].status === 'done') return true; await sleep(300); } return false; })());
  for (const scope of ['.quick-status', '.quick-sidebar', '.chat-foot .quick-composer', '.pane-actions .quick-pane']) await clickEl(button(scope, ONCE)).then(() => sleep(500));
  check('R2 so do the status bar, sidebar, composer and pane header', await (async () => { for (let i = 0; i < 30; i++) { if ((await runs(once.id)).length >= before + 5) return true; await sleep(300); } return false; })());
  await clickEl(`document.querySelector('${W} .sched-run-btn')`);
  check('R3 and the widget', await (async () => { for (let i = 0; i < 30; i++) { if ((await runs(once.id)).length >= before + 6) return true; await sleep(300); } return false; })());

  // ---- a service from the top bar ----
  await clickEl(button('.quick-top', SERVICE));
  check('V1 the service turns on, the button shows it', await waitFor(`${button('.quick-top', SERVICE)}?.getAttribute('aria-pressed') === 'true'`, 8000));
  await c.shot('quick-3-service-on');
  await clickEl(button('.quick-top', SERVICE));
  check('V2 and off again', await waitFor(`${button('.quick-top', SERVICE)}?.getAttribute('aria-pressed') === 'false'`, 8000));

  // ---- a widget: it opens at the top right; move (kept from the nearest corner, snapped to an edge), fold, resize, hide ----
  const widget = (await mine(once.id)).find(item => item.where === 'widget');
  check('W0 a new widget opens at the top right under the bars', [widget.corner, widget.x >= 16, widget.y >= 96], ['tr', true, true]);
  const head = await c.ev(`const r = document.querySelector('${W} .quick-widget-head').getBoundingClientRect(); return [r.x + 20, r.y + r.height / 2]`);
  await c.drag(head[0], head[1], head[0] - 200, head[1] + 60);
  check('W1 dragging the head moves it and keeps the spot from the top right', await (async () => { for (let i = 0; i < 20; i++) { const now = (await mine(once.id)).find(item => item.id === widget.id); if (now && now.corner === 'tr' && Math.abs(now.x - widget.x - 200) <= 4 && Math.abs(now.y - widget.y - 60) <= 4) return true; await sleep(250); } return false; })());
  const corner = await c.ev(`const r = document.querySelector('${W} .quick-widget-size').getBoundingClientRect(); return [r.x + 7, r.y + 7]`);
  await c.drag(corner[0], corner[1], corner[0] + 80, corner[1] + 40);
  check('W2 the corner resizes it', await (async () => { for (let i = 0; i < 20; i++) { const now = (await mine(once.id)).find(item => item.id === widget.id); if (now && now.w >= widget.w + 76) return true; await sleep(250); } return false; })());
  const head2 = await c.ev(`const r = document.querySelector('${W} .quick-widget-head').getBoundingClientRect(); return [r.x + 20, r.y + r.height / 2, r.x]`);
  const [vw, vh] = await c.ev('return [innerWidth, innerHeight]');
  await c.drag(head2[0], head2[1], head2[0] - head2[2] + 10, vh - 60);
  check('W5 dropped close to the left and bottom edges it snaps to the bottom left', await (async () => { for (let i = 0; i < 20; i++) { const now = (await mine(once.id)).find(item => item.id === widget.id); if (now && now.corner === 'bl' && now.x === 8) return true; await sleep(250); } return false; })());
  await c.send('Emulation.setDeviceMetricsOverride', { width: vw - 300, height: vh - 100, deviceScaleFactor: 1, mobile: false }); await sleep(500);
  check('W6 a smaller window keeps it at that corner', await c.ev(`const r = document.querySelector('${W}').getBoundingClientRect(); return [Math.round(r.x), Math.round(innerHeight - r.bottom) >= 8]`), [8, true]);
  await c.send('Emulation.clearDeviceMetricsOverride'); await sleep(500);
  await c.clickSel(W + ' .quick-widget-head button[aria-label="접기"]');
  check('W3 folded, it is its head with the button', await waitFor(`document.querySelector('${W}[data-folded] .quick-widget-head .quick-run')`) && (await mine(once.id)).find(item => item.id === widget.id)?.folded === true);
  await c.shot('quick-4-widget-folded');
  await c.clickSel(W + ' .quick-widget-head button[aria-label="펼치기"]');
  await c.clickSel(W + ' .quick-widget-head button[aria-label="위젯 숨기기"]');
  check('W7 its X hides it and keeps it placed; the status bar switch says one is hidden', [await waitFor(`!document.querySelector('${W}')`), Boolean((await mine(once.id)).find(item => item.id === widget.id)), await c.ev(`return document.querySelector('.quick-widget-toggle')?.getAttribute('aria-label')`)], [true, true, '위젯 보이기 (1개 숨김)']);
  await c.clickSel('.quick-widget-toggle');
  check('W8 the switch brings it back, and hides every widget when pressed again', [await waitFor(`document.querySelector('${W}')`), await (async () => { await c.clickSel('.quick-widget-toggle'); return waitFor(`!document.querySelector('${W}')`); })()], [true, true]);
  await c.clickSel('.quick-widget-toggle');
  await waitFor(`document.querySelector('${W}')`);

  // ---- the button's menu ----
  const at = await c.ev(`const r = ${button('.quick-top', ONCE)}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at[0], y: at[1], button: 'right', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at[0], y: at[1], button: 'right', clickCount: 1 });
  check('M1 right-click: open it, take it off this place', await waitFor(`/스케줄러에서 열기/.test(document.querySelector('[role=menu][aria-label="빠른 실행 메뉴"]')?.textContent ?? '') && /상단 바에서 빼기/.test(document.querySelector('[role=menu][aria-label="빠른 실행 메뉴"]')?.textContent ?? '')`, 4000));
  await c.shot('quick-5-menu');
  await c.clickSel('[role=menu][aria-label="빠른 실행 메뉴"] [role=menuitem]', '스케줄러에서 열기');
  check('M2 it opens on the scheduler screen', await waitFor(`document.querySelector('.sched-view:not([hidden]) .sched-detail-title h2')?.textContent === ${JSON.stringify(ONCE)}`));

  // ---- the board ----
  await c.clickSel('.sched-list-row', '모든 Command');
  check('D1 the board shows the tile', await waitFor(`[...document.querySelectorAll('.quick-board .quick-tile')].some(e => e.textContent.includes(${JSON.stringify(ONCE)}))`));
  const tile = `[...document.querySelectorAll('.quick-board .quick-tile')].find(e => e.textContent.includes(${JSON.stringify(ONCE)}))`;
  await clickEl(`${tile}.querySelector('button[aria-label="버튼 메뉴"]')`);
  await sleep(200);
  await c.clickSel('[role=menu][aria-label="빠른 실행 메뉴"] [role=menuitem]', '크기');
  await sleep(200);
  await c.clickSel('[role=menu] [role=menuitemradio], [role=menu] [role=menuitem]', '2 x 1');
  check('D2 its size is set from the menu', await waitFor(`${tile}?.style.gridColumn === 'span 2'`) && (await mine(once.id)).find(item => item.where === 'board')?.w === 2);
  const boardBefore = (await runs(once.id)).length;
  await clickEl(`${tile}.querySelector('.sched-run-btn')`);
  check('D3 the tile runs it', await (async () => { for (let i = 0; i < 30; i++) { if ((await runs(once.id)).length > boardBefore) return true; await sleep(300); } return false; })());
  await c.shot('quick-6-board');

  // ---- the command palette ----
  await c.clickSel('.mode-switch [role=tab][aria-label="ADE"]');
  await waitFor(`document.querySelector('main.app:not([hidden]) .palette-button')`);
  await clickEl(`[...document.querySelectorAll('.palette-button')].find(e => e.getClientRects().length)`);
  await sleep(300);
  await c.type(`>${tag}`);
  check('L1 the palette lists the Commands', await waitFor(`[...document.querySelectorAll('[role=option]')].some(e => e.textContent.includes(${JSON.stringify(`Command 실행: ${ONCE}`)})) && [...document.querySelectorAll('[role=option]')].some(e => e.textContent.includes(${JSON.stringify(`Command 켜기: ${SERVICE}`)}))`, 4000));
  await c.shot('quick-7-palette');
  const paletteBefore = (await runs(once.id)).length;
  await c.clickSel('[role=option]', `Command 실행: ${ONCE}`);
  check('L2 picking one runs it', await (async () => { for (let i = 0; i < 30; i++) { if ((await runs(once.id)).length > paletteBefore) return true; await sleep(300); } return false; })());

  // ---- taking one off ----
  await c.clickSel('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  await c.clickSel('.sched-list-row', ONCE);
  await c.clickSel('.sched-tabs [role=tab]', '버튼 위치');
  await waitFor(`document.querySelector('.quick-places button[aria-pressed=true]')`);
  await c.clickSel('.quick-places button', '상단 바');
  check('X1 unpicking a place takes it off', await waitFor(`[...document.querySelectorAll('.quick-places button')].find(e => e.textContent.includes('상단 바'))?.getAttribute('aria-pressed') === 'false'`) && !(await mine(once.id)).some(item => item.where === 'top'));

  // ---- a phone-width window: no bars or widgets, the board on the scheduler screen ----
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 2, mobile: true });
  await sleep(1200);
  check('P1 phone width: no widget, no sidebar buttons', await c.ev(`return [!document.querySelector('.quick-widget'), !document.querySelector('.quick-sidebar')]`), [true, true]);
  await c.clickSel('.sched-detail-head button[aria-label="모든 Command"]').catch(() => {});
  check('P2 the board is there to run from', await waitFor(`[...document.querySelectorAll('.quick-board .quick-tile')].some(e => e.getClientRects().length && e.textContent.includes(${JSON.stringify(ONCE)}))`, 6000));
  await c.shot('quick-8-phone-board');
  await c.send('Emulation.clearDeviceMetricsOverride', {});
  await sleep(600);
  console.log('problems:', c.problems.length ? c.problems.join('\n') : 'none');
  check('Z1 no page errors', c.problems.filter(item => !/favicon/.test(item)).length, 0);
} finally {
  await c.send('Emulation.clearDeviceMetricsOverride', {}).catch(() => {});
  for (const command of (await call('sched/list')).commands ?? []) if (command.name.startsWith(tag)) await call('sched/command/delete', { id: command.id });
  await call('settings/patch', { settings: { appMode } }).catch(() => {});
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
