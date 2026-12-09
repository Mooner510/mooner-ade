// A card goes the moment the user sends something from it (an answer, a typed word, a word about a result), and comes back with the typed words if the send
// did not take. The real server over a seeded ledger; the answer is held back in the page so that the board changes while it is on its way.
// Usage: VERIFY_OUT=<session> [SA_SHOTS=<folder>] node scripts/verify/t-orchestration-send-away.mjs   (exit code 1: a check failed)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 1500, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], SHOTS = process.env.SA_SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); try { return JSON.parse(text); } catch { return { status: r.status, text }; }`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await fn().catch(() => null); if (value) return value; await sleep(300); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
const shot = async name => { if (!SHOTS) return; await sleep(300); const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); };

// A new session starts on the first-run dialog (skipped), then the welcome screen (the recent project is opened).
await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '건너뛰기')?.click(); return 1`); await sleep(600);
await c.ev(`document.querySelector('.recent-open')?.click(); return 1`);
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name =`보낸 카드 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, T4, A1, A2, A3, A4, A5, A6] = Array.from({ length: 10 }, id);
const FOLDER = join(dirname(e.repo), `sendaway-${Date.now().toString(36)}`);
let orchId = '', project = null;
// The cards the board shows, as the rows and the open card: what is on screen right now for a title.
const onScreen = title => c.ev(`const t = ${JSON.stringify(title)}; return [...document.querySelectorAll('.tp-board .tp-qlist > *')].some(el => el.textContent.includes(t))`);
const openCard = title => c.ev(`const t = ${JSON.stringify(title)}; const el = [...document.querySelectorAll('.tp-board .tp-qlist > *')].find(el => el.textContent.includes(t)); if (!el) return 'none'; if (el.tagName === 'BUTTON') { el.click(); return 'opened'; } return 'open'`);
const openedCard = title => c.ev(`const t = ${JSON.stringify(title)}; return [...document.querySelectorAll('.tp-board .tp-qcard')].some(el => el.textContent.includes(t))`);
const openOrch = async () => {
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${Date.now() - 6 * 3600_000}, at: {} })); localStorage.removeItem('ade.orch.later.${orchId}'); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(800); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.tp-board .tp-qlist')`, 15000);
};
// The answer is held in the page (`delay`) or refused (`fail`); the page's own sends of words to the conversation are counted, or kept from reaching the conversation (`refuse`: nobody takes them).
const rig = () => c.ev(`if (window.__sa) return 1; window.__sa = { delay: 0, fail: false, refuse: false, answers: [], said: [] };
  const real = window.fetch.bind(window); window.fetch = async (url, init) => { const u = String(url);
    if (u.includes('orch/ask/answer') || u.includes('orch/ask/dismiss')) { window.__sa.answers.push(String(init?.body ?? '')); if (window.__sa.delay) await new Promise(r => setTimeout(r, window.__sa.delay)); if (window.__sa.fail) return new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500, headers: { 'Content-Type': 'application/json' } }); }
    return real(url, init); };
  const dispatch = window.dispatchEvent.bind(window); window.dispatchEvent = event => { if (event.type === 'ade:ui-send') { window.__sa.said.push(event.detail.text); if (window.__sa.refuse) return true; } return dispatch(event); }; return 1`);
