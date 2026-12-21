// The board of the orchestration mode (docs/ORCHESTRATOR.md): every piece of work as a topic card, a task in full beside them (opened from its topic),
// the conversation stream over the board (the last exchange, kept until seen, then 5s and a 3s fade), the status bar, a runner's conversation read in a
// drawer, and taking a runner out into a tab of its project ("ADE 모드에서 열기").
// The shared session has no built-in plugins, so no agent can call task_upsert in it: the tasks and the runners are written into the
// orchestrator's ledger (and a runner's conversation into its chat's events) and the session's server is restarted to read them.
// The runners work in a project of the driver's own (a folder made in the session): the session's sample project is other people's, and full.
// It leaves the session as it found it: its orchestrator, project, runner chats and tab are removed, the windows' projects, the mode, layout and dev
// folder setting are put back.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-board.mjs
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
// A covered Chrome window takes no pointer input after a reload; this makes the page count as shown without bringing the window to the front.
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `(e.textContent.includes(${JSON.stringify(words)}) || (e.getAttribute('aria-label') ?? '').includes(${JSON.stringify(words)}))` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(400); return true;
};
// An element's own words, without the icon names its icons are written with.
const WORDS = `const words = el => { if (!el) return null; const copy = el.cloneNode(true); copy.querySelectorAll('.icon').forEach(icon => icon.remove()); return copy.textContent.trim(); };`;
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const name = `보드 ${Date.now().toString(36)}`, made = [], T1 = randomUUID(), T2 = randomUUID(), T3 = randomUUID(), R1 = randomUUID(), R2 = randomUUID(), R3 = randomUUID();
const SAID = '로그인 버튼의 간격을 8px로 맞췄습니다.', RESTED = '쉬기 전에 남긴 기록입니다.', RUNNER = `정렬 러너 ${Date.now().toString(36)}`;
const FOLDER = join(dirname(e.repo), `board-${Date.now().toString(36)}`);
let tabOpened = false, project = null;
try {
  await sleep(800); await expand();
  // ---- an orchestrator with three tasks and two runners, one of which has said something ----
  mkdirSync(FOLDER);
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  project = await call('project/open', { path: FOLDER });
  if (!project.id) throw new Error(`project/open: ${JSON.stringify(project)}`);
  const now = Date.now();
  for (const [id, title] of [[R1, RUNNER], [R2, '문서 러너'], [R3, '쉬는 러너']]) {
    const opened = await call('chat/open', { projectId: project.id, id, agent: 'claude' });
    if (opened.error) throw new Error(`chat/open: ${JSON.stringify(opened.error)}`);
    await call('chat/rename', { projectId: project.id, id, title });
  }
  const says = async (id, asked, said) => { // a finished turn in a runner's stored conversation, after the name the chat was just given has reached the disk
    const events = join(e.data, project.id, 'chat', id, 'events.jsonl');
    const stored = await until(async () => { const lines = readFileSync(events, 'utf8').split('\n').filter(Boolean); return lines.some(line => line.includes('"title"')) ? lines : null; }, 8000);
    if (!stored) throw new Error(`the name of chat ${id} was not stored`);
    const seq = stored.length;
    const usage = { input: 10, output: 5, cacheRead: 0, cacheCreate: 0 };
    appendFileSync(events, [
      { kind: 'user', text: asked, images: 0, previews: [], shells: 0, by: 'plugin', seq: seq + 1, at: now },
      { kind: 'message', role: 'assistant', id: `seed-${id}`, parentToolUseId: null, blocks: [{ type: 'text', text: said }], usage, seq: seq + 2, at: now + 1 },
      { kind: 'result', status: 'success', text: 'done', sessionId: 'seed', costUsd: 0.42, usage, contextWindow: null, durationMs: 5, turns: 1, auth: 'login', seq: seq + 3, at: now + 2 }
    ].map(line => JSON.stringify(line)).join('\n') + '\n');
  };
  await says(R1, '로그인 버튼 정렬을 고쳐라', `${SAID}\n\n- \`src/b.ts\`를 고쳤습니다`);
  await says(R3, '의존성을 조사해라', RESTED);
  // The orchestrator's own conversation: enough turns to scroll, one with a link and one to select.
  const state0 = await call('orch/state'), orchChat = state0.orchestrators?.find(item => item.id === orch.id)?.chatId;
  const orchEvents = join(e.data, state0.homeId, 'chat', orchChat ?? '', 'events.jsonl');
  const stored0 = await until(async () => { try { return readFileSync(orchEvents, 'utf8').split('\n').filter(Boolean); } catch { return null; } }, 8000) ?? [];
  { let seq = stored0.length;
    const usage = { input: 10, output: 5, cacheRead: 0, cacheCreate: 0 }, lines = [];
    for (let i = 1; i <= 12; i++) {
      lines.push({ kind: 'user', text: `질문 ${i}: 지금 러너 상황을 알려 줘`, images: 0, previews: [], shells: 0, by: 'plugin', seq: ++seq, at: now });
      lines.push({ kind: 'message', role: 'assistant', id: `orch-seed-${i}`, parentToolUseId: null, blocks: [{ type: 'text', text: i === 12 ? `드래그해서 복사할 문장입니다 ZXQ 끝.\n\n[링크 열기](https://example.com/orch)\n\n- 항목 하나\n- 항목 둘` : `답변 ${i}: 러너 둘이 일하는 중입니다. ${'내용 '.repeat(24)}` }], usage, seq: ++seq, at: now + i });
      lines.push({ kind: 'result', status: 'success', text: 'done', sessionId: 'seed', costUsd: 0.01, usage, contextWindow: null, durationMs: 5, turns: 1, auth: 'login', seq: ++seq, at: now + i });
    }
    appendFileSync(orchEvents, lines.map(line => JSON.stringify(line)).join('\n') + '\n'); }
  const ledgerFile = join(e.data, 'orchestration', 'o', orch.id, 'ledger.json');
  mkdirSync(dirname(ledgerFile), { recursive: true });
  const runner = (id, title, more = {}) => ({ id, orchId: orch.id, chatId: id, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task: '맡은 일', state: 'live', startedAt: now, turns: 0, costUsd: 0, ...more });
  writeFileSync(ledgerFile, JSON.stringify({ rev: 0, asks: [],
    tasks: [
      { id: T1, title: '로그인 버튼 정렬', status: 'active', steps: [{ text: '원인 찾기', state: 'done' }, { text: '간격 고치기', state: 'doing' }, { text: '스크린샷 찍기', state: 'todo' }, { text: '문서 갱신', state: 'skipped' }], runnerIds: [R1], reportIds: [], createdAt: now, updatedAt: now },
      { id: T2, title: '결제 화면 조사', status: 'waiting', steps: [{ text: 'API 확인', state: 'todo' }], runnerIds: [], reportIds: [], createdAt: now + 1, updatedAt: now + 1 },
      { id: T3, title: '의존성 올리기', status: 'done', steps: [{ text: '버전 올리기', state: 'done' }], runnerIds: [], reportIds: [], summary: 'react를 19.2로 올렸습니다.', createdAt: now - 10, updatedAt: now - 5, closedAt: now - 5 }
    ],
    runners: [runner(R1, RUNNER, { taskId: T1, turns: 3, costUsd: 0.42, tokens: { input: 12400, output: 3100, cacheRead: 480000, cacheCreate: 36000 }, compactWindow: 388000, compactions: [{ at: now, trigger: 'auto', pre: 240000, post: 31000 }], report: { status: 'done', summary: '간격을 8px로 맞추고 푸시했습니다.', at: now, told: true } }), runner(R2, '문서 러너'), runner(R3, '쉬는 러너', { state: 'parked', turns: 1 })] }));
  // The session this runs on (VERIFY_OUT names a separate one): a bare `restart` would restart tmp/main instead.
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.runners?.filter(item => item.status === 'idle').length === 2 ? board : null; }, 60000);
  check('S1 the server reads the board back: tasks, runners with a session, totals', seeded && [seeded.tasks.length, seeded.runners.map(item => item.title), seeded.totals.costUsd, seeded.runners[0].lastLine], [3, [RUNNER, '문서 러너', '쉬는 러너'], 0.42, SAID]);
  await c.ev(`localStorage.setItem('ade.orch.seen.${orch.id}', JSON.stringify({ base: ${Date.now()}, at: {} })); return 1`);
  await c.ev('location.reload(); return 1').catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  // The restarted server makes the page load once more by itself: the switch is pressed until the screen is really there.
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body') || [...document.querySelectorAll('.orch-card h2')].some(e => e.textContent === '오케스트레이션 시작하기')`, 10000);
  if (!await has('.orch:not([hidden]) .orch-body')) { // with none of its own yet the mode shows its first page: started from there as it stands
    await waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300);
    await c.clickSel('.orch-card .primary'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 8000);
  }
  // Picked without a pointer: a press outside a finished answer puts it away (hud.ts hudDismiss), and the stream checks below start from an answer not yet seen.
  await c.ev(`[...document.querySelectorAll('.orch-list .folder-head')].find(e => e.textContent.includes(${JSON.stringify(name)}))?.click(); return 1`);

  // ---- the screen: every piece of work as the same card (a task that no topic record holds, a runner on no task: a topic of its own), the tasks in the sidebar, a task in full beside them ----
  check('B1 with tasks the topic cards are the whole screen, the conversation floats over it', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-board] > .orch-main .tp-board .tp-blk') && document.querySelector('.orch:not([hidden]) .orch-body > .orch-talk .chat-pane')`, 10000));
  if (!results.at(-1)) { await c.shot('orchestration-board-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 400)`)); throw new Error('the board is not shown'); }
  // First, before any input reaches the page (an input while the answer is in view is the user seeing it):
  // ---- the conversation stream (HudStream.tsx, hud.ts): the last exchange over the board, kept until seen, then 5s and a 3s fade ----
  const box = s => c.ev(`const r = document.querySelector('.orch:not([hidden]) ' + ${JSON.stringify(s)}).getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }`);
  const move = (x, y) => c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const phase = () => c.ev(`return document.querySelector('.orch:not([hidden]) .orch-hud')?.dataset.phase ?? 'gone'`);
  const [body, main, dock] = [await box('.orch-body'), await box('.orch-main'), await box('.orch-talk .orch-chat:not([hidden]) .chat-composer')];
  check('L1 the dashboard takes the whole screen above the composer, which sits at the bottom centre', { full: main.w === body.w && main.y === body.y && main.y + main.h <= dock.y, centred: Math.abs((dock.x + dock.w / 2) - (body.x + body.w / 2)) <= 2, bottom: body.y + body.h - (dock.y + dock.h) <= 40 }, { full: true, centred: true, bottom: true });
  if (!results.at(-1)) console.log('boxes:', JSON.stringify({ body, main, composer: dock }));
  check('L2 over the board only the last exchange: my words and the answer, nothing of the conversation before it', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-hud .orch-hud-answer')`, 8000) && await c.ev(`const h = document.querySelector('.orch:not([hidden]) .orch-hud'); return [h.querySelector('.orch-hud-mine')?.textContent, h.querySelector('.orch-hud-answer')?.textContent.includes('ZXQ'), /답변 11/.test(h.textContent), !!h.querySelector('.orch-hud-more')]`), ['질문 12: 지금 러너 상황을 알려 줘', true, false, true]);
  check('L3 nothing of it covers the board where it has no words: a click there reaches the board', await c.ev(`const h = document.querySelector('.orch:not([hidden]) .orch-hud'); return getComputedStyle(h).pointerEvents`), 'none');
  await c.shot('orchestration-hud');
  // Seen: the window has the focus, the screen is in front, the answer is all in view, and the user moved. Away from it, it stays.
  await sleep(1500);
  check('L4 an answer nobody has looked at (no input since it came) does not go away by itself', await phase(), 'live');
  await move(body.x + 60, body.y + 60); await sleep(300); await move(body.x + 80, body.y + 90); await sleep(400);
  check('L5 once seen it holds', await phase(), 'hold');
  const link = await c.ev(`const a = [...document.querySelectorAll('.orch:not([hidden]) .orch-hud a')].find(a => a.textContent.includes('링크 열기')); if (!a) return null; const r = a.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2), hit === a || a.contains(hit)]`);
  check('L6 its words take the pointer: a link in it is under the pointer', link?.[2], true);
  if (link) { await move(link[0], link[1]); await sleep(5600); }
  check('L7 while the pointer is on it, it stays in full', await phase(), 'live');
  await move(body.x + 60, body.y + 60); await sleep(5600);
  check('L8 5 seconds after the pointer left it fades', await phase(), 'fade');
  await sleep(3000);
  check('L9 3 seconds of fading later it is gone', await phase(), 'gone');
  await c.clickSel('.orch:not([hidden]) .orch-chip-talk').catch(() => {});
  check('L10 the conversation in full opens from the 대화 button, and Esc puts it away', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-history]')`, 3000) && (await c.key('Escape', 'Escape'), await sleep(400), !await has('.orch:not([hidden]) .orch-body[data-history]')), true);
  // A task opens from its topic: the topic's 작업 tab, its row, 작업 보기 (finished ones are behind the 끝난 작업 line).
  const allView = async () => { if (await has('.orch:not([hidden]) .tp-view')) await clickIn('.tp-view .tp-back', '전체'); await waitFor(`document.querySelector('.orch:not([hidden]) .tp-board')`, 5000); };
  const openTask = async (topic, task) => {
    await allView();
    if (!await clickIn(`.orch:not([hidden]) .tp-blk[aria-label="${topic}"] .tp-bname`)) { await c.ev(`const d = document.querySelector('.orch:not([hidden]) .tp-tidy'); if (d) d.open = true; return 1`); await clickIn('.orch:not([hidden]) .tp-tidy-row', topic); }
    await waitFor(`document.querySelector('.orch:not([hidden]) .tp-view')`, 5000); await clickIn('.tp-tabs button', '작업');
    if (await clickIn('.tp-panel .tp-jhead', task)) return clickIn('.tp-panel .tp-jbody button', '작업 보기');
    if (await has('.tp-panel .tp-tg-fold[aria-expanded=false]')) await clickIn('.tp-panel .tp-tg-fold');
    return clickIn('.tp-panel .tp-tr button', '작업 보기');
  };
  check('B2 the sidebar lists the orchestrator\'s screens (its topics, 프로젝트와 사용량; the whole view is the orchestrator row), not rows of tasks', await c.ev(`return [!document.querySelector('.orch-list .orch-nav.all'), document.querySelectorAll('.orch-list .orch-nav.topic').length > 0, !!document.querySelector('.orch-side-task, .orch-side-tasks, .orch-tasks')]`), [true, true, false]);
  const cardTexts = (title, selector) => c.ev(`const card = document.querySelector('.orch:not([hidden]) .tp-blk[aria-label="${title}"]'); return card ? [...card.querySelectorAll('${selector}')].map(e => { const copy = e.cloneNode(true); copy.querySelectorAll('.icon').forEach(i => i.remove()); return copy.textContent.replace(/\s+/g, ' ').trim(); }) : null`);
  check('B5 every piece of work is the same card; the settled ones (a runner that reported done, a finished task) fold under 끝난 대주제', await c.ev(`return [[...document.querySelectorAll('.orch:not([hidden]) .tp-blocks .tp-blk')].map(e => e.getAttribute('aria-label')).sort(), [...document.querySelectorAll('.orch:not([hidden]) .tp-tidy .tp-tidy-row .tp-bt')].map(e => e.textContent)]`), [['결제 화면 조사', '문서 러너'], ['로그인 버튼 정렬', '쉬는 러너', '의존성 올리기']]);
  check('B5b a task with no topic record is a card like any other: no word that it is not in a topic yet, its work counted behind one line', [await c.ev(`return !/대주제로 묶이기 전/.test(document.querySelector('.orch:not([hidden]) .tp-board').textContent)`), await cardTexts('결제 화면 조사', '.tp-subsum')], [true, ['단계 1/1']]);
  // A card's work shows under its count line without a click.
  check('B6 a runner on no task is a topic of its own, shown with its runner; a task with no runner is a line of its own', [await cardTexts('문서 러너', '.tp-runner-t'), await cardTexts('결제 화면 조사', '.tp-tr .tp-j-name, .tp-tr b')], [['문서 러너'], ['결제 화면 조사']]);
  await c.shot('orchestration-board');
  await openTask('로그인 버튼 정렬', '로그인 버튼 정렬');
  check('B7 a task opens in full beside the cards: steps, its runner with model, turns, cost, context and compactions', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-panel .orch-detail')`, 4000) && await c.ev(`const d = document.querySelector('.orch:not([hidden]) .orch-panel .orch-detail'); return [d.querySelector('.orch-pane-head strong')?.textContent, d.querySelectorAll('.orch-steps li').length, d.querySelector('.orch-runner-name b')?.textContent, /^haiku \\S+3턴\\$0\\.42컨텍스트 \\d+k?( \\/ \\d+k)?요약 1회$/i.test(d.querySelector('.orch-runner-facts')?.textContent ?? '')]`), ['로그인 버튼 정렬', 4, RUNNER, true]);
  if (!results.at(-1)) console.log('B7 facts', JSON.stringify(await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-panel .orch-runner-facts')?.textContent`)));
  check('B7b the size before and after the last compaction is on hover', await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .orch-panel .orch-runner-facts span')].find(e => e.textContent.startsWith('요약'))?.title.split('\\n').pop()`), '마지막 요약 240k → 31k');
  await clickIn('.orch-panel .orch-detail-close');
  check('B7c its close button puts it away', await waitFor(`!document.querySelector('.orch-panel')`, 3000));
  await openTask('결제 화면 조사', '결제 화면 조사');
  check('B8 another task opens the same way', await waitFor(`document.querySelector('.orch-panel .orch-pane-head strong')?.textContent === '결제 화면 조사'`, 4000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-panel')`, 3000);
  await openTask('의존성 올리기', '의존성 올리기');
  check('B9 a closed task keeps its summary', await waitFor(`document.querySelector('.orch-panel .orch-summary')`, 4000) && await c.ev(`return [document.querySelector('.orch-panel .orch-pane-head em')?.textContent, document.querySelector('.orch-panel .orch-summary')?.textContent]`), ['완료', 'react를 19.2로 올렸습니다.']);
  await c.key('Escape', 'Escape');
  check('B9b Esc puts it away', await waitFor(`!document.querySelector('.orch-panel')`, 3000));
  await allView();

  // The orchestrator's settings: the icon in the top bar, as its menu in the list.
  await clickIn('.bar-icon', '오케스트레이터 설정');
  check('H1 the top bar\'s settings icon opens its settings', await waitFor(`document.querySelector('dialog.orch-config[open]')`, 4000));
  await c.key('Escape', 'Escape'); await sleep(300);

  // ---- the status bar ----
  check('S2 the mode has its own status bar: what is left per account; none of the ADE bar\'s branch, clock or path', await c.ev(`const bar = document.querySelector('.orch:not([hidden]) .orch-status'); return [!!bar, !!bar.querySelector('.stat.usage'), !bar.querySelector('.stat-path, .stat-clock, .stat-branch')]`), [true, true, true]);
  check('S3 it shows what is left per account with the time to the reset, or says there is nothing to show', await c.ev(`const bar = document.querySelector('.orch:not([hidden]) .orch-status'); const chip = bar.querySelector('.stat.usage'); return /\\d+%/.test(chip.textContent) || /사용량|—|크레딧/.test(chip.textContent)`), true);
  check('S4 the top bar names the orchestrator with its runners out of the most allowed; the cost is the chat\'s own cost item on the line above the composer', await c.ev(`const head = document.querySelector('.orch:not([hidden]) .orch-topbar .orch-head')?.textContent ?? '', cost = document.querySelector('.orch:not([hidden]) .orch-talk .chat-stat-cost'); return [head.includes(${JSON.stringify(name)}) && /러너\\s*\\d+\\/\\d+/.test(head), /\\$/.test(cost?.textContent ?? '') && cost.textContent.includes('payments')]`), [true, true]);
  if (results.slice(-2).includes(false)) console.log('status bar:', JSON.stringify(await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-status')?.innerText`)));
  await c.shot('orchestration-status');

  // ---- a runner's conversation ----
  await openTask('로그인 버튼 정렬', '로그인 버튼 정렬'); await waitFor(`document.querySelector('.orch-panel .orch-runner-row')`, 4000);
  await clickIn('.orch-panel .orch-runner-row', RUNNER);
  check('R1 the runner row of a task\'s detail opens it in a drawer over the screen', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane[data-embed=runner]')`, 8000));
  check('R2 its conversation is there in full, with its own composer', await waitFor(`document.querySelector('.orch-drawer .chat-pane')?.textContent.includes(${JSON.stringify(SAID)})`, 10000) && await c.ev(`return [document.querySelector('.orch-drawer .orch-pane-head strong')?.textContent, document.querySelector('.orch-drawer textarea:enabled')?.placeholder, !!document.querySelector('.orch-drawer .chat-digest')]`), [RUNNER, RUNNER + '에게 메시지 보내기', false]);
  // The composer under the drawer stays usable: what is at its centre is the composer, not the drawer or its backdrop (a click there used to close the drawer).
  check('R2b the orchestrator\'s composer is not covered by the drawer or its backdrop', await c.ev(`const dock = document.querySelector('.orch:not([hidden]) .orch-chat:not([hidden]) .chat-dock'); if (!dock) return 'no dock'; const r = dock.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height - 12); return !!hit && dock.contains(hit);`));
  check('R2c the drawer and its backdrop stop above the composer', await c.ev(`const dock = document.querySelector('.orch:not([hidden]) .orch-chat:not([hidden]) .chat-dock').getBoundingClientRect(), drawer = document.querySelector('.orch-drawer').getBoundingClientRect(), back = document.querySelector('.orch-drawer-backdrop').getBoundingClientRect(); return drawer.bottom <= dock.top + 1 && back.bottom <= dock.top + 1 ? true : [drawer.bottom, back.bottom, dock.top, dock.height, getComputedStyle(document.querySelector('.orch-body')).getPropertyValue('--orch-dock-h'), document.querySelector('.orch-body').getBoundingClientRect().bottom].join(' ');`));
  await c.clickSel('.orch:not([hidden]) .orch-chip-talk');
  const openedChat = '.orch:not([hidden]) .orch-body[data-history] .orch-chat:not([hidden])';
  check('R2d an open conversation keeps its history and an interactive composer beside the runner', await c.ev(`
    const chat = document.querySelector(${JSON.stringify(openedChat)}), drawer = document.querySelector('.orch-drawer');
    if (!chat || !drawer) return false;
    const history = chat.querySelector('.chat-scroll'), field = chat.querySelector('textarea'), rect = field.getBoundingClientRect();
    return history.clientHeight > 0 && history.getBoundingClientRect().top < rect.top && drawer.getBoundingClientRect().right <= chat.getBoundingClientRect().left && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === field;
  `));
  const draft = '러너 기록을 보면서 쓰는 후속 질문';
  await c.clickSel(`${openedChat} textarea`); await c.type(draft);
  await c.clickSel('.orch-history-x');
  await c.clickSel('.orch:not([hidden]) .orch-chip-talk');
  check('R2e folding and reopening the conversation keeps the draft and the runner', await c.ev(`return [document.querySelector(${JSON.stringify(`${openedChat} textarea`)})?.value, !!document.querySelector('.orch-drawer')]`), [draft, true]);
  await c.clickSel('.orch-history-x');
  const direct = '로그인 버튼 간격도 확인해 줘';
  await c.clickSel('.orch-drawer textarea'); await c.type(direct); await sleep(400); await c.clickSel('.orch-drawer .chat-send');
  check('R2f a direct message stays in the runner chat and preserves the orchestrator draft', await waitFor(`document.querySelector('.orch-drawer .chat-thread')?.textContent.includes(${JSON.stringify(direct)})`) && await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-chat:not([hidden]) textarea')?.value`), draft);
  await c.shot('orchestration-board-runner');
  await c.key('Escape', 'Escape');
  check('R3 Esc closes it', await waitFor(`!document.querySelector('.orch-drawer')`, 3000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-panel')`, 3000); await allView();
  await c.ev(`document.querySelectorAll('.orch:not([hidden]) .tp-subsum[aria-expanded=false]').forEach(b => b.click()); return 1`);
  await clickIn('.orch:not([hidden]) .tp-blk[aria-label="문서 러너"] .tp-runner-open');
  check('R4 the runner of a line of work in a card opens in the drawer too', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane')`, 8000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-drawer')`, 3000);
  // The resting runner reported done: its topic is folded under 끝난 대주제, its runner behind the 끝난 작업 line of its 작업 tab.
  await c.ev(`const d = document.querySelector('.orch:not([hidden]) .tp-tidy'); if (d) d.open = true; return 1`); await clickIn('.orch:not([hidden]) .tp-tidy-row', '쉬는 러너');
  await waitFor(`document.querySelector('.orch:not([hidden]) .tp-view')`, 5000); await clickIn('.tp-tabs button', '작업');
  if (await has('.tp-panel .tp-tg-fold[aria-expanded=false]')) await clickIn('.tp-panel .tp-tg-fold');
  await clickIn('.tp-panel .tp-runner-open');
  check('R5 a runner that rests is read from what it left, and still rests', await waitFor(`document.querySelector('.orch-drawer .chat-pane')?.textContent.includes(${JSON.stringify(RESTED)})`, 10000) && (await call('orch/board', { id: orch.id })).runners?.find(item => item.id === R3)?.state, 'parked');
  await c.ev(`document.querySelector('.orch:not([hidden]) .orch-drawer-backdrop').click(); return 1`);
  check('R5b a click beside the drawer closes it', await waitFor(`!document.querySelector('.orch-drawer')`, 3000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-panel')`, 3000);
  await openTask('로그인 버튼 정렬', '로그인 버튼 정렬');
  await waitFor(`document.querySelector('.orch-panel .orch-runner-row')`, 4000);
  await clickIn('.orch-panel .orch-runner-row', RUNNER); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane')`, 8000);
  await c.clickSel('.orch-drawer button[aria-label="ADE 모드에서 열기"]'); tabOpened = true;
  check('R6 taken out: the ADE screen, the runner\'s project, its chat in a tab', await waitFor(`document.querySelector('.mode-switch [role=tab]')?.getAttribute('aria-selected') === 'true' && [...document.querySelectorAll('.folder-tab.active')].some(e => e.textContent.includes(${JSON.stringify(RUNNER)})) && [...document.querySelectorAll('.chat-pane:not([data-embed])')].some(e => e.getClientRects().length && e.textContent.includes(${JSON.stringify(SAID)}))`, 12000));
  if (!results.at(-1)) console.log('R6 state', JSON.stringify(await c.ev(`return [!!document.querySelector('.orch-drawer'), [...document.querySelectorAll('[role=alert],[role=status],.toast')].map(e => e.textContent.slice(0, 160)), document.querySelector('.mode-switch [role=tab][aria-selected=true]')?.textContent, [...document.querySelectorAll('.folder-tab')].map(e => e.className + ':' + e.textContent.slice(0, 30)), [...document.querySelectorAll('.chat-pane:not([data-embed])')].map(e => e.getClientRects().length + ':' + e.textContent.slice(0, 60))]`)));
  await c.shot('orchestration-board-ade');
  check('R7 the runner is still its orchestrator\'s', (await call('orch/board', { id: orch.id })).runners?.find(item => item.id === R1)?.state, 'live');
} finally {
  // Leave the shared session as it was: the runner's tab closed, nothing of this run, the mode, layout and dev folder setting of before.
  if (tabOpened && await clickIn('.folder-tab .ptab-close', RUNNER).catch(() => false)) {
    if (await waitFor(`document.querySelector('.quick')`, 2500)) { const at = await c.ev(`const el = [...document.querySelectorAll('.quick [role=option]')].find(x => x.textContent.trim() === '확인'); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`).catch(() => null); if (at) await c.click(...at); }
    await sleep(800);
  }
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  if (project?.id) { // the driver's own project: its chats, its place in the windows and on the recent list, its folder and what the session stored for it
    for (const id of [R1, R2, R3]) await call('chat/close', { projectId: project.id, id, forget: true }).catch(() => {});
    await call('project/close', { projectId: project.id, force: true }).catch(() => {});
    await call('recent/remove', { root: project.root }).catch(() => {});
    rmSync(join(e.data, project.id), { recursive: true, force: true });
  }
  rmSync(FOLDER, { recursive: true, force: true });
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1500);
  const now = await call('app/state').catch(() => ({}));
  if (now.settings && (JSON.stringify(now.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || now.settings.orchestrationLayout !== before.settings?.orchestrationLayout || now.settings.orchestrationChatWidth !== before.settings?.orchestrationChatWidth || now.settings.appMode !== (before.settings?.appMode ?? 'ade')
    || JSON.stringify(now.openProjects) !== JSON.stringify(before.openProjects) || now.activeProjectId !== before.activeProjectId)) {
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
