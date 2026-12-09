// What the user sent from a card is work for the orchestrator: a finished task it is still taking up an answer or a word about shows as in progress (not as
// finished), and goes back to finished when it has. The real server over a seeded ledger; the orchestrator's own turn is not run (no login in the session), so
// the task stays in progress, which is what is looked at. Usage: VERIFY_OUT=<session> [FW_SHOTS=<folder>] node scripts/verify/t-orchestration-follow.mjs
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 1500, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], SHOTS = process.env.FW_SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); try { return JSON.parse(text); } catch { return { status: r.status, text }; }`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await fn().catch(() => null); if (value) return value; await sleep(300); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
const shot = async name => { if (!SHOTS) return; await sleep(400); const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); };

await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '건너뛰기')?.click(); return 1`); await sleep(600);
await c.ev(`document.querySelector('.recent-open')?.click(); return 1`);
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `이어서 처리 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, A1] = Array.from({ length: 4 }, id);
const FOLDER = join(dirname(e.repo), `follow-${Date.now().toString(36)}`);
let orchId = '', project = null;
const openOrch = async () => {
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${Date.now() - 6 * 3600_000}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(800); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.tp-board .tp-qlist')`, 15000);
};
// What the board says about a piece of work: the state of its line in the topic's card (진행 중 / 끝남 ...) and whether it is among the new results.
const lineOf = title => c.ev(`const t = ${JSON.stringify(title)}; const blk = [...document.querySelectorAll('.tp-board .tp-blk')].find(b => (b.getAttribute('aria-label') || '').includes(t)); return blk ? blk.innerText.replace(/\\s+/g, ' ').slice(0, 220) : null`);
const board = () => call('orch/board', { id: orchId });
const stateOf = async title => { const b = await board(); return b.tasks.find(task => task.title === title); };
const type = async (label, text) => { await c.ev(`const t = [...document.querySelectorAll('.tp-board textarea')].find(el => el.getAttribute('aria-label') === ${JSON.stringify(label)}); t?.focus(); return !!t`); await c.type(text); await sleep(150); };
const press = text => c.ev(`const b = [...document.querySelectorAll('.tp-board .tp-qcard button')].find(el => el.textContent.trim() === ${JSON.stringify(text)} && !el.disabled); b?.click(); return !!b`);
const openCard = title => c.ev(`const t = ${JSON.stringify(title)}; const el = [...document.querySelectorAll('.tp-board .tp-qlist > *')].find(el => el.textContent.includes(t)); if (!el) return 'none'; if (el.tagName === 'BUTTON') { el.click(); return 'opened'; } return 'open'`);

try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  orchId = created.id; made.push(orchId);
  project = await call('project/open', { path: FOLDER });
  const now = Date.now(), H = 3600_000, M = 60_000, dir = join(e.data, 'orchestration', 'o', orchId);
  mkdirSync(dir, { recursive: true });
  const steps = state => ['조사', '고치기'].map(text => ({ text, state }));
  const result = (tid, title, topicId, at) => ({ id: tid, title, status: 'done', steps: steps('done'), runnerIds: [], reportIds: [], createdAt: now - 6 * H, updatedAt: now - at, closedAt: now - at, topicId, summary: 'PR을 올렸어요. 병합은 하지 않았어요.', check: ['PR 화면'], unverified: [] });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0, reports: [],
    asks: [{ id: A1, kind: 'question', by: 'orchestrator', about: T1, question: 'PR #1을 병합할까요?', state: 'open', at: now - 5 * M, summary: '검사는 모두 통과했어요', options: [{ label: '병합', description: '병합합니다', recommended: true }, { label: '보류', description: '열어 둡니다' }] }],
    tasks: [result(T1, '병합할 PR', 'm1', 3 * H), result(T2, '고쳐 달라고 할 결과', 'r1', 4 * H), result(T3, '건드리지 않은 결과', 'c1', 5 * H)], runners: [] }));
  restart();
  const seeded = await until(async () => { const b = await board(); return b.tasks?.length === 3 ? b : null; }, 60000);
  check('S0 the server reads the seeded board back', Boolean(seeded));
  await openOrch();
  const before = { merge: await lineOf('병합할 PR'), redo: await lineOf('고쳐 달라고 할 결과'), control: await lineOf('건드리지 않은 결과') };
  console.log('seeded', JSON.stringify(before));
  await shot('0-seeded');

  // ---- A. the user answers the orchestrator's question about a finished task ("병합"): it goes and merges ----
  await openCard('PR #1을 병합할까요?'); await sleep(300);
  await c.ev(`const card = [...document.querySelectorAll('.tp-board .tp-qcard')].find(el => el.textContent.includes('PR #1을 병합할까요?')); card?.querySelector('.tp-opt')?.click(); return 1`);
  await sleep(1800);
  const a = await stateOf('병합할 PR');
  console.log('A task', JSON.stringify({ status: a.status, following: a.following ?? null }), '| line:', await lineOf('병합할 PR'));
  check('A1 the card is gone', await c.ev(`return ![...document.querySelectorAll('.tp-board .tp-qlist > *')].some(el => el.textContent.includes('PR #1을 병합할까요?'))`), true);
  check('A2 the server says the orchestrator is still taking the answer up', a.following === true);
  check('A3 the board shows the task in progress, not finished', (await lineOf('병합할 PR'))?.includes('진행 중') === true);
  await shot('A-answered');

  // ---- B. the user writes about a result: "다시 시키기" ----
  await openCard('고쳐 달라고 할 결과'); await sleep(300);
  await type('이 결과에 대해 쓰기', '이 부분을 고쳐서 다시 해 주세요');
  await press('다시 시키기'); await sleep(1800);
  const b = await stateOf('고쳐 달라고 할 결과');
  console.log('B task', JSON.stringify({ status: b.status, following: b.following ?? null }), '| line:', await lineOf('고쳐 달라고 할 결과'));
  check('B1 the server says the orchestrator is still taking the word up', b.following === true);
  check('B2 the board shows the result\'s task in progress', (await lineOf('고쳐 달라고 할 결과'))?.includes('진행 중') === true);
  check('B3 it is not among the new results any more (checked) and not listed as finished work', await c.ev(`return ![...document.querySelectorAll('.tp-board .tp-qlist > *')].some(el => el.textContent.includes('고쳐 달라고 할 결과'))`), true);
  await shot('B-written');

  // ---- C. the work nobody said anything about stays as it was ----
  const control = await stateOf('건드리지 않은 결과');
  check('C1 the untouched result is not followed', control.following ?? false, false);
  check('C2 and still shows as a new result', (await c.ev(`return [...document.querySelectorAll('.tp-board .tp-qlist > *')].some(el => el.textContent.includes('건드리지 않은 결과'))`)), true);
} finally {
  if (project?.id) await call('project/close', { projectId: project.id, force: true }).catch(() => {});
  if (orchId) await c.ev(`localStorage.removeItem('ade.orch.seen.${orchId}'); localStorage.removeItem('ade.orch.later.${orchId}'); return 1`).catch(() => {});
  for (const orch of made) await call('orch/delete', { id: orch }).catch(() => {});
  rmSync(FOLDER, { recursive: true, force: true, maxRetries: 5 });
  if (await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
