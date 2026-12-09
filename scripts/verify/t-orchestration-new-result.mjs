// A new result is a row that opens in place, as a decision's row does (one part, one rule): pictures and checks of the board's card and the topic's tabs, the
// real server over a seeded ledger. Usage: VERIFY_OUT=<session> [NR_SHOTS=<folder>] [NR_BEFORE=1] node scripts/verify/t-orchestration-new-result.mjs   (NR_BEFORE: pictures only)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 1700, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], BEFORE = Boolean(process.env.NR_BEFORE), SHOTS = process.env.NR_SHOTS ?? '';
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
  const clip = await c.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1300), height: Math.min(r.height + 16, innerHeight - Math.max(0, r.y - 8)), scale: 1 }`);
  const r = await c.send('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
};
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `새 결과 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, T4, REP, ASK] = Array.from({ length: 6 }, id);
const FOLDER = join(dirname(e.repo), `newres-${Date.now().toString(36)}`);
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
// What a row of the list is: a button that says it is closed (aria-expanded=false) and opens the card in place, never a link out. `inside`: where to look.
const rows = inside => c.ev(`const r = document.querySelector(${JSON.stringify(inside)}); return [...r.querySelectorAll('.tp-qlist > *')].map(el => ({ tag: el.tagName, cls: el.className, t: el.dataset.t ?? null, open: el.tagName === 'ARTICLE', text: (el.querySelector('.tp-line-t, .tp-res-title, .tp-dec-q')?.textContent ?? '').slice(0, 40), exp: el.getAttribute('aria-expanded'), href: el.getAttribute('href') }))`);
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  orchId = created.id; made.push(orchId);
  project = await call('project/open', { path: FOLDER });
  const now = Date.now(), H = 3600_000, M = 60_000, dir = join(e.data, 'orchestration', 'o', orchId);
  mkdirSync(join(dir, 'reports', REP), { recursive: true });
  const reportA = { id: REP, orchId, taskId: T2, title: '결정 카드 근거 담기', verdict: 'PR #525·#526 올림, 병합 안 함', by: { kind: 'orchestrator' }, createdAt: now - 2 * H, updatedAt: now - 2 * H,
    blocks: [{ type: 'text', text: '결정 카드가 근거(요약·숫자)를 담게 했어요.' }, { type: 'metrics', items: [{ label: '화면 시험', value: '6/6', tone: 'ok' }, { label: '거절 시험', value: '12 통과', tone: 'ok' }] }] };
  writeFileSync(join(dir, 'reports', REP, 'report.json'), JSON.stringify(reportA));
  const steps = state => ['조사', '고치기', '시험'].map(text => ({ text, state }));
  const task = (tid, title, status, topicId, more = {}) => ({ id: tid, title, status, steps: steps('done'), runnerIds: [], reportIds: [], createdAt: now - 6 * H, updatedAt: now - H, topicId, ...more });
  const result = (tid, title, topicId, at, more = {}) => task(tid, title, 'done', topicId, { closedAt: now - at, updatedAt: now - at, summary: 'PR #525·#526을 올렸어요. 병합·배포는 하지 않았어요.',
    check: ['보드의 결정 카드에 요약·숫자가 보이는지'], unverified: ['실제 AI 러너가 새 규칙대로 카드를 채우는지는 돌려 보지 않았어요'], ...more });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0,
    reports: [{ id: REP, taskId: T2, title: reportA.title, verdict: reportA.verdict, by: reportA.by, createdAt: reportA.createdAt, updatedAt: reportA.updatedAt, blocks: 2 }],
    asks: [{ id: ASK, kind: 'question', by: 'orchestrator', about: T1, question: 'PR #530을 master에 병합할까요?', state: 'open', at: now - 5 * M, summary: '검사는 모두 통과했고 새 빌드를 내야 적용돼요',
      options: [{ label: '병합', description: 'master에 병합합니다', recommended: true }, { label: '보류', description: 'PR만 열어 둡니다' }] }],
    tasks: [
      task(T1, '결정을 기다리는 일', 'active', 'mix', { steps: steps('doing'), updatedAt: now - 5 * M }),
      result(T2, '결과가 새로 온 일', 'mix', 2 * H, { reportIds: [REP], evidence: { report: REP, blocks: [2] } }),
      result(T3, '결과만 있는 일', 'only', 3 * H),
      result(T4, '결과만 있는 다른 일', 'only', 4 * H)],
    runners: [] }));
  writeFileSync(join(dir, 'seen.json'), JSON.stringify({ since: now - 6 * H, reports: {}, tasks: {} })); // the server keeps what the user has seen (#552): what closed after since is new
  restart();
  const board = await until(async () => { const b = await call('orch/board', { id: orchId }); return b.tasks?.length === 4 ? b : null; }, 60000);
  check('S1 the server reads the seeded board back (4 tasks)', Boolean(board));
  await openOrch();
  const topics = await c.ev(`return [...document.querySelectorAll('.tp-board .tp-blk')].map(b => b.getAttribute('aria-label'))`);
  const label = key => topics.find(t => t.includes(key)) ?? key;
  await shot('board-all', '.tp-board');
  // The rows of the board: one part for a decision, a problem and a new result. Each is a closed button that says it opens in place (a down arrow, no link out).
  await c.ev(`document.querySelector('.tp-board .tp-line[data-t=review]')?.click(); return 1`); await sleep(300);
  await c.ev(`[...document.querySelectorAll('.tp-board .tp-qcard')].forEach(a => a.querySelector('.tp-fold')?.click()); return 1`); await sleep(400);
  await shot('board-closed', '.tp-board');
  const lines = await c.ev(`return [...document.querySelectorAll('.tp-board .tp-line')].map(b => ({ t: b.dataset.t, tag: b.tagName, exp: b.getAttribute('aria-expanded'), href: b.getAttribute('href'), icon: b.querySelector('.icon, .material-symbols-outlined')?.textContent?.trim() ?? null, title: b.title }))`);
  console.log('board lines', JSON.stringify(lines));
  const ask = lines.find(l => l.t === 'ask'), review = lines.find(l => l.t === 'review');
  check('R1 a new result row is a button closed on a fold, no link out', [review?.tag, review?.exp, review?.href], ['BUTTON', 'false', null]);
  check('R2 the result row and the decision row are the same part (same arrow, same hint)', [review?.icon, review?.title], [ask?.icon, ask?.title]);
  check('R3 the arrow says "opens here", not "goes there"', review?.icon, 'expand_more');
  // Pressed, the row opens in place as the whole card: nothing leaves the screen.
  await c.ev(`[...document.querySelectorAll('.tp-board .tp-line[data-t=review]')].find(b => b.textContent.includes('결과만 있는 일'))?.click(); return 1`); await sleep(500);
  const opened = await c.ev(`const a = document.querySelector('.tp-board .tp-qcard.tp-res'); const t = x => a?.querySelector(x)?.textContent ?? '';
    return { view: !!document.querySelector('.tp-view'), card: !!a, title: t('.tp-res-title'), sum: t('.tp-res-sum'), check: t('.tp-res-check'), gap: t('.tp-res-gap'), btns: [...(a?.querySelectorAll('.tp-dec-acts button') ?? [])].map(b => b.textContent) }`);
  console.log('opened', JSON.stringify(opened));
  await shot('board-result-open', '.tp-board');
  check('R4 pressed, it opens in place (no page change)', [opened.view, opened.card, opened.title], [false, true, '결과만 있는 일']);
  check('R5 the card says what came out, what to check and what was not checked', [Boolean(opened.sum), opened.check.includes('확인할 것'), opened.gap.includes('확인하지 못한 것')], [true, true, true]);
  check('R6 the card clears the result in the same place; the way to its page is a quiet second button', opened.btns.slice(0, 2), ['확인하고 치우기', '결과 화면으로']);
  check('R7 the work bar no longer carries a 새 결과 chip that opens something else', await c.ev(`return [...document.querySelectorAll('.tp-board .tp-subsum')].some(b => b.textContent.includes('새 결과'))`), false);
  // The one with evidence and links (a decision's body is the same blocks).
  await c.ev(`[...document.querySelectorAll('.tp-board .tp-line[data-t=review]')].find(b => b.textContent.includes('결과가 새로 온 일'))?.click(); return 1`); await sleep(700);
  const rich = await c.ev(`const a = document.querySelector('.tp-board .tp-qcard.tp-res'); return { ev: !!a?.querySelector('.tp-ev, .orch-evidence, [class*=evidence]'), links: [...(a?.querySelectorAll('button, a') ?? [])].map(b => b.textContent.trim()).filter(t => t.includes('보고서')) }`);
  console.log('rich', JSON.stringify(rich));
  await shot('board-result-evidence', '.tp-board');
  check('R7b the card holds its evidence blocks and a link to the whole report', [rich.ev, rich.links.length > 0], [true, true]);
  // Clearing: the card goes, the result is counted as checked.
  await c.ev(`[...document.querySelectorAll('.tp-board .tp-qcard.tp-res .tp-dec-acts button')].find(b => b.textContent.includes('확인하고 치우기'))?.click(); return 1`); await sleep(800);
  check('R8 cleared in place: the row leaves the list of new results', await c.ev(`return [...document.querySelectorAll('.tp-board .tp-line[data-t=review]')].some(b => b.textContent.includes('결과가 새로 온 일'))`), false);
  // The topic's tabs.
  await openWork(label('결과만'));
  const first = await c.ev(`return [...document.querySelectorAll('.tp-tabs [role=tab]')].map(t => t.textContent)`); console.log('tabs', JSON.stringify(first));
  await shot('view-turn', '.tp-view');
  check('R9 the 내 차례 tab opens its first row in place, a result too', await c.ev(`const l = [...document.querySelectorAll('.tp-panel .tp-qlist > *')]; return [l[0]?.tagName, l[0]?.dataset.t]`), ['ARTICLE', 'review']);
  await c.clickSel('.tp-tabs [role=tab]', '결과물'); await sleep(500);
  await shot('view-results', '.tp-view');
  check('R10 the 결과물 tab opens its first new result too', await c.ev(`return document.querySelector('.tp-panel .tp-qlist > *')?.tagName`), 'ARTICLE');
} finally {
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
