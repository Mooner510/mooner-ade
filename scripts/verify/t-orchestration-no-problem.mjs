// There is no "문제" state: a task closed as failed is a plain result, a runner's failed or blocked report is 진행 중 until the orchestrator handles it, and one nobody
// handled for STUCK.minutes becomes a decision card (retry / close); a notice (an old ledger's) is not shown at all. Seeded ledger, the real server (its stuck check runs at start).
// Usage: VERIFY_OUT=<session> [NP_SHOTS=<folder>] node scripts/verify/t-orchestration-no-problem.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 1500, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], SHOTS = process.env.NP_SHOTS ?? '', BEFORE = Boolean(process.env.NP_BEFORE);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const check = (name, actual, expected = true) => { if (BEFORE) return; const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); try { return JSON.parse(text); } catch { return { status: r.status, text }; }`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await fn().catch(() => null); if (value) return value; await sleep(300); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const shot = async (name, selector) => {
  await sleep(500); if (!SHOTS) return;
  await c.ev(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'start' }); return 1`); await sleep(500);
  const clip = await c.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1300), height: Math.min(r.height + 16, 1500), scale: 1 }`);
  const r = await c.send('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
};
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `문제 없음 ${Date.now().toString(36)}`, id = () => randomUUID();
const [T1, T2, T3, T4, T5, R2, R3, R4, R5, N1] = Array.from({ length: 10 }, id);
const FOLDER = join(dirname(e.repo), `noprob-${Date.now().toString(36)}`), FAR = join(dirname(e.repo), `noprob-far-${Date.now().toString(36)}`);
let orchId = '', project = null;
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  orchId = created.id;
  project = await call('project/open', { path: FOLDER });
  const now = Date.now(), H = 3600_000, M = 60_000, dir = join(e.data, 'orchestration', 'o', orchId);
  const steps = state => ['조사', '고치기', '시험'].map((text, index) => ({ text, state: state === 'mix' ? (index === 0 ? 'done' : index === 1 ? 'doing' : 'todo') : state }));
  const task = (tid, title, status, topicId, more = {}) => ({ id: tid, title, status, steps: steps('mix'), runnerIds: [], reportIds: [], createdAt: now - 6 * H, updatedAt: now - 5 * M, topicId, ...more });
  const runner = (rid, title, more = {}) => ({ id: rid, orchId, chatId: rid, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task: '맡은 일', state: 'live', startedAt: now - 6 * H, turns: 2, costUsd: 0.2, ...more });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0, reports: [],
    asks: [{ id: N1, kind: 'notice', by: R5, question: 'changed files outside the projects', notice: { type: 'outside', folder: FAR, files: ['notes.txt'], count: 1 }, state: 'open', at: now - 3 * M }],
    tasks: [
      // 1. the orchestrator closed it as failed
      task(T1, '배포 전 미리보기 검수', 'failed', 'k1', { steps: steps('mix'), closedAt: now - 10 * M, updatedAt: now - 10 * M, summary: '미리보기 서버가 뜨지 않아 검수하지 못했어요.', check: [], unverified: ['실제 화면은 열어 보지 못했어요'] }),
      // 2. a runner reported a failure a few minutes ago: still in progress, nothing asked yet
      task(T2, '실패를 막 보고한 일', 'active', 'k2', { runnerIds: [R2] }),
      // 2b. the same, but nobody handled it for hours: ADE asks
      task(T3, '오래 방치된 실패', 'active', 'k3', { runnerIds: [R3], updatedAt: now - 3 * H - 10 * M }),
      // 3. a runner's blocked report with no reason waited as an error for hours: ADE asks
      // 4. a notice (files changed outside the project): it stops nothing
      task(T5, '프로젝트 밖 파일을 바꾼 일', 'active', 'k5', { runnerIds: [R5] }),
      task(T4, '이유 없이 막힌 일', 'waiting', 'k4', { runnerIds: [R4], blockedOn: { kind: 'error', what: '테스트 계정이 없습니다.', since: now - 3 * H } })],
    runners: [
      runner(R2, '방금 실패한 러너', { taskId: T2, report: { status: 'failed', summary: '빌드가 깨졌어요.', at: now - 4 * M } }),
      runner(R3, '오래 멈춘 러너', { taskId: T3, report: { status: 'failed', summary: '의존성 설치가 실패했어요.', at: now - 3 * H } }),
      runner(R5, '일하는 러너', { taskId: T5, status: 'working' }),
      runner(R4, '막힌 러너', { taskId: T4, report: { status: 'blocked', summary: '테스트 계정이 없습니다.', at: now - 3 * H } })] }));
  writeFileSync(join(dir, 'seen.json'), JSON.stringify({ since: now - 6 * H, reports: {}, tasks: {} })); // the server keeps what the user has seen (#552): what closed after since is new
  restart();
  const board = await until(async () => { const b = await call('orch/board', { id: orchId }); return b.tasks?.length === 5 ? b : null; }, 60000);
  check('S1 the server reads the seeded board back', Boolean(board));
  // The stuck check ran at start: the two old stops are now decisions, the recent one is not.
  const inbox = BEFORE ? { asks: [] } : await until(async () => { const i = await call('orch/inbox', { id: orchId }); return i.asks?.filter(a => a.kind !== 'notice').length >= 2 ? i : null; }, 30000);
  const cards = (inbox?.asks ?? []).filter(a => a.kind !== 'notice');
  console.log('cards', JSON.stringify(cards.map(a => ({ q: a.question, o: a.options?.map(o => o.label), task: a.taskId }))));
  check('A1 the two stops nobody handled became decision cards (retry / close)', cards.length === 2 && cards.every(a => JSON.stringify(a.options.map(o => o.label)) === JSON.stringify(['다시 시도', '닫기'])));
  check('A2 the recent failure has no card yet', !cards.some(a => a.taskId === T2));
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${now - 6 * H}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(600); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.tp-board .tp-blk')`, 15000);
  await sleep(1200);
  await shot(BEFORE ? 'before-board' : 'board', '.tp-board');
  const text = await c.ev(`return document.querySelector('.tp-board')?.innerText ?? ''`);
  console.log(text.slice(0, 2500));
  check('B1 the word 문제 is nowhere on the board', !text.includes('문제'));
  check('B2 the task closed as failed is a plain new result: no 실패 mark, its summary says what is missing', await c.ev(`const els = [...document.querySelectorAll('.tp-board .tp-line[data-t=review], .tp-board .tp-qcard[data-t=review]')].filter(el => el.textContent.includes('배포 전 미리보기 검수')); return els.length > 0 && els.every(el => !el.querySelector('[data-k=fail]') && !el.textContent.includes('실패') ) && els.some(el => el.textContent.includes('검수하지 못했어요'))`));
  check('B3 no 알림 card or tag anywhere (an old ledger notice is not shown)', await c.ev(`return !document.querySelector('.tp-board [data-t=notice]') && !document.querySelector('.tp-board')?.innerText.includes('알림')`));
  check('B4 the runner that just failed is 진행 중 (not a problem)', await c.ev(`const b = [...document.querySelectorAll('.tp-board .tp-blk')].find(x => x.getAttribute('aria-label') === '실패를 막 보고한 일'); return !!b && b.textContent.includes('진행 중')`));
  check('B5 the two decision cards show on the board in their topics', await c.ev(`return document.querySelectorAll('.tp-board [data-t=ask]').length >= 2`));
  // open each: the stuck decisions and the failed result
  await c.ev(`const l = [...document.querySelectorAll('.tp-board .tp-line[data-t=review]')].find(b => b.textContent.includes('배포 전 미리보기')); l?.click(); return 1`); await sleep(500);
  if (BEFORE) { for (const key of ['배포 전', '실패를 막', '이유 없이']) { await c.ev(`[...document.querySelectorAll('.tp-board .tp-qcard')].forEach(a => a.querySelector('.tp-fold')?.click()); const l = [...document.querySelectorAll('.tp-board .tp-line')].find(b => b.textContent.includes(${JSON.stringify(key)})); l?.click(); return 1`); await sleep(400); await shot('before-' + key.slice(0, 2), '.tp-board'); } throw new Error('before shots done'); }
  await shot('failed-result-open', '.tp-board');
  await c.ev(`[...document.querySelectorAll('.tp-board .tp-qcard')].forEach(a => a.querySelector('.tp-fold')?.click()); return 1`); await sleep(300);
  await c.ev(`const l = [...document.querySelectorAll('.tp-board .tp-line[data-t=ask]')].find(b => b.textContent.includes('의존성') || b.textContent.includes('실패했다고')); l?.click(); return 1`); await sleep(500);
  await shot('stuck-card-open', '.tp-board');
} finally {
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  if (orchId && !process.env.NP_KEEP) await call('orch/delete', { id: orchId }).catch(() => {});
  c.close?.();
}
process.exit(results.every(Boolean) ? 0 : 1);
