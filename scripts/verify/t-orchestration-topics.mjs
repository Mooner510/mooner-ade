// The orchestration screen's topics: every piece of work the same card in the order of what needs the user (the finished ones folded under one line), a
// decision answered with one click inside its card, the runner of each task and its conversation, a new result read and marked seen, a topic's overview read as a
// document (the cover picked by hand), the tabs, the phone's layout, and the screen with no topic records on the server.
// The shared session has no agent that can write a ledger: the ledger (tasks with `topicId`, runners, two questions, two reports with a picture each) is written
// into the orchestrator's folder and the session's server restarted to read it; the topics' records are answered by the page itself (Fetch interception of
// `orch/topics`), and one runner is shown at work by changing the board's answer on the way (a working runner needs a real agent).
// It leaves the session as it found it. Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-topics.mjs (TOPIC_SHOTS=<folder> keeps the screenshots there)
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const texts = selector => c.ev(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map(e => { const copy = e.cloneNode(true); copy.querySelectorAll('.icon').forEach(i => i.remove()); return copy.textContent.trim().replace(/\\s+/g, ' '); })`);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `(e.textContent.includes(${JSON.stringify(words)}) || (e.getAttribute('aria-label') || '').includes(${JSON.stringify(words)}))` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(450); return true;
};
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const SHOTS = process.env.TOPIC_SHOTS ?? '';
const shot = async name => { await sleep(350); try { if (SHOTS) { const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); } else await c.shot(name); } catch (cause) { console.log('SHOT-FAILED', name, String(cause.message).slice(0, 80)); } };

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
const before = await call('app/state');
const name = `대주제 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, T4, T5, T6, T7, T8, R1, R2, R3, R4, REP1, REP2, ASK1, ASK2] = Array.from({ length: 16 }, id);
const RUNNER = `화면 러너 ${Date.now().toString(36)}`, FOLDER = join(dirname(e.repo), `topics-${Date.now().toString(36)}`);
const PNG = process.env.TOPIC_PNG;
let project = null, topicsMode = 'records', workingRunner = R1;
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  project = await call('project/open', { path: FOLDER });
  if (!project.id) throw new Error(`project/open: ${JSON.stringify(project)}`);
  const now = Date.now(), H = 3600_000;
  for (const [rid, title] of [[R1, RUNNER], [R2, '결과 러너'], [R3, '점검 러너'], [R4, '보관 러너']]) {
    const opened = await call('chat/open', { projectId: project.id, id: rid, agent: 'claude' });
    if (opened.error) throw new Error(`chat/open: ${JSON.stringify(opened.error)}`);
    await call('chat/rename', { projectId: project.id, id: rid, title });
  }
  const ledgerFile = join(e.data, 'orchestration', 'o', orch.id, 'ledger.json');
  mkdirSync(dirname(ledgerFile), { recursive: true });
  const runner = (rid, title, more = {}) => ({ id: rid, orchId: orch.id, chatId: rid, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task: '맡은 일', state: 'live', startedAt: now, turns: 0, costUsd: 0, ...more });
  const task = (tid, title, status, more = {}) => ({ id: tid, title, status, steps: [], runnerIds: [], reportIds: [], createdAt: now - 5 * H, updatedAt: now - H, ...more });
  // The two reports' pictures: the asset files of a report are kept beside its report.json (orchestration/reports.js).
  const reportsDir = join(dirname(ledgerFile), 'reports');
  const makeReport = (rid, taskId, by, title, assetName, at) => {
    mkdirSync(join(reportsDir, rid, 'assets'), { recursive: true });
    copyFileSync(PNG, join(reportsDir, rid, 'assets', assetName));
    const blocks = [{ type: 'text', text: `${title}을 확인했습니다.` }, { type: 'media', kind: 'image', asset: assetName, name: 'screen.png', alt: title }];
    writeFileSync(join(reportsDir, rid, 'report.json'), JSON.stringify({ id: rid, orchId: orch.id, taskId, title, by, createdAt: at, updatedAt: at, blocks }));
    return { id: rid, taskId, title, by, createdAt: at, updatedAt: at, blocks: blocks.length };
  };
  const reports = [makeReport(REP1, T2, { kind: 'runner', id: R2, title: '결과 러너' }, '로그인 화면 스크린샷', 'aaaaaaaaaaaa.png', now - 20 * 60_000), makeReport(REP2, T1, { kind: 'runner', id: R1, title: RUNNER }, '목록 화면 초안', 'bbbbbbbbbbbb.png', now - 3 * H)];
  writeFileSync(ledgerFile, JSON.stringify({ rev: 0, reports,
    asks: [{ id: ASK1, kind: 'question', by: R4, question: '보관 기간을 며칠로 할까요?', detail: '옛 자료를 옮기기 전에 정해야 지울 것과 남길 것을 나눌 수 있어요.', state: 'open', at: now - 4 * 60_000, options: [{ label: '30일' }, { label: '90일' }] },
      { id: ASK2, kind: 'question', by: 'orchestrator', question: '이번 주 안에 끝낼 일부터 할까요?', state: 'open', at: now - 60_000, options: [{ label: '네' }, { label: '아니요' }] }],
    tasks: [
      task(T1, '목록 화면 만들기', 'active', { topicId: 'ui', runnerIds: [R1], reportIds: [REP2], steps: [{ text: '틀 잡기', state: 'done' }, { text: '카드 그리기', state: 'doing' }] }),
      task(T2, '로그인 화면 다듬기', 'done', { topicId: 'ui', runnerIds: [R2], reportIds: [REP1], summary: '간격과 글자 크기를 맞췄어요.', closedAt: now - 20 * 60_000, updatedAt: now - 20 * 60_000 }),
      task(T5, '폰 화면 점검', 'waiting', { topicId: 'ui' }),
      task(T3, '옛 자료 옮기기', 'failed', { topicId: 'arc', summary: '권한이 없어 멈췄어요.', closedAt: now - 2 * H }),
      task(T4, '보관 정책 정하기', 'active', { topicId: 'arc', runnerIds: [R4] }),
      task(T6, '릴리스 점검', 'failed', { summary: '빌드가 깨졌어요.', closedAt: now - 3 * H }),
      task(T7, '결제 화면 조사', 'waiting'),
      task(T8, '의존성 올리기', 'done', { summary: 'react를 19.2로 올렸습니다.', closedAt: now - 30 * H, updatedAt: now - 30 * H })
    ],
    runners: [
      runner(R1, RUNNER, { taskId: T1, turns: 3, costUsd: 0.42 }), runner(R2, '결과 러너', { taskId: T2, turns: 2, costUsd: 0.31, report: { status: 'done', summary: '간격과 글자 크기를 맞췄어요.', at: now - 20 * 60_000, told: true } }),
      runner(R4, '보관 러너', { taskId: T4, turns: 1, costUsd: 0.12 })
    ] }));
  const UI_MD = ['# UI 재설계', '', '오케스트레이션 화면을 대주제 카드로 처음부터 다시 짜는 일이에요.', '', '지금 화면은 러너가 많아지면 길게 쌓여서, 내가 정할 것이 어디 있는지 찾기 어려워요.', '',
    '## Look', '- 카드 목록과 대주제 안쪽 탭까지 그려져 있어요', '', '## Decided', '- 대주제는 주제별 묶음으로 둔다 (the user said so)', '- 폰은 최소로 둔다 (assumed)', '- 비용은 달러로 보인다', '',
    '## Map', '- 전체 화면: 대주제 카드와 입력창', '- 대주제 화면: 개요, 내 차례, 작업, 결과물, 기록', '', '## Open', '- 영상 길이 한도', '', '## Next', '1. 폰 화면 점검 받기', '2. 카드 간격 맞추고 시험 통과 확인', '', '## Learned', '- 카드 안에서 결정에 답한다 (evidence: 시안 3차)'].join('\n');
  const records = [
    { id: 'ui', title: 'UI 재설계', version: 4, updatedAt: now - 2 * H, updatedBy: 'ade', understanding: UI_MD, taskIds: [T1, T2, T5], pending: 1, versions: [{ version: 4, at: now - 2 * H, by: 'ade' }, { version: 3, at: now - 20 * H, by: 'orchestrator' }], details: [{ id: 'd1', at: now - 5 * H, title: '카드 간격', line: '카드 사이는 14px로 정했어요.' }] },
    { id: 'arc', title: '아카이브 개선', version: 1, updatedAt: now - 30 * H, updatedBy: 'ade', understanding: '# 아카이브 개선\n\n오래된 자료를 어디에 얼마나 보관할지 정하는 일이에요.\n\n## Open\n- 보관 기간', taskIds: [T3, T4] }
  ];
  // The page answers `orch/topics` itself (no such route on the server yet) and shows R1 at work (the board's answer is changed on the way).
  c.ws.on('message', async raw => {
    const m = JSON.parse(raw); if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request, responseStatusCode, responseHeaders } = m.params, headers = [{ name: 'Content-Type', value: 'application/json' }];
    try {
      if (request.url.includes('/api/orch/topics')) {
        const missing = topicsMode === 'missing';
        await c.send('Fetch.fulfillRequest', { requestId, responseCode: missing ? 404 : 200, responseHeaders: headers, body: Buffer.from(JSON.stringify(missing ? { error: { code: 'NOT_FOUND', message: '없는 경로예요.' } } : { topics: records })).toString('base64') });
      } else if (request.url.includes('/api/orch/board') && responseStatusCode !== undefined) {
        const got = await c.send('Fetch.getResponseBody', { requestId }), board = JSON.parse(got.base64Encoded ? Buffer.from(got.body, 'base64').toString() : got.body);
        for (const item of board.runners ?? []) if (item.id === workingRunner) { item.status = 'working'; item.lastLine = '카드 목록의 간격을 맞추는 중이에요'; }
        await c.send('Fetch.fulfillRequest', { requestId, responseCode: responseStatusCode, responseHeaders: (responseHeaders ?? headers).filter(h => h.name.toLowerCase() !== 'content-length'), body: Buffer.from(JSON.stringify(board)).toString('base64') });
      } else await c.send('Fetch.continueRequest', { requestId });
    } catch { await c.send('Fetch.continueRequest', { requestId }).catch(() => {}); }
  });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/orch/topics*' }, { urlPattern: '*/api/orch/board*', requestStage: 'Response' }] });
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.tasks?.length === 8 ? board : null; }, 60000);
  check('S1 the server reads the ledger back: tasks with their topic, the reports, the questions', seeded && [seeded.tasks.length, seeded.reports.length, seeded.asks?.length ?? null], [8, 2, 2]);
  // The user first looked at this orchestrator a day ago: what ended since is new.
  await c.ev(`localStorage.setItem('ade.orch.seen.${orch.id}', JSON.stringify({ base: ${now - 24 * H}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 10000);
  await c.clickSel('.orch-list .folder-head', name);

  // ---- 진행 확인: every piece of work is the same card, in the order of what needs the user ----
  const O = '.orch:not([hidden])', card = title => `${O} .tp-blk[aria-label="${title}"]`;
  const ORDER = ['아카이브 개선', '릴리스 점검', 'UI 재설계', '결제 화면 조사'];
  check('B1 every piece of work is the same card, in the order of what waits (a decision, a failure, a new result, a wait); the finished fold under one line', await waitFor(`document.querySelectorAll('${O} .tp-blk:not(.tp-loose)').length === 4`, 15000) && [await texts(`${O} .tp-blk:not(.tp-loose) .tp-bt`), await texts(`${O} .tp-tidy .tp-tidy-row`)], [ORDER, ['의존성 올리기']]);
  check('B2 no small caption above the cards (the cards say it themselves)', await c.ev(`return document.querySelectorAll('${O} .tp-cap').length`), 0);
  check('B3 a card\'s edge says what waits in it first: a decision, a problem, a new result, nothing', await c.ev(`return [...document.querySelectorAll('${O} .tp-blk:not(.tp-loose)')].map(b => b.dataset.tier ?? null)`), ['ask', 'problem', 'review', null]);
  check('B4 no card is drawn differently: no "대주제로 묶이기 전" line, no quiet list of ended ones, no separate section of questions', await c.ev(`return [!document.querySelector('${O} .tp-closed:not(.tp-subs .tp-closed), ${O} .tp-orchask, ${O} .tp-card'), !/대주제로 묶이기 전|오케스트레이터가 묻는 것/.test(document.querySelector('${O} .tp-board').textContent)]`), [true, true]);
  check('B5 what belongs to no topic is a card of its own above the others, open as it comes: its question, the wait, its answers, a reply box', await c.ev(`const q = document.querySelector('${O} .tp-board > .tp-blocks > .tp-loose .tp-qcard[data-t=ask]'); if (!q) return null; return [q.querySelector('.tp-dec-q')?.textContent, /기다려요/.test(q.querySelector('.tp-dec-head')?.textContent ?? ''), [...q.querySelectorAll('.tp-opt .tp-opt-l')].map(e => e.textContent), !!q.querySelector('textarea')]`), ['이번 주 안에 끝낼 일부터 할까요?', true, ['네', '아니요'], true]);
  check('B6 the decision is inside its topic\'s card, already open (no click to read it): who asks, where, the question, the answers, and no line of it', await c.ev(`const q = document.querySelector('${card('아카이브 개선')} .tp-qcard[data-t=ask]'); if (!q) return null; return [q.querySelector('.tp-dec-tag')?.textContent, q.querySelector('.tp-who')?.textContent.includes('보관 러너'), q.querySelector('.tp-dec-q')?.textContent, [...q.querySelectorAll('.tp-opt .tp-opt-l')].map(e => e.textContent), !document.querySelector('${card('아카이브 개선')} .tp-line[data-t=ask]')]`), ['결정', true, '보관 기간을 며칠로 할까요?', ['30일', '90일'], true]);
  // Open (as it starts), the line is only the count: the bundles under it name the states, each with its own line (TopicParts.tsx TaskGroups).
  check('B7 the work of a card is counted behind one line; open, the states are the bundles under it, each with its line', [await texts(`${card('UI 재설계')} .tp-subsum`), await c.ev(`return [...document.querySelectorAll(${JSON.stringify(`${card('UI 재설계')} .tp-tg-g`)})].map(g => [g.dataset.st ?? 'done', parseFloat(getComputedStyle(g.classList.contains('tp-closed') ? g.querySelector('.tp-tg-fold') ?? g : g).borderLeftWidth) || 0])`)], [['작업 3'], [['work', 2], ['wait', 2], ['done', 0]]]);
  check('B7b work that only waits its turn says 대기, not 모두 끝남', await texts(`${card('결제 화면 조사')} .tp-chips`), ['대기1']);
  check('B8 a card says what it does now: the task, its step, the runner\'s last words', await c.ev(`const t = document.querySelector('${card('UI 재설계')} .tp-now')?.textContent ?? ''; return [t.startsWith('지금목록 화면 만들기: 단계 2/2, 카드 그리기'), t.includes('카드 목록의 간격을 맞추는 중이에요')]`), [true, true]);
  check('B9 one count everywhere: the line above the composer, the sidebar, the mode switch (2 decisions, 2 problems, 1 new result)', await waitFor(`[...document.querySelectorAll('${O} button')].some(b => /^확인 필요 5/.test(b.textContent.trim())) && document.querySelector('.orch-nav.all .orch-nav-n')?.textContent === '5'`, 8000), true);
  await shot('topics-board');
  await c.ev(`document.querySelector('${card('결제 화면 조사')}')?.scrollIntoView({ block: 'start' }); return 1`); await shot('topics-board-done');
  await c.ev(`document.querySelector('${O} .tp-board')?.scrollTo(0, 0); document.querySelector('${card('아카이브 개선')}')?.scrollIntoView({ block: 'nearest' }); return 1`);
  check('B10 the work shows under its count line without a click, with the runner of each task: agent, model, state, and a quiet way to its conversation', await c.ev(`const r = [...document.querySelectorAll('${card('UI 재설계')} .tp-runner')]; return r.map(x => [x.querySelector('.tp-runner-t')?.textContent, x.querySelector('.tp-runner-s')?.textContent, !!x.querySelector('.tp-runner-open')])`), [[RUNNER, '일하는 중', true]]);
  await shot('topics-board-subs');
  check('B11 the runner\'s conversation opens from there', (await clickIn(`${card('UI 재설계')} .tp-runner-open`)) && await waitFor(`document.querySelector('.orch-drawer[aria-label="러너 ${RUNNER}"]')`, 5000), true);
  await shot('topics-runner');
  await c.key('Escape', 'Escape'); await sleep(500); await clickIn('.orch-drawer-backdrop').catch(() => {}); await sleep(300);

  // ---- 대주제 화면: the decision in its 확인 필요 tab ----
  await clickIn(`${card('아카이브 개선')} .tp-bname`);
  check('T1 a topic with a decision opens on 확인 필요, the decision open as the same card', await waitFor(`document.querySelector('${O} .tp-view')`, 5000) && await c.ev(`return [document.querySelector('.tp-tabs [aria-selected=true]')?.dataset.tab, [...document.querySelectorAll('.tp-tabs button')].map(b => b.dataset.tab).join(), document.querySelector('.tp-badge')?.textContent, document.querySelector('.tp-view .tp-qcard[data-t=ask] .tp-dec-q')?.textContent]`), ['turn', 'ov,turn,tk,rs,hi', '2', '보관 기간을 며칠로 할까요?']);
  await shot('topics-topic-ask');
  await clickIn('.tp-back', '전체');

  // ---- 결정 답하기: one click on its card ----
  await clickIn(`${card('아카이브 개선')} .tp-line[data-t=ask]`);
  check('D1 answered with one click on its card: it is gone, the next one opens', (await clickIn(`${card('아카이브 개선')} .tp-qcard[data-t=ask] .tp-opt`, '90일')) && await waitFor(`!document.querySelector('${card('아카이브 개선')} .tp-qcard[data-t=ask], ${card('아카이브 개선')} .tp-line[data-t=ask]')`, 8000) && await waitFor(`document.querySelector('${O} .tp-board .tp-qcard')`, 8000), true);
  check('D2 the server got the answer', (await call('orch/board', { id: orch.id })).asks?.filter(item => item.id === ASK1).map(item => [item.state, item.answer ?? null]), [['answered', ['90일']]]);
  check('L1 "나중에 보기" (in the … menu) puts the other one off: it goes under its own small heading', (await clickIn(`${O} .tp-board .tp-loose .tp-qcard button[aria-label="더 보기"]`)) && (await clickIn(`${O} .tp-board .tp-loose .tp-more [role=menuitem]`, '나중에 보기')) && await texts(`${O} .tp-board .tp-loose .tp-qlater`), ['나중에 볼 것 1']);
  await shot('topics-after');

  // ---- 결과 검토: a new result waits in the 결과물 tab ----
  await clickIn(`${card('UI 재설계')} .tp-bname`);
  await waitFor(`document.querySelector('${O} .tp-view')`, 5000); await clickIn('.tp-tabs button', '결과물');
  check('R1 the new result is on top of 결과물, with the way to every report', await waitFor(`document.querySelector('.tp-panel [aria-label="새 결과"] .tp-qcard[data-t=review]')`, 5000) && await c.ev(`return [document.querySelector('.tp-panel [aria-label="새 결과"] .tp-res-title')?.textContent, [...document.querySelectorAll('.tp-panel button')].some(b => b.textContent.trim() === '보고서 모두 보기')]`), ['로그인 화면 다듬기', true]);
  check('R2 the result card: 확인함 the one filled, 작업 보기, the rest in the … menu', await c.ev(`const q = document.querySelector('.tp-panel [aria-label="새 결과"] .tp-qcard[data-t=review]'); return [[...q.querySelectorAll('.tp-dec-acts > button:not(.icon-btn)')].map(b => b.textContent.trim()), q.querySelector('.tp-dec-acts .pri')?.textContent.trim(), [...q.querySelectorAll('.tp-more [role=menuitem]')].map(b => b.textContent)]`), [['확인함', '작업 보기'], '확인함', ['나중에 보기', '지우기']]);
  await shot('topics-turn');
  check('R3 "확인함" clears it', (await clickIn('.tp-panel .tp-qcard[data-t=review] .tp-dec-acts button', '확인함')) && await waitFor(`!document.querySelector('.tp-panel [aria-label="새 결과"] .tp-qcard, .tp-panel [aria-label="새 결과"] .tp-line') && /모두 확인했어요/.test(document.querySelector('.tp-panel [aria-label="새 결과"]')?.textContent ?? '')`, 4000), true);

  // ---- 개요 읽기 ----
  await clickIn('.tp-tabs button', '개요');
  check('O1 the head: its definition under the title, 지금, the work counted', await c.ev(`return [document.querySelector('.tp-lede')?.textContent, (document.querySelector('.tp-stat .tp-now')?.textContent ?? '').startsWith('지금목록 화면 만들기: 단계 2/2')]`), ['오케스트레이션 화면을 대주제 카드로 처음부터 다시 짜는 일이에요.', true]);
  check('O2 the overview is a document: when it was written and by whom, why, now, what was decided, the map, what is open', await c.ev(`return [/^v4, 2시간 전 ADE가 정리/.test(document.querySelector('.tp-docbar p')?.textContent ?? ''), [...document.querySelectorAll('.tp-doc .tp-sec h3')].map(h => h.firstChild.textContent.trim())]`), [true, ['왜 하나요', '지금 모습', '정한 것과 이유', '어떻게 나뉘어 있나', '아직 열려 있는 것']]);
  check('O3 each decision tells who made it: me, a guess, or nothing', await c.ev(`return [...document.querySelectorAll('.tp-decs li')].map(li => [li.querySelector('b').textContent, li.querySelector('.tp-by')?.dataset.by ?? null])`), [['대주제는 주제별 묶음으로 둔다', 'me'], ['폰은 최소로 둔다', 'assumed'], ['비용은 달러로 보인다', null]]);
  check('O4 the cover is the newest picture of its results, chosen by itself', await waitFor(`/로그인 화면 스크린샷/.test(document.querySelector('.tp-fig > figcaption')?.textContent ?? '') && !/고른 표지/.test(document.querySelector('.tp-fig > figcaption')?.textContent ?? '')`, 10000), true);
  check('O5 the overview has no edit control: it is read, the sessions write it', await c.ev(`return !document.querySelector('.tp-doc textarea, .tp-doc [contenteditable=true], .tp-doc input')`), true);
  await shot('topics-overview');
  // ---- 그림·영상 모으기, 표지 고르기 ----
  await clickIn('.tp-tabs button', '결과물');
  check('G1 the pictures of its results are gathered: two, the newest the cover', await waitFor(`document.querySelectorAll('.tp-gitem').length === 2`, 8000) && await texts('.tp-gitem .tp-btn'), ['개요 표지', '개요 표지로 쓰기']);
  check('G2 the result checked a moment ago is under 확인한 결과, marked 확인함', await texts('.tp-panel [aria-label="확인한 결과"] .tp-line[data-t=done] .tp-line-tag'), ['확인함']);
  await shot('topics-gallery');
  check('G3 picking the other one as the cover is kept', (await clickIn('.tp-gitem:nth-child(2) .tp-btn', '개요 표지로 쓰기')) && await texts('.tp-gitem .tp-btn[aria-pressed=true]'), ['개요 표지']) ;
  await clickIn('.tp-tabs button', '개요');
  check('G4 the overview wears the picked cover, and says it is the users pick', await waitFor(`/목록 화면 초안/.test(document.querySelector('.tp-fig > figcaption')?.textContent ?? '') && /고른 표지/.test(document.querySelector('.tp-fig > figcaption')?.textContent ?? '')`, 8000), true);
  // ---- 작업 ----
  await clickIn('.tp-tabs button', '작업');
  check('K1 the work by state: at work, waiting, each with its runner; the finished folded under one line', await c.ev(`return [[...document.querySelectorAll('.tp-panel .tp-tg-h')].map(h => h.dataset.st), [...document.querySelectorAll('.tp-panel .tp-j-name')].map(e => e.textContent), [...document.querySelectorAll('.tp-panel .tp-tg-fold .tp-tg-names')].map(e => e.textContent)]`), [['work', 'wait'], ['목록 화면 만들기', '폰 화면 점검'], ['로그인 화면 다듬기']]);
  check('K2 다음에 할 일: the order the orchestrator wrote (## Next), numbered, above the work', await c.ev(`return [...document.querySelectorAll('.tp-panel [aria-label="다음에 할 일"] .tp-next li')].map(li => [li.querySelector('.tp-num')?.textContent, li.lastChild?.textContent])`), [['1', '폰 화면 점검 받기'], ['2', '카드 간격 맞추고 시험 통과 확인']]);
  await shot('topics-tasks');
  // ---- 기록 ----
  await clickIn('.tp-tabs button', '기록');
  check('H1 the log: what I said and decided, the versions of the overview, the detail records', await c.ev(`return [...document.querySelectorAll('.tp-panel .tp-sec')].map(s => s.getAttribute('aria-label'))`), ['내 결정', '개요 변경 내역', '세부 기록']);
  check('H2 the versions are listed, newest first', await texts('.tp-panel [aria-label="개요 변경 내역"] .tp-hk'), ['v4', 'v3']);
  // ---- back and the keyboard ----
  await clickIn('.tp-back', '전체');
  check('N1 "전체" goes back to the cards', await waitFor(`document.querySelectorAll('${O} .tp-blk:not(.tp-loose)').length >= 3 && !document.querySelector('.tp-view')`, 5000), true);
  await clickIn(`${card('결제 화면 조사')} .tp-bname`);
  check('N2 a topic with nothing waiting opens on the overview (the draft note), and arrow keys move over the tabs', await c.ev(`return [document.querySelector('.tp-tabs [aria-selected=true]')?.dataset.tab, !!document.querySelector('.tp-doc .tp-note')]`).then(v => JSON.stringify(v) === '["ov",true]') && (await c.ev(`document.querySelector('.tp-tabs [aria-selected=true]').focus(); return 1`), await c.key('ArrowRight', 'ArrowRight'), await sleep(300), await c.ev(`return document.querySelector('.tp-tabs [aria-selected=true]')?.dataset.tab`) === 'turn'), true);
  await clickIn('.tp-tabs button', '작업');
  check('K3 with no ## Next written, 다음에 할 일 says so and makes up no order', await c.ev(`const sec = document.querySelector('.tp-panel [aria-label="다음에 할 일"]'); return [!!sec?.querySelector('.tp-next'), sec?.querySelector('.tp-calm')?.textContent]`), [false, '오케스트레이터가 아직 순서를 적지 않았어요.']);
  await shot('topics-tasks-empty');
  await clickIn('.tp-back', '전체');

  // ---- the phone ----
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(900);
  await c.ev(`window.dispatchEvent(new CustomEvent('ade:orch-pane', { detail: 'board' })); return 1`); await sleep(600);
  check('P1 a phone shows the cards with no sideways scroll', await waitFor(`document.querySelectorAll('${O} .tp-blk:not(.tp-loose)').length >= 3`, 8000) && await c.ev(`return document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('${O} .tp-blk')].every(b => b.getBoundingClientRect().right <= innerWidth + 1)`), true);
  await shot('topics-phone-board');
  await clickIn(`${card('UI 재설계')} .tp-bname`); await clickIn('.tp-tabs button', '개요');
  check('P2 a topic on a phone: tabs that fit, the document without sideways scroll, a touch target of 44px', await c.ev(`const tabs = document.querySelector('.tp-tabs'); return [document.documentElement.scrollWidth <= innerWidth + 1, [...document.querySelectorAll('.tp-tabs button')].every(b => b.getBoundingClientRect().height >= 43.5), tabs.scrollWidth <= tabs.clientWidth + 1 || getComputedStyle(tabs).overflowX === 'auto']`), [true, true, true]);
  await shot('topics-phone-overview');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(700);

  // ---- no records on the server: every task is a topic of its own, the same card ----
  topicsMode = 'missing';
  await c.ev(`location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  const f1 = await until(async () => { const list = await texts(`${O} .tp-blk:not(.tp-loose) .tp-bt`); return list.length === 4 ? list : null; }, 15000);
  check('F1 with no records, tasks still group by the topic the ledger names (titled by their first task), all the same card', f1 && [[...f1].sort(), await texts(`${O} .tp-tidy .tp-tidy-row`)], [['결제 화면 조사', '릴리스 점검', '목록 화면 만들기', '옛 자료 옮기기'], ['의존성 올리기']]);
  await shot('topics-no-records');
} finally {
  await c.send('Fetch.disable').catch(() => {});
  await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  for (const orchId of made) await c.ev(`localStorage.removeItem('ade.orch.seen.${orchId}'); localStorage.removeItem('ade.orch.cover.${orchId}'); return 1`).catch(() => {});
  for (const orchId of made) await call('orch/delete', { id: orchId }).catch(() => {});
  if (project?.id) {
    for (const rid of [R1, R2, R3, R4]) await call('chat/close', { projectId: project.id, id: rid, forget: true }).catch(() => {});
    await call('project/close', { projectId: project.id, force: true }).catch(() => {});
    await call('recent/remove', { root: project.root }).catch(() => {});
    rmSync(join(e.data, project.id), { recursive: true, force: true });
  }
  rmSync(FOLDER, { recursive: true, force: true });
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1200);
  const now = await call('app/state').catch(() => ({}));
  if (now.settings && (JSON.stringify(now.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || now.settings.appMode !== before.settings?.appMode || JSON.stringify(now.openProjects) !== JSON.stringify(before.openProjects) || now.activeProjectId !== before.activeProjectId)) {
    const settings = { ...now.settings, appMode: before.settings?.appMode ?? 'ade' };
    for (const key of ['orchestration', 'orchestrationLayout', 'orchestrationChatWidth']) { if (before.settings?.[key] === undefined) delete settings[key]; else settings[key] = before.settings[key]; }
    await call('app/state', { state: { openProjects: before.openProjects, activeProjectId: before.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
