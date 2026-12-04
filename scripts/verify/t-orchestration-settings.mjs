// The orchestration mode's settings (docs/ORCHESTRATOR.md, "설정"): the app-wide defaults in the settings window (its "오케스트레이션" section) and
// one orchestrator's own choices in the dialog its row's menu opens. Every control is used as a user would (clicks, typed numbers), and what
// was saved is read back from the server.
// The folder dialog is the PC's own (the session's server would open it on this Mac), so the page's desktop bridge is stood in for the two
// clicks that pick a folder, and taken away again.
// It leaves the session as it found it: its orchestrator and folders are removed, the mode and the settings are put back.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-settings.mjs
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
// A covered Chrome window takes no pointer input after a reload; this makes the page count as shown without bringing the window to the front.
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const q = JSON.stringify;
// A settings row by its title, inside one page (`scope`: the settings window or the orchestrator's dialog).
const ROW = `const rowOf = (scope, title) => [...(document.querySelector(scope)?.querySelectorAll('.setting-row') ?? [])].find(row => row.querySelector(':scope > div > strong')?.textContent === title);`;
const centreOf = expr => c.ev(`${ROW} const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
const press = async expr => { const at = await centreOf(expr); if (!at) return false; await c.click(...at); await sleep(350); return true; };
const titles = scope => c.ev(`return [...document.querySelector(${q(scope)}).querySelectorAll('.setting-row > div > strong')].map(e => e.textContent)`);
const groups = scope => c.ev(`return [...document.querySelector(${q(scope)}).querySelectorAll('.setting-group')].map(e => e.textContent)`);
const flip = (scope, label) => press(`document.querySelector(${q(scope)}).querySelector('input[role=switch][aria-label=${q(label)}]')`);
// Typed like a user: the box is focused, what is in it is replaced.
const typeIn = async (scope, label, text) => {
  if (!await c.ev(`const el = document.querySelector(${q(scope)})?.querySelector('input[aria-label=${q(label)}]'); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); return true`)) return false;
  await c.type(text); await sleep(300); return true;
};
const leave = () => c.ev(`document.activeElement?.blur(); return 1`).then(() => sleep(300));
const valueOf = (scope, label) => c.ev(`return document.querySelector(${q(scope)})?.querySelector('input[aria-label=${q(label)}]')?.value ?? null`);
const choose = async (scope, title, option) => {
  if (!await press(`rowOf(${q(scope)}, ${q(title)})?.querySelector('.dropdown summary')`)) return false;
  return press(`[...document.querySelectorAll('.dropdown[open] > div button')].find(b => b.textContent.includes(${q(option)}))`);
};
// The folder the next "add" picks, as the desktop app's own dialog would return it.
const withFolder = async (folder, run) => { await c.ev(`window.adeDesktop = { pickFolder: async () => ${q(folder)} }; return 1`); try { return await run(); } finally { await c.ev(`delete window.adeDesktop; return 1`); } };

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const stamp = Date.now().toString(36), name = `설정 ${stamp}`, made = [];
const BASE = realpathSync(dirname(e.repo)), FOLDER = join(BASE, `set-${stamp}`), SECOND = join(BASE, `set2-${stamp}`);
const saved = async () => (await call('app/state')).settings?.orchestration ?? {};
const config = async id => (await call('orch/state')).orchestrators.find(item => item.id === id)?.config;
const DIALOG = 'dialog.orch-config';
try {
  await sleep(800); await expand();
  for (const folder of [FOLDER, SECOND]) mkdirSync(folder, { recursive: true });
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${q(orch)}`);
  made.push(orch.id);
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body') || [...document.querySelectorAll('.orch-card h2')].some(e => e.textContent === '오케스트레이션 시작하기')`, 10000);
  // With an orchestrator there already, the mode opens on its screen (the first page is only for making the first one).
  check('G-1 an orchestrator made elsewhere opens on its screen, not on the first page', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 8000));
  // What the checks below compare with.
  const start = await saved();

  // ---- the settings window ----
  // The mode's own way in: the button beside "새 오케스트레이터" opens the settings window at this section.
  await c.clickSel('.projects-head button[aria-label="설정"]');
  check('G0 the sidebar\'s settings button opens the window at the section', await waitFor(`document.querySelector('.settings-nav button[aria-pressed=true]')`, 15000) && await c.ev(`return document.querySelector('.settings-nav button[aria-pressed=true]').textContent.includes('오케스트레이션')`));
  check('G1 the settings window lists the section after 채팅', await waitFor(`document.querySelector('.settings-nav')`, 15000) && await c.ev(`const words = el => { const copy = el.cloneNode(true); copy.querySelectorAll('.icon, i').forEach(icon => icon.remove()); return copy.textContent.trim(); }; const all = [...document.querySelectorAll('.settings-nav button')].map(words), at = all.indexOf('채팅'); return all.slice(at, at + 2)`), ['채팅', '오케스트레이션']);
  await press(`[...document.querySelectorAll('.settings-nav button')].find(b => b.textContent.includes('오케스트레이션'))`);
  const S = 'dialog[open]';
  check('G2 its parts, the often wanted first: alerts, finishing, the models, the runners, the dev folders, credit, and compacting folded away', await waitFor(`[...document.querySelectorAll('dialog[open] .setting-group')].some(e => e.textContent === '추가 사용과 API 키')`, 8000) && await groups(S), ['알림', '마무리', '새 오케스트레이터의 모델', '러너의 기본 모델', '러너', '개발 폴더', '추가 사용과 API 키', '대화 요약']);
  check('G2b compacting is under 고급 옵션, folded', await c.ev(`const d = [...document.querySelectorAll('dialog[open] .setting-advanced')].find(e => e.textContent.includes('대화 요약')); return [!!d, d?.open]`), [true, false]);
  check('G2c numbers say their unit beside the box', await c.ev(`${ROW} return ['동시에 일하는 러너', '쉬는 러너 정리', '멈춤으로 보는 시간'].map(title => rowOf('dialog[open]', title)?.querySelector('.orch-set-num small')?.textContent)`), ['개', '일 뒤', '분']);
  check('G2d a Claude model is picked by name', await c.ev(`${ROW} return [...rowOf('dialog[open]', '모델')?.querySelectorAll('.dropdown') ?? []].length`), 1);
  if (!results.at(-1)) { await c.shot('orchestration-settings-fail'); console.log('screen', await c.ev(`return document.querySelector('dialog[open]')?.innerText.slice(0, 600)`)); throw new Error('the section is not shown'); }
  await c.shot('orchestration-settings');

  await typeIn(S, '동시에 일하는 러너', '6');
  check('G3 a typed number in range is saved', await until(async () => (await saved()).runners?.maxActive === 6) && (await saved()).runners, { maxActive: 6, keepDays: start.runners?.keepDays ?? 7 });
  await typeIn(S, '동시에 일하는 러너', '99');
  await sleep(700);
  check('G4 one out of range is not, and the box goes back when it is left', [(await saved()).runners.maxActive, await valueOf(S, '동시에 일하는 러너'), await leave().then(() => valueOf(S, '동시에 일하는 러너'))], [6, '99', '6']);

  await press(`[...document.querySelectorAll('dialog[open] .setting-advanced')].find(e => e.textContent.includes('대화 요약'))?.querySelector('summary')`);
  await flip(S, '자동 요약');
  check('G5 auto compact off is a window of 0, and its size has nothing to ask', await until(async () => (await saved()).compact?.window === 0) && (await titles(S)).includes('요약하는 크기'), false);
  await flip(S, '자동 요약');
  check('G6 on again it is the default window, shown in thousands of tokens', await until(async () => (await saved()).compact?.window === 388000) && await valueOf(S, '요약하는 크기'), '388');
  await typeIn(S, '요약하는 크기', '500');
  check('G7 the window is typed in thousands', await until(async () => (await saved()).compact?.window === 500000), true);
  await flip(S, '쉬는 동안 요약');
  check('G8 idle compacting has its own switch', await until(async () => (await saved()).compact?.idle === false) && (await saved()).compact, { window: 500000, idle: false });

  await choose(S, '작업을 마치면', 'PR까지');
  check('G9 finishing with a pull request asks for its base branch', await until(async () => (await saved()).commit?.policy === 'pr') && (await titles(S)).includes('PR 대상 브랜치'));
  await typeIn(S, 'PR 대상 브랜치', 'develop ~!'); await leave();
  check('G10 a branch name is saved when the box is left, without what no branch name has', await until(async () => (await saved()).commit?.prBase === 'develop') && (await saved()).commit.policy, 'pr');

  await flip(S, '작업 완료');
  check('G11 each kind of alert has its switch', await until(async () => (await saved()).notify?.done === false) && [await c.ev(`return [...document.querySelectorAll('dialog[open] .setting-block')].find(b => b.querySelector('.setting-group')?.textContent === '알림') ? [...[...document.querySelectorAll('dialog[open] .setting-block')].find(b => b.querySelector('.setting-group')?.textContent === '알림').querySelectorAll('.setting-row strong')].map(e => e.textContent) : null`), (await saved()).notify], [['확인 필요', '작업 완료', '실패와 멈춤', '멈춤으로 보는 시간', '사용 한도'], { ...start.notify, done: false }]);

  await withFolder(SECOND, () => press(`[...document.querySelectorAll('dialog[open] .orch-set-add button')].find(b => b.textContent.includes('폴더 추가'))`));
  check('G12 a dev folder is added with the folder dialog', await until(async () => (await saved()).devFolders?.includes(SECOND)) && (await titles(S)).includes(basename(SECOND)));
  await press(`rowOf(${q(S)}, ${q(basename(SECOND))})?.querySelector('.icon-btn[aria-label="목록에서 빼기"]')`);
  check('G13 and taken off the list', await until(async () => !(await saved()).devFolders?.includes(SECOND)) && (await saved()).devFolders, start.devFolders ?? []);

  // Credit: one row per account the session knows. Allowed with a cap, then taken back: nothing is kept for an account that says nothing.
  const accounts = Object.entries((await call('agent-accounts/status')).agents ?? {}).flatMap(([agent, entry]) => (entry.accounts ?? []).map(account => ({ agent, ...account })));
  const creditRows = await c.ev(`const block = [...document.querySelectorAll('dialog[open] .setting-block')].find(b => b.querySelector('.setting-group')?.textContent === '추가 사용과 API 키'); return [...block.querySelectorAll('.setting-row strong')].map(e => e.textContent)`);
  check('G14 credit lists every account, each with its agent in front', creditRows.map(title => title.split(': ').slice(1).join(': ')), accounts.map(account => account.label));
  if (accounts.length) {
    const first = accounts[0], allow = `${first.label} 크레딧 허용`, cap = `${first.label} 크레딧 상한`;
    await flip(S, allow);
    check('G15 an account is allowed credit, without a cap at first', await until(async () => (await saved()).credit?.[first.agent]?.[first.id]?.allow === true) && [(await saved()).credit[first.agent][first.id], await valueOf(S, cap)], [{ allow: true, capUsd: 0 }, '0']);
    await typeIn(S, cap, '25.5');
    check('G16 its cap is dollars', await until(async () => (await saved()).credit?.[first.agent]?.[first.id]?.capUsd === 25.5), true);
    await flip(S, allow);
    check('G17 taken back, the account is not written at all', await until(async () => !(await saved()).credit?.[first.agent]) && [(await saved()).credit, await valueOf(S, cap)], [start.credit ?? {}, null]);
  }

  await press(`document.querySelector('dialog[open] .icon-btn[aria-label="설정 검색"]')`);
  await waitFor(`document.querySelector('dialog[open] input.settings-search')`, 4000);
  await c.ev(`document.querySelector('dialog[open] input.settings-search')?.focus(); return 1`);
  await c.type('쉬는 동안 요약'); await sleep(600);
  check('G18 the window\'s search finds these rows too', [await c.ev(`return document.querySelector('dialog[open] .settings-main header h3')?.textContent`), (await titles(S)).includes('쉬는 동안 요약'), (await titles(S)).includes('동시에 일하는 러너')], ['검색', true, false]);
  await press(`document.querySelector('dialog[open] .icon-btn[aria-label="설정 닫기"]')`);
  await waitFor(`!document.querySelector('dialog[open]')`, 5000);

  // ---- one orchestrator ----
  await c.clickSel('.orch-list .folder-head', name);
  await c.ev(`const row = [...document.querySelectorAll('.orch-list .folder-head')].find(e => e.textContent.includes(${q(name)})); row.querySelector('.folder-actions button').click(); return 1`);
  check('C1 the row\'s menu has the settings', await waitFor(`document.querySelector('.menu[aria-label="오케스트레이터 메뉴"]')`, 5000) && await c.ev(`return [...document.querySelectorAll('.menu[aria-label="오케스트레이터 메뉴"] .menu-label')].map(e => e.textContent)`), ['이름 바꾸기', '설정', '보관', '삭제']);
  await press(`[...document.querySelectorAll('.menu[aria-label="오케스트레이터 메뉴"] [role=menuitem]')].find(b => b.textContent.includes('설정'))`);
  check('C2 its dialog: the orchestrator\'s name, its projects, what it overrides, its spending rules', await waitFor(`document.querySelector(${q(DIALOG)})`, 8000) && [await c.ev(`return document.querySelector('#orch-config-title').textContent`), await groups(DIALOG), (await titles(DIALOG)).slice(0, 3)], [name, ['프로젝트', '마무리', '러너', '사용 한도', '대화 요약'], [basename(FOLDER), '다른 프로젝트도 스스로 찾기', 'ADE 모드의 채팅에도 일 맡기기']]);
  if (!results.at(-1)) { await c.shot('orchestration-settings-fail'); throw new Error('the dialog is not shown'); }

  const switched = label => c.ev(`return document.querySelector(${q(DIALOG)}).querySelector('input[role=switch][aria-label=${q(label)}]')?.checked ?? null`);
  await flip(DIALOG, '다른 프로젝트도 스스로 찾기');
  check('C3 how it reaches projects is switched here', await until(async () => (await config(orch.id))?.access === 'auto') && await switched('다른 프로젝트도 스스로 찾기'), true);
  await withFolder(SECOND, () => press(`[...document.querySelector(${q(DIALOG)}).querySelectorAll('.orch-set-add button')].find(b => b.textContent.includes('프로젝트 추가'))`));
  check('C4 a project is added', await until(async () => (await config(orch.id))?.projects.length === 2) && (await config(orch.id)).projects, [FOLDER, SECOND]);
  await press(`rowOf(${q(DIALOG)}, ${q(basename(SECOND))})?.querySelector('.icon-btn[aria-label="목록에서 빼기"]')`);
  check('C5 and taken away', await until(async () => (await config(orch.id))?.projects.length === 1) && (await config(orch.id)).projects, [FOLDER]);
  await flip(DIALOG, 'ADE 모드의 채팅에도 일 맡기기');
  check('C6 whether it may hand work to the chats of the ADE mode', await until(async () => (await config(orch.id))?.adeChats === 'delegate'), true);

  // A part that follows the defaults shows them, locked: the user sees what holds before deciding to change it.
  const locked = label => c.ev(`return document.querySelector(${q(DIALOG)}).querySelector('input[aria-label=${q(label)}]')?.matches(':disabled') ?? null`);
  check('C7 nothing is overridden at first: the three parts follow the defaults, shown and locked', [(await config(orch.id)).runners, (await titles(DIALOG)).filter(title => title === '이 오케스트레이터만 따로 정하기').length, await valueOf(DIALOG, '동시에 일하는 러너'), await locked('동시에 일하는 러너')], [undefined, 3, '6', true]);
  await flip(DIALOG, '러너: 따로 정하기');
  check('C8 its own runner limits start from the defaults', await until(async () => (await config(orch.id))?.runners) && [(await config(orch.id)).runners, await valueOf(DIALOG, '동시에 일하는 러너'), await locked('동시에 일하는 러너')], [{ maxActive: 6, keepDays: start.runners?.keepDays ?? 7 }, '6', false]);
  await typeIn(DIALOG, '동시에 일하는 러너', '2');
  check('C9 and are its own from then on', await until(async () => (await config(orch.id))?.runners?.maxActive === 2) && (await saved()).runners.maxActive, 6);
  await flip(DIALOG, '러너: 따로 정하기');
  check('C10 back to the defaults, the override is gone and the default is shown again', await until(async () => (await config(orch.id)) && !(await config(orch.id)).runners) && [await valueOf(DIALOG, '동시에 일하는 러너'), await locked('동시에 일하는 러너')], ['6', true]);

  await typeIn(DIALOG, '비용 상한', '5');
  check('C11 a cost limit over the orchestrator and its runners', await until(async () => (await config(orch.id))?.limit?.cost === 5) && (await config(orch.id)).limit, { cost: 5 });
  await choose(DIALOG, '플랜 사용률 한도', '주간');
  check('C12 a plan window\'s usage, with a percent to set', await until(async () => (await config(orch.id))?.limit?.usage) && [(await config(orch.id)).limit, await valueOf(DIALOG, '플랜 사용률 한도 퍼센트')], [{ cost: 5, usage: { window: 'weekly', percent: 90 } }, '90']);
  await typeIn(DIALOG, '플랜 사용률 한도 퍼센트', '80');
  check('C13 the percent is typed', await until(async () => (await config(orch.id))?.limit?.usage?.percent === 80), true);
  await c.shot('orchestration-settings-orchestrator');
  await choose(DIALOG, '플랜 사용률 한도', '없음');
  await typeIn(DIALOG, '비용 상한', '0');
  check('C14 with every rule taken away there is no limit at all', await until(async () => (await config(orch.id)) && !(await config(orch.id)).limit) && await valueOf(DIALOG, '플랜 사용률 한도 퍼센트'), null);
  check('C15 nothing went wrong on the way', await c.ev(`return document.querySelector(${q(DIALOG)}).querySelector('.orch-set-error')?.textContent ?? ''`), '');

  await press(`document.querySelector(${q(DIALOG)}).querySelector('.orch-config-head .icon-btn[aria-label="닫기"]')`);
  await waitFor(`!document.querySelector(${q(DIALOG)})`, 5000);
  await c.ev(`const row = [...document.querySelectorAll('.orch-list .folder-head')].find(e => e.textContent.includes(${q(name)})); row.querySelector('.folder-actions button').click(); return 1`);
  await press(`[...document.querySelectorAll('.menu[aria-label="오케스트레이터 메뉴"] [role=menuitem]')].find(b => b.textContent.includes('설정'))`);
  check('C16 opened again it shows what was saved', await waitFor(`document.querySelector(${q(DIALOG)})`, 8000) && [await switched('다른 프로젝트도 스스로 찾기'), await switched('ADE 모드의 채팅에도 일 맡기기')], [true, true]);
  await press(`document.querySelector(${q(DIALOG)}).querySelector('.orch-config-head .icon-btn[aria-label="닫기"]')`);
} finally {
  // Leave the shared session as it was: nothing of this run, the mode and the settings of before.
  await c.ev(`delete window.adeDesktop; for (const d of document.querySelectorAll('dialog[open]')) d.close(); return 1`).catch(() => {});
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  for (const folder of [FOLDER, SECOND]) rmSync(folder, { recursive: true, force: true });
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1500);
  const after = await call('app/state').catch(() => ({}));
  if (after.settings && (JSON.stringify(after.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || after.settings.appMode !== (before.settings?.appMode ?? 'ade'))) {
    const settings = { ...after.settings, appMode: before.settings?.appMode ?? 'ade' };
    if (before.settings?.orchestration === undefined) delete settings.orchestration; else settings.orchestration = before.settings.orchestration;
    await call('app/state', { state: { openProjects: after.openProjects, activeProjectId: after.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
