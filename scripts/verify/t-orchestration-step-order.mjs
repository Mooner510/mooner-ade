// What the user must look at comes before the steps: a card and its detail screen in four states (going on, waiting for a decision, finished with a new
// result, failed), the real server over a seeded ledger. The steps are one line (how far, which step) that opens the whole list; nothing is dropped.
// Usage: VERIFY_TAB=<name> [STEP_SHOTS=<folder>] [STEP_BEFORE=1] node scripts/verify/t-orchestration-step-order.mjs   (STEP_BEFORE: only pictures, no checks)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 1500, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], BEFORE = Boolean(process.env.STEP_BEFORE), SHOTS = process.env.STEP_SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const check = (name, actual, expected = true) => { if (BEFORE) return; const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); try { return JSON.parse(text); } catch { return { status: r.status, text }; }`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await fn().catch(() => null); if (value) return value; await sleep(300); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
// The order of the pieces inside an element: each selector's top, so "A above B" is a number compare.
const tops = (root, selectors) => c.ev(`const r = document.querySelector(${JSON.stringify(root)}); return ${JSON.stringify(selectors)}.map(s => { const el = r?.querySelector(s); return el ? Math.round(el.getBoundingClientRect().top) : null; })`);
const shot = async (name, selector) => {
  await sleep(500); if (!SHOTS) return;
  await c.ev(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'start' }); return 1`); await sleep(500);
  const clip = await c.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1300), height: Math.min(r.height + 16, innerHeight - Math.max(0, r.y - 8)), scale: 1 }`);
  const r = await c.send('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
};
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `단계 순서 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [TP, TA, TR, TF, REP, ASK, RF] = Array.from({ length: 7 }, id);
const FOLDER = join(dirname(e.repo), `steporder-${Date.now().toString(36)}`);
let orchId = '', project = null;
const openOrch = async () => {
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${Date.now() - 6 * 3600_000}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.tp-board .tp-blk')`, 15000);
};
const card = title => `.tp-board .tp-blk[aria-label="${title}"]`;
const openWork = async title => { await c.ev(`document.querySelector('.tp-board .tp-blk[aria-label=${JSON.stringify(title)}] .tp-bname').click(); return 1`); await waitFor(`document.querySelector('.tp-view')`, 10000); await sleep(400); };
const back = async () => { await c.ev(`document.querySelector('.tp-back').click(); return 1`); await waitFor(`document.querySelector('.tp-board')`, 8000); await sleep(300); };
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  orchId = created.id; made.push(orchId);
  project = await call('project/open', { path: FOLDER });
  const now = Date.now(), H = 3600_000, M = 60_000, dir = join(e.data, 'orchestration', 'o', orchId);
  await call('chat/open', { projectId: project.id, id: RF, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id: RF, title: '화면 러너' });
  mkdirSync(join(dir, 'reports', REP), { recursive: true });
  const NAMES = ['장부 조사', '판단 기준 정리', '서버·프롬프트 고치기', '화면 고치기', '시험 씨앗 만들기', '전·후 캡처', '시험 돌리기', 'PR 올리기'];
  const steps = (...states) => states.map((state, index) => ({ text: NAMES[index], state }));
  const task = (tid, title, status, topicId, more = {}) => ({ id: tid, title, status, steps: steps('done', 'done', 'done', 'done', 'done', 'done', 'done', 'done'), runnerIds: [], reportIds: [], createdAt: now - 6 * H, updatedAt: now - H, topicId, ...more });
  const reportA = { id: REP, orchId, taskId: TR, title: '결정 카드 근거 담기', verdict: 'PR #525·#526 올림, 병합 안 함', by: { kind: 'orchestrator' }, createdAt: now - 2 * H, updatedAt: now - 2 * H,
    blocks: [{ type: 'text', text: '결정 카드가 근거(요약·숫자)를 담게 했어요.' }, { type: 'metrics', items: [{ label: '화면 시험', value: '6/6', tone: 'ok' }, { label: '거절 시험', value: '12 통과', tone: 'ok' }] }] };
  writeFileSync(join(dir, 'reports', REP, 'report.json'), JSON.stringify(reportA));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0,
    reports: [{ id: REP, taskId: TR, title: reportA.title, verdict: reportA.verdict, by: reportA.by, createdAt: reportA.createdAt, updatedAt: reportA.updatedAt, blocks: 2 }],
    asks: [{ id: ASK, kind: 'question', by: 'orchestrator', about: TA, question: 'PR #530을 master에 병합할까요?', state: 'open', at: now - 5 * M, summary: '검사는 모두 통과했고 새 빌드를 내야 적용돼요',
      detail: '검사 6건이 통과했어요. 병합해도 새 빌드를 내야 이 PC에 적용돼요.', options: [{ label: '병합', description: 'master에 병합합니다', recommended: true }, { label: '보류', description: 'PR만 열어 둡니다' }] }],
    tasks: [
      task(TP, '진행 중인 작업', 'active', 'going', { steps: steps('done', 'done', 'done', 'doing', 'todo', 'todo', 'todo', 'todo'), updatedAt: now - 5 * M }),
      task(TA, '내 결정을 기다리는 작업', 'active', 'ask', { steps: steps('done', 'done', 'done', 'done', 'done', 'done', 'done', 'doing'), updatedAt: now - 5 * M }),
      task(TR, '끝나서 결과가 새로 온 작업', 'done', 'result', { reportIds: [REP], closedAt: now - 2 * H, updatedAt: now - 2 * H, summary: 'PR #525·#526을 올렸어요. 병합·배포는 하지 않았어요.',
        check: ['보드의 결정 카드에 요약·숫자가 보이는지: PR #526의 전·후 화면'], unverified: ['실제 AI 러너가 새 규칙대로 카드를 채우는지는 돌려 보지 않았어요'], evidence: { report: REP, blocks: [2] } }),
      task(TF, '실패한 작업', 'active', 'fail', { runnerIds: [RF], steps: steps('done', 'done', 'done', 'doing', 'todo', 'todo', 'todo', 'todo'), updatedAt: now - 30 * M })],
    runners: [{ id: RF, orchId, chatId: RF, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title: '화면 러너', task: '화면을 고쳐라', state: 'live', startedAt: now - H, turns: 3, costUsd: 0.3, taskId: TF, report: { status: 'failed', summary: '빌드가 깨져 4단계에서 멈췄어요', at: now - 30 * M } }] }));
  restart();
  const board = await until(async () => { const b = await call('orch/board', { id: orchId }); return b.tasks?.length === 4 ? b : null; }, 60000);
  check('S1 the server reads the seeded board back (4 tasks)', Boolean(board));
  await openOrch();
  const CARDS = { going: '진행 중인 작업', ask: '내 결정을 기다리는 작업', result: '끝나서 결과가 새로 온 작업', fail: '실패한 작업' };
  const order = {};
  for (const [key, title] of Object.entries(CARDS)) {
    await shot(`card-${key}`, card(title));
    order[key] = await tops(card(title), ['.tp-turns, .tp-dec, .tp-line, .tp-res', '.tp-now', '.tp-subs']);
  }
  console.log('card tops', JSON.stringify(order));
  for (const key of ['ask', 'result', 'fail']) check(`K1 ${key}: what waits on the user sits above the "지금" step line`, order[key][0] !== null && order[key][1] !== null && order[key][0] < order[key][1]);
  check('K2 going: with nothing waiting the step line is the first thing in the body', order.going[0] === null && order.going[1] !== null);
  // The steps of a card: one line when the work bar is open, the list on a press.
  await c.ev(`document.querySelector('.tp-board .tp-blk[aria-label=${JSON.stringify(CARDS.going)}] .tp-subsum').click(); return 1`); await sleep(400);
  check('K3 the card\'s steps are one folded line first', await c.ev(`const b = document.querySelector('.tp-board .tp-blk[aria-label=${JSON.stringify(CARDS.going)}]'); return [!!b.querySelector('.wk-fold'), b.querySelectorAll('.wk-steps li').length]`), [true, 0]);
  await shot('card-going-open', card(CARDS.going));
  await c.ev(`document.querySelector('.tp-board .tp-blk[aria-label=${JSON.stringify(CARDS.going)}] .wk-fold')?.click(); return 1`); await sleep(400);
  check('K4 pressed, the whole list is there (all steps, the finished ones behind their own line)', await c.ev(`const b = document.querySelector('.tp-board .tp-blk[aria-label=${JSON.stringify(CARDS.going)}]'); return b.querySelectorAll('.wk-steps li').length + (b.querySelector('.wk-more b') ? Number(b.querySelector('.wk-more b').textContent) : 0)`), 8);
  await shot('card-going-list', card(CARDS.going));
  // The detail screens.
  for (const [key, title] of Object.entries(CARDS)) {
    await openWork(title); await shot(`view-${key}`, '.tp-view');
    const tabs = await c.ev(`return [...document.querySelectorAll('.tp-tabs [role=tab]')].map(t => t.textContent.replace(/[0-9]+$/, '').trim())`);
    if (key === 'going') check('V1 tabs: results before steps', tabs.indexOf('결과물') < tabs.indexOf('단계'));
    const stat = await has('.tp-view .tp-stat .tp-now');
    check(`V2 ${key}: the step line above the tabs only when nothing waits on the user`, stat, key === 'going');
    if (key === 'going') { await c.clickSel('.tp-tabs [role=tab]', '단계'); await sleep(400); await shot('view-going-steps', '.tp-view'); check('V3 the 단계 tab still lists every step', await c.ev(`return document.querySelectorAll('.tp-panel .wk-steps li').length`), 5); }
    await back();
  }
} finally {
  if (project?.id) await call('chat/close', { projectId: project.id, id: RF, forget: true }).catch(() => {});
  if (project?.id) await call('project/close', { projectId: project.id, force: true }).catch(() => {});
  if (orchId) await c.ev(`localStorage.removeItem('ade.orch.seen.${orchId}'); return 1`).catch(() => {});
  for (const orch of made) await call('orch/delete', { id: orch }).catch(() => {});
  rmSync(FOLDER, { recursive: true, force: true, maxRetries: 5 });
  if (await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
if (!BEFORE) { const failed = results.filter(ok => !ok).length; console.log(failed ? `${failed} FAILED` : `ALL ${results.length} PASSED`); process.exit(failed ? 1 : 0); }
console.log('shots taken');
process.exit(0);
