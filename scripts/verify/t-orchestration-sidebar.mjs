// The orchestration sidebar (OrchestratorList.tsx TopicNav, NavScreens.tsx), drawn as a project's tabs: the orchestrator's own row is its whole view, with how
// many things wait on the user (확인 필요) and how many are running; under it its topics (what needs the user first, each with its state dot and count), "프로젝트와 사용량", and "효율".
// Seeds as t-orchestration-topics.mjs does (a ledger with topic ids, the topics' records answered by the page, efficiency numbers put on the board's answer),
// clicks through each entry and photographs it. It leaves the session as it found it.
// Usage: VERIFY_TAB=<name> [SIDEBAR_SHOTS=<folder>] node scripts/verify/t-orchestration-sidebar.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json();`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const texts = selector => c.ev(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map(e => e.textContent.trim().replace(/\\s+/g, ' '))`);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `e.textContent.includes(${JSON.stringify(words)})` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];`);
  if (!at) return false; await c.click(...at); await sleep(500); return true;
};
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const SHOTS = process.env.SIDEBAR_SHOTS ?? '';
const shot = async (name, clip) => { await sleep(400); const r = await c.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }); if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); else await c.shot(name); };
const sideClip = () => c.ev(`const r = document.querySelector('nav.projects').getBoundingClientRect(); return { x: 0, y: 0, width: Math.round(r.width), height: Math.round(r.height) }`);

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const name = `사이드바 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, T4, T5, T6, R1, R2, R4] = Array.from({ length: 9 }, id);
const FOLDER = join(dirname(e.repo), `sidebar-${Date.now().toString(36)}`);
let project = null;
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  project = await call('project/open', { path: FOLDER });
  const now = Date.now(), H = 3600_000;
  for (const [rid, title] of [[R1, '화면 러너'], [R2, '결과 러너'], [R4, '보관 러너']]) { await call('chat/open', { projectId: project.id, id: rid, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id: rid, title }); }
  const ledgerFile = join(e.data, 'orchestration', 'o', orch.id, 'ledger.json');
  mkdirSync(dirname(ledgerFile), { recursive: true });
  const runner = (rid, title, more = {}) => ({ id: rid, orchId: orch.id, chatId: rid, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task: '맡은 일', state: 'live', startedAt: now, turns: 0, costUsd: 0, ...more });
  const task = (tid, title, status, more = {}) => ({ id: tid, title, status, steps: [], runnerIds: [], reportIds: [], createdAt: now - 5 * H, updatedAt: now - H, ...more });
  writeFileSync(ledgerFile, JSON.stringify({ rev: 0, reports: [],
    asks: [{ id: randomUUID(), kind: 'question', by: R4, question: '보관 기간을 며칠로 할까요?', state: 'open', at: now - 60_000, options: [{ label: '30일' }, { label: '90일' }] }],
    tasks: [
      task(T1, '목록 화면 만들기', 'active', { topicId: 'ui', runnerIds: [R1] }),
      task(T2, '로그인 화면 다듬기', 'done', { topicId: 'ui', runnerIds: [R2], summary: '간격을 맞췄어요.', closedAt: now - 20 * 60_000, updatedAt: now - 20 * 60_000 }),
      task(T3, '옛 자료 옮기기', 'failed', { topicId: 'arc', summary: '권한이 없어 멈췄어요.', closedAt: now - H }),
      task(T4, '보관 정책 정하기', 'active', { topicId: 'arc', runnerIds: [R4] }),
      task(T5, '릴리스 점검', 'done', { topicId: 'rel', summary: '끝났어요.', closedAt: now - 30 * H, updatedAt: now - 30 * H }),
      task(T6, '결제 화면 조사', 'waiting', { topicId: 'pay' })
    ],
    runners: [runner(R1, '화면 러너', { taskId: T1, turns: 3, costUsd: 0.42 }), runner(R2, '결과 러너', { taskId: T2, turns: 2, costUsd: 0.31, report: { status: 'done', summary: '간격을 맞췄어요.', at: now - 20 * 60_000, told: true } }), runner(R4, '보관 러너', { taskId: T4, turns: 1, costUsd: 0.12 })] }));
  const records = [
    { id: 'arc', title: '아카이브 구축', version: 2, updatedAt: now - 3 * H, updatedBy: 'ade', understanding: '# 아카이브 구축\n\n문서에서 근거와 함께 찾게 하는 일이에요.', taskIds: [T3, T4] },
    { id: 'ui', title: 'UI 재설계', version: 4, updatedAt: now - 2 * H, updatedBy: 'ade', understanding: '# UI 재설계\n\n오케스트레이션 화면을 다시 짜는 일이에요.', taskIds: [T1, T2] },
    { id: 'pay', title: '결제 조사', version: 1, updatedAt: now - 4 * H, updatedBy: 'ade', understanding: '# 결제 조사\n\n결제 화면을 조사하는 일이에요.', taskIds: [T6] },
    { id: 'rel', title: '릴리스', version: 1, updatedAt: now - 30 * H, updatedBy: 'ade', understanding: '# 릴리스\n\n베타를 내는 일이에요.', taskIds: [T5] }
  ];
  const efficiency = { sessions: { firstRequests: 4, startHit: 0.82, startHitMin: 0.44, startWrite: 2100, packed: 3, startInstructions: 2, startMessage: 1 }, choices: { continued: 2, fresh: 3, againstAdvice: 1 }, mail: { steers: 1, amended: 2, read: 2, viaStep: 1, viaTurn: 1, viaSteer: 0, viaStop: 0, waitMs: 42000 }, closeouts: { total: 3, none: 1, auto: 1, withDetail: 1 }, orchestrator: { swaps: 1, bySize: 1, byIdle: 0, startHit: 0.9 }, gate: { avoided: 1, waits: 2, waitMs: 3100, timeouts: 0 },
    signals: [{ id: 'start-low', text: '새로 시작한 러너 하나의 시작 캐시가 44%예요(기준 60%).' }], topics: [{ id: 'ui', title: 'UI 재설계', version: 4, runners: 2, costUsd: 0.73, turns: 5, startHit: 0.82, folds: 2, unchanged: 0, edits: 1, reverts: 0, closeouts: 2, lookups: 1, emptyLookups: 0 }] };
  // The page answers `orch/topics` itself (the topics' records) and puts the efficiency numbers and one working runner on the board's answer.
  // `orch/task/remove` is answered by the page too (the server's side is tested with the server): what was asked is kept, and the board answer then leaves those tasks out.
  const removeCalls = [], removed = new Set();
  c.ws.on('message', async raw => {
    const m = JSON.parse(raw); if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request, responseStatusCode, responseHeaders } = m.params, headers = [{ name: 'Content-Type', value: 'application/json' }];
    try {
      if (request.url.includes('/api/orch/task/remove')) { const asked = JSON.parse(request.postData ?? '{}'); removeCalls.push(asked); for (const id of asked.tasks ?? []) removed.add(id); await c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify({ removed: asked.tasks ?? [] })).toString('base64') }); }
      else if (request.url.includes('/api/orch/topics')) await c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify({ topics: records })).toString('base64') });
      else if (request.url.includes('/api/orch/board') && responseStatusCode !== undefined) {
        const got = await c.send('Fetch.getResponseBody', { requestId }), board = JSON.parse(got.base64Encoded ? Buffer.from(got.body, 'base64').toString() : got.body);
        if (board.id === orch.id) { board.tasks = (board.tasks ?? []).filter(item => !removed.has(item.id)); board.efficiency = efficiency; for (const item of board.runners ?? []) if (item.id === R1) { item.status = 'working'; item.lastLine = '카드 간격을 맞추는 중이에요'; } }
        await c.send('Fetch.fulfillRequest', { requestId, responseCode: responseStatusCode, responseHeaders: (responseHeaders ?? headers).filter(h => h.name.toLowerCase() !== 'content-length'), body: Buffer.from(JSON.stringify(board)).toString('base64') });
      } else await c.send('Fetch.continueRequest', { requestId });
    } catch { await c.send('Fetch.continueRequest', { requestId }).catch(() => {}); }
  });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/orch/task/remove*' }, { urlPattern: '*/api/orch/topics*' }, { urlPattern: '*/api/orch/board*', requestStage: 'Response' }] });
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  check('S1 the server reads the ledger back', Boolean(await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.tasks?.length === 6; }, 60000)));
  await c.ev(`localStorage.setItem('ade.orch.seen.${orch.id}', JSON.stringify({ base: ${now - 24 * H}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name);
  await waitFor(`document.querySelectorAll('.orch-nav.topic').length === 4`, 15000);

  check('N1 under the orchestrator in front: no 전체 보기 row, the topics under their own heading, 프로젝트와 사용량, 효율 (with the warning count)', await c.ev(`return [...document.querySelectorAll('.orch-list .orch-nav-list > .orch-nav, .orch-list .orch-nav-items > .orch-nav')].map(b => [b.querySelector('.orch-nav-t')?.textContent, b.querySelector('.orch-nav-n')?.getAttribute('data-tier') ?? null])`),
    [['아카이브 구축', 'ask'], ['UI 재설계', 'fresh'], ['결제 조사', null], ['프로젝트와 사용량', null], ['효율', 'warn']]);
  check('N1b the topics are a group of their own: a heading with their number, then their rows on their own line', await c.ev(`const sec = document.querySelector('.orch-list .orch-nav-sec'); return [sec?.querySelector('.orch-nav-h')?.textContent, sec?.querySelectorAll('.orch-nav-items > .orch-nav.topic').length, !!sec?.querySelector('.orch-nav.all')]`), ['작업4', 3, false]);
  check('N2 the orchestrator row carries 확인 필요 (the question, the failure and the new result); the whole view is in front, no screen row is current', await c.ev(`const b = document.querySelector('.orch-list .folder.active .folder-head'); return [b.querySelector('.orch-nav-n[data-tier=ask]')?.getAttribute('aria-label'), !!document.querySelector('.tp-board'), !!document.querySelector('.orch-nav[aria-current]'), !!document.querySelector('.orch-nav.all')]`), ['확인 필요 3개', true, false, false]);
  check('N3 the topics in the order of what needs the user, each with the dot of its state and its own count', await c.ev(`return [...document.querySelectorAll('.orch-nav.topic')].map(b => [b.querySelector('.orch-nav-t').textContent, b.querySelector('.tp-dot')?.dataset.k, b.querySelector('.orch-nav-n')?.textContent ?? null])`),
    [['아카이브 구축', 'ask', '2'], ['UI 재설계', 'fresh', '1'], ['결제 조사', 'wait', null], ['릴리스', 'done', null]]);
  // The topic that was all done before the user looked (릴리스) is folded away in the whole view and in the list; nothing is deleted and one click opens it.
  check('N3b the whole view shows the three live topics as cards and the finished one only in the folded place', await c.ev(`const d = document.querySelector('.tp-tidy'); return [document.querySelectorAll('.tp-blocks .tp-blk').length, !!d, d?.open, [...document.querySelectorAll('.tp-tidy-row .tp-bt')].map(e => e.textContent)]`), [3, true, false, ['릴리스']]);
  check('N3c the list folds it the same way', await c.ev(`const d = document.querySelector('.orch-nav-tidy'); return [document.querySelectorAll('.orch-nav-items > .orch-nav.topic').length, !!d, d?.open, d?.querySelectorAll('.orch-nav.topic').length]`), [3, true, false, 1]);
  await shot('sidebar-tidy-closed'); await shot('sidebar-tidy-closed-side', await sideClip());
  await c.ev(`document.querySelector('.tp-tidy').open = true; document.querySelector('.orch-nav-tidy').open = true; return 1`);
  await shot('sidebar-tidy-open'); await shot('sidebar-tidy-open-side', await sideClip());
  check('N3d a folded topic opens from its row', (await clickIn('.tp-tidy-row', '릴리스')) && await waitFor(`document.querySelector('.tp-view') && document.querySelector('.orch-nav.topic[aria-current]')?.textContent.includes('릴리스')`, 5000));
  check('N3e the open topic stays in the list while it is on the screen', await c.ev(`return document.querySelectorAll('.orch-nav-items > .orch-nav.topic').length`), 4);
  await clickIn('.tp-view .tp-back', '전체'); await waitFor(`document.querySelector('.tp-board')`, 5000);
  // A new result waits like a decision: its card (or line) sits in its topic's card and counts in 확인 필요 until 확인함; the finished work is folded under "끝난 작업".
  check('C1 the new result is a card in its topic\'s card, not a separate link', await c.ev(`return [document.querySelectorAll('.tp-board .tp-qcard[data-t=review], .tp-board .tp-line[data-t=review]').length, document.querySelectorAll('.tp-newres').length]`), [1, 0]);
  await shot('closed-all');
  check('C2 the topic\'s 결과물 tab holds it too', (await clickIn('.orch-nav.topic', 'UI 재설계')) && Boolean(await waitFor(`document.querySelector('.tp-view')`, 5000)) && (await clickIn('.tp-tabs [role=tab]', '결과물')) && Boolean(await waitFor(`document.querySelector('[data-tab=rs][aria-selected=true]') && document.querySelector('.tp-res')`, 5000)));
  await shot('closed-results');
  check('C3 the new result sits there with a way to remove it, asked once more in place', (await clickIn('.tp-res button[aria-label="더 보기"]')) && (await clickIn('.tp-res .tp-more [role=menuitem]', '지우기')) && await waitFor(`document.querySelector('.tp-purge .tp-purge-q')?.textContent.includes('보고서도 함께')`, 3000));
  await shot('closed-purge-ask');
  check('C3b cancel leaves it as it was and nothing was sent', (await clickIn('.tp-purge button', '취소')) && removeCalls.length === 0 && await has('.tp-res'));
  await clickIn('.tp-tabs [role=tab]', '작업'); await waitFor(`document.querySelector('.tp-closed')`, 5000);
  check('C4 작업 tab: the finished ones are one folded line with the count and the quiet 새 결과, nothing of them open', await c.ev(`const f = document.querySelector('.tp-closed .tp-tg-fold'); return [f?.getAttribute('aria-expanded'), f?.textContent.includes('끝난 작업') && f.textContent.includes('새 결과 1'), document.querySelectorAll('.tp-closed .tp-tr').length]`), ['false', true, 0]);
  await shot('closed-tasks-folded');
  check('C5 opened it lists them, new one marked, with its result and removal, and a way to remove them all', (await clickIn('.tp-closed .tp-tg-fold')) && await c.ev(`return [document.querySelectorAll('.tp-closed .tp-tr').length, !!document.querySelector('.tp-closed .tp-tr .tp-new'), !!document.querySelector('.tp-closed-foot .tp-purge-open')]`).then(r => JSON.stringify(r) === JSON.stringify([1, true, true])));
  await shot('closed-tasks-open');
  check('C6 removing one: asked once more, then the call names exactly that task and it leaves the list', (await clickIn('.tp-closed .tp-tr .tp-purge-open', '지우기')) && (await clickIn('.tp-closed .tp-purge-go', '지우기')) && await until(async () => removeCalls.length === 1 && removeCalls[0].tasks?.length === 1 && removeCalls[0].tasks[0] === T2, 5000) && Boolean(await waitFor(`!document.querySelector('.tp-closed')`, 8000)));
  await clickIn('.tp-view .tp-back', '전체'); await waitFor(`document.querySelector('.tp-board')`, 5000);
  check('N4 no efficiency block under the board any more', await has('.tp-board .orch-eff'), false);
  await shot('sidebar-all'); await shot('sidebar-all-side', await sideClip());
  check('N5 a topic in the list opens its screen and is marked current', (await clickIn('.orch-nav.topic', 'UI 재설계')) && await waitFor(`document.querySelector('.tp-view') && document.querySelector('.orch-nav.topic[aria-current]')?.textContent.includes('UI 재설계')`, 5000));
  await shot('sidebar-topic');
  check('N6 프로젝트와 사용량 opens the project screen: the topics with state and cost, accounts, limits', (await clickIn('.orch-nav', '프로젝트와 사용량')) && await waitFor(`document.querySelector('.nav-screen[aria-label=프로젝트]')`, 5000) && await texts('.nav-screen .nav-sec > h3'), ['프로젝트', '작업', '계정 사용량', '제한']);
  check('N6b its topic rows open the topic', await c.ev(`return document.querySelectorAll('.nav-screen .nav-t tbody tr').length`), 4 + (removeCalls.length ? 1 : 0)); // the removed task's runner (the page leaves its taskId on it) is a line of work of its own, finished
  await shot('sidebar-project');
  check('N7 효율 opens the efficiency screen with the warning', (await clickIn('.orch-nav', '효율')) && await waitFor(`document.querySelector('.nav-screen[aria-label=효율] .orch-eff-signals')`, 5000));
  await shot('sidebar-eff');
  check('N8 전체 back to the board', (await clickIn('.nav-screen .tp-back', '전체')) && await waitFor(`document.querySelector('.tp-board') && !document.querySelector('.orch-nav[aria-current]')`, 5000));
  // The orchestrator's row is the way back to the whole view, from a topic and from the conversation sheet.
  check('N9 from a topic, a click on the orchestrator row opens the whole view', (await clickIn('.orch-nav.topic', 'UI 재설계')) && Boolean(await waitFor(`document.querySelector('.tp-view')`, 5000)) && (await clickIn('.orch-list .folder.active .folder-name', name)) && await waitFor(`document.querySelector('.tp-board') && !document.querySelector('.tp-view') && !document.querySelector('.orch-nav[aria-current]')`, 5000));
  check('N10 with the conversation open, the orchestrator row closes it on the whole view', (await clickIn('.orch:not([hidden]) .orch-chip-talk')) && Boolean(await waitFor(`document.querySelector('.orch-body[data-history]')`, 5000)) && (await clickIn('.orch-list .folder.active .folder-name', name)) && await waitFor(`!document.querySelector('.orch-body[data-history]') && document.querySelector('.tp-board')`, 5000));
} finally {
  await c.send('Fetch.disable').catch(() => {});
  await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  for (const orchId of made) await c.ev(`localStorage.removeItem('ade.orch.seen.${orchId}'); return 1`).catch(() => {});
  for (const orchId of made) await call('orch/delete', { id: orchId }).catch(() => {});
  if (project?.id) {
    for (const rid of [R1, R2, R4]) await call('chat/close', { projectId: project.id, id: rid, forget: true }).catch(() => {});
    await call('project/close', { projectId: project.id, force: true }).catch(() => {});
    await call('recent/remove', { root: project.root }).catch(() => {});
    rmSync(join(e.data, project.id), { recursive: true, force: true });
  }
  rmSync(FOLDER, { recursive: true, force: true, maxRetries: 5 });
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
