// The scheduler's screen (docs/SCHEDULER.md): the third mode on the switch, making a shell Command in the editor, running it and reading its
// log, the cooldown on the button, a service's On/Off switch with its own confirm text and its instance list, a schedule with the cron preview,
// and deleting. It leaves the session as it found it: its Commands are deleted and the mode is put back.
// Needs the shared session. Usage: VERIFY_TAB=<name> node scripts/verify/t-scheduler.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const text = selector => c.ev(`return document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const typeInto = async (selector, value) => { await c.clickSel(selector); await c.ev(`const e = document.querySelector(${JSON.stringify(selector)}); e.select?.(); return true`); await c.type(value); await sleep(150); };
const tag = `검증 ${Date.now().toString(36)}`;
const pick = async (label, option) => { await c.clickSel(`details.dropdown summary[aria-label="${label}"], details.dropdown[aria-label="${label}"] summary`); await sleep(200); await c.clickSel('[role=listbox] [role=option]', option); await sleep(200); };

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
try {
  await sleep(800);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await c.clickSel('.projects-head button', '펼치기'); await sleep(300); }
  // ---- the switch: three screens, the one in front named ----
  check('M1 the switch has the scheduler', await c.ev(`return [...document.querySelectorAll('.mode-switch [role=tab]')].map(e => e.getAttribute('aria-label'))`), ['ADE', '오케스트레이션', '스케줄러']);
  await c.clickSel('.mode-switch [role=tab][aria-label="스케줄러"]');
  check('M2 the scheduler screen opens', await waitFor(`document.querySelector('.sched-view:not([hidden])')`));
  check('M3 the sidebar lists Commands', await c.ev(`return [document.querySelector('.projects-head strong')?.textContent, getComputedStyle(document.querySelector('.folders[role=tree]')).display, !!document.querySelector('.sched-list')]`), ['Command', 'none', true]);
  await c.shot('sched-1-overview');

  // ---- a shell Command made in the editor ----
  await c.clickSel('.projects-head button[aria-label="새 Command"]');
  check('E1 the editor asks for the kind first', await waitFor(`document.querySelectorAll('dialog.sched-editor .sched-kind').length === 5`));
  await c.shot('sched-2-kinds');
  await c.clickSel('dialog.sched-editor .sched-kind', '셸 1회');
  await waitFor(`document.querySelector('dialog.sched-editor textarea[aria-label="스크립트 내용"]')`);
  await typeInto('dialog.sched-editor input[aria-label="이름"]', `${tag} 인사`);
  await typeInto('dialog.sched-editor textarea[aria-label="스크립트 내용"]', 'echo hello from the scheduler; echo second line');
  await typeInto('dialog.sched-editor input[aria-label="쿨다운"]', '30');
  await c.shot('sched-3-editor');
  await c.clickSel('dialog.sched-editor .sched-editor-foot button.primary', '저장');
  check('E2 saved, the Command opens', await waitFor(`document.querySelector('.sched-detail-title h2')?.textContent === ${JSON.stringify(`${tag} 인사`)}`));
  await sleep(400); // the dialog's exit animation covers the page for a moment
  check('E3 it shows in the sidebar', await waitFor(`[...document.querySelectorAll('.sched-list-name')].some(e => e.textContent === ${JSON.stringify(`${tag} 인사`)})`));

  // ---- running it ----
  await c.clickSel('.sched-detail-head .sched-run-btn');
  check('R1 a run is recorded and succeeds', await waitFor(`[...document.querySelectorAll('.sched-runs .sched-status')].some(e => e.textContent === '성공')`, 15000));
  check('R2 the cooldown counts down on the button', await waitFor(`/초/.test(document.querySelector('.sched-detail-head .sched-run-btn')?.textContent ?? '') && document.querySelector('.sched-detail-head .sched-run-btn').disabled`));
  await c.clickSel('.sched-runs button');
  check('R3 its log shows what it printed', await waitFor(`/hello from the scheduler\\nsecond line/.test(document.querySelector('.sched-output')?.textContent ?? '')`));
  check('R4 the run says who started it', await waitFor(`/버튼/.test(document.querySelector('.sched-log-head')?.textContent ?? '')`));
  await c.shot('sched-4-run-log');

  // ---- a schedule with the cron preview ----
  await c.clickSel('.sched-tabs [role=tab]', '스케줄');
  await c.clickSel('.sched-section h3 button[aria-label="스케줄 더하기"]');
  await waitFor(`document.querySelector('dialog.sched-editor input[aria-label="Cron 식"]')`);
  await typeInto('dialog.sched-editor input[aria-label="Cron 식"]', '*/5 9-18 * * 1-5');
  check('C1 the preview says it in Korean', await waitFor(`document.querySelector('.sched-preview b')?.textContent === '평일 9시~18시 5분마다'`, 5000));
  check('C2 five next times', await c.ev(`return document.querySelectorAll('.sched-preview li').length`), 5);
  await typeInto('dialog.sched-editor input[aria-label="Cron 식"]', '61 * * * *');
  check('C3 a wrong field is named', await waitFor(`/0~59/.test(document.querySelector('.sched-preview')?.textContent ?? '') && document.querySelector('dialog.sched-editor .sched-editor-foot button.primary').disabled`, 5000));
  await typeInto('dialog.sched-editor input[aria-label="Cron 식"]', '0 9 * * 1-5');
  await waitFor(`document.querySelector('.sched-preview b')?.textContent === '평일 9시 0분'`, 5000);
  await c.clickSel('dialog.sched-editor .set-btn', '기간 제한 더하기');
  await waitFor(`document.querySelector('dialog.sched-editor .sched-window')`);
  await c.shot('sched-5-schedule-editor');
  await c.clickSel('dialog.sched-editor .sched-editor-foot button.primary', '저장');
  await sleep(400);
  check('C4 the schedule is listed with its next time', await waitFor(`/다음/.test(document.querySelector('.sched-schedules li')?.textContent ?? '') && /평일 9시 0분/.test(document.querySelector('.sched-schedules li')?.textContent ?? '')`));
  await c.shot('sched-6-detail');

  // ---- a service: the switch, its confirm text, its instances ----
  const service = (await call('sched/command/upsert', { command: { kind: 'service', name: `${tag} 터널`, service: { source: 'inline', script: 'echo tunnel up; sleep 120', multi: true, on: { confirm: true, confirmText: '포트 5432를 엽니다. 켤까요?' }, off: { confirm: false } } } })).command;
  await c.clickSel('.sched-list-row', '모든 Command');
  await waitFor(`document.querySelector('.sched-cards')`);
  const card = `[...document.querySelectorAll('.sched-card')].find(e => e.textContent.includes(${JSON.stringify(`${tag} 터널`)}))`;
  const switchAt = await c.ev(`const e = ${card}?.querySelector('input[role=switch]'); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  await c.click(...switchAt);
  check('S1 its own question comes first', await waitFor(`document.querySelector('dialog.sched-confirm')?.textContent.includes('포트 5432를 엽니다. 켤까요?')`, 4000));
  await c.shot('sched-7-confirm');
  await c.clickSel('dialog.sched-confirm button.primary', '켜기');
  await sleep(400);
  check('S2 the switch is on', await waitFor(`${card}?.querySelector('input[role=switch]')?.checked`, 8000));
  await c.clickSel('.sched-card-open', `${tag} 터널`);
  check('S3 the instance shows its last line and PID', await waitFor(`/tunnel up/.test(document.querySelector('.sched-instances')?.textContent ?? '') && /PID/.test(document.querySelector('.sched-instances')?.textContent ?? '')`, 8000));
  await c.shot('sched-8-service');
  await c.clickSel('.sched-detail-head input[role=switch]');
  check('S4 off: no instance left, the run is recorded as stopped', await waitFor(`!document.querySelector('.sched-instances') && [...document.querySelectorAll('.sched-runs .sched-status')].some(e => e.textContent === '중지')`, 8000));
  void service;
  console.log('problems:', c.problems.length ? c.problems.join('\n') : 'none');
  check('P1 no page errors', c.problems.filter(item => !/favicon/.test(item)).length, 0);
} finally {
  for (const command of (await call('sched/list')).commands ?? []) if (command.name.startsWith(tag)) await call('sched/command/delete', { id: command.id });
  await call('settings/patch', { settings: { appMode } }).catch(() => {});
  void before;
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
