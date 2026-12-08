// The orchestration screen's topics (7차 시안): the cards in the order of what needs the user, a question answered right on its card, a new result read
// and marked seen, a topic's overview read as a document (the cover picked by hand), the tabs, the line above the composer, the phone's layout, and the
// screen with no topic records on the server (every task a topic of its own).
// The shared session has no agent that can write a ledger, and the server has no `orch/topics` route yet: the ledger (tasks with `topicId`, runners, a question,
// two reports with a picture each) is written into the orchestrator's folder and the session's server restarted to read it; the topics' records are answered by
// the page itself (Fetch interception of `orch/topics`), and one runner is shown at work by changing the board's answer on the way (a working runner needs a real agent).
// It leaves the session as it found it. Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-topics.mjs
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
const before = await call('app/state');
const name = `대주제 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, T4, T5, T6, T7, T8, R1, R2, R3, R4, REP1, REP2] = Array.from({ length: 14 }, id);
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
    asks: [{ id: randomUUID(), kind: 'question', by: R4, question: '보관 기간을 며칠로 할까요?', state: 'open', at: now - 60_000, options: [{ label: '30일' }, { label: '90일' }] }],
    tasks: [
      task(T1, '목록 화면 만들기', 'active', { topicId: 'ui', runnerIds: [R1], reportIds: [REP2], steps: [{ text: '틀 잡기', state: 'done' }, { text: '카드 그리기', state: 'doing' }] }),
      task(T2, '로그인 화면 다듬기', 'done', { topicId: 'ui', runnerIds: [R2], reportIds: [REP1], summary: '간격과 글자 크기를 맞췄어요.', closedAt: now - 20 * 60_000, updatedAt: now - 20 * 60_000 }),
      task(T5, '폰 화면 점검', 'waiting', { topicId: 'ui' }),
      task(T3, '옛 자료 옮기기', 'failed', { topicId: 'arc', summary: '권한이 없어 멈췄어요.' }),
      task(T4, '보관 정책 정하기', 'active', { topicId: 'arc', runnerIds: [R4] }),
      task(T6, '릴리스 점검', 'failed', { summary: '빌드가 깨졌어요.' }),
      task(T7, '결제 화면 조사', 'waiting'),
      task(T8, '의존성 올리기', 'done', { summary: 'react를 19.2로 올렸습니다.', closedAt: now - 30 * H, updatedAt: now - 30 * H })
    ],
    runners: [
      runner(R1, RUNNER, { taskId: T1, turns: 3, costUsd: 0.42 }), runner(R2, '결과 러너', { taskId: T2, turns: 2, costUsd: 0.31, report: { status: 'done', summary: '간격과 글자 크기를 맞췄어요.', at: now - 20 * 60_000, told: true } }),
      runner(R4, '보관 러너', { taskId: T4, turns: 1, costUsd: 0.12 })
    ] }));
  const UI_MD = ['# UI 재설계', '', '오케스트레이션 화면을 대주제 카드로 처음부터 다시 짜는 일이에요.', '', '지금 화면은 러너가 많아지면 길게 쌓여서, 내가 정할 것이 어디 있는지 찾기 어려워요.', '',
    '## Look', '- 카드 목록과 대주제 안쪽 탭까지 그려져 있어요', '', '## Decided', '- 대주제는 주제별 묶음으로 둔다 (the user said so)', '- 폰은 최소로 둔다 (assumed)', '- 비용은 달러로 보인다', '',
    '## Map', '- 전체 화면: 대주제 카드와 입력창', '- 대주제 화면: 개요, 내 차례, 작업, 결과물, 기록', '', '## Open', '- 영상 길이 한도', '', '## Learned', '- 카드 안에서 결정에 답한다 (evidence: 시안 3차)'].join('\n');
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
  check('S1 the server reads the ledger back: tasks with their topic, the reports, the question', seeded && [seeded.tasks.length, seeded.reports.length, seeded.asks?.length ?? null], [8, 2, 1]);
  // The user first looked at this orchestrator a day ago: what ended since is new.
  await c.ev(`localStorage.setItem('ade.orch.seen.${orch.id}', JSON.stringify({ base: ${now - 24 * H}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 10000);
  await c.clickSel('.orch-list .folder-head', name);

  // ---- 진행 확인: the cards, in the order of what needs the user ----
  check('B1 the screen is the topics: the cards in the order of what waits (a question, a failure, a new result, the wait), the ended one in the quiet list', await waitFor(`document.querySelectorAll('.orch:not([hidden]) .tp-card').length === 4`, 15000) && await texts('.orch:not([hidden]) .tp-card h3'), ['아카이브 개선', '릴리스 점검', 'UI 재설계', '결제 화면 조사']);
  check('B1b the ended topic is one quiet row at the end', await texts('.orch:not([hidden]) .tp-closed li'), ['의존성 올리기']);
  check('B2 each card says what it needs in a shape and a word: 내 결정 + 문제 / 문제 / 새 결과 + 진행 중 / nothing', await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .tp-card')].map(card => [...card.querySelectorAll('.tp-head .tp-state')].map(s => s.getAttribute('data-state')))`), [['ask', 'problem'], ['problem'], ['fresh', 'work'], []]);
  check('B3 a card gives the topic\'s one-line meaning from its record, and says "지금" what is going on', await c.ev(`const card = document.querySelectorAll('.orch:not([hidden]) .tp-card')[2]; return [card.querySelector('.tp-def')?.textContent, card.querySelector('.tp-now')?.textContent]`), ['오케스트레이션 화면을 대주제 카드로 처음부터 다시 짜는 일이에요.', '지금카드 목록의 간격을 맞추는 중이에요']);
  check('B4 the line above the composer: decisions waiting, runners, cost; right above the composer', await waitFor(`(() => { const s = document.querySelector('.orch:not([hidden]) .orch-dock-top .tp-status'), k = document.querySelector('.orch:not([hidden]) .orch-chat:not([hidden]) .chat-composer'); if (!s || !k) return false; const a = s.getBoundingClientRect(), b = k.getBoundingClientRect(); return a.bottom <= b.top + 1 && b.top - a.bottom < 100 && /내 결정\\s*1/.test(s.textContent) && /러너\\s*\\d+\\/\\d+/.test(s.textContent) && /비용\\s*\\$/.test(s.textContent); })()`, 8000));
  await shot('topics-board');
  check('B5 the cost opens by topic', (await clickIn('.orch-dock-top .tp-st-cost > button', '비용')) && await texts('.orch-dock-top .tp-st-pop li').then(list => list.length >= 2 && list.some(t => t.startsWith('UI 재설계'))), true);
  await c.key('Escape', 'Escape'); await sleep(300);

  // ---- 결정 답하기: the question sits on the card of the topic whose runner asks ----
  check('D1 the question is on its topic\'s card, as the chat\'s own card', await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .tp-card')][0].querySelector('.orch-need .orch-need-from b')?.textContent`), '보관 러너');
  await shot('topics-ask');
  check('D2 answered with one click on its card: it is gone and the line says nothing waits', (await clickIn('.orch:not([hidden]) .tp-card .orch-need .chat-q-option', '90일')) && (await clickIn('.orch:not([hidden]) .tp-card .orch-need footer button', '답변 보내기')) && await waitFor(`!document.querySelector('.orch:not([hidden]) .tp-card .orch-need')`, 8000) && await waitFor(`/정할 것 없음/.test(document.querySelector('.orch:not([hidden]) .tp-status')?.textContent ?? '')`, 8000), true);
  check('D3 the server got the answer', (await call('orch/board', { id: orch.id })).asks?.map(item => [item.state, item.answer ?? null]), [['answered', ['90일']]]);

  // ---- 결과 검토: a new result opens the topic on 내 차례 ----
  check('R1 a card with a new result says so and a button reads it', await texts('.orch:not([hidden]) .tp-fresh').then(list => list.some(t => t.includes('새 결과 · 로그인 화면 다듬기'))), true);
  await clickIn('.orch:not([hidden]) .tp-fresh button', '확인하기');
  check('R2 the topic opens on 내 차례 with the result, the tab bar and the count', await waitFor(`document.querySelector('.orch:not([hidden]) .tp-view')`, 5000) && await c.ev(`return [document.querySelector('.tp-tabs [aria-selected=true]')?.dataset.tab, [...document.querySelectorAll('.tp-tabs button')].map(b => b.dataset.tab).join(), document.querySelector('.tp-results b')?.textContent]`), ['turn', 'ov,turn,tk,rs,hi', '로그인 화면 다듬기']);
  await shot('topics-turn');
  check('R3 the result opens in full beside the screen', (await clickIn('.tp-results button', '로그인 화면 다듬기')) && await waitFor(`document.querySelector('.orch:not([hidden]) .orch-panel')`, 5000), true);
  await shot('topics-result-open');
  await c.key('Escape', 'Escape'); await sleep(500);
  check('R4 "확인했어요" clears the new result', (await clickIn('.tp-seen', '확인했어요')) && await waitFor(`!document.querySelector('.tp-tsec[aria-label="새 결과"]')`, 4000), true);

  // ---- 개요 읽기 ----
  await clickIn('.tp-tabs button', '개요');
  check('O1 the overview is a document: when it was written and by whom, why, now, what was decided and by whom, the map, what is open', await c.ev(`return [document.querySelector('.tp-docbar')?.textContent.trim().slice(0, 60), [...document.querySelectorAll('.tp-doc .tp-sec h3')].map(h => h.firstChild.textContent.trim())]`), ['마지막 정리 v4 · 2시간 전 · ADE가 모아서 정리 · 그 뒤 끝난 일 1건은 아직 글에 합치기 전이에', ['왜 하나요', '지금 모습', '정한 것과 이유', '어떻게 나뉘어 있나', '아직 열려 있는 것']]);
  check('O2 each decision tells who made it: me, a guess, or nothing', await c.ev(`return [...document.querySelectorAll('.tp-decs li')].map(li => [li.querySelector('b').textContent, li.querySelector('.tp-by')?.dataset.by ?? null])`), [['대주제는 주제별 묶음으로 둔다', 'me'], ['폰은 최소로 둔다', 'assumed'], ['비용은 달러로 보인다', null]]);
  if (process.env.TOPIC_HOLD === 'O3') await sleep(120000);
  check('O3 the cover is the newest picture of its results, chosen by itself', await waitFor(`/로그인 화면 스크린샷/.test(document.querySelector('.tp-fig > figcaption')?.textContent ?? '') && /자동으로 고른 표지/.test(document.querySelector('.tp-fig > figcaption')?.textContent ?? '')`, 10000), true);
  check('O4 the overview has no edit control: it is read, the sessions write it', await c.ev(`return !document.querySelector('.tp-doc textarea, .tp-doc [contenteditable=true], .tp-doc input')`), true);
  await shot('topics-overview');
  // ---- 그림·영상 모으기, 표지 고르기 ----
  await clickIn('.tp-tabs button', '결과물');
  check('G1 the pictures of its results are gathered: two, newest first', await waitFor(`document.querySelectorAll('.tp-gitem').length === 2`, 8000) && await texts('.tp-gitem p').then(list => list.map(t => t.split(' · ')[0])), ['로그인 화면 스크린샷', '목록 화면 초안']);
  await shot('topics-gallery');
  check('G2 picking the other one as the cover is kept: it is the one pressed and says it is the users', (await clickIn('.tp-gitem:nth-child(2) .tp-pin', '표지로 쓰기')) && await texts('.tp-pin[aria-pressed=true]'), ['내가 고른 표지']);
  await clickIn('.tp-tabs button', '개요');
  check('G3 the overview wears the picked cover, and says it is the users pick', await waitFor(`/목록 화면 초안/.test(document.querySelector('.tp-fig > figcaption')?.textContent ?? '') && /내가 고른 표지/.test(document.querySelector('.tp-fig > figcaption')?.textContent ?? '')`, 8000), true);
  // ---- 작업 ----
  await clickIn('.tp-tabs button', '작업');
  check('K1 the lines of work: one at work, one waiting, then the ended one behind a fold', await waitFor(`document.querySelectorAll('.tp-tk .tp-sub').length === 2`, 5000) && await c.ev(`return [...document.querySelectorAll('.tp-tk .tp-sub')].map(li => [li.dataset.state, li.querySelector('.tp-sub-title').textContent])`), [['work', '목록 화면 만들기'], ['wait', '폰 화면 점검']]);
  await shot('topics-tasks');
  // ---- 기록 ----
  await clickIn('.tp-tabs button', '기록');
  check('H1 the log: the versions of the overview and the detail index', await c.ev(`return [...document.querySelectorAll('.tp-hi .tp-tsec h3')].map(h => h.firstChild.textContent.trim())`), ['정한 것의 기록', '개요 글의 변경 내역', '세부 기록 색인']);
  check('H2 the versions are listed, newest first', await c.ev(`return [...document.querySelectorAll('.tp-hi .tp-tsec[aria-label="개요 글의 변경 내역"] li')].map(li => { const copy = li.cloneNode(true); copy.querySelector('time')?.remove(); return copy.textContent.trim(); })`), ['v4 · ADE가 모아서 · 지금 글', 'v3 · 오케스트레이터가']);
  // ---- back and the keyboard ----
  await clickIn('.tp-back', '전체');
  check('N1 "전체" goes back to the cards', await waitFor(`document.querySelectorAll('.orch:not([hidden]) .tp-card').length === 4 && !document.querySelector('.tp-view')`, 5000), true);
  await clickIn('.orch:not([hidden]) .tp-card .tp-open', 'UI 재설계');
  check('N2 a card opened by its title: a topic with nothing waiting opens on the overview, and arrow keys move over the tabs', await c.ev(`return document.querySelector('.tp-tabs [aria-selected=true]')?.dataset.tab`) === 'ov' && (await c.ev(`document.querySelector('.tp-tabs [aria-selected=true]').focus(); return 1`), await c.key('ArrowRight', 'ArrowRight'), await sleep(300), await c.ev(`return document.querySelector('.tp-tabs [aria-selected=true]')?.dataset.tab`) === 'turn'), true);
  await clickIn('.tp-back', '전체');

  // ---- the phone ----
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(900);
  await c.ev(`window.dispatchEvent(new CustomEvent('ade:orch-pane', { detail: 'board' })); return 1`); await sleep(600);
  check('P1 a phone shows the board with the line on top and no sideways scroll', await waitFor(`document.querySelector('.orch:not([hidden]) .tp-status') && document.querySelectorAll('.orch:not([hidden]) .tp-card').length === 4`, 8000) && await c.ev(`return document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.orch:not([hidden]) .tp-card')].every(card => card.getBoundingClientRect().right <= innerWidth + 1)`), true);
  await shot('topics-phone-board');
  await clickIn('.orch:not([hidden]) .tp-card .tp-open', 'UI 재설계'); await clickIn('.tp-tabs button', '개요');
  check('P2 a topic on a phone: tabs that fit, the document without sideways scroll, a touch target of 44px', await c.ev(`const tabs = document.querySelector('.tp-tabs'); return [document.documentElement.scrollWidth <= innerWidth + 1, [...document.querySelectorAll('.tp-tabs button')].every(b => b.getBoundingClientRect().height >= 43.5), tabs.scrollWidth <= tabs.clientWidth + 1 || getComputedStyle(tabs).overflowX === 'auto']`), [true, true, true]);
  await shot('topics-phone-overview');
  await c.send('Emulation.clearDeviceMetricsOverride'); await sleep(700);

  // ---- no records on the server: every task is a topic of its own, the screen still works ----
  topicsMode = 'missing';
  await c.ev(`location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  if (process.env.TOPIC_HOLD === 'F1') await sleep(120000);
  const f1 = await until(async () => { const list = await texts('.orch:not([hidden]) .tp-card h3'); return list.length === 4 ? list : null; }, 15000); check('F1 with no records, tasks still group by the topic the ledger names (titled by their first task), and the order is still by need (two failures, then the new result)', f1 && [f1.slice(0, 2).sort(), f1[2]], [['릴리스 점검', '옛 자료 옮기기'], '목록 화면 만들기']);
  check('F1b a card with no record says it is not summed up yet', await texts('.orch:not([hidden]) .tp-def').then(list => list.every(t => t.includes('대주제로 묶이기 전의 일이에요'))), true);
  await shot('topics-no-records');
  await clickIn('.orch:not([hidden]) .tp-card .tp-open', '목록 화면 만들기'); await clickIn('.tp-tabs button', '개요');
  check('F2 a topic with no record: the overview says it is not summed up yet, and still shows its picture', await texts('.tp-docbar').then(list => list[0]?.startsWith('아직 정리 전이에요')) && await waitFor(`document.querySelector('.tp-fig')`, 8000), true);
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
