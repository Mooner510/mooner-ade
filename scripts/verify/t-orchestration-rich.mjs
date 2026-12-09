// The cards that hold everything the user needs (orchestration/rich.js): a question as a one-line title with its numbers, links, a report's pictures and choices, a thing to do with steps,
// the box for the user's own words on every card, a result asked about or done again in place, and checked results gathered apart. Seeds one orchestrator, restarts the server, leaves the session as it found it.
// Usage: VERIFY_TAB=<name> RICH_PNG=<a png> [RICH_SHOTS=<folder>] node scripts/verify/t-orchestration-rich.mjs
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
const SHOTS = process.env.RICH_SHOTS ?? '';
// The session may serve the icon font from outside its root (a node_modules linked from another checkout): for the screenshots it is given to the page directly.
let fontReady = false;
const withFont = async () => { if (fontReady || !process.env.RICH_FONT) return; const bytes = readFileSync(process.env.RICH_FONT).toString('base64'); await c.ev(`const buf = Uint8Array.from(atob('${bytes}'), ch => ch.charCodeAt(0)); const face = new FontFace('Material Symbols Outlined', buf.buffer); await face.load(); document.fonts.add(face); return 1`).catch(() => {}); fontReady = true; };
const shot = async name => { await withFont(); await sleep(350); try { if (SHOTS) { const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); } else await c.shot(name); } catch (cause) { console.log('SHOT-FAILED', name, String(cause.message).slice(0, 80)); } };

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
const before = await call('app/state');
const name = `카드 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, T4, T5, T6, T7, T8, R1, R2, R3, R4, REP1, REP2, ASK1, ASK2, ASK3, ASK4] = Array.from({ length: 18 }, id);
const RUNNER = `화면 러너 ${Date.now().toString(36)}`, FOLDER = join(dirname(e.repo), `topics-${Date.now().toString(36)}`);
const PNG = process.env.RICH_PNG;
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
  const reportsDir = join(dirname(ledgerFile), 'reports');
  const makeReport = (rid, taskId, by, title, assetName, at, verdict) => {
    mkdirSync(join(reportsDir, rid, 'assets'), { recursive: true });
    copyFileSync(PNG, join(reportsDir, rid, 'assets', assetName));
    const blocks = [{ type: 'text', text: `${title}을 확인했습니다.` }, { type: 'media', kind: 'image', asset: assetName, name: 'screen.png', alt: title }, { type: 'text', text: '과정 기록입니다. '.repeat(40), fold: '과정' }];
    writeFileSync(join(reportsDir, rid, 'report.json'), JSON.stringify({ id: rid, orchId: orch.id, taskId, title, by, verdict, createdAt: at, updatedAt: at, blocks }));
    return { id: rid, taskId, title, by, verdict, createdAt: at, updatedAt: at, blocks: blocks.length };
  };
  const reports = [makeReport(REP1, T2, { kind: 'runner', id: R2, title: '결과 러너' }, '로그인 화면', 'aaaaaaaaaaaa.png', now - 20 * 60_000, '버튼 간격을 8px로 맞췄고 모든 화면에서 같아요'), makeReport(REP2, T1, { kind: 'runner', id: R1, title: RUNNER }, '목록 화면 초안', 'bbbbbbbbbbbb.png', now - 3 * H, '틀은 끝났고 카드만 남았어요')];
  const LONG = '로그인 화면의 간격을 8px 단위로 모두 맞추고, 글자 크기와 줄 간격을 시안 7차에 맞췄습니다. 또 포커스 링 색을 바꾸고 모바일에서 버튼이 잘리던 문제를 고쳤으며, 접근성 점검에서 나온 대비 문제 세 곳을 함께 고쳤습니다. 관련 보고서에 전후 사진과 측정값을 모두 올렸습니다.';
  writeFileSync(ledgerFile, JSON.stringify({ rev: 0, reports,
    asks: [
      // Said with the new fields, and about a task: one card, in its topic.
      { id: ASK1, kind: 'question', by: 'orchestrator', question: '시작 메시지 순서 바꾸기', summary: '공통 부분을 앞으로 옮기면 캐시 적중이 오를 수 있어요', ...(process.env.RICH_BEFORE ? {} : { about: T1 }), state: 'open', at: now - 4 * 60_000, detail: '## 배경\n러너마다 다른 첫 메시지 뒤에 공통 환경 블록이 붙어 앞부분이 매번 달라져요.\n\n바꾸면 **같은 앞부분을 모든 러너가 읽어요**.',
        facts: [{ label: '지금 적중', value: '56%' }, { label: '예상', value: '94%', tone: 'ok' }], links: [{ label: '실험 보고서', report: REP2 }, { label: '관련 글', url: 'https://example.com/cache' }],
        evidence: { report: REP1, blocks: [2] }, options: [{ label: '바꾸기', description: '공통 부분을 앞으로, 러너별 부분을 뒤로', recommended: true }, { label: '그대로 두기', description: '지금 순서를 유지하고 다른 방법을 찾기' }] },
      // No task and no options: sits above the cards, answered in the box.
      { id: ASK2, kind: 'question', by: 'orchestrator', question: '배포 브랜치 정하기', summary: '릴리스 직전에 올릴 브랜치예요', state: 'open', at: now - 60_000 },
      // Asked the user to check something and tell the outcome: the outcomes are the choices (a user_action with options is this card).
      { id: ASK4, kind: 'question', by: 'orchestrator', question: '목록 화면 확인 결과', summary: '카드 간격이 모든 화면에서 맞게 보이는지 봐 주세요', about: T1, state: 'open', at: now - 2 * 60_000, options: [{ label: '잘 나와요', description: '모든 화면에서 맞아요', recommended: true }, { label: '일부만 나와요', description: '어느 화면인지 직접 써 주세요' }, { label: '안 나와요', description: '전혀 맞지 않아요' }] },
      // A task that waits for something the user does.
      { id: ASK3, kind: 'action', by: 'orchestrator', taskId: T5, taskTitle: '폰 화면 점검', question: '푸시 인증 로그인하기', summary: '로그인이 끝나야 배포를 이어 가요', state: 'open', at: now - 10 * 60_000,
        steps: [{ text: '터미널을 열어 아래 명령을 실행해요', command: 'gh auth login' }, { text: '브라우저에서 승인해요' }], then: ['배포 이어서 하기', '결과 보고'], links: [{ label: '인증 안내', url: 'https://cli.github.com/manual/gh_auth_login' }] }],
    tasks: [
      task(T1, '목록 화면 만들기', 'active', { topicId: 'ui', runnerIds: [R1], reportIds: [REP2], steps: [{ text: '틀 잡기', state: 'done' }, { text: '카드 그리기', state: 'doing' }] }),
      task(T2, '로그인 화면 다듬기', 'done', { topicId: 'ui', runnerIds: [R2], reportIds: [REP1], summary: '간격과 글자 크기를 맞췄어요.', links: [{ label: '로그인 보고서', report: REP1 }], closedAt: now - 20 * 60_000, updatedAt: now - 20 * 60_000 }),
      task(T3, '폼 검증 문구 고치기', 'done', { topicId: 'ui', summary: LONG, closedAt: now - 40 * 60_000, updatedAt: now - 40 * 60_000 }),
      task(T4, '의존성 올리기', 'done', { topicId: 'ui', summary: 'react를 19.2로 올렸습니다.', closedAt: now - 30 * H, updatedAt: now - 30 * H }),
      task(T5, '폰 화면 점검', 'waiting', { topicId: 'ui', blockedOn: { kind: 'user_action', what: '푸시 인증 로그인하기', at: now - 10 * 60_000 } })
    ],
    runners: [runner(R1, RUNNER, { taskId: T1, turns: 3, costUsd: 0.42 }), runner(R2, '결과 러너', { taskId: T2, turns: 2, costUsd: 0.31 })] }));
  const records = [{ id: 'ui', title: 'UI 재설계', version: 2, updatedAt: now - 2 * H, updatedBy: 'ade', understanding: '# UI 재설계\n\n오케스트레이션 화면을 다시 짜는 일이에요.\n\n## Next\n1. 폰 화면 점검 받기', taskIds: [T1, T2, T3, T4, T5] }];
  c.ws.on('message', async raw => {
    const m = JSON.parse(raw); if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request, responseStatusCode, responseHeaders } = m.params, headers = [{ name: 'Content-Type', value: 'application/json' }];
    try {
      if (request.url.includes('/api/orch/topics')) await c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify({ topics: records })).toString('base64') });
      else if (request.url.includes('/api/orch/board') && responseStatusCode !== undefined) {
        const got = await c.send('Fetch.getResponseBody', { requestId }), board = JSON.parse(got.base64Encoded ? Buffer.from(got.body, 'base64').toString() : got.body);
        for (const item of board.runners ?? []) if (item.id === R1) { item.status = 'working'; item.lastLine = '카드 목록의 간격을 맞추는 중이에요. 다음은 그림자'; }
        await c.send('Fetch.fulfillRequest', { requestId, responseCode: responseStatusCode, responseHeaders: (responseHeaders ?? headers).filter(h => h.name.toLowerCase() !== 'content-length'), body: Buffer.from(JSON.stringify(board)).toString('base64') });
      } else await c.send('Fetch.continueRequest', { requestId });
    } catch { await c.send('Fetch.continueRequest', { requestId }).catch(() => {}); }
  });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/orch/topics*' }, { urlPattern: '*/api/orch/board*', requestStage: 'Response' }] });
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.tasks?.length === 5 ? board : null; }, 60000);
  check('S1 the server reads the ledger back', seeded && [seeded.tasks.length, seeded.reports.length, seeded.asks?.length ?? null], [5, 2, 4]);
  await c.ev(`localStorage.setItem('ade.orch.seen.${orch.id}', JSON.stringify({ base: ${now - 24 * H}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 10000);
  await c.clickSel('.orch-list .folder-head', name);
  await c.ev(`window.__sent = []; window.addEventListener('ade:ui-send', e => window.__sent.push(e.detail)); return 1`);

  const O = '.orch:not([hidden])', card = title => `${O} .tp-blk[aria-label="${title}"]`;
  // ---- 결정이 한 곳에: the one about a task sits in its topic's card, the one about nothing above the cards ----
  await waitFor(`document.querySelectorAll('${O} .tp-board .tp-loose .tp-qlist .tp-qcard, ${O} .tp-board .tp-loose .tp-qlist .tp-line').length >= 1`, 15000);
  check('A1 a decision about a task is in its topic\'s card (not above the cards); the one about no work is above them', [await texts(`${card('UI 재설계')} .tp-qcard .tp-dec-q, ${card('UI 재설계')} .tp-line .tp-line-t`), await texts(`${O} .tp-board .tp-loose .tp-qlist .tp-dec-q, ${O} .tp-board .tp-loose .tp-qlist .tp-line-t`)].map(list => list.length > 0), [true, true]);
  check('A2 the question is its one-line title, and it sits above the cards (the first thing on the screen, so open)', await waitFor(`document.querySelector('${O} .tp-board .tp-loose .tp-qlist .tp-dec-q')`, 8000) && await texts(`${O} .tp-board .tp-loose .tp-qlist .tp-dec-q`), ['배포 브랜치 정하기']);
  await shot(process.env.RICH_BEFORE ? 'rich-board-before' : 'rich-board');
  if (process.env.RICH_BEFORE) throw new Error('RICH_BEFORE: only the board of the old placement is taken');
  await clickIn(`${card('UI 재설계')} .tp-bname`);
  check('T1 the topic opens on 확인 필요 with the decisions and the checkable results', await waitFor(`document.querySelector('${O} .tp-view')`, 5000));
  // The question with options: choices with their meaning and the recommended one, facts, links, a picture of a report, background behind a fold.
  await clickIn('.tp-panel .tp-line', '시작 메시지 순서 바꾸기');
  check('Q1 the card: title, one line, numbers, links, a picture of the report, options with what they mean and the recommended one marked', await c.ev(`const q = document.querySelector('.tp-panel .tp-qcard[data-t=ask]:not([data-k=action])'); if (!q) return null; return [q.querySelector('.tp-dec-q').textContent, !!q.querySelector('.tp-dec-sum'), q.querySelectorAll('.tp-tile').length, q.querySelectorAll('.tp-lk').length, !!q.querySelector('.tp-evidence img, .tp-evidence canvas, .tp-evidence figure'), q.querySelectorAll('.tp-opt').length, q.querySelector('.tp-opt[data-rec] em')?.textContent, q.querySelectorAll('.tp-opt-d').length]`), ['시작 메시지 순서 바꾸기', true, 2, 2, true, 2, '권장', 2]);
  check('Q2 the direct-answer box is on the card at all times, next to the choices', await c.ev(`const q = document.querySelector('.tp-panel .tp-qcard[data-t=ask]:not([data-k=action])'); return [!!q?.querySelector('.tp-reply textarea'), q?.querySelectorAll('.tp-opt[role=button]').length]`), [true, 2]);
  await shot('rich-question');
  await c.ev(`document.querySelector('.tp-panel .tp-qcard .tp-dec-more > summary')?.click(); return 1`); await sleep(200);
  check('Q3 the background opens behind "배경 더 보기" as Markdown', await c.ev(`return document.querySelector('.tp-panel .tp-qcard .tp-dec-md strong')?.textContent`), '같은 앞부분을 모든 러너가 읽어요');
  // An internal link opens the report in place.
  await clickIn('.tp-panel .tp-qcard .tp-lk[data-in]', '실험 보고서');
  check('Q4 a report chip opens the report in place', await waitFor(`document.querySelector('.orch-drawer, .orch-report, [aria-label^="보고서"]')`, 5000), true);
  await shot('rich-report-open');
  await c.key('Escape', 'Escape'); await sleep(400);
  // Free words on a question with options.
  check('Q5 own words answer a question that has choices', await c.ev(`const q = document.querySelector('.tp-panel .tp-qcard[data-t=ask]:not([data-k=action])'); const t = q.querySelector('.tp-reply textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, '둘 다 말고 앞부분만 줄여 주세요'); t.dispatchEvent(new Event('input', { bubbles: true })); return 1`), 1);
  await sleep(200);
  await clickIn('.tp-panel .tp-qcard[data-t=ask]:not([data-k=action]) .tp-reply .tp-btn', '보내기');
  check('Q6 the server got the free answer', await until(async () => { const b = await call('orch/board', { id: orch.id }); return b.asks?.filter(item => item.id === ASK1).map(item => [item.state, item.answer ?? null])?.[0]?.[0] === 'answered' ? b.asks.find(item => item.id === ASK1).answer : null; }, 8000), ['둘 다 말고 앞부분만 줄여 주세요']);
  // A check request asked with outcomes: choices and the box.
  await clickIn('.tp-panel .tp-line', '목록 화면 확인 결과');
  check('Q6b a request to check something has its outcomes as choices, and the box for other words', await c.ev(`const q = document.querySelector('.tp-panel .tp-qcard[data-t=ask]:not([data-k=action])'); return [q?.querySelector('.tp-dec-q').textContent, [...(q?.querySelectorAll('.tp-opt-l') ?? [])].map(e => e.textContent.replace('권장', '')), !!q?.querySelector('.tp-reply textarea')]`), ['목록 화면 확인 결과', ['잘 나와요', '일부만 나와요', '안 나와요'], true]);
  await shot('rich-check');
  // The action card.
  await clickIn('.tp-panel .tp-line', '푸시 인증 로그인하기');
  check('Q7 the thing-to-do card: steps with a copyable command, what follows, link, a box for other words', await c.ev(`const q = document.querySelector('.tp-panel .tp-qcard[data-k=action]'); if (!q) return null; return [q.querySelector('.tp-dec-q').textContent, q.querySelectorAll('.tp-do li').length, !!q.querySelector('.tp-cmd button'), q.querySelectorAll('.tp-then span').length, q.querySelectorAll('.tp-lk').length, [...q.querySelectorAll('.tp-reply-acts button')].map(b => b.textContent), [...q.querySelectorAll('.tp-dec-acts > button:not(.icon-btn)')].map(b => b.textContent), [...q.querySelectorAll('.tp-more [role=menuitem]')].map(b => b.textContent)]`), ['푸시 인증 로그인하기', 2, true, 2, 1, ['보내기'], ['했어요'], ['나중에 보기', '닫기']]);
  await shot('rich-action');
  // ---- 결과 카드: ask back, redo, check ----
  await clickIn('.tp-tabs button', '결과물');
  check('R1 results: new ones first, checked ones in their own folded place (the old one is there, not deleted)', await c.ev(`return [[...document.querySelectorAll('.tp-panel [aria-label="새 결과"] .tp-qcard .tp-res-title, .tp-panel [aria-label="새 결과"] .tp-line .tp-line-t')].map(e => e.textContent), document.querySelector('.tp-panel details.tp-checked > summary')?.textContent.replace(/\\s+/g, ' ')]`).then(r => [r[0].length, /확인한 결과/.test(r[1] ?? '')]), [2, true]);
  await shot('rich-results');
  await c.ev(`document.querySelector('.tp-panel [aria-label="새 결과"] .tp-line[data-t=review]')?.click(); return 1`); await sleep(300);
  check('R2 a result card: title, one line, chips to its report, a box to ask or redo in place, 확인함 / 결과 보기, 나중에 보기 in the … menu (removing waits until it is checked)', await c.ev(`const q = document.querySelector('.tp-panel .tp-qcard[data-t=review]'); if (!q) return null; return [!!q.querySelector('.tp-res-title'), q.querySelectorAll('.tp-lk').length > 0, !!q.querySelector('.tp-reply textarea'), [...q.querySelectorAll('.tp-reply-acts button')].map(b => b.textContent), [...q.querySelectorAll('.tp-dec-acts > button:not(.icon-btn)')].map(b => b.textContent), [...q.querySelectorAll('.tp-more [role=menuitem]')].map(b => b.textContent)]`), [true, true, true, ['묻기', '다시 시키기'], ['확인함', '결과 보기'], ['나중에 보기']]);
  await c.ev(`const q = document.querySelector('.tp-panel .tp-qcard[data-t=review]'); const t = q.querySelector('.tp-reply textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, '버튼 색은 왜 이걸로 했나요?'); t.dispatchEvent(new Event('input', { bubbles: true })); return 1`); await sleep(200);
  await shot('rich-result-typed');
  await clickIn('.tp-panel .tp-qcard[data-t=review] .tp-reply-acts .tp-btn', '묻기');
  const sent = await c.ev(`return window.__sent.map(item => item.text)`);
  check('R3b the message names the result (title and task id) and holds the question', sent.length === 1 && /^「.+」 결과\(작업 [0-9a-f]{8}\)에 대해 묻습니다: 버튼 색은 왜 이걸로 했나요\?$/.test(sent[0]), true);
  await c.ev(`const q = document.querySelector('.tp-panel .tp-qcard[data-t=review]'); const t = q.querySelector('.tp-reply textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, '버튼을 더 크게'); t.dispatchEvent(new Event('input', { bubbles: true })); return 1`); await sleep(200);
  await clickIn('.tp-panel .tp-qcard[data-t=review] .tp-reply-acts .tp-btn', '다시 시키기');
  const sent2 = await c.ev(`return window.__sent.map(item => item.text)`);
  check('R4 redo sends "do it again, change this" about that result, and the result moves to the checked ones', sent2.length === 2 && /를 다시 해 주세요\. 고칠 것: 버튼을 더 크게$/.test(sent2[1]), true);
  await sleep(500);
  check('R5 checked results gather in one folded place', await c.ev(`return document.querySelectorAll('.tp-panel [aria-label="새 결과"] .tp-qcard, .tp-panel [aria-label="새 결과"] .tp-line').length`), 1);
  await c.ev(`document.querySelector('.tp-panel details.tp-checked > summary')?.click(); return 1`); await sleep(300);
  await shot('rich-checked');
  check('R6 a checked result can be opened again: it is new once more', (await clickIn('.tp-panel details.tp-checked .tp-line')) && (await clickIn('.tp-panel details.tp-checked .tp-qcard .tp-btn', '새 결과로 되돌리기')) && await waitFor(`document.querySelectorAll('.tp-panel [aria-label="새 결과"] .tp-qcard, .tp-panel [aria-label="새 결과"] .tp-line').length === 2`, 4000), true);
  // ---- 작업: finished work split by checked or not ----
  await clickIn('.tp-tabs button', '작업');
  await sleep(300);
  check('K1 the work tab folds the finished work under one line that says how many results are new', await c.ev(`return [...document.querySelectorAll('.tp-panel .tp-tg-fold')].map(h => h.textContent)`).then(r => r.some(x => /끝난 작업/.test(x) && /새 결과 \d/.test(x))), true);
  await shot('rich-tasks');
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