const set = patch => c.ev(`Object.assign(window.__sa, ${JSON.stringify(patch)}); window.__sa.answers = []; window.__sa.said = []; return 1`);
const type = async (label, text) => { await c.ev(`const t = [...document.querySelectorAll('.tp-board textarea')].find(el => el.getAttribute('aria-label') === ${JSON.stringify(label)}); t?.focus(); return !!t`); await c.type(text); await sleep(150); };
const press = text => c.ev(`const b = [...document.querySelectorAll('.tp-board .tp-qcard button')].find(el => el.textContent.trim() === ${JSON.stringify(text)} && !el.disabled); b?.click(); return !!b`);
const choose = title => c.ev(`const t = ${JSON.stringify(title)}; const card = [...document.querySelectorAll('.tp-board .tp-qcard')].find(el => el.textContent.includes(t)); const row = card?.querySelector('.tp-opt'); row?.click(); return !!row`);
// While the answer is on its way the board changes, as it does while runners work: each change makes the page read the cards again.
const churn = async ms => { const end = Date.now() + ms; let n = 0; while (Date.now() < end) { await call('orch/update', { id: orchId, order: 50 + (n++ % 2) }); await sleep(450); } };
const present = async (title, ms) => { const seen = []; const end = Date.now() + ms; while (Date.now() < end) { seen.push(await onScreen(title)); await sleep(120); } return seen; };
const flickered = seen => { const first = seen.indexOf(false); return first >= 0 && seen.indexOf(true, first) >= 0; };

