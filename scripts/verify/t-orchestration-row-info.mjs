// Every kind of row says enough to judge it where it stands (the real server, a seeded ledger): a result says what was asked, its outcome, what to check and
// what was not verified, with the numbers of its report; its line counts those; "지금" says which step the work is on; a waiting line says when it is looked at
// again; a problem says at which step it stopped. A result from before these fields (no check, no evidence) still shows what was asked and its report's numbers.
// Usage: VERIFY_TAB=<name> [ROW_SHOTS=<folder>] [ROW_BEFORE=1] node scripts/verify/t-orchestration-row-info.mjs   (ROW_BEFORE: only the pictures, no checks)
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1700, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], BEFORE = Boolean(process.env.ROW_BEFORE);
const check = (name, actual, expected = true) => { if (BEFORE) return; const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); try { return JSON.parse(text); } catch { return { status: r.status, text }; }`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const text = selector => c.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return ''; const copy = el.cloneNode(true); copy.querySelectorAll('.icon').forEach(icon => icon.remove()); return copy.textContent.replace(/\\s+/g, ' ').trim();`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await fn().catch(() => null); if (value) return value; await sleep(300); } return null; };
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `e.textContent.includes(${JSON.stringify(words)})` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]`);
  if (!at) return false; await c.click(...at); await sleep(500); return true;
};
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const SHOTS = process.env.ROW_SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
// A picture of one part of the screen (the element and a margin), so the rows can be read.
const shot = async (name, selector) => {
  await sleep(500); if (!SHOTS) return;
  if (selector) { await c.ev(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'start' }); return 1`); await sleep(600); }
  const clip = selector ? await c.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1400), height: Math.min(r.height + 16, innerHeight - Math.max(0, r.y - 8)), scale: 1 }`) : null;
  const r = await c.send('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
};
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `행 정보 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [TA, TB, TC, TD, TE, TF, RA, RC, RD, RF, PA, PC] = Array.from({ length: 12 }, id);
const FOLDER = join(dirname(e.repo), `rowinfo-${Date.now().toString(36)}`);
let orchId = '', project = null;
const openOrch = async () => {
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${Date.now() - 6 * 3600_000}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.tp-board .tp-blk')`, 15000);
};
const openTab = async tab => {
  if (!await has('.tp-view')) { await clickIn('.tp-board .tp-bname'); await waitFor(`document.querySelector('.tp-view')`, 10000); }
  await clickIn('.tp-tabs [role=tab]', tab); await sleep(400);
};
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  orchId = created.id; made.push(orchId);
  project = await call('project/open', { path: FOLDER });
  const now = Date.now(), H = 3600_000, M = 60_000;
  // The runner at work has said something in its own conversation: the board's "last line".
  await call('chat/open', { projectId: project.id, id: RD, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id: RD, title: '행 정보 러너' });
  await call('chat/open', { projectId: project.id, id: RF, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id: RF, title: '화면 러너' });
  const says = async (chat, said) => {
    const events = join(e.data, project.id, 'chat', chat, 'events.jsonl');
    const stored = await until(async () => { const lines = readFileSync(events, 'utf8').split('\n').filter(Boolean); return lines.some(line => line.includes('"title"')) ? lines : null; }, 8000);
    const seq = stored?.length ?? 0, usage = { input: 10, output: 5, cacheRead: 0, cacheCreate: 0 };
    appendFileSync(events, [{ kind: 'user', text: '일해라', images: 0, previews: [], shells: 0, by: 'plugin', seq: seq + 1, at: now }, { kind: 'message', role: 'assistant', id: `seed-${chat}`, parentToolUseId: null, blocks: [{ type: 'text', text: said }], usage, seq: seq + 2, at: now + 1 },
      { kind: 'result', status: 'success', text: 'done', sessionId: 'seed', costUsd: 0.2, usage, contextWindow: null, durationMs: 5, turns: 1, auth: 'login', seq: seq + 3, at: now + 2 }].map(line => JSON.stringify(line)).join('\n') + '\n');
  };
  await says(RD, 'Reading the real ledger now (104 finished tasks, 77 reports) to count which information is missing on each row.');
  await says(RF, '시험 세션이 다른 러너의 소스를 가리키고 있어 화면을 찍지 못했습니다.');
  const ledgerFile = join(e.data, 'orchestration', 'o', orchId, 'ledger.json'), reportsDir = join(e.data, 'orchestration', 'o', orchId, 'reports');
  mkdirSync(dirname(ledgerFile), { recursive: true });
  const runner = (rid, title, task, more = {}) => ({ id: rid, orchId, chatId: rid, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task, state: 'archived', startedAt: now - 5 * H, turns: 3, costUsd: 0.3, ...more });
  const steps = (...states) => states.map((state, index) => ({ text: ['장부 조사', '판단 기준 정리', '서버·프롬프트 고치기', '화면 고치기', '전·후 캡처', 'PR 올리기'][index], state }));
  const task = (tid, title, status, more = {}) => ({ id: tid, title, status, steps: steps('done', 'done', 'done'), runnerIds: [], reportIds: [], createdAt: now - 6 * H, updatedAt: now - H, topicId: 'rows', ...more });
  const reportA = { id: PA, orchId, taskId: TA, title: '결정을 카드 안에만 + 카드에 근거 담기', verdict: 'PR #525·#526 올림, 병합 안 함', by: { kind: 'runner', id: RA, title: '결정 카드 러너' }, createdAt: now - 2 * H, updatedAt: now - 2 * H,
    blocks: [{ type: 'text', text: '결정 카드가 작업 카드 밖에 뜨지 않고, 근거(요약·숫자)를 담게 했어요.' }, { type: 'metrics', items: [{ label: '화면 시험', value: '6/6', tone: 'ok' }, { label: '근거 있는 카드(전)', value: '0/59', tone: 'err' }, { label: '거절 시험', value: '12 통과', tone: 'ok' }] }, { type: 'text', text: '가정: 실제 AI는 돌리지 않았어요.', fold: '가정과 한계' }] };
  const reportC = { id: PC, orchId, taskId: TC, title: '피드백 제보 점검', by: { kind: 'runner', id: RC, title: '제보 러너' }, createdAt: now - 4 * H, updatedAt: now - 4 * H,
    blocks: [{ type: 'text', text: '이 PC의 제보 15건을 읽었어요.' }, { type: 'metrics', items: [{ label: '읽은 제보', value: '15' }, { label: '오케스트레이터 관련', value: '4' }, { label: '적용 권고', value: '1', tone: 'warn' }] }] };
  const head = report => ({ id: report.id, taskId: report.taskId, title: report.title, ...(report.verdict && { verdict: report.verdict }), by: report.by, createdAt: report.createdAt, updatedAt: report.updatedAt, blocks: report.blocks.length });
  for (const report of [reportA, reportC]) { mkdirSync(join(reportsDir, report.id), { recursive: true }); writeFileSync(join(reportsDir, report.id, 'report.json'), JSON.stringify(report)); }
  writeFileSync(ledgerFile, JSON.stringify({ rev: 0, asks: [], reports: [head(reportA), head(reportC)],
    tasks: [
      // A result written the new way: what to check, what was not verified, the report blocks that show it.
      task(TA, '결정 카드 근거 담기', 'done', { runnerIds: [RA], reportIds: [PA], closedAt: now - 2 * H, updatedAt: now - 2 * H,
        summary: 'PR #525(결정 카드 안에만)와 #526(카드에 근거 담기)을 올렸어요. 병합·배포는 하지 않았어요.',
        check: ['보드의 결정 카드에 요약·숫자가 보이는지: PR #526의 전·후 화면', '거절 문구가 무엇을 넣을지 알려 주는지: tests/orchestration-blocked.test.mjs'], unverified: ['실제 AI 러너가 새 규칙대로 카드를 채우는지는 돌려 보지 않았어요'], evidence: { report: PA, blocks: [2] } }),
      // Nothing to check: a merge that passed.
      task(TB, '원격 대주제·효율 병합', 'done', { runnerIds: [], closedAt: now - 3 * H, updatedAt: now - 3 * H, summary: 'PR #523을 master에 병합했어요(병합 커밋 41724f68). 검사 6건 모두 통과.', check: [] }),
      // Written before: a long summary pointing at its report, no check, no evidence.
      task(TC, '피드백 제보 점검', 'done', { runnerIds: [RC], reportIds: [PC], closedAt: now - 4 * H, updatedAt: now - 4 * H,
        summary: '제보 전체는 못 읽고(Hub 접근 권한 없음) 이 PC의 15건만 읽었다. 오케스트레이터 4건 중 적용 권고는 #65(PR #523 병합) 하나, #60은 보류. 보고서 참조.' }),
      task(TD, '모든 행에 판단 정보', 'active', { runnerIds: [RD], steps: steps('done', 'done', 'doing', 'todo', 'todo', 'todo'), updatedAt: now - 5 * M }),
      task(TE, '결정 카드 수정 병합', 'waiting', { steps: steps('done', 'todo'), blockedOn: { kind: 'external', who: '병합 러너', what: 'PR #525·#526 병합이 끝나기를 기다려요', since: now - 20 * M, recheckAt: now + 40 * M }, updatedAt: now - 20 * M }),
      task(TF, '전·후 화면 찍기', 'active', { runnerIds: [RF], steps: steps('done', 'done', 'done', 'doing', 'todo'), updatedAt: now - 30 * M })
    ],
    runners: [runner(RA, '결정 카드 러너', '결정 카드에 결정에 필요한 근거를 담게 하라. 보고서를 참조로만 걸지 말고 요약·숫자·그림을 카드에 넣게 한다.', { taskId: TA, report: { status: 'done', summary: 'PR #525·#526 올림', at: now - 2 * H } }),
      runner(RC, '제보 러너', '무너에이드 피드백 제보를 읽고 오케스트레이터 관련 요청 중 아직 작업되지 않은 것을 찾아 적용할 가치를 판단하라.', { taskId: TC, report: { status: 'done', summary: '15건 읽음', at: now - 4 * H } }),
      runner(RD, '행 정보 러너', '보드의 결과·지금·대기 행이 열어 보지 않아도 판단할 정보를 담게 하라.', { taskId: TD, state: 'live', startedAt: now - H }),
      runner(RF, '화면 러너', '바뀐 화면의 전·후를 찍어라.', { taskId: TF, state: 'live', startedAt: now - H, report: { status: 'blocked', summary: '시험 세션이 다른 러너의 소스를 가리켜 화면을 찍지 못함', at: now - 30 * M } })] }));
  restart();
  const board = await until(async () => { const b = await call('orch/board', { id: orchId }); return b.tasks?.length === 6 && b.runners?.some(r => r.lastLine) ? b : null; }, 60000);
  check('S1 the server reads the seeded board back (6 tasks, a runner with a last line)', Boolean(board));

  await openOrch();
  await shot('board', '.tp-board .tp-blk');
  const nowLine = await text('.tp-board .tp-blk .tp-now');
  check('N1 지금 says the step the work is on and how far it is', /3\/6/.test(nowLine) && nowLine.includes('서버·프롬프트 고치기'), true);

  await openTab('결과물');
  await shot('results', '.tp-panel');
  // Every new result is open as a card (Decisions.tsx useFolds): found by its title.
  const resultOf = title => `[...document.querySelectorAll('.tp-panel .tp-res')].find(el => el.querySelector('.tp-res-title')?.textContent.includes(${JSON.stringify(title)}))`;
  const resultText = title => c.ev(`return (${resultOf(title)})?.textContent.replace(/\\s+/g, ' ') ?? ''`);
  check('L1 a result with no check says there is nothing to check', await c.ev(`return [...(${resultOf('원격 대주제·효율 병합')})?.querySelectorAll('.tp-res-n') ?? []].map(el => el.textContent.trim())`), ['확인할 것 없음']);
  check('L2 an old result says its outcome (its summary)', (await resultText('피드백 제보 점검')).includes('제보 전체는 못 읽고'));
  const card = await text('.tp-panel .tp-res');
  check('C1 the open result leaves out what the orchestrator told the runner (맡긴 일)', !card.includes('맡긴 일') && !card.includes('결정 카드에 결정에 필요한 근거를 담게 하라'));
  check('C2 its outcome comes first (the report verdict)', card.includes('PR #525·#526 올림, 병합 안 함'));
  check('C3 what to check is a list', await c.ev(`return document.querySelectorAll('.tp-panel .tp-res .tp-res-check li').length`), 2);
  check('C4 what was not verified is apart', (await text('.tp-panel .tp-res .tp-res-gap')).includes('실제 AI 러너가'));
  check('C5 the report blocks it named are in the card', await waitFor(`[...document.querySelectorAll('.tp-panel .tp-res .tp-evidence')].some(el => el.textContent.includes('6/6'))`, 8000));
  check('C6 its head counts what to check and what was not verified', await c.ev(`return [...document.querySelector('.tp-panel .tp-res').querySelectorAll('.tp-dec-head .tp-res-n')].map(el => el.textContent.trim())`), ['확인할 것 2', '못 한 것 1']);
  await shot('result-new', '.tp-panel .tp-res');
  check('O1 an old result leaves out what its runner was told', !(await resultText('피드백 제보 점검')).includes('무너에이드 피드백 제보를 읽고'));
  check('O2 an old result shows the numbers of its report by itself', await waitFor(`[...((${resultOf('피드백 제보 점검')})?.querySelectorAll('.tp-evidence') ?? [])].some(el => el.textContent.includes('적용 권고'))`, 8000));
  await shot('result-old', '.tp-panel .tp-res');

  await openTab('작업');
  await shot('tasks', '.tp-panel');
  const wait = await c.ev(`const el = [...document.querySelectorAll('.tp-panel .tp-tr')].find(e => e.textContent.includes('결정 카드 수정 병합')); return el ? el.textContent.replace(/\\s+/g, ' ') : ''`);
  check('W1 a waiting line says what, who and when it is looked at again', wait.includes('병합 러너') && wait.includes('다시 봐요'));

  await openTab('확인 필요');
  if (!await has('.tp-panel .tp-dec')) await clickIn('.tp-panel .tp-line[data-t=problem]');
  await shot('problem', '.tp-panel');
  check('P1 a problem says at which step it stopped', (await text('.tp-panel .tp-dec')).includes('4/5'));
} finally {
  if (project?.id) for (const chat of [RD, RF]) await call('chat/close', { projectId: project.id, id: chat, forget: true }).catch(() => {});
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
