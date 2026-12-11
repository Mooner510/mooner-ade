// Captures the merged orchestration screen for the mockup comparison (seed as t-orchestration-topics.mjs). Usage: VERIFY_TAB=<name> CMP_SHOTS=<folder> TOPIC_PNG=<png> node scripts/verify/cap-orch-compare.mjs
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
const SHOTS = process.env.CMP_SHOTS ?? '';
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
  const O = '.orch:not([hidden])';
  const fontB64 = process.env.CMP_FONT ? readFileSync(process.env.CMP_FONT).toString('base64') : '';
  const font = () => fontB64 ? c.ev(`if (!window.__f) { window.__f = 1; const b = Uint8Array.from(atob('${fontB64}'), x => x.charCodeAt(0)); const f = new FontFace('Material Symbols Outlined', b.buffer); await f.load(); document.fonts.add(f); } return 1`) : Promise.resolve();
  const snap = async name => { await font(); await sleep(300); await shot(name); console.log('shot', name); };
  const closePop = () => c.ev(`document.querySelectorAll('[popover]:popover-open').forEach(p => p.hidePopover()); return 1`);
  const dock = async (word, name) => { const ok = await clickIn(`${O} button.orch-chip, ${O} button.stat`, word); await sleep(500); if (ok) await snap(name); else console.log('MISSING dock', word); await closePop(); await sleep(200); };
  await waitFor(`document.querySelectorAll('${O} .tp-blk').length >= 5`, 20000);
  await snap('r-all');
  await dock('비용', 'r-all-cost-pop');
  await dock('러너', 'r-all-runner-pop');
  await dock('Sonnet', 'r-all-model-pop');
  await dock('CLI', 'r-all-cli-pop');
  const card = title => `${O} .tp-blk[aria-label="${title}"]`;
  // runners shown on each card, quiet open
  await clickIn(`${card('UI 재설계')} .tp-subsum`, '하위 작업'); await sleep(400);
  await c.ev(`document.querySelector('${card('UI 재설계')}')?.scrollIntoView({ block: 'start' }); return 1`); await snap('r-card-runners');
  await c.ev(`document.querySelector('${card('결제 화면 조사')}')?.scrollIntoView({ block: 'start' }); return 1`); await snap('r-card-wait');
  // the topic screen
  await c.ev(`document.querySelector('${O} .tp-board')?.scrollTo(0, 0); return 1`);
  const topicOpen = async title => { await clickIn('nav.projects button', title); await sleep(800); };
  await topicOpen('UI 재설계'); await snap('r-group-ui');
  console.log(JSON.stringify(await texts(`${O} .tp-tabs [role=tab]`)));
  if (await clickIn(`${O} .tp-tabs [role=tab]`, '개요')) await snap('r-group-ui-ov');
  for (const [word, name] of [['작업', 'r-group-tasks'], ['결과물', 'r-group-results'], ['기록', 'r-group-log'], ['내 차례', 'r-group-turn']]) { if (await clickIn(`${O} .tp-tabs [role=tab]`, word)) await snap(name); }
  await dock('비용', 'r-group-cost-pop');
  await dock('러너', 'r-group-runner-pop');
  await dock('CLI', 'r-group-usage-pop');
  await topicOpen('아카이브 개선'); await snap('r-group-archive');
  await clickIn(`${O} .tp-tabs [role=tab]`, '작업'); await snap('r-group-archive-tasks');
  // sidebar screens
  await clickIn('nav.projects button', '프로젝트 화면'); await sleep(800); await snap('r-project');
  const pj = await c.ev(`return [...document.querySelectorAll('${O} .nav-link, ${O} button')].filter(b => b.getClientRects().length).map(b => b.textContent.trim().slice(0, 50))`); console.log(JSON.stringify(pj));
  if (await clickIn(`${O} button, ${O} a`, 'topics-')) { await sleep(800); await snap('r-project-detail'); await clickIn(`${O} button`, '전체'); await sleep(500); } else console.log('MISSING project path link');
  await clickIn('nav.projects button', '효율'); await sleep(800); await snap('r-efficiency');
  // receipt: say something
  await clickIn('.orch-list .folder.active .folder-name'); await sleep(600);
  await c.ev(`const t = document.querySelector('${O} textarea'); t.focus(); return 1`);
  await c.send('Input.insertText', { text: '폰 화면도 꼭 넣어 줘' }); await sleep(300);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await sleep(1500);
  await snap('r-say-receipt');
  console.log(JSON.stringify(await texts(`${O} .orch-last, ${O} .rc-t, ${O} .rc-b, ${O} .rc-to`)));
  { const st = await call('orch/state'), chat = st.orchestrators.find(item => item.id === made[0]).chatId, ev = join(e.data, st.homeId, 'chat', chat, 'events.jsonl');
    appendFileSync(ev, [{ kind: 'user', text: '폰 화면도 꼭 넣어 줘', images: 0, previews: [], shells: 0, seq: 950, at: Date.now() }, { kind: 'assistant', uuid: 'cmp-a1', blocks: [{ type: 'tool_use', id: 'cmp-t1', name: 'mcp__orchestrator__runner_send', input: { runner: R1 } }] }, { kind: 'tool_result', toolUseId: 'cmp-t1', content: JSON.stringify({ runner: R1, task: T1 }), isError: false },
      { kind: 'assistant', uuid: 'cmp-a2', blocks: [{ type: 'text', text: '「UI 재설계」의 러너에게 이어서 맡겼어요.' }] }].map(line => JSON.stringify(line)).join(String.fromCharCode(10)) + String.fromCharCode(10));
    await sleep(4000); await snap('r-say-receipt-routed'); console.log(JSON.stringify(await texts(`${O} .orch-last, ${O} .rc-t, ${O} .rc-b, ${O} .rc-to`))); }
  await clickIn(`${O} button`, '닫기'); await clickIn('.orch-dock button[aria-label="닫기"]'); await sleep(300);
  // phone
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await sleep(900);
  await snap('r-phone-all');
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
c.close(); process.exit(0);
