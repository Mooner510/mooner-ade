// The orchestration mode's shell (docs/ORCHESTRATOR.md): the switch over the sidebar, the first page, making an orchestrator, its
// conversation as part of the screen with each answer as one line, the list's menu, the collapsed rail, and going back and forth without losing
// either screen. It leaves the session as it found it: its own orchestrators are deleted, the mode and the dev folder setting are put back.
// Needs the shared session (its `claude` is the fake: the one-line check sends `e2e-echo`). Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-shell.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
// A covered Chrome window takes no pointer input after a reload; this makes the page count as shown without bringing the window to the front.
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const rows = () => c.ev(`return [...document.querySelectorAll('.orch-list > .folder .folder-name')].map(e => e.textContent)`);
const menu = async (title, entry) => {
  const at = await c.ev(`const row = [...document.querySelectorAll('.orch-list .folder-head')].find(e => e.querySelector('.folder-name')?.textContent === ${JSON.stringify(title)}); if (!row) return null; const r = row.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false;
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at[0], y: at[1], button: 'right', clickCount: 1 }); await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at[0], y: at[1], button: 'right', clickCount: 1 });
  if (!await waitFor(`document.querySelector('[role=menu][aria-label="오케스트레이터 메뉴"]')`, 3000)) return false;
  await c.clickSel('[role=menu][aria-label="오케스트레이터 메뉴"] [role=menuitem]', entry); await sleep(400); return true;
};
const answer = async text => { // a real click: the list takes pointer input
  const at = await c.ev(`const e = [...document.querySelectorAll('.quick [role=option]')].find(x => x.textContent.trim() === ${JSON.stringify(text)}); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(600); return true;
};

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state'), first = (await call('orch/state')).orchestrators.length === 0;
let name = `검증 ${Date.now().toString(36)}`, renamed = `${name} 둘`; const made = [];
try {
  // ---- the switch ----
  await sleep(800); // the page has just been drawn: a click before its handlers are in place is lost
  if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); }
  check('S1 the switch has both screens', await c.ev(`return [...document.querySelectorAll('.mode-switch [role=tab]')].map(e => e.textContent.replace(/^[a-z_]+/, '').replace(/\\d+$/, ''))`), ['ADE', '오케스트레이션']);
  await c.clickSel('.mode-switch [role=tab]', '오케스트레이션');
  check('S2 the orchestration screen opens', await waitFor(`document.querySelector('.orch:not([hidden])')`));
  check('S3 the sidebar lists orchestrators, not projects', await c.ev(`return [document.querySelector('.projects-head strong')?.textContent, getComputedStyle(document.querySelector('.folders[role=tree]')).display, !!document.querySelector('.orch-list')]`), ['오케스트레이터', 'none', true]);
  check('S4 the projects stay mounted under it', await c.ev(`return document.querySelectorAll('.ws-stack > .app').length > 0 || ${JSON.stringify(before.openProjects.length === 0)}`));

  // ---- making one: with none yet, one page that says what the mode does and asks where to work; moving on is the user's click ----
  const ids = new Set((await call('orch/state')).orchestrators.map(item => item.id)), form = first ? '.orch-start' : 'dialog.orch-modal';
  if (first) {
    check('N1 with none yet, the screen is the first page: what the mode does in three steps, then the form', await waitFor(`document.querySelector('.orch-start .orch-new')`, 5000) && await c.ev(`return [document.querySelector('.orch-start h2')?.textContent, document.querySelectorAll('.orch-start .orch-how li').length]`), ['오케스트레이션 시작하기', 3]);
    await sleep(3500);
    check('N1b nothing moves on by itself', await c.ev(`return [!!document.querySelector('.orch-start'), document.querySelector('.orch-start button.primary')?.textContent]`), [true, '시작하기']);
  } else {
    await c.clickSel('.projects-head button', '새 오케스트레이터');
    check('N1 a second one is advised against', await waitFor(`/하나로 충분합니다/.test(document.querySelector('dialog.orch-modal .orch-note')?.textContent ?? '')`, 5000));
  }
  const lists = () => c.ev(`return document.querySelectorAll(${JSON.stringify(form + ' .orch-folder-list')}).length`);
  check('N2 the projects to work in are listed, and only those', await lists(), 1);
  await c.clickSel(`${form} .orch-switch-row input[role=switch]`);
  check('N3 finding projects by itself shows the dev folders it looks in', await waitFor(`document.querySelectorAll(${JSON.stringify(form + ' .orch-folder-list')}).length === 2`, 8000));
  // Off again, unless there is no project to tick: then the dev folders are what it works from.
  if (before.openProjects.length > 0) await c.clickSel(`${form} .orch-switch-row input[role=switch]`);
  if (!first) { await c.clickSel('.orch-new > input'); await c.type(name); }
  await waitFor(`!document.querySelector(${JSON.stringify(form + ' button.primary')})?.disabled`, 8000);
  await c.clickSel(`${form} button.primary`);
  const mine = await (async () => { for (let i = 0; i < 50; i++) { const found = (await call('orch/state')).orchestrators.find(item => !ids.has(item.id)); if (found) return found; await sleep(200); } return null; })();
  if (mine) { made.push(mine.id); if (first) { name = mine.title; renamed = `${name} 둘`; } }
  check('N4 it is listed and selected', await waitFor(`[...document.querySelectorAll('.orch-list .folder.active .folder-name')].some(e => e.textContent === ${JSON.stringify(name)})`, 15000));
  check('N5 its conversation is part of the screen', await waitFor(`document.querySelector('.orch-chat:not([hidden]) .chat-pane[data-embed=orchestrator] textarea')`, 15000));
  check('N6 without tab tools or a resume row', await c.ev(`const p = document.querySelector('.orch-chat:not([hidden]) .chat-pane'); const tools = p.querySelector(':scope > .pane-tools'); return [!tools || getComputedStyle(tools).display === 'none', !!p.querySelector('.chat-resume')]`), [true, false]);
  const home = (await call('orch/state')).homeId;
  check('N7 it lives in no project the user opened, with the access that was chosen', [Boolean(home), (await call('app/state')).openProjects.some(entry => entry.id === home), mine?.config.access], [true, false, before.openProjects.length > 0 ? 'manual' : 'auto']);

  // ---- one line per answer ----
  await c.clickSel('.orch-chat:not([hidden]) textarea');
  await c.type('e2e-echo 첫 문장입니다. 둘째 문장은 펼쳐야 보입니다.'); await c.key('Enter', 'Enter', 0, '\r');
  const answered = await waitFor(`document.querySelector('.orch-chat:not([hidden]) .chat-digest')`, 20000);
  if (!answered && await c.ev(`return /Not logged in/.test(document.querySelector('.orch-chat:not([hidden]) .chat-scroll')?.textContent ?? '')`)) check('T1 the fake `claude` answers (this session runs a real CLI: restart it)', false);
  else {
    check('T1 an answer is one line', await c.ev(`const d = document.querySelector('.orch-chat:not([hidden]) .chat-digest'); return [d?.getAttribute('aria-expanded'), d?.querySelector('.chat-digest-line')?.textContent]`), ['false', 'echo: e2e-echo 첫 문장입니다.']);
    check('T2 and the rest is not on screen', await c.ev(`return /둘째 문장은/.test([...document.querySelectorAll('.orch-chat:not([hidden]) .chat-scroll .chat-turn, .orch-chat:not([hidden]) .chat-scroll .md')].filter(e => !e.closest('.chat-user')).map(e => e.textContent).join(' '))`), false);
    await c.clickSel('.orch-chat:not([hidden]) .chat-digest'); await sleep(400);
    check('T3 the line opens the whole answer', await c.ev(`const s = document.querySelector('.orch-chat:not([hidden]) .chat-scroll'); return [s.querySelector('.chat-digest')?.getAttribute('aria-expanded'), /echo: e2e-echo 첫 문장입니다\\. 둘째 문장은 펼쳐야 보입니다\\./.test(s.textContent)]`), ['true', true]);
  }

  // ---- back and forth ----
  await c.clickSel('.mode-switch [role=tab]', 'ADE'); await sleep(600);
  check('M1 the ADE screen is back', await c.ev(`return [document.querySelector('.orch')?.hidden, getComputedStyle(document.querySelector('.folders[role=tree]')).display, document.querySelector('.projects-head strong')?.textContent]`), [true, 'flex', '프로젝트']);
  await c.clickSel('.mode-switch [role=tab]', '오케스트레이션'); await sleep(600);
  check('M2 the orchestration screen kept its place', await c.ev(`return [!!document.querySelector('.orch:not([hidden]) .orch-chat:not([hidden]) .chat-pane'), document.querySelector('.orch-list .folder.active .folder-name')?.textContent]`), [true, name]);
  if (answered) check('M3 and an opened answer stays open', await c.ev(`return document.querySelector('.orch-chat:not([hidden]) .chat-digest')?.getAttribute('aria-expanded')`), 'true');

  // ---- the list's menu ----
  check('L1 the menu renames', await menu(name, '이름 바꾸기') && await waitFor(`document.querySelector('.quick input')`, 3000));
  await c.ev(`const i = document.querySelector('.quick input'); i.focus(); i.select(); return 1`); await c.type(renamed); await c.key('Enter', 'Enter', 0, '\r');
  check('L2 the new name is listed', await waitFor(`[...document.querySelectorAll('.orch-list .folder-name')].some(e => e.textContent === ${JSON.stringify(renamed)})`, 5000));
  check('L3 the menu archives', await menu(renamed, '보관') && await waitFor(`![...document.querySelectorAll('.orch-list > .folder .folder-name')].some(e => e.textContent === ${JSON.stringify(renamed)}) && document.querySelector('.orch-archived-head')`, 5000));
  await c.clickSel('.orch-archived-head'); await sleep(300);
  const archivedAt = await c.ev(`const row = [...document.querySelectorAll('.orch-archived-row')].find(e => e.querySelector('.folder-name')?.textContent === ${JSON.stringify(renamed)}); if (!row) return null; const b = row.querySelector('.folder-actions button'); b.click(); return 1`);
  check('L4 an archived one can be restored', Boolean(archivedAt) && await waitFor(`document.querySelector('[role=menu][aria-label="오케스트레이터 메뉴"]')`, 3000));
  await c.clickSel('[role=menu][aria-label="오케스트레이터 메뉴"] [role=menuitem]', '보관 해제');
  check('L5 and is listed again with its conversation', await waitFor(`[...document.querySelectorAll('.orch-list > .folder .folder-name')].some(e => e.textContent === ${JSON.stringify(renamed)})`, 5000) && (await c.clickSel('.orch-list .folder-head', renamed), await waitFor(`document.querySelector('.orch-chat:not([hidden]) .chat-pane textarea')`, 10000)));

  // ---- the collapsed rail ----
  await c.clickSel('.projects-head button', '접기'); await sleep(600);
  check('R1 collapsed, the switch is one button', await c.ev(`return [document.querySelectorAll('.mode-switch button').length, document.querySelector('.mode-switch button')?.getAttribute('aria-label'), document.querySelectorAll('.orch-list .rail-item').length > 0]`), [1, 'ADE 모드로', true]);
  await c.clickSel('.projects-head button', '펼치기'); await sleep(500);

  // ---- deleting asks ----
  check('X1 deleting asks first', await menu(renamed, '삭제') && await waitFor(`/지울까요/.test(document.querySelector('.quick')?.textContent ?? '')`, 3000));
  check('X2 cancel keeps it', await answer('취소') && (await rows()).includes(renamed));
  check('X3 confirm removes it', await menu(renamed, '삭제') && await waitFor(`document.querySelector('.quick')`, 3000) && await answer('확인') && await waitFor(`![...document.querySelectorAll('.orch-list .folder-name')].some(e => e.textContent === ${JSON.stringify(renamed)})`, 8000));
  check('X4 its conversation went with it', mine ? (await call('orch/state')).orchestrators.some(item => item.id === mine.id) : null, false);
} finally {
  // Leave the shared session as it was: nothing of this run, the mode and the dev folder setting of before.
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  await c.ev(`document.querySelector('.quick-backdrop')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1`).catch(() => {});
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]')) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1500);
  const now = await call('app/state');
  if (now.settings && JSON.stringify(now.settings.orchestration) !== JSON.stringify(before.settings?.orchestration)) {
    const settings = { ...now.settings, appMode: before.settings?.appMode ?? 'ade' };
    if (before.settings?.orchestration === undefined) delete settings.orchestration; else settings.orchestration = before.settings.orchestration;
    await call('app/state', { state: { openProjects: now.openProjects, activeProjectId: now.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  await c.shot('orchestration-shell').catch(() => {});
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
