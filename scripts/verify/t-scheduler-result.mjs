// An AI chat run's result (docs/SCHEDULER.md "실행 결과"): the answer drawn as Markdown, the result card for done and failed, the answer bar of a
// run that asks with its actions (a Command, a script shown before it runs), and the "AI 참고 사항" field in the editor. Runs are seeded into the session's data folder
// (no AI is called); the Commands are deleted at the end.
// Needs the shared session. Usage: VERIFY_TAB=<name> VERIFY_DATA=<session data folder> node scripts/verify/t-scheduler-result.mjs
import fs from 'node:fs';
import path from 'node:path';
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
// A DOM click: the tab is opened behind the user's own, where input events may not reach it.
const press = (selector, label) => c.ev(`const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${JSON.stringify(label ?? '')} === '' || e.textContent.includes(${JSON.stringify(label ?? '')})); if (!e) throw new Error('no ' + ${JSON.stringify(selector)}); e.click(); return true`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const stamp = Date.now().toString(36), id = `verify-result-${stamp}`, helperId = `verify-helper-${stamp}`, dir = path.join(process.env.VERIFY_DATA, 'scheduler', 'runs');
const answer = '[2026-12-07 15:30 KST] 확인 필요 2건\n\n' + Array.from({ length: 40 }, (_, i) => `- 긴 줄 ${i + 1}`).join('\n') + '\n\n**확인 필요**\n\n1. **[높음] 팝업 노출 예정**\n   - 출처: 메일\n   - 권장 행동: 회신합니다.\n\n| 출처 | 상태 |\n| --- | --- |\n| 메일 | 확인 |\n';
const at = Date.now() - 3 * 3600_000;
const run = (n, extra) => ({ id: `${id}-r${n}`, commandId: id, kind: 'chat', trigger: 'schedule', startedAt: at + n * 3600_000, endedAt: at + n * 3600_000 + 60_000, ...extra });
fs.mkdirSync(path.join(dir, id), { recursive: true });
const runs = [
  run(1, { status: 'done', result: { outcome: 'done', title: '신규 없음' } }),
  run(2, { status: 'failed', error: '메일 조회 실패', result: { outcome: 'failed', title: '메일 조회 실패' } }),
  run(3, { status: 'done', result: { outcome: 'attention', title: '확인 필요 2건', actions: [{ label: '도우미 실행', commandId: helperId }, { label: '목록 보기', shell: 'echo listed-by-action' }] } }),
  run(4, { status: 'done', result: { outcome: 'attention', title: '확인 필요 1건', actions: [{ label: '목록 보기', shell: 'echo listed-by-action' }] } })
];
fs.writeFileSync(path.join(dir, `${id}.jsonl`), runs.map(item => `${JSON.stringify(item)}\n`).join(''));
for (const item of runs) fs.writeFileSync(path.join(dir, id, `${item.id}.log`), item.id.endsWith('r4') ? answer : '끝\n');
const repo = (await call('app/state'))?.openProjects?.[0]?.root ?? process.env.HOME;
await call('sched/command/upsert', { command: { id: helperId, kind: 'shell', name: `검증 도우미 ${stamp}`, scope: { type: 'global' }, shell: { script: 'echo helper-ran' } } });
const made = await call('sched/command/upsert', { command: { id, kind: 'chat', name: `검증 결과 ${stamp}`, scope: { type: 'global' }, notes: '2026-12-07 결과 화면 검증용.', notify: { success: false, failure: false, attention: true }, chat: { agent: 'claude', mode: 'auto', prompt: 'look', folder: repo } } });
if (!made?.command) throw new Error(JSON.stringify(made));
const appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
try {
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
  await press('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await press('.projects-head button', '펼치기'); await sleep(300); }
  await waitFor(`[...document.querySelectorAll('.sched-list-name')].some(e => e.textContent === ${JSON.stringify(`검증 결과 ${stamp}`)})`);
  check('U1 the scheduler tab counts the runs waiting for an answer', await waitFor(`document.querySelector('.mode-switch [aria-label="스케줄러"] .mode-count')?.textContent === '2'`));
  check('U2 the Command has a red dot', await waitFor(`[...document.querySelectorAll('.sched-list-row')].find(e => e.title.startsWith(${JSON.stringify(`검증 결과 ${stamp}`)}))?.querySelector('.sched-unseen')`));
  await c.ev(`[...document.querySelectorAll('.sched-list-row')].find(e => e.title.startsWith(${JSON.stringify(`검증 결과 ${stamp}`)})).click(); return true`);
  check('U3 opening the Command opens the run that asks, with the way to answer it in the report (nothing here takes an answer); opening is not an answer, so the marks stay', await waitFor(`document.querySelector('.sched-log .sched-result .sched-link')?.textContent.includes('보고서에서 답하기') && !document.querySelector('.sched-log .sched-decide') && document.querySelector('.mode-switch [aria-label="스케줄러"] .mode-count')?.textContent === '2' && document.querySelector('.sched-unseen')`));
  check('L1 the list marks the last run as needing a look', await waitFor(`[...document.querySelectorAll('.sched-list-row')].find(e => e.textContent.includes(${JSON.stringify(stamp)}) && e.title.includes('확인 필요'))?.querySelector('.sched-list-mark[data-tone=warn]')`));
  check('L2 the runs read 확인 필요 / 실패 / 성공 with their titles', await waitFor(`document.querySelectorAll('.sched-runs li').length === 4`) && await c.ev(`return [...document.querySelectorAll('.sched-runs li')].map(e => e.querySelector('.sched-status').textContent + ':' + e.querySelector('.sched-run-line').textContent)`), ['확인 필요:확인 필요 1건', '확인 필요:확인 필요 2건', '실패:메일 조회 실패', '성공:신규 없음']);
  await c.ev(`const b = document.querySelector('.sched-runs li button'); if (!b.getAttribute('aria-current')) b.click(); return true`);
  check('A1 the answer is drawn as Markdown (strong, list, table)', await waitFor(`document.querySelector('.sched-answer strong') && document.querySelector('.sched-answer ol, .sched-answer ul') && document.querySelector('.sched-answer table')`));
  check('A8 the answer is drawn in the chat font, not the log\'s', await c.ev(`return getComputedStyle(document.querySelector('.sched-answer')).fontFamily === getComputedStyle(document.querySelector('.sched-log')).fontFamily`));
  check('H2 a finished answer opens at its top', await c.ev(`return document.querySelector('.sched-answer').scrollTop`), 0);
  check('H1 the output has no big fixed minimum height (a short one is not a big empty box)', await c.ev(`return parseFloat(getComputedStyle(document.querySelector('.sched-output')).minHeight) < 360`));
  await c.shot('sched-result-attention');
  // The answer is given in the report: the question, its action and 넘기기.
  await press('.sched-log .sched-result .sched-link', '보고서에서 답하기');
  const labels = `[...document.querySelectorAll('.sched-report .sched-decide-options button')].map(b => b.querySelector('.icon') ? b.textContent.replace(b.querySelector('.icon').textContent, '') : b.textContent)`;
  check('A2 the answer bar says what it asks, with its action and 넘기기', await waitFor(`document.querySelector('.sched-report .sched-decide-ask')`) && await c.ev(`return [document.querySelector('.sched-report .sched-decide-ask')?.lastChild?.textContent, ${labels}]`), ['확인 필요 1건', ['목록 보기', '넘기기']]);
  // A script the AI wrote is shown first.
  await press('.sched-report .sched-decide-options button', '목록 보기');
  check('A5 the script is shown before it runs', await waitFor(`/echo listed-by-action/.test(document.querySelector('dialog.sched-confirm')?.textContent ?? '')`));
  await c.shot('sched-result-confirm');
  await press('dialog.sched-confirm button.primary');
  await sleep(500);
  await press('.sched-report-head .icon-btn'); // back to the Command it was opened from
  check('A6 it runs once as this Command and is kept with its runs', await waitFor(`[...document.querySelectorAll('.sched-runs .sched-run-line')].some(e => e.textContent === '조치: 목록 보기')`, 15000));
  check('A7 pressing an action answered that run: one left to answer', await waitFor(`document.querySelector('.mode-switch [aria-label="스케줄러"] .mode-count')?.textContent === '1'`));
  // A Command runs at a press (in the report of that run).
  await sleep(300);
  await c.ev(`[...document.querySelectorAll('.sched-runs li')].find(e => e.textContent.includes('확인 필요 2건')).querySelector('button').click(); return true`);
  await waitFor(`${labels}.includes('도우미 실행')`);
  await press('.sched-report .sched-decide-options button', '도우미 실행');
  await sleep(800);
  await press('.sched-report-head .icon-btn');
  check('A3 the Command action ran the helper and nothing waits for an answer any more', await waitFor(`!document.querySelector('.sched-report') && !document.querySelector('.mode-switch [aria-label="스케줄러"] .mode-count')`));
  const helperRuns = (await call('sched/runs', { id: helperId })).runs;
  check('A4 the helper run is noted as the action', helperRuns[0]?.note, '조치: 도우미 실행');
  // The failed run
  await sleep(500);
  await c.ev(`[...document.querySelectorAll('.sched-runs li')].find(e => e.textContent.includes('메일 조회 실패')).querySelector('button').click(); return true`);
  check('F1 a failed AI chat run opens as a report that says how it ended, once', await waitFor(`document.querySelector('.sched-report-title h2')?.textContent === '메일 조회 실패' && document.querySelectorAll('.sched-report-title .sched-status').length === 1`));
  await c.shot('sched-result-failed');
  await press('.sched-report-head .icon-btn');
  await waitFor(`!document.querySelector('.sched-report')`);
  // The editor: the notes and the attention notice
  await press('.sched-detail-head button[aria-label="편집"]');
  check('E1 the editor shows the notes', await waitFor(`document.querySelector('dialog.sched-editor textarea[aria-label="AI 참고 사항"]')?.value === '2026-12-07 결과 화면 검증용.'`));
  check('E2 success and failure off, 확인 필요 on', await c.ev(`return ['성공하면 알림', '실패하면 알림', '확인 필요하면 알림'].map(l => document.querySelector('dialog.sched-editor [aria-label="' + l + '"]')?.checked ?? null)`), [false, false, true]);
  await c.ev(`document.querySelector('dialog.sched-editor textarea[aria-label="AI 참고 사항"]').scrollIntoView({ block: 'center' }); return true`);
  await c.shot('sched-result-editor');
  await c.ev(`document.querySelector('dialog.sched-editor .orch-config-head button[aria-label="닫기"]')?.click(); return true`);
} finally {
  await call('sched/command/delete', { id }); await call('sched/command/delete', { id: helperId });
  await call('settings/patch', { settings: { appMode } });
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
