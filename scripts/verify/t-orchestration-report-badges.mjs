// Where the reports are (docs/ORCHESTRATOR.md, "보고서"): every task shows whether it has reports and how many are unread, a done task with none says so, and the
// 보고서 button over the board opens the collection (newest first, 전체 / 읽지 않음). Opening a report reads it, opening a finished task clears its 새로, and the server keeps both (seen.json) so the mode switch counts the unread reports.
// Tasks and reports are written into the orchestrator's folder as reports.js and the ledger keep them, then the session's server is restarted to read them.
// Usage: VERIFY_OUT=tmp/ade-<session> node scripts/verify/t-orchestration-report-badges.mjs [--keep]   (--keep leaves the orchestrator and the screen for a screenshot)
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env(), keep = process.argv.includes('--keep');
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `보고서 보기 ${Date.now().toString(36)}`, made = [], now = Date.now(), minute = 60000;
const T = { fresh: randomUUID(), seen: randomUUID(), none: randomUUID(), live: randomUUID(), failed: randomUUID() }, R = { a: randomUUID(), b: randomUUID(), c: randomUUID(), d: randomUUID() };
try {
  await sleep(800); await expand();
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [e.repo] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  const folder = join(e.data, 'orchestration', 'o', orch.id);
  const report = (id, taskId, title, by, ago) => ({ id, orchId: orch.id, taskId, title, by, createdAt: now - ago, updatedAt: now - ago, blocks: [{ type: 'text', text: `**${title}**: 내용입니다.` }] });
  const reports = [report(R.a, T.fresh, '로그인 정렬 결과', { kind: 'orchestrator' }, 2 * minute), report(R.b, T.fresh, '러너가 남긴 기록', { kind: 'runner', id: 'x', title: '정렬 러너' }, 5 * minute),
    report(R.c, T.seen, '테스트 보강 결과', { kind: 'orchestrator' }, 30 * minute), report(R.d, T.failed, '빌드 실패 원인', { kind: 'orchestrator' }, 50 * minute)];
  for (const item of reports) { mkdirSync(join(folder, 'reports', item.id), { recursive: true }); writeFileSync(join(folder, 'reports', item.id, 'report.json'), JSON.stringify(item)); }
  const head = item => ({ id: item.id, taskId: item.taskId, title: item.title, by: item.by, createdAt: item.createdAt, updatedAt: item.updatedAt, blocks: item.blocks.length });
  const task = (id, title, status, ids, steps, ago) => ({ id, title, status, steps, runnerIds: [], reportIds: ids, summary: status === 'active' ? undefined : `${title}을 마쳤습니다.`, createdAt: now - ago, updatedAt: now - ago, closedAt: status === 'active' ? undefined : now - ago });
  writeFileSync(join(folder, 'ledger.json'), JSON.stringify({ rev: 0, asks: [], runners: [], reports: reports.map(head), tasks: [
    task(T.live, '문서 정리', 'active', [], [{ text: '목차 만들기', state: 'doing' }, { text: '오탈자 고치기', state: 'todo' }], 1 * minute),
    task(T.fresh, '로그인 버튼 정렬', 'done', [R.a, R.b], [{ text: '간격 고치기', state: 'done' }], 2 * minute),
    task(T.seen, '테스트 보강', 'done', [R.c], [], 30 * minute),
    task(T.none, '의존성 점검', 'done', [], [], 40 * minute),
    task(T.failed, '배포 빌드', 'failed', [R.d], [], 50 * minute)] }));
  // Kept from the start of time, so everything written above counts as new (a fresh orchestrator only counts what comes after it is first read).
  writeFileSync(join(folder, 'seen.json'), JSON.stringify({ since: 0, reports: {}, tasks: {} }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', e.name ?? ''].filter(Boolean), { stdio: 'ignore', env: process.env });
  await until(async () => (await call('orch/board', { id: orch.id })).reports?.length === 4, 60000);
  await c.ev(`location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden]) .orch-dash'); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(1500);
    if (await has('.orch-card .primary')) { await waitFor(`!document.querySelector('.orch-card .primary').disabled`, 8000); await c.clickSel('.orch-card .primary'); await sleep(1500); } }
  await c.clickSel('.orch-list .folder-head', name);
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-dash .orch-group')`, 15000);
  const D = `.orch:not([hidden]) .orch-dash`;
  const badges = () => c.ev(`const label = el => el ? [...el.childNodes].filter(n => n.nodeType === 3 || !n.classList?.contains('icon')).map(n => n.textContent).join('') : null;
    return [...document.querySelectorAll('${D} .orch-closed, ${D} .orch-group-open')].map(row => [row.querySelector('.orch-group-title')?.textContent || row.querySelector(':scope > span:not(.icon)')?.textContent, label(row.querySelector('.orch-rbadge')) ?? '-', row.querySelector('.orch-rbadge')?.dataset.unread !== undefined, row.querySelector('em')?.textContent])`);
  // Side list: the closed tasks are folded; this one shows the badge on every row.
  await c.ev(`[...document.querySelectorAll('.orch-side-closed')].forEach(b => b.getAttribute('aria-expanded') === 'false' && b.click()); return 1`); await sleep(300);
  const rows = await badges();
  check('B1 an open task with no report shows no badge', rows.find(r => r[0] === '문서 정리')?.[1], '-');
  check('B2 a task with two unread reports: count and dot', rows.find(r => r[0] === '로그인 버튼 정렬')?.slice(1, 4), ['2', true, '완료']);
  check('B3 a done task with no report says so', rows.find(r => r[0] === '의존성 점검')?.slice(1, 4), ['보고서 없음', false, '완료']);
  check('B4 a task closed as failed reads as finished and has its report', rows.find(r => r[0] === '배포 빌드')?.slice(1, 4), ['1', true, '완료']);
  check('B5 the sidebar rows carry the same badges', await c.ev(`return [...document.querySelectorAll('.orch-side-task')].map(b => [b.querySelector('.orch-side-title').textContent, (b.querySelector('.orch-rbadge')?.textContent ?? '').replace('description', ''), b.querySelector('.orch-rbadge')?.dataset.unread !== undefined])`),
    [['문서 정리', '', false], ['로그인 버튼 정렬', '2', true], ['테스트 보강', '1', true], ['의존성 점검', '', false], ['배포 빌드', '1', true]]);
  check('N1 the finished tasks are marked 새로 until opened', await c.ev(`return [...document.querySelectorAll('${D} .orch-closed[data-new]')].map(b => b.querySelector(':scope > span:not(.icon):not(.orch-fresh)')?.textContent)`), ['로그인 버튼 정렬', '테스트 보강', '의존성 점검', '배포 빌드']);
  check('N2 the sidebar marks them too', await c.ev(`return document.querySelectorAll('.orch-side-task[data-new] .orch-fresh-dot').length`), 4);
  const tabCount = () => c.ev(`return Number([...document.querySelectorAll('.mode-switch [role=tab]')].find(b => b.getAttribute('aria-label') === '오케스트레이션')?.querySelector('.mode-count')?.textContent || 0)`);
  const before = await tabCount();
  check('N3 the mode switch counts the unread reports', before >= 4);
  check('N4 the orchestrator row shows no report count (the board has the badges)', await c.ev(`return [...document.querySelectorAll('.orch-list .folder-head')].find(h => h.textContent.includes(${JSON.stringify(name)}))?.querySelector('.orch-unread-count, em:not(.question-alert)')?.textContent ?? null`), null);
  check('C1 the button over the board counts what is unread', await c.ev(`return document.querySelector('${D} .orch-reports-open')?.textContent.replace('description', '')`), '보고서4');
  await c.shot('report-badges-board');
  await c.clickSel(`${D} .orch-reports-open`);
  await waitFor(`document.querySelector('.orch-rcenter .orch-rc-row')`, 8000);
  check('C2 the collection lists every report, newest first, and the done task with none', await c.ev(`return [[...document.querySelectorAll('.orch-rc-list .orch-rc-row')].map(r => r.querySelector('strong').textContent), [...document.querySelectorAll('.orch-rc-missing .orch-rc-row')].map(r => r.querySelector('strong').textContent)]`),
    [['로그인 정렬 결과', '러너가 남긴 기록', '테스트 보강 결과', '빌드 실패 원인'], ['의존성 점검']]);
  await sleep(900); await c.shot('report-badges-center');
  await c.clickSel('.orch-rc-filter button', '읽지 않음');
  check('C3 읽지 않음 keeps only the unread', await c.ev(`return document.querySelectorAll('.orch-rc-list .orch-rc-row[data-unread]').length`), 4);
  // Opening a report reads it: the task opens with that report, and the dot goes away.
  await c.clickSel('.orch-rc-row', '테스트 보강 결과');
  await waitFor(`document.querySelector('.orch-detail .orch-report[data-open]')`, 8000); await sleep(600);
  check('R1 the picked report is open and now read', await c.ev(`const r = [...document.querySelectorAll('.orch-detail .orch-report')].find(x => x.textContent.includes('테스트 보강 결과')); return [!!r?.hasAttribute('data-open'), !r?.hasAttribute('data-unread')]`), [true, true]);
  check('R2 the count follows (4 → 3)', await waitFor(`document.querySelector('${D} .orch-reports-open')?.textContent.replace('description', '') === '보고서3'`, 5000));
  check('R2b the mode switch follows', await until(async () => await tabCount() === before - 1, 5000), true);
  check('N5 opening the task cleared its 새로', await c.ev(`return [...document.querySelectorAll('${D} .orch-closed')].find(b => b.textContent.includes('테스트 보강'))?.hasAttribute('data-new')`), false);
  await sleep(500); await c.shot('report-badges-read');
  // The task opened from the board: the first report opens by itself and is read; the second stays unread until opened.
  await c.clickSel('.orch-detail-close'); await sleep(500);
  await c.clickSel(`${D} .orch-closed`, '로그인 버튼 정렬'); await waitFor(`document.querySelector('.orch-detail .orch-report[data-open]')`, 8000); await sleep(600);
  check('R3 only the open report was read', await c.ev(`return [...document.querySelectorAll('.orch-detail .orch-report')].map(r => [r.querySelector('strong').textContent, r.hasAttribute('data-unread')])`), [['로그인 정렬 결과', false], ['러너가 남긴 기록', true]]);
  check('R4 the server keeps what was read (other windows and the phone see it)', await until(async () => { const b = await call('orch/board', { id: orch.id }); return b.unread?.reports?.length === 2 && b.unread.tasks.length === 2 && JSON.stringify(b.unread.tasks.sort()); }, 5000), JSON.stringify([T.none, T.failed].sort()));
  await c.shot('report-badges-task');
} finally {
  if (!keep) for (const id of made) await call('orch/delete', { id }).catch(() => {});
}
console.log(results.every(Boolean) ? `ALL PASS (${results.length})` : `FAILED ${results.filter(x => !x).length}/${results.length}`);
process.exit(results.every(Boolean) ? 0 : 1);
