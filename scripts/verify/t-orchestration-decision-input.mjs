// Decision and result cards: a choice row is the button, the send button of the box for own words is at the right, Enter sends / Shift+Enter breaks the line / a composing Enter does not send.
// Usage: VERIFY_TAB=<name> RICH_PNG=<a png> RICH_SHOTS=<folder> SHOT_TAG=<before|after> node scripts/verify/t-orchestration-decision-input.mjs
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

await c.clickSel('.recent-open').catch(() => {}); await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
const before = await call('app/state');
const name = `카드 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, T3, T4, T5, T6, T7, T8, R1, R2, R3, R4, REP1, REP2, ASK1, ASK2, ASK3, ASK4, ASK5] = Array.from({ length: 19 }, id);
const RUNNER = `화면 러너 ${Date.now().toString(36)}`, FOLDER = join(dirname(e.repo), `topics-${Date.now().toString(36)}`);
const PNG = process.env.RICH_PNG;
let project = null, topicsMode = 'records', workingRunner = R1;
try {
  await c.clickSel('.recent-open').catch(() => {}); await sleep(2500); await sleep(800); await expand();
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
      { id: ASK2, kind: 'question', by: 'orchestrator', question: '배포 브랜치 정하기', summary: '릴리스 직전에 올릴 브랜치예요', about: T1, state: 'open', at: now - 60_000 },
      // Asked the user to check something and tell the outcome: the outcomes are the choices (a user_action with options is this card).
      { id: ASK4, kind: 'question', by: 'orchestrator', question: '목록 화면 확인 결과', summary: '카드 간격이 모든 화면에서 맞게 보이는지 봐 주세요', about: T1, state: 'open', at: now - 2 * 60_000, options: [{ label: '잘 나와요', description: '모든 화면에서 맞아요', recommended: true }, { label: '일부만 나와요', description: '어느 화면인지 직접 써 주세요' }, { label: '안 나와요', description: '전혀 맞지 않아요' }] },
      { id: ASK5, kind: 'question', by: 'orchestrator', question: '확인할 화면 고르기', multiple: true, about: T1, state: 'open', at: now - 3 * 60_000, options: [{ label: '목록', description: '목록 화면' }, { label: '로그인', description: '로그인 화면' }, { label: '설정', description: '설정 화면' }] },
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
  check('S1 the server reads the ledger back', seeded && [seeded.tasks.length, seeded.reports.length, seeded.asks?.length ?? null], [5, 2, 5]);
  await c.ev(`localStorage.setItem('ade.orch.seen.${orch.id}', JSON.stringify({ base: ${now - 24 * H}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 10000);
  await c.clickSel('.orch-list .folder-head', name);
  await c.ev(`window.__sent = []; window.addEventListener('ade:ui-send', e => window.__sent.push(e.detail)); return 1`);

  const O = '.orch:not([hidden])', TAG = process.env.SHOT_TAG || 'after', P = '.tp-panel';
  await c.ev(`window.__ans = []; const f = window.fetch; window.fetch = (u, o) => { if (String(u).includes('orch/ask/answer')) window.__ans.push(JSON.parse(o.body)); return f(u, o); }; return 1`);
  const scrollTail = () => c.ev(`const r = [...document.querySelectorAll('${P} .tp-qcard[data-probe] .tp-reply')].filter(e => e.getClientRects().length).pop(); r?.scrollIntoView({ block: 'end' }); return 1`);
  const dshot = async name => { await scrollTail(); await shot(name); };
  const answers = async () => (await c.ev(`return window.__ans.map(a => a.answers ?? a.answer ?? a)`));
  // Every card is open as it comes (several at once): the one a step works on is marked, and the steps look only inside it. A line (one put off) opens first.
  const card = async title => {
    await clickIn(`${P} .tp-line`, title).catch(() => false);
    return waitFor(`(() => { const q = [...document.querySelectorAll('${P} .tp-qcard')].find(e => e.querySelector('.tp-dec-q')?.textContent.includes(${JSON.stringify(title)})); if (!q) return false; document.querySelectorAll('[data-probe]').forEach(e => e.removeAttribute('data-probe')); q.setAttribute('data-probe', ''); return true; })()`, 5000);
  };
  const rowInfo = title => c.ev(`const q = [...document.querySelectorAll('${P} .tp-qcard')].find(e => e.querySelector('.tp-dec-q')?.textContent.includes(${JSON.stringify(title)})); return [...q.querySelectorAll('.tp-opt')].map(r => [r.getAttribute('role'), r.getAttribute('aria-checked'), r.tabIndex, r.querySelectorAll('button').length])`);
  await clickIn(`${O} .tp-bname`, 'UI 재설계').catch(() => {});
  // ---- the choice rows ----
  await card('확인할 화면 고르기');
  check('M1 several choices: each row is a checkbox the whole row, no button inside it', await rowInfo('확인할 화면 고르기'), [['checkbox', 'false', 0, 0], ['checkbox', 'false', 0, 0], ['checkbox', 'false', 0, 0]]);
  await dshot(`dec-${TAG}-multi-empty`);
  await clickIn(`${P} [data-probe] .tp-opt`, '목록'); await clickIn(`${P} [data-probe] .tp-opt`, '로그인'); await clickIn(`${P} [data-probe] .tp-opt`, '목록');
  check('M2 clicking the row ticks it, clicking again unticks it', (await rowInfo('확인할 화면 고르기')).map(r => r[1]), ['false', 'true', 'false']);
  await c.ev(`[...document.querySelectorAll('${P} [data-probe] .tp-opt')].find(r => r.textContent.includes('설정')).focus(); return 1`); await c.key(' ', 'Space', 0, ' '); await sleep(300);
  check('M3 Space on a focused row ticks it', (await rowInfo('확인할 화면 고르기')).map(r => r[1]), ['false', 'true', 'true']);
  await dshot(`dec-${TAG}-multi-ticked`);
  await clickIn(`${P} [data-probe] .tp-btn`, '2개 보내기');
  check('M4 the send button sends the ticked ones', (await answers()).at(-1), ['로그인', '설정']);
  await card('시작 메시지 순서 바꾸기');
  check('S1 one choice: each row is a button the whole row, no button inside it', await rowInfo('시작 메시지 순서 바꾸기'), [['button', null, 0, 0], ['button', null, 0, 0]]);
  await scrollTail(); await c.ev(`const r = [...document.querySelectorAll('${P} [data-probe] .tp-opt')][1]; const b = r.getBoundingClientRect(); window.__hover = [b.x + b.width / 2, b.y + b.height / 2]; return 1`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await c.ev(`return { x: window.__hover[0], y: window.__hover[1] }`)) });
  await dshot(`dec-${TAG}-rows-hover`);
  await c.key('Shift', 'ShiftLeft', 8); await c.ev(`[...document.querySelectorAll('${P} [data-probe] .tp-opt')][0].focus(); return 1`);
  check('S2 the focused row shows a focus ring', await c.ev(`const r = document.activeElement; return getComputedStyle(r).outlineStyle !== 'none' || r.matches(':focus-visible')`));
  await dshot(`dec-${TAG}-rows-focus`);
  await c.key('Enter', 'Enter', 0, '\r'); await sleep(400);
  check('S3 Enter on a focused row answers with it', (await answers()).at(-1), ['바꾸기']);
  await card('목록 화면 확인 결과'); await clickIn(`${P} [data-probe] .tp-opt`, '안 나와요');
  check('S4 a mouse click on the row answers with it', (await answers()).at(-1), ['안 나와요']);
  // ---- the four boxes ----
  const reply = async (name, sel) => {
    const box = `${sel} .tp-reply textarea`;
    await c.ev(`document.querySelector(${JSON.stringify(box)}).focus(); return 1`);
    const geo = await c.ev(`const t = document.querySelector(${JSON.stringify(box)}).getBoundingClientRect(), b = [...document.querySelectorAll(${JSON.stringify(sel + ' .tp-reply-acts .tp-btn')})][0].getBoundingClientRect(); return [Math.round(b.left - t.right), Math.abs(Math.round(b.bottom - t.bottom)) <= 2]`);
    check(`${name} L the send button sits right of the box, on its bottom line (gap ${geo[0]}px)`, geo[0] >= 0 && geo[0] <= 8 && geo[1]);
    await c.type('가'); await c.key('Enter', 'Enter', 8, '\r'); await c.type('나'); await sleep(150);
    const sent0 = (await answers()).length + (await c.ev(`return window.__sent.length`));
    check(`${name} 1 Shift+Enter breaks the line and sends nothing`, [await c.ev(`return document.querySelector(${JSON.stringify(box)}).value`), (await answers()).length + (await c.ev(`return window.__sent.length`)) === sent0], ['가\n나', true]);
    await c.ev(`const t = document.querySelector(${JSON.stringify(box)}); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })); return 1`); await sleep(200);
    check(`${name} 2 an Enter while composing Korean sends nothing and keeps the text`, [await c.ev(`return document.querySelector(${JSON.stringify(box)}).value`), (await answers()).length + (await c.ev(`return window.__sent.length`)) === sent0], ['가\n나', true]);
    await dshot(`dec-${TAG}-${name}-typed`);
    await c.key('Enter', 'Enter', 0, '\r'); await sleep(400);
    check(`${name} 3 Enter sends it and empties the box`, [(await answers()).length + (await c.ev(`return window.__sent.length`)) === sent0 + 1, await c.ev(`return document.querySelector(${JSON.stringify(box)})?.value ?? ''`)], [true, '']);
  };
  await card('배포 브랜치 정하기'); await reply('question', `${P} .tp-qcard[data-probe]`);
  check('Q the answer is the typed words with the line break', (await answers()).at(-1), ['가\n나']);
  await card('푸시 인증 로그인하기'); await reply('action', `${P} .tp-qcard[data-probe]`);
  await clickIn('.tp-tabs button', '결과물'); await c.ev(`document.querySelector('${P} [aria-label="새 결과"] .tp-line[data-t=review]')?.click(); return 1`); await sleep(300);
  await reply('result', `${P} .tp-qcard[data-t=review]`);
  console.log('(problem card: shares the same Reply component, not seeded here)');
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
