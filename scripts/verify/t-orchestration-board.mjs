// The board of the orchestration mode (docs/ORCHESTRATOR.md): the tasks as rows under their orchestrator in the sidebar, the dashboard of every runner grouped
// under its task, a task in full beside it, the conversation floating at the bottom centre (faint until the pointer comes near), the status bar,
// a runner's conversation read in a drawer, and taking a runner out into a tab of its project ("ADE 모드에서 열기").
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
  await c.clickSel('.orch-list .folder-head', name);

  // ---- the screen: every piece of work as the same card (a task that no topic record holds, a runner on no task: a topic of its own), the tasks in the sidebar, a task in full beside them ----
  check('B1 with tasks the topic cards are the whole screen, the conversation floats over it', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-board][data-float] > .orch-main .tp-board .tp-blk') && document.querySelector('.orch:not([hidden]) .orch-body[data-float] > .orch-talk .chat-pane')`, 10000));
  if (!results.at(-1)) { await c.shot('orchestration-board-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 400)`)); throw new Error('the board is not shown'); }
  check('B2 open tasks are rows under their orchestrator in the sidebar, closed ones folded away (one that ended since the user last looked stays in sight until it is read)', await c.ev(`return [[...document.querySelectorAll('.orch-list .orch-side-tasks > ul .orch-side-title')].map(e => e.textContent), document.querySelector('.orch-side-closed')?.textContent.replace(/^[a-z_]+/, '').replace(/새로 \\d+$/, ''), document.querySelector('.orch-side-closed')?.getAttribute('aria-expanded'), !!document.querySelector('.orch-tasks')]`), [['로그인 버튼 정렬', '결제 화면 조사', '의존성 올리기'], '끝난 작업1', 'false', false]);
  check('B3 a row is one line: how far the task is and where it stands, with no steps or runners repeated from the detail', await c.ev(`const row = document.querySelector('.orch-side-task'); return [row.querySelector('small')?.textContent, row.dataset.tone, row.querySelectorAll('.orch-steps, .orch-runner-chip').length, document.querySelectorAll('.orch-list .orch-steps').length]`), ['2/4', 'active', 0, 0]);
  check('B4 a task that waits says so', await c.ev(`return document.querySelectorAll('.orch-side-task')[1]?.dataset.tone`), 'wait');
  const cardTexts = (title, selector) => c.ev(`const card = document.querySelector('.orch:not([hidden]) .tp-blk[aria-label="${title}"]'); return card ? [...card.querySelectorAll('${selector}')].map(e => { const copy = e.cloneNode(true); copy.querySelectorAll('.icon').forEach(i => i.remove()); return copy.textContent.replace(/\s+/g, ' ').trim(); }) : null`);
  check('B5 every piece of work is the same card, the finished ones too, after the ones still going', await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .tp-blk')].map(e => [e.getAttribute('aria-label'), /모두 끝남/.test(e.querySelector('.tp-chips')?.textContent ?? '')])`).then(list => [list.map(item => item[0]).sort(), list.slice(-3).every(item => item[1]), list.slice(0, 2).every(item => !item[1])]), [['결제 화면 조사', '로그인 버튼 정렬', '문서 러너', '쉬는 러너', '의존성 올리기'], true, true]);
  check('B5b a task with no topic record is a card like any other: no word that it is not in a topic yet, its work counted behind one line', [await c.ev(`return !/대주제로 묶이기 전/.test(document.querySelector('.orch:not([hidden]) .tp-board').textContent)`), await cardTexts('결제 화면 조사', '.tp-subsum')], [true, ['하위 작업 1대기1']]);
  await c.ev(`document.querySelectorAll('.orch:not([hidden]) .tp-subsum').forEach(b => b.click()); return 1`);
  check('B6 a runner on no task is a topic of its own, shown with its runner; a task with no runner is a line of its own', [await cardTexts('문서 러너', '.tp-runner-t'), await cardTexts('결제 화면 조사', '.tp-tr .tp-j-name, .tp-tr b')], [['문서 러너'], ['결제 화면 조사']]);
  check('B6b no sidebar of its own beside the orchestrators: one list, with the projects as a small section at its end', await c.ev(`return [!!document.querySelector('.orch-tasks'), document.querySelectorAll('nav.projects').length, document.querySelector('.orch-list .orch-projects h3')?.textContent ?? null]`), [false, 1, '프로젝트']);
  await c.shot('orchestration-board');
  await clickIn('.orch-side-task', '로그인 버튼 정렬');
  check('B7 a task opens in full beside the cards: steps, its runner with model, turns, cost, context and compactions', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-panel .orch-detail')`, 4000) && await c.ev(`const d = document.querySelector('.orch:not([hidden]) .orch-panel .orch-detail'); return [d.querySelector('.orch-pane-head strong')?.textContent, d.querySelectorAll('.orch-steps li').length, d.querySelector('.orch-runner-name b')?.textContent, /^haiku \\S+3턴\\$0\\.42컨텍스트 \\d+k?( \\/ \\d+k)?요약 1회$/i.test(d.querySelector('.orch-runner-facts')?.textContent ?? ''), document.querySelector('.orch-side-task[aria-current]')?.textContent.startsWith('로그인 버튼 정렬')]`), ['로그인 버튼 정렬', 4, RUNNER, true, true]);
  check('B7b the size before and after the last compaction is on hover', await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .orch-panel .orch-runner-facts span')].find(e => e.textContent.startsWith('요약'))?.title.split('\\n').pop()`), '마지막 요약 240k → 31k');
  await clickIn('.orch-panel .orch-detail-close');
  check('B7c its close button puts it away', await waitFor(`!document.querySelector('.orch-panel')`, 3000));
  await clickIn('.orch-side-task', '결제 화면 조사');
  check('B8 picking a task in the sidebar opens that one too', await waitFor(`document.querySelector('.orch-panel .orch-pane-head strong')?.textContent === '결제 화면 조사'`, 4000) && await c.ev(`return document.querySelector('.orch-side-task[aria-current] .orch-side-title')?.textContent`), '결제 화면 조사');
  await clickIn('.orch-side-closed');
  await clickIn('.orch-side-task', '의존성 올리기');
  check('B9 a closed task keeps its summary', await waitFor(`document.querySelector('.orch-panel .orch-summary')`, 4000) && await c.ev(`return [document.querySelector('.orch-panel .orch-pane-head em')?.textContent, document.querySelector('.orch-panel .orch-summary')?.textContent]`), ['완료', 'react를 19.2로 올렸습니다.']);
  await c.key('Escape', 'Escape');
  check('B9b Esc puts it away', await waitFor(`!document.querySelector('.orch-panel')`, 3000));


  // ---- the floating conversation: folded at first (only the composer and a faint trace), opened by the user, and then a conversation like any other ----
  const box = s => c.ev(`const r = document.querySelector('.orch:not([hidden]) ' + ${JSON.stringify(s)}).getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }`);
  const move = (x, y) => c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const engaged = () => has('.orch:not([hidden]) .orch-body[data-engaged]');
  const scrollCss = prop => c.ev(`return getComputedStyle(document.querySelector('.orch:not([hidden]) .orch-talk .orch-chat:not([hidden]) .chat-scroll')).${prop}`);
  const [body, main, dock] = [await box('.orch-body'), await box('.orch-main'), await box('.orch-talk .orch-chat:not([hidden]) .chat-composer')];
  check('L1 the dashboard takes the whole screen and the composer sits at the bottom centre of it', { full: main.w === body.w && main.h === body.h, centred: Math.abs((dock.x + dock.w / 2) - (body.x + body.w / 2)) <= 2, bottom: body.y + body.h - (dock.y + dock.h) <= 40 }, { full: true, centred: true, bottom: true });
  if (!results.at(-1)) console.log('boxes:', JSON.stringify({ body, main, composer: dock }));
  await move(body.x + 40, body.y + 40); await sleep(600);
  check('L2 it starts folded: the pointer going near does nothing, the conversation lets the dashboard be clicked through', [await engaged(), await scrollCss('pointerEvents'), await scrollCss('userSelect')], [false, 'none', 'none']);
  await c.shot('orchestration-chat-folded');
  for (let i = 0; i <= 6; i++) { await move(dock.x + dock.w / 2 - 120 + i * 20, dock.y - 110 + i * 10); await sleep(40); }
  await sleep(500);
  check('L2b the pointer passing over it still leaves it folded', await engaged(), false);
  await c.clickSel('.orch:not([hidden]) .orch-talk .chat-composer textarea');
  check('L3 a click in the composer opens it: it can be read, selected and scrolled, and takes at most 60% of the height', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-engaged]')`, 2000) && await c.ev(`const s = document.querySelector('.orch:not([hidden]) .orch-talk .orch-chat:not([hidden]) .chat-scroll'), cs = getComputedStyle(s); return [cs.pointerEvents, cs.userSelect, s.getBoundingClientRect().height <= innerHeight * 0.6 + 1, s.scrollHeight > s.clientHeight]`), ['auto', 'auto', true, true]);
  await c.shot('orchestration-chat-open');
  // Selecting text: a click on the message moves the focus to the page, and that must not close it.
  const line = await c.ev(`const el = [...document.querySelectorAll('.orch:not([hidden]) .orch-talk .chat-thread p')].find(p => p.textContent.includes('ZXQ')); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [Math.round(r.x) + 2, Math.round(r.y + r.height / 2), Math.round(r.right) - 4]`);
  await sleep(300);
  const line2 = await c.ev(`const el = [...document.querySelectorAll('.orch:not([hidden]) .orch-talk .chat-thread p')].find(p => p.textContent.includes('ZXQ')); const r = el.getBoundingClientRect(); return [Math.round(r.x) + 2, Math.round(r.y + r.height / 2), Math.round(r.right) - 4]`);
  await c.drag(line2[0], line2[1], line2[2], line2[1]); await sleep(300);
  check('L4 dragging over a message selects its words and the conversation stays open', [await c.ev(`return getSelection().toString().includes('드래그해서')`), await engaged()], [true, true]);
  await c.shot('orchestration-chat-selected');
  await c.click(line2[0] + 30, line2[1]); await sleep(300);
  check('L4b a plain click on the text keeps it open', await engaged(), true);
  const link = await c.ev(`const a = [...document.querySelectorAll('.orch:not([hidden]) .orch-talk .chat-thread a')].find(a => a.textContent.includes('링크 열기')); if (!a) return null; a.scrollIntoView({ block: 'center' }); const r = a.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2), document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === a || a.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))]`);
  check('L4c a link in it is under the pointer (nothing covers it) and a click on it keeps it open', link && link[2] && await (async () => { await c.ev(`window.__linkClicks = 0; document.addEventListener('click', e => { if (e.target.closest?.('.orch-talk a')) window.__linkClicks++; }, true); return 1`); await c.click(link[0], link[1]); await sleep(400); const out = [await c.ev(`return window.__linkClicks`), await engaged()]; if (await has('.quick-backdrop')) { await c.key('Escape', 'Escape'); await sleep(400); } return out; })(), [1, true]);
  check('L4c2 the link\'s own prompt takes the Esc, and the conversation stays open', [await has('.quick-backdrop'), await engaged()], [false, true]);
  await c.ev(`document.querySelector('.orch:not([hidden]) .orch-talk .chat-scroll').scrollTop = 0; return 1`);
  const wheeled = await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-talk .chat-scroll').scrollTop`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: dock.x + dock.w / 2, y: dock.y - 150, deltaX: 0, deltaY: 300 }); await sleep(300);
  check('L4d the wheel scrolls it', (await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-talk .chat-scroll').scrollTop`)) > wheeled);
  check('L5 it has a fold button right above the composer', await c.ev(`const b = document.querySelector('.orch:not([hidden]) .orch-talk-fold'); if (!b) return null; const r = b.getBoundingClientRect(), d = document.querySelector('.orch:not([hidden]) .orch-talk .chat-composer').getBoundingClientRect(); return [r.bottom <= d.top + 4, r.width > 0]`), [true, true]);
  await c.clickSel('.orch:not([hidden]) .orch-talk-fold'); await sleep(400);
  check('L6 the fold button folds it', await engaged(), false);
  await c.clickSel('.orch:not([hidden]) .orch-talk .chat-composer textarea'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-engaged]')`, 2000);
  await c.key('Escape', 'Escape'); await sleep(400);
  check('L7 Esc in the composer folds it', await engaged(), false);
  await c.clickSel('.orch:not([hidden]) .orch-talk .chat-composer textarea'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-engaged]')`, 2000);
  await c.click(body.x + 40, body.y + 120); await sleep(400);
  check('L8 a click on the board folds it', await engaged(), false);
  // A conversation of its own with nothing on its board stays open.
  const bare = await call('orch/create', { title: `${name} 빈 보드`, access: 'manual', projects: [FOLDER] });
  if (bare.id) { made.push(bare.id); await sleep(800); await clickIn('.orch-list .folder-head', `${name} 빈 보드`); }
  check('L9 with nothing on the board the conversation stays open', bare.id ? await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-engaged]:not([data-board])')`, 5000) : false);
  await clickIn('.orch-list .folder-head', name);
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-board]')`, 5000);
  check('L10 picking an orchestrator in the sidebar does not open its conversation (the composer takes the focus by itself)', await engaged(), false);
  // The board has no head of its own (7차 시안): the settings are in the orchestrator's menu in the list.
  await c.ev(`const head = [...document.querySelectorAll('.orch-list .folder-head')].find(e => e.textContent.includes(${JSON.stringify(name)})); head?.querySelector('.folder-actions button')?.click(); return 1`); await sleep(300);
  await clickIn('[role=menu][aria-label="오케스트레이터 메뉴"] [role=menuitem]', '설정');
  check('H1 the orchestrator\'s menu in the list opens its settings (the board has no head of its own)', await waitFor(`document.querySelector('dialog.orch-config[open]')`, 4000));
  await c.key('Escape', 'Escape'); await sleep(300);

  // ---- the status bar ----
  check('S2 the mode has its own status bar: runners live out of the most allowed, at work, resting, and the cost; none of the ADE bar\'s branch, clock or path', await c.ev(`const bar = document.querySelector('.orch:not([hidden]) .orch-status'); const text = bar.textContent; return [!!bar, /러너\\s*\\d+\\/\\d+/.test(text), /비용\\s*\\$0\\.42/.test(text), /대기\\s*2/.test(text), !!bar.querySelector('.stat.usage'), !bar.querySelector('.stat-path, .stat-clock, .stat-branch')]`), [true, true, true, true, true, true]);
  check('S3 it shows what is left per account with the time to the reset, or says there is nothing to show', await c.ev(`const bar = document.querySelector('.orch:not([hidden]) .orch-status'); const chip = bar.querySelector('.stat.usage'); return /\\d+%/.test(chip.textContent) || /사용량|—|크레딧/.test(chip.textContent)`), true);
  check('S4 the runners and the cost are at the left of the bar, what is left to spend at the right', await c.ev(`const bar = document.querySelector('.orch:not([hidden]) .orch-status'); return [/러너/.test(bar.querySelector('.status-left').textContent), !!bar.querySelector('.status-right .stat.usage'), !bar.querySelector('[aria-label^="대화를"]')]`), [true, true, true]);
  if (results.slice(-2).includes(false)) console.log('status bar:', JSON.stringify(await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-status')?.innerText`)));
  await c.shot('orchestration-status');

  // ---- a runner's conversation ----
  await clickIn('.orch-side-task', '로그인 버튼 정렬'); await waitFor(`document.querySelector('.orch-panel .orch-runner-row')`, 4000);
  await clickIn('.orch-panel .orch-runner-row', RUNNER);
  check('R1 the runner row of a task\'s detail opens it in a drawer over the screen', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane[data-embed=reader]')`, 8000));
  check('R2 its conversation is there in full, with nothing to type into', await waitFor(`document.querySelector('.orch-drawer .chat-pane')?.textContent.includes(${JSON.stringify(SAID)})`, 10000) && await c.ev(`return [document.querySelector('.orch-drawer .orch-pane-head strong')?.textContent, getComputedStyle(document.querySelector('.orch-drawer .chat-dock')).display, !!document.querySelector('.orch-drawer .chat-digest')]`), [RUNNER, 'none', false]);
  // The composer under the drawer stays usable: what is at its centre is the composer, not the drawer or its backdrop (a click there used to close the drawer).
  check('R2b the orchestrator\'s composer is not covered by the drawer or its backdrop', await c.ev(`const dock = document.querySelector('.orch:not([hidden]) .orch-chat:not([hidden]) .chat-dock'); if (!dock) return 'no dock'; const r = dock.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height - 12); return !!hit && dock.contains(hit);`));
  check('R2c the drawer and its backdrop stop above the composer', await c.ev(`const dock = document.querySelector('.orch:not([hidden]) .orch-chat:not([hidden]) .chat-dock').getBoundingClientRect(), drawer = document.querySelector('.orch-drawer').getBoundingClientRect(), back = document.querySelector('.orch-drawer-backdrop').getBoundingClientRect(); return drawer.bottom <= dock.top + 1 && back.bottom <= dock.top + 1 ? true : [drawer.bottom, back.bottom, dock.top, dock.height, getComputedStyle(document.querySelector('.orch-body')).getPropertyValue('--orch-dock-h'), document.querySelector('.orch-body').getBoundingClientRect().bottom].join(' ');`));
  await c.shot('orchestration-board-runner');
  await c.key('Escape', 'Escape');
  check('R3 Esc closes it', await waitFor(`!document.querySelector('.orch-drawer')`, 3000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-panel')`, 3000);
  await c.ev(`document.querySelectorAll('.orch:not([hidden]) .tp-subsum[aria-expanded=false]').forEach(b => b.click()); return 1`);
  await clickIn('.orch:not([hidden]) .tp-blk[aria-label="문서 러너"] .tp-runner-open');
  check('R4 the runner of a line of work in a card opens in the drawer too', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane')`, 8000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-drawer')`, 3000);
  await c.ev(`document.querySelectorAll('.orch:not([hidden]) .tp-blk[aria-label="쉬는 러너"] .tp-tg-fold[aria-expanded=false]').forEach(b => b.click()); return 1`); await sleep(300);
  await clickIn('.orch:not([hidden]) .tp-blk[aria-label="쉬는 러너"] .tp-runner-open');
  check('R5 a runner that rests is read from what it left, and still rests', await waitFor(`document.querySelector('.orch-drawer .chat-pane')?.textContent.includes(${JSON.stringify(RESTED)})`, 10000) && (await call('orch/board', { id: orch.id })).runners?.find(item => item.id === R3)?.state, 'parked');
  await c.ev(`document.querySelector('.orch:not([hidden]) .orch-drawer-backdrop').click(); return 1`);
  check('R5b a click beside the drawer closes it', await waitFor(`!document.querySelector('.orch-drawer')`, 3000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-panel')`, 3000);
  await clickIn('.orch-side-task', '로그인 버튼 정렬');
  await waitFor(`document.querySelector('.orch-panel .orch-runner-row')`, 4000);
  await clickIn('.orch-panel .orch-runner-row', RUNNER); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane')`, 8000);
  await clickIn('.orch-drawer .orch-pane-head .icon-btn', 'ADE 모드에서 열기'); tabOpened = true;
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
