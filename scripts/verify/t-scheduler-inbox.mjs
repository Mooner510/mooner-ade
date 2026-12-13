// What waits for the person (docs/SCHEDULER.md "받은 보고서"): the inbox on the scheduler's first screen and in the sidebar, a report page (summary,
// the draft open, the answer folded, the answer bar stuck to the bottom), answering with an option or "넘기기", a block that said "attention" with
// no question reading as a success, and the editor's "보고된 할 일 바로 처리". Runs are seeded into the session's data folder (no AI is called);
// the Command and the draft file are removed at the end.
// Usage: VERIFY_OUT=<session> VERIFY_DATA=<session>/data node scripts/verify/t-scheduler-inbox.mjs   (or VERIFY_TAB=<name> on the shared session)
import fs from 'node:fs';
import path from 'node:path';
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const press = (selector, label) => c.ev(`const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${JSON.stringify(label ?? '')} === '' || e.textContent.includes(${JSON.stringify(label ?? '')})); if (!e) throw new Error('no ' + ${JSON.stringify(selector)} + ' ' + ${JSON.stringify(label ?? '')}); e.click(); return true`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const text = selector => c.ev(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map(e => e.textContent.trim())`);

const stamp = Date.now().toString(36), id = `verify-inbox-${stamp}`, name = `검증 초안 ${stamp}`, dir = path.join(process.env.VERIFY_DATA, 'scheduler', 'runs');
const repo = (await call('app/state'))?.openProjects?.[0]?.root ?? process.env.HOME;
const draft = path.join(repo, `draft-${stamp}.md`);
fs.writeFileSync(draft, '# 답장 초안\n\n받는 사람: 오아람\n\n안녕하세요. 문서 검증용 초안입니다.\n');
const answer = '답장 초안 1건을 써 두었습니다.\n\n## 한 일\n' + Array.from({ length: 50 }, (_, i) => `- 확인한 출처 ${i + 1}`).join('\n') + '\n\n## 확인할 것\n1. 받는 사람\n';
const at = Date.now() - 3 * 3600_000;
const run = (n, extra) => ({ id: `${id}-r${n}`, commandId: id, kind: 'chat', trigger: 'schedule', status: 'done', chat: { projectId: 'verify', chatId: `chat-${n}`, root: repo }, startedAt: at + n * 600_000, endedAt: at + n * 600_000 + 90_000, ...extra });
const ask = { outcome: 'attention', title: 'T-1 답장 초안 준비됨', summary: '업로드 확인 요청에 답장 초안을 써 두었습니다. 받는 사람과 본문은 아래 초안 그대로입니다.', ask: '이 초안으로 회신할까요?', options: [{ label: '이대로 회신', reply: '초안 그대로 회신해 주세요.', recommended: true }, { label: '보류', dismiss: true }] };
const runs = [
  run(1, { result: { outcome: 'attention', title: '할 일 16건, 변화 없음' } }), // the old form: nothing asked
  run(2, { result: { ...ask, title: 'T-2 일정 확인', ask: '금요일 배포로 잡을까요?', options: [{ label: '금요일로', reply: '금요일로 잡아 주세요.' }] } }),
  run(3, { result: ask, artifacts: [{ path: draft, name: path.basename(draft), size: fs.statSync(draft).size, kind: 'markdown', mime: 'text/markdown', base: repo }] })
];
fs.mkdirSync(path.join(dir, id), { recursive: true });
fs.writeFileSync(path.join(dir, `${id}.jsonl`), runs.map(item => `${JSON.stringify(item)}\n`).join(''));
for (const item of runs) fs.writeFileSync(path.join(dir, id, `${item.id}.log`), item.id.endsWith('r3') ? answer : '끝\n');
const made = await call('sched/command/upsert', { command: { id, kind: 'chat', name, scope: { type: 'global' }, chat: { agent: 'claude', mode: 'auto', prompt: 'draft', folder: repo } } });
if (!made?.command) throw new Error(JSON.stringify(made));
const appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
const row = `[...document.querySelectorAll('.sched-inbox-row')]`;
try {
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
  await press('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await press('.projects-head button', '펼치기'); await sleep(300); }
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '알겠어요')?.click(); return true`);
  await press('.sched-list-row', '모든 Command');
  check('I1 the mode tab counts the two questions, not the old block without one', await waitFor(`document.querySelector('.mode-switch [aria-label="스케줄러"] .mode-count')?.textContent === '2'`));
  check('I2 the first screen opens with the inbox: the questions, newest first', await waitFor(`${row}.length === 2`) && await c.ev(`return ${row}.map(e => e.querySelector('.sched-inbox-text b').textContent)`), ['이 초안으로 회신할까요?', '금요일 배포로 잡을까요?']);
  check('I3 a row says which Command, and its file', await c.ev(`return ${row}[0].querySelector('small').textContent.includes(${JSON.stringify(name)}) && ${row}[0].querySelector('small').textContent.includes('파일 1개')`));
  check('I4 the recommended option is a button on the row', await c.ev(`return ${row}.map(e => e.querySelector('.sched-inbox-quick')?.textContent ?? '')`), ['이대로 회신', '']);
  check('I5 the sidebar has 받은 보고 with the count', await c.ev(`return [...document.querySelectorAll('.sched-list-row')].find(e => e.textContent.includes('받은 보고'))?.querySelector('small')?.textContent`), '2');
  await c.shot('sched-inbox-overview');

  // The report page.
  await c.ev(`${row}[0].querySelector('.sched-inbox-open').click(); return true`);
  check('R1 the report: title, summary, the draft open, the answer folded', await waitFor(`document.querySelector('.sched-report-title h2')?.textContent === 'T-1 답장 초안 준비됨' && document.querySelector('.sched-report-summary') && /받는 사람: 오아람/.test(document.querySelector('.sched-art-preview .sched-answer')?.textContent ?? '') && document.querySelector('.sched-report-body[data-folded]')`));
  check('R2 the answer bar: the question, the recommended option first and marked, the other, a line to write; no 넘기기 when an option already closes',
    await c.ev(`const bar = document.querySelector('.sched-report-page .sched-decide'); return [bar.querySelector('.sched-decide-ask').lastChild.textContent, [...bar.querySelectorAll('.sched-decide-options button')].map(b => b.className.includes('primary') + ':' + b.textContent), !!bar.querySelector('textarea[aria-label="다르게 하라고 하기"]')]`),
    ['이 초안으로 회신할까요?', ['true:이대로 회신추천', 'false:보류'], true]);
  check('R3 the bar stays in sight at the bottom while the report is read from its top', await c.ev(`const v = document.querySelector('.sched-view'); v.scrollTop = 0; const b = document.querySelector('.sched-report-page .sched-decide').getBoundingClientRect(), r = v.getBoundingClientRect(); return b.bottom <= r.bottom + 1 && b.top < r.bottom && b.top > r.top`));
  await c.shot('sched-inbox-report');
  await press('.sched-report-body-foot .sched-link', '전체 보기');
  check('R4 전체 보기 unfolds the answer', await waitFor(`!document.querySelector('.sched-report-body[data-folded]') && /확인한 출처 50/.test(document.querySelector('.sched-report-body').textContent)`));
  // An option that closes: nothing runs, the page says so, the counts go down.
  await press('.sched-report-page .sched-decide-options button', '보류');
  check('R5 보류 closes the question: the page says what was picked and the bar goes', await waitFor(`/"보류"를 골라 닫았습니다/.test(document.querySelector('.sched-report-end')?.textContent ?? '') && !document.querySelector('.sched-report-page .sched-decide')`));
  check('R6 the chip reads 답함 and the count is one', await waitFor(`document.querySelector('.sched-report-title .sched-status')?.textContent === '답함' && document.querySelector('.mode-switch [aria-label="스케줄러"] .mode-count')?.textContent === '1'`));
  const answered = (await call('sched/runs', { id })).runs.find(item => item.id === `${id}-r3`);
  check('R7 the answer is kept on the run, and nothing ran', [answered?.decided?.label, (await call('sched/runs', { id })).runs.length], ['보류', 3]);

  // The sidebar's 받은 보고, and 넘기기 on a question without a closing option.
  await press('.sched-list-row', '받은 보고');
  check('P1 받은 보고 lists what still waits', await waitFor(`${row}.length === 1 && ${row}[0].textContent.includes('금요일 배포로 잡을까요?')`));
  await c.ev(`${row}[0].querySelector('.sched-inbox-open').click(); return true`);
  check('P2 a question with no closing option gets 넘기기', await waitFor(`[...document.querySelectorAll('.sched-report-page .sched-decide-options button')].map(b => b.textContent).join('|') === '금요일로|넘기기'`));
  await press('.sched-report-page .sched-decide-options button', '넘기기');
  check('P3 넘기기 closes it', await waitFor(`/넘기기를 골라 닫았습니다/.test(document.querySelector('.sched-report-end')?.textContent ?? '')`));
  await press('.sched-list-row', '받은 보고');
  check('P4 nothing waits now, and the marks are gone', await waitFor(`/기다리는 결정이 없습니다/.test(document.querySelector('.sched-overview')?.textContent ?? '') && !document.querySelector('.mode-switch [aria-label="스케줄러"] .mode-count')`));
  await c.shot('sched-inbox-empty');

  // The Command's own runs read the same.
  await c.ev(`[...document.querySelectorAll('.sched-list-row')].find(e => e.title.startsWith(${JSON.stringify(name)})).click(); return true`);
  check('C1 the runs read 답함, 답함 and 성공 (the old block without a question)', await waitFor(`document.querySelectorAll('.sched-runs li').length === 3`) && await text('.sched-runs li .sched-status'), ['답함', '답함', '성공']);
  await c.ev(`const b = document.querySelector('.sched-runs li button'); if (!b.getAttribute('aria-current')) b.click(); return true`);
  check('C2 an answered run says what was picked, with 보고서로 보기', await waitFor(`/"보류"을\\(를\\) 골랐습니다/.test(document.querySelector('.sched-result')?.textContent ?? '') && [...document.querySelectorAll('.sched-result .sched-link')].some(e => e.textContent === '보고서로 보기')`));

  // The editor: 보고된 할 일 바로 처리.
  await press('.sched-detail-head button[aria-label="편집"]');
  await waitFor(`document.querySelector('dialog.sched-editor [aria-label="보고된 할 일 바로 처리"]')`);
  await c.ev(`const s = document.querySelector('dialog.sched-editor [aria-label="보고된 할 일 바로 처리"]'); s.scrollIntoView({ block: 'center' }); s.click(); return true`);
  await c.shot('sched-inbox-editor');
  await press('dialog.sched-editor button.primary', '저장');
  const saved = await (async () => { for (let i = 0; i < 50; i++) { const item = (await call('sched/list')).commands.find(command => command.id === id); if (item?.job?.auto) return item; await sleep(100); } return null; })();
  check('E1 saving with it on keeps job.auto and when it was turned on', Boolean(saved?.job?.auto && saved.job.autoSince > 0));
} finally {
  await call('sched/command/delete', { id });
  fs.rmSync(draft, { force: true });
  await call('settings/patch', { settings: { appMode } });
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