try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  orchId = created.id; made.push(orchId);
  project = await call('project/open', { path: FOLDER });
  const now = Date.now(), H = 3600_000, M = 60_000, dir = join(e.data, 'orchestration', 'o', orchId);
  mkdirSync(dir, { recursive: true });
  const steps = state => ['조사', '고치기'].map(text => ({ text, state }));
  const task = (tid, title, status, topicId, more = {}) => ({ id: tid, title, status, steps: steps('done'), runnerIds: [], reportIds: [], createdAt: now - 6 * H, updatedAt: now - H, topicId, ...more });
  const result = (tid, title, topicId, at) => task(tid, title, 'done', topicId, { closedAt: now - at, updatedAt: now - at, summary: '고쳤어요. 병합은 하지 않았어요.', check: ['화면에서 확인'], unverified: [] });
  const ask = (aid, question, at, more = {}) => ({ id: aid, kind: 'question', by: 'orchestrator', about: T1, question, state: 'open', at: now - at * M, summary: '답이 필요해요', options: [{ label: '병합', description: '병합합니다', recommended: true }, { label: '보류', description: '열어 둡니다' }], ...more });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0, reports: [],
    asks: [ask(A1, '질문 하나: 병합할까요?', 9), ask(A2, '질문 둘: 어느 쪽으로 할까요?', 8), ask(A3, '질문 셋: 글로 답할 것', 7, { options: [] }),
      ask(A4, '할 일 하나: 로그인해 주세요', 6, { kind: 'action', options: [] }), ask(A5, '질문 다섯: 실패해 볼 것', 5), ask(A6, '질문 여섯: 글로 실패해 볼 것', 4, { options: [] })],
    tasks: [task(T1, '결정을 기다리는 일', 'active', 'mix', { steps: steps('doing'), updatedAt: now - 5 * M }), result(T2, '결과 하나', 'only', 2 * H), result(T3, '결과 둘', 'only', 3 * H), result(T4, '결과 셋', 'only', 4 * H)],
    runners: [] }));
  writeFileSync(join(dir, 'seen.json'), JSON.stringify({ since: now - 6 * H, reports: {}, tasks: {} })); // the server keeps what the user has seen (#552)
  restart();
  const board = await until(async () => { const b = await call('orch/board', { id: orchId }); return b.tasks?.length === 4 ? b : null; }, 60000);
  check('S0 the server reads the seeded board back', Boolean(board));
  await openOrch(); await rig();
  check('S0 the seeded cards are on screen', await onScreen('질문 하나'), true);
  await shot('0-before');

  // ---- A. a choice on a question, the answer held back for 5 s while the board changes ----
  await set({ delay: 5000 });
  await openCard('질문 하나'); await sleep(300);
  check('A1 the question opens in place', await openedCard('질문 하나'), true);
  await choose('질문 하나');
  await sleep(150);
  check('A2 the card is gone at once after the choice', await onScreen('질문 하나'), false);
  const watchA = churn(4200), seenA = await present('질문 하나', 4200); await watchA;
  await shot('A-in-flight');
  check('A3 it does not come back while the answer is on its way and the board changes', flickered(seenA), false);
  await sleep(1500);
  check('A4 after the answer arrived it stays gone', await onScreen('질문 하나'), false);
  check('A5 exactly one answer was sent', (await c.ev(`return window.__sa.answers.length`)), 1);

  // ---- B. words typed into a question ----
  await set({ delay: 5000 });
  await openCard('질문 셋'); await sleep(300);
  await type('답 쓰기', '이렇게 해 주세요');
  await press('보내기'); await sleep(150);
  check('B1 the card is gone at once after the words are sent', await onScreen('질문 셋'), false);
  const watchB = churn(4200), seenB = await present('질문 셋', 4200); await watchB;
  check('B2 it does not come back while the answer is on its way and the board changes', flickered(seenB), false);
  await sleep(1500);

  // ---- C. a thing to do, answered in words ----
  await set({ delay: 5000 });
  await openCard('할 일 하나'); await sleep(300);
  await press('했어요'); await sleep(150);
  check('C1 "했어요" takes the card away at once', await onScreen('할 일 하나'), false);
  const watchC = churn(4200), seenC = await present('할 일 하나', 4200); await watchC;
  check('C2 it does not come back while the answer is on its way and the board changes', flickered(seenC), false);
  await sleep(1500);

  // ---- D. the answer fails: the card comes back, the typed words stay ----
  await set({ delay: 0, fail: true });
  await openCard('질문 여섯'); await sleep(300);
  await type('답 쓰기', '실패해도 남아야 하는 글');
  await press('보내기');
  await until(() => c.ev(`return window.__sa.answers.length > 0`), 3000); await sleep(800);
  check('D1 a failed answer brings the card back', await onScreen('질문 여섯'), true);
  await openCard('질문 여섯'); await sleep(300);
  check('D2 and the words typed into it are still there', await c.ev(`return [...document.querySelectorAll('.tp-board textarea')].map(t => t.value)`), ['실패해도 남아야 하는 글']);
  await shot('D-failed');
  await set({ fail: true });
  await openCard('질문 다섯'); await sleep(300);
  await choose('질문 다섯'); await sleep(900);
  check('D3 a failed choice brings its card back', await onScreen('질문 다섯'), true);
  await set({ fail: false });

  // ---- E. a word about a new result ----
  const newResults = () => c.ev(`return [...document.querySelectorAll('.tp-board .tp-qcard[data-t=review]')].filter(el => !el.dataset.done).map(el => el.textContent)`);
  await set({ refuse: false });
  await openCard('결과 하나'); await sleep(300);
  check('E0 a new result opens in place', await openedCard('결과 하나'), true);
  await type('이 결과에 대해 쓰기', '이 부분이 궁금해요');
  await press('묻기'); await sleep(400);
  check('E1 the word went to the orchestrator once', (await c.ev(`return window.__sa.said.length`)), 1);
  check('E2 and the result leaves the new ones at once', (await newResults()).some(text => text.includes('결과 하나')), false);
  await shot('E-sent');
  check('E3 the other new results stay', (await newResults()).length, 2);
  // Not taken by any conversation: the result comes back with the words.
  await set({ refuse: true });
  await openCard('결과 둘'); await sleep(300);
  await type('이 결과에 대해 쓰기', '다시 해 주세요 글');
  await press('다시 시키기'); await sleep(700);
  check('E4 a word that no conversation took brings the result back', (await newResults()).some(text => text.includes('결과 둘')), true);
  await openCard('결과 둘'); await sleep(300);
  check('E5 with the words that were typed', await c.ev(`return [...document.querySelectorAll('.tp-board .tp-res textarea')].map(t => t.value)`), ['다시 해 주세요 글']);
  await shot('E-refused');
  await set({ refuse: false });
  await press('다시 시키기'); await sleep(500);
  check('E6 sent for real, the result leaves again', (await newResults()).some(text => text.includes('결과 둘')), false);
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
