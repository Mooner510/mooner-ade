// The questions list beside the canvas (orchestration/AskPanel.tsx): the "질문" button on the 내 차례 line opens a column of rows (kind, what, who, how long, answers), the canvas
// makes room instead of being covered, a row opens the decision card in place, an answered question leaves, the column is resized by its edge, Esc closes it.
// Seeds one orchestrator with questions, restarts the server, leaves the session as it found it.
// Usage: VERIFY_OUT=<session> [ASK_SHOTS=<folder>] node scripts/verify/t-orchestration-ask-panel.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json();`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const box = selector => c.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) }`);
const clickAt = async selector => { const at = await c.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`); if (!at) return false; await c.click(...at); await sleep(450); return true; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const SHOTS = process.env.ASK_SHOTS ?? '';
const shot = async name => { await sleep(500); try { if (SHOTS) { const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); } else await c.shot(name); } catch (cause) { console.log('SHOT-FAILED', name, String(cause.message).slice(0, 80)); } };

// A fresh session starts with the welcome guide over everything: skipped first.
for (const word of ['건너뛰기', '알겠어요']) { await sleep(600); await c.clickSel('button', word).catch(() => {}); }
await sleep(600);
if (!await has('.mode-switch') && await has('.recent-open')) await c.clickSel('.recent-open', 'repo');
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
await c.send('Emulation.setDeviceMetricsOverride', { width: Number(process.env.ASK_W ?? 1440), height: 900, deviceScaleFactor: 1, mobile: false });
const before = await call('app/state');
const name = `질문 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, R1, R2] = Array.from({ length: 5 }, id);
const FOLDER = join(dirname(e.repo), `asks-${Date.now().toString(36)}`);
let project = null;
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  project = await call('project/open', { path: FOLDER });
  if (!project.id) throw new Error(`project/open: ${JSON.stringify(project)}`);
  const now = Date.now(), H = 3600_000, M = 60_000;
  for (const [rid, title] of [[R1, '화면 러너'], [R2, '점검 러너']]) {
    const opened = await call('chat/open', { projectId: project.id, id: rid, agent: 'claude' });
    if (opened.error) throw new Error(`chat/open: ${JSON.stringify(opened.error)}`);
    await call('chat/rename', { projectId: project.id, id: rid, title });
  }
  const ledgerFile = join(e.data, 'orchestration', 'o', orch.id, 'ledger.json');
  mkdirSync(dirname(ledgerFile), { recursive: true });
  const runner = (rid, title, more = {}) => ({ id: rid, orchId: orch.id, chatId: rid, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task: '맡은 일', state: 'live', startedAt: now, turns: 0, costUsd: 0, ...more });
  const task = (tid, title, status, more = {}) => ({ id: tid, title, status, steps: [], runnerIds: [], reportIds: [], createdAt: now - 5 * H, updatedAt: now - H, ...more });
  const ids = Array.from({ length: 12 }, id);
  const asks = [
    { id: ids[0], kind: 'question', by: R1, question: '시작 메시지 순서 바꾸기', summary: '공통 부분을 앞으로 옮기면 캐시 적중이 오를 수 있어요', about: T1, state: 'open', at: now - 4 * H, options: [{ label: '바꾸기', description: '공통 부분을 앞으로', recommended: true }, { label: '그대로 두기', description: '지금 순서를 유지' }, { label: '더 알아보기' }] },
    { id: ids[1], kind: 'question', by: 'orchestrator', question: '배포 브랜치 정하기', summary: '릴리스 직전에 올릴 브랜치예요', state: 'open', at: now - 25 * M },
    { id: ids[2], kind: 'action', by: 'orchestrator', taskId: T3, taskTitle: '폰 화면 점검', question: '푸시 인증 로그인하기', summary: '로그인이 끝나야 배포를 이어 가요', state: 'open', at: now - 10 * M, steps: [{ text: '터미널에서 실행해요', command: 'gh auth login' }] },
    { id: ids[3], kind: 'question', by: R2, question: '카드 간격을 어느 쪽으로 맞출까요? 8px 단위 격자에 맞추면 줄 간격이 조금 넓어지고, 지금 값을 유지하면 일부 화면에서 틈이 어긋나 보여요', about: T2, state: 'open', at: now - 3 * M, multiple: true, options: ['8px', '12px', '16px', '지금대로', '화면별로'].map(label => ({ label })) },
    ...Array.from({ length: 6 }, (_, index) => ({ id: ids[4 + index], kind: 'question', by: 'orchestrator', question: `질문 ${index + 5}: 다음 중 무엇을 먼저 할까요?`, state: 'open', at: now - (index + 1) * 40 * M, options: [{ label: '앞의 것' }, { label: '뒤의 것' }] }))
  ];
  writeFileSync(ledgerFile, JSON.stringify({ rev: 0, reports: [], asks,
    tasks: [
      task(T1, '목록 화면 만들기', 'active', { runnerIds: [R1], steps: [{ text: '틀 잡기', state: 'done' }, { text: '카드 그리기', state: 'doing' }] }),
      task(T2, '로그인 화면 다듬기', 'active', { runnerIds: [R2] }),
      task(T3, '폰 화면 점검', 'waiting', { blockedOn: { kind: 'user_action', what: '푸시 인증 로그인하기', at: now - 10 * M } })
    ],
    runners: [runner(R1, '화면 러너', { taskId: T1, turns: 3, costUsd: 0.42 }), runner(R2, '점검 러너', { taskId: T2, turns: 2, costUsd: 0.31 })] }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.tasks?.length === 3 ? board : null; }, 60000);
  check('S1 the server reads the ledger back', seeded && [seeded.tasks.length, seeded.asks?.length ?? null], [3, 10]);
  await c.ev(`localStorage.removeItem('ade.orch.asks-width'); localStorage.setItem('ade.orch.view', 'space'); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name);
  const O = '.orch:not([hidden])';
  check('A1 the canvas is the view, with the 질문 button and the count of waiting questions on the 내 차례 line', await waitFor(`document.querySelector('${O} .sp .sp-asks')`, 30000) && await c.ev(`return document.querySelector('${O} .sp-asks em')?.textContent`), '10');
  await sleep(1500);
  const wide = await box(`${O} .sp`);
  await shot('asks-closed');

  // ---- opened: the canvas makes room ----
  await clickAt(`${O} .sp-asks`);
  check('B1 the list opens at the right side of the board', await waitFor(`document.querySelector('${O} .orch-main[data-asks] > .ap')`, 5000));
  const narrow = await box(`${O} .sp`), panel = await box(`${O} .ap`);
  check('B2 the canvas got narrower and ends where the list begins (nothing covered)', [narrow.w < wide.w, narrow.right <= panel.x + 1, narrow.w + panel.w <= wide.w + 2], [true, true, true]);
  check('B3 every question is a row; the count in the head is the same', [await c.ev(`return document.querySelectorAll('${O} .ap-item').length`), await c.ev(`return document.querySelector('${O} .ap-count')?.textContent`)], [10, '10']);
  check('B4 a row says its kind, who it is for, how long it waited, the title and the answers', await c.ev(`const row = [...document.querySelectorAll('${O} .ap-row')].find(r => r.textContent.includes('시작 메시지 순서 바꾸기')); return [row.querySelector('.ap-tag').textContent, !!row.querySelector('.ap-who').textContent.trim(), /\\d+시간째/.test(row.querySelector('.ap-wait').textContent), [...row.querySelectorAll('.ap-choices i')].map(i => i.textContent)]`), ['결정', true, true, ['바꾸기', '그대로 두기', '더 알아보기']]);
  check('B5 a thing to do and a question without options say how they are answered', await c.ev(`const rows = [...document.querySelectorAll('${O} .ap-row')]; const of = word => rows.find(r => r.textContent.includes(word)); return [of('푸시 인증').querySelector('.ap-tag').textContent, [...of('푸시 인증').querySelectorAll('.ap-choices i')].map(i => i.textContent), of('배포 브랜치').querySelector('.ap-choices em')?.textContent]`), ['할 일', ['했어요'], '직접 답하기']);
  check('B6 the oldest waits first', await c.ev(`return document.querySelector('${O} .ap-row .ap-title').textContent`), '시작 메시지 순서 바꾸기');
  await shot('asks-open');

  // ---- a row opens the card in place ----
  await c.ev(`[...document.querySelectorAll('${O} .ap-row')].find(r => r.textContent.includes('시작 메시지 순서 바꾸기')).click(); return 1`); await sleep(500);
  check('C1 the row opens the same decision card under it, with its choices and the box for the user\'s own words', await c.ev(`const card = document.querySelector('${O} .ap-item[data-open] .tp-qcard'); return [!!card, card?.querySelectorAll('.tp-opt').length, !!card?.querySelector('.tp-reply textarea')]`), [true, 3, true]);
  await shot('asks-card');
  await c.ev(`[...document.querySelectorAll('${O} .ap-row')].find(r => r.textContent.includes('카드 간격')).click(); return 1`); await sleep(500);
  check('C2 opening another closes the first', await c.ev(`return [...document.querySelectorAll('${O} .ap-item[data-open] .tp-dec-q')].map(t => t.textContent.slice(0, 7))`), ['카드 간격을 ']);
  await shot('asks-long');
  check('C3 the opened card is brought into view in the list', await c.ev(`const card = document.querySelector('${O} .ap-item[data-open]').getBoundingClientRect(), body = document.querySelector('${O} .ap-body').getBoundingClientRect(); return card.top >= body.top - 2 && card.top < body.bottom`));
  await c.ev(`document.querySelector('${O} .ap-item[data-open] .tp-fold button').click(); return 1`); await sleep(400);
  check('C4 the fold on the card puts it back to a row', await c.ev(`return [document.querySelectorAll('${O} .ap-item[data-open]').length, document.querySelectorAll('${O} .ap-item').length]`), [0, 10]);

  // ---- answered: the row leaves, the count goes down ----
  await c.ev(`[...document.querySelectorAll('${O} .ap-row')].find(r => r.textContent.includes('시작 메시지 순서 바꾸기')).click(); return 1`); await sleep(400);
  await c.ev(`document.querySelector('${O} .ap-item[data-open] .tp-opt[data-rec]').click(); return 1`);
  check('D1 an answered question leaves the list and the count follows', await waitFor(`document.querySelectorAll('${O} .ap-item').length === 9 && document.querySelector('${O} .ap-count')?.textContent === '9'`, 8000));
  check('D2 the button on the 내 차례 line shows the same count', await waitFor(`document.querySelector('${O} .sp-asks em')?.textContent === '9'`, 8000));

  // ---- resized by its edge, the canvas follows ----
  const grip = await box(`${O} .ap-grip`), start = await box(`${O} .ap`), canvas0 = await box(`${O} .sp`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: grip.x + 4, y: grip.y + 200 });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: grip.x + 4, y: grip.y + 200, button: 'left', clickCount: 1 });
  for (const dx of [-30, -80, -140]) await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: grip.x + 4 + dx, y: grip.y + 200, button: 'left' });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: grip.x + 4 - 140, y: grip.y + 200, button: 'left', clickCount: 1 });
  await sleep(500);
  const wider = await box(`${O} .ap`), canvas1 = await box(`${O} .sp`);
  check('E1 dragging the edge to the left widens the list and the canvas gives way', [wider.w > start.w + 100, canvas1.w < canvas0.w - 100], [true, true]);
  check('E2 the width is kept', await c.ev(`return Number(localStorage.getItem('ade.orch.asks-width')) === ${wider.w}`));
  await c.ev(`document.querySelector('${O} .ap-grip').focus(); return 1`);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }); await sleep(300);
  check('E3 the arrow keys on the edge change the width too', (await box(`${O} .ap`)).w < wider.w);
  await shot('asks-wide');

  // ---- a drawer opened from the canvas stays beside the list, not over it ----
  await c.ev(`document.querySelector('${O} .sp [data-id], ${O} .sp .react-flow__node')?.click(); return 1`); await sleep(300);

  // ---- all answered: the empty state ----
  // The orchestrator answers what it was told, and may ask for an approval in turn: everything is answered until nothing is left.
  for (let round = 0; round < 12; round++) {
    const listed = await call('orch/inbox', { id: orch.id });
    if (!(listed.asks?.length || listed.approvals?.length)) break;
    for (const ask of listed.asks ?? []) await call('orch/ask/answer', { id: orch.id, ask: ask.id, answer: ['앞의 것'] });
    for (const item of listed.approvals ?? []) await call('chat/approve', { projectId: item.runner.projectId, id: item.runner.chatId, requestId: item.approval.requestId, allow: false, always: false });
    await sleep(700);
  }
  check('F1 with none left the list says they were all answered', await waitFor(`document.querySelector('${O} .ap-empty')?.textContent.includes('모두 답했어요')`, 20000));
  await shot('asks-empty');

  // ---- Esc closes it, the canvas has the whole place again ----
  await c.ev(`document.activeElement?.blur?.(); return 1`);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(600);
  const back = await box(`${O} .sp`);
  check('G1 Esc closes the list and the canvas is as wide as before', [!await has(`${O} .ap`), Math.abs(back.w - wide.w) <= 2], [true, true]);
  check('G2 with no question left the button is gone and the 내 차례 line is calm', !await has(`${O} .sp-asks`));
  await shot('asks-none');
} finally {
  await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await c.ev(`localStorage.removeItem('ade.orch.asks-width'); return 1`).catch(() => {});
  for (const orchId of made) await call('orch/delete', { id: orchId }).catch(() => {});
  if (project?.id) {
    for (const rid of [R1, R2]) await call('chat/close', { projectId: project.id, id: rid, forget: true }).catch(() => {});
    await call('project/close', { projectId: project.id, force: true }).catch(() => {});
    await call('recent/remove', { root: project.root }).catch(() => {});
    rmSync(join(e.data, project.id), { recursive: true, force: true });
  }
  rmSync(FOLDER, { recursive: true, force: true });
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
