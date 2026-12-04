// The board of the orchestration mode (docs/ORCHESTRATOR.md): the tasks as rows under their orchestrator in the sidebar, the selected task in full, the conversation as
// a column of its own (sides, a divider that is dragged and kept), the status bar,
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
import { dirname, join } from 'node:path';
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
  const ledgerFile = join(e.data, 'orchestration', 'o', orch.id, 'ledger.json');
  mkdirSync(dirname(ledgerFile), { recursive: true });
  const runner = (id, title, more = {}) => ({ id, orchId: orch.id, chatId: id, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task: '맡은 일', state: 'live', startedAt: now, turns: 0, costUsd: 0, ...more });
  writeFileSync(ledgerFile, JSON.stringify({ rev: 0, asks: [],
    tasks: [
      { id: T1, title: '로그인 버튼 정렬', status: 'active', steps: [{ text: '원인 찾기', state: 'done' }, { text: '간격 고치기', state: 'doing' }, { text: '스크린샷 찍기', state: 'todo' }, { text: '문서 갱신', state: 'skipped' }], runnerIds: [R1], reportIds: [], createdAt: now, updatedAt: now },
      { id: T2, title: '결제 화면 조사', status: 'waiting', steps: [{ text: 'API 확인', state: 'todo' }], runnerIds: [], reportIds: [], createdAt: now + 1, updatedAt: now + 1 },
      { id: T3, title: '의존성 올리기', status: 'done', steps: [{ text: '버전 올리기', state: 'done' }], runnerIds: [], reportIds: [], summary: 'react를 19.2로 올렸습니다.', createdAt: now - 10, updatedAt: now - 5, closedAt: now - 5 }
    ],
    runners: [runner(R1, RUNNER, { taskId: T1, turns: 3, costUsd: 0.42, compactWindow: 388000, compactions: [{ at: now, trigger: 'auto', pre: 240000, post: 31000 }], report: { status: 'done', summary: '간격을 8px로 맞추고 푸시했습니다.', at: now, told: true } }), runner(R2, '문서 러너'), runner(R3, '쉬는 러너', { state: 'parked', turns: 1 })] }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart'], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.runners?.filter(item => item.status === 'idle').length === 2 ? board : null; }, 60000);
  check('S1 the server reads the board back: tasks, runners with a session, totals', seeded && [seeded.tasks.length, seeded.runners.map(item => item.title), seeded.totals.costUsd, seeded.runners[0].lastLine], [3, [RUNNER, '문서 러너', '쉬는 러너'], 0.42, SAID]);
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

  // ---- the board ----
  check('B1 with tasks the board is shown: the task beside the conversation, which is a column of the full height', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-board] > .orch-main .orch-detail') && document.querySelector('.orch:not([hidden]) .orch-body[data-board] > .orch-talk .chat-pane')`, 10000));
  if (!results.at(-1)) { await c.shot('orchestration-board-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 400)`)); throw new Error('the board is not shown'); }
  check('B2 open tasks are rows under their orchestrator in the sidebar, closed ones folded away', await c.ev(`return [[...document.querySelectorAll('.orch-list .orch-side-tasks > ul .orch-side-title')].map(e => e.textContent), document.querySelector('.orch-side-closed')?.textContent.replace(/^[a-z_]+/, ''), document.querySelector('.orch-side-closed')?.getAttribute('aria-expanded'), !!document.querySelector('.orch-tasks')]`), [['로그인 버튼 정렬', '결제 화면 조사'], '끝난 작업1', 'false', false]);
  check('B3 a row is one line: how far the task is and where it stands, with no steps or runners repeated from the detail', await c.ev(`const row = document.querySelector('.orch-side-task'); return [row.querySelector('small')?.textContent, row.dataset.tone, row.querySelectorAll('.orch-steps, .orch-runner-chip').length, document.querySelectorAll('.orch-list .orch-steps').length]`), ['2/4', 'active', 0, 0]);
  check('B4 a task that waits says so', await c.ev(`return document.querySelectorAll('.orch-side-task')[1]?.dataset.tone`), 'wait');
  check('B5 the first open task is shown in full: steps, its runner with model, turns, cost, context and compactions, what it reported', await c.ev(`${WORDS} const d = document.querySelector('.orch:not([hidden]) .orch-detail'); return [d.querySelector('.orch-pane-head strong')?.textContent, d.querySelector('.orch-pane-head em')?.textContent, d.querySelector('.orch-pane-head small')?.textContent, d.querySelectorAll('.orch-steps li').length, d.querySelector('.orch-runner-name b')?.textContent, /^haiku \\S+3턴\\$0\\.42기억 \\d+k?( \\/ \\d+k)?요약 1회$/i.test(d.querySelector('.orch-runner-facts')?.textContent ?? ''), words(d.querySelector('.orch-runner-state')), d.querySelector('.orch-runner-line')?.textContent, document.querySelector('.orch-side-task[aria-current] .orch-side-title')?.textContent]`),
    ['로그인 버튼 정렬', '진행 중', '$0.42', 4, RUNNER, true, '완료', '간격을 8px로 맞추고 푸시했습니다.', '로그인 버튼 정렬']);
  if (!results.at(-1)) console.log('facts:', JSON.stringify(await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-detail .orch-runner-facts')?.textContent`)));
  check('B5b the size before and after the last compaction is on hover', await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .orch-detail .orch-runner-facts span')].find(e => e.textContent.startsWith('요약'))?.title.split('\\n').pop()`), '마지막 요약 240k → 31k');
  check('B6 runners on no task are still on the board, in the screen beside the sidebar, a resting one too', await c.ev(`${WORDS} return [document.querySelector('.orch-main .orch-loose h3')?.textContent, [...document.querySelectorAll('.orch-main .orch-loose .orch-runner-chip')].map(words)]`), ['작업 없는 러너', ['문서 러너', '쉬는 러너']]);
  check('B6b no sidebar of its own beside the orchestrators: one list, with the projects as a small section at its end', await c.ev(`return [!!document.querySelector('.orch-tasks'), document.querySelectorAll('nav.projects').length, document.querySelector('.orch-list .orch-projects h3')?.textContent ?? null]`), [false, 1, '프로젝트']);
  await c.shot('orchestration-board');
  await clickIn('.orch-side-task', '결제 화면 조사');
  check('B7 picking a task shows that one', await c.ev(`return [document.querySelector('.orch-detail .orch-pane-head strong')?.textContent, document.querySelector('.orch-side-task[aria-current] .orch-side-title')?.textContent]`), ['결제 화면 조사', '결제 화면 조사']);
  await clickIn('.orch-side-closed');
  await clickIn('.orch-side-task', '의존성 올리기');
  check('B8 a closed task keeps its summary', await c.ev(`return [document.querySelector('.orch-detail .orch-pane-head em')?.textContent, document.querySelector('.orch-summary')?.textContent]`), ['완료', 'react를 19.2로 올렸습니다.']);
  await clickIn('.orch-side-task', '로그인 버튼 정렬');

  // ---- the arrangement: the conversation is a full-height column; its sides, its divider ----
  const box = s => c.ev(`const r = document.querySelector('.orch:not([hidden]) ' + ${JSON.stringify(s)}).getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }`);
  const arrange = async () => { const [body, main, talk] = [await box('.orch-body'), await box('.orch-main'), await box('.orch-talk')]; return { talkRight: talk.x > main.x, fullHeight: talk.h === body.h && talk.y === body.y, mainFullHeight: main.h === body.h, talkReadable: talk.w >= 320 && talk.h >= 400 }; };
  check('L1 the conversation is a full-height column at the right, wide and tall enough to read', await arrange(), { talkRight: true, fullHeight: true, mainFullHeight: true, talkReadable: true });
  const before_w = (await box('.orch-talk')).w;
  const grip = await c.ev(`const r = document.querySelector('.orch:not([hidden]) .orch-resizer').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  await c.drag(grip[0], grip[1], grip[0] - 160, grip[1]);
  await sleep(500);
  const dragged = (await box('.orch-talk')).w;
  check('L2 dragging the divider left makes the conversation wider by what it was moved', Math.abs(dragged - (before_w + 160)) <= 2, true);
  check('L3 the width is saved with the settings', await until(async () => (await call('app/state')).settings?.orchestrationChatWidth === dragged, 5000), true);
  await c.shot('orchestration-board-dragged');
  await c.ev('location.reload(); return 1').catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden]) .orch-body[data-board]').catch(() => false); i++) { await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-board]')`, 6000); }
  check('L4 after a reload the same width is back', Math.abs((await box('.orch-talk')).w - dragged) <= 1, true);
  await c.ev(`document.querySelector('.orch:not([hidden]) .orch-resizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return 1`); await sleep(400);
  const share = Math.round((await box('.orch-body')).w * 0.42), reset = (await box('.orch-talk')).w;
  check('L5 double-clicking the divider brings the default back: 42% of the screen, not a fixed width', Math.abs(reset - share) <= 2 && await until(async () => (await call('app/state')).settings?.orchestrationChatWidth === 0, 5000), true);
  if (!results.at(-1)) console.log('reset:', reset, 'share:', share);
  await c.ev(`const el = document.querySelector('.orch:not([hidden]) .orch-resizer'); el.focus(); return 1`); await c.key('ArrowLeft', 'ArrowLeft'); await sleep(300);
  check('L5b the arrow keys move it too, from the width it has', Math.abs((await box('.orch-talk')).w - (reset + 24)) <= 1, true);
  check('L5c the task beside it starts 14px from its edge, on a wide screen too (no centred column)', await c.ev(`const m = document.querySelector('.orch:not([hidden]) .orch-main').getBoundingClientRect(), h = document.querySelector('.orch:not([hidden]) .orch-detail .orch-pane-head strong').getBoundingClientRect(); return Math.round(h.x - m.x)`), 14);
  check('H1 the conversation has a header: the orchestrator, its settings and the side switch', await c.ev(`const h = document.querySelector('.orch:not([hidden]) .orch-chat-head'); return [!!h?.querySelector('strong')?.textContent, [...h.querySelectorAll('.icon-btn')].map(b => b.getAttribute('aria-label')), Math.round(h.getBoundingClientRect().height) === Math.round(document.querySelector('.orch:not([hidden]) .orch-detail .orch-pane-head').getBoundingClientRect().height)]`), [true, ['이 오케스트레이터 설정', '대화를 왼쪽으로'], true]);
  await clickIn('.orch-chat-head .icon-btn', '이 오케스트레이터 설정');
  check('H2 its settings button opens the orchestrator\'s settings', await waitFor(`document.querySelector('dialog.orch-config[open]')`, 4000));
  await c.key('Escape', 'Escape'); await sleep(300);
  await clickIn('.orch-chat-head .icon-btn', '대화를 왼쪽으로');
  check('L6 the conversation can be put at the left', await waitFor(`document.querySelector('.orch-body[data-chat=left]')`, 3000) && await c.ev(`const t = document.querySelector('.orch-talk').getBoundingClientRect(), m = document.querySelector('.orch-main').getBoundingClientRect(); return t.x < m.x`), true);
  check('L6b the choice is kept', await until(async () => (await call('app/state')).settings?.orchestrationLayout === 'columns', 5000), true);
  await c.shot('orchestration-board-columns');
  await clickIn('.orch-chat-head .icon-btn', '대화를 오른쪽으로');
  check('L7 and back', await waitFor(`document.querySelector('.orch-body[data-chat=right]')`, 3000));

  // ---- the status bar ----
  check('S2 the mode has its own status bar: runners live out of the most allowed, at work, resting, and the cost; none of the ADE bar\'s branch, clock or path', await c.ev(`const bar = document.querySelector('.orch:not([hidden]) .orch-status'); const text = bar.textContent; return [!!bar, /러너\\s*\\d+\\/\\d+/.test(text), /비용\\s*\\$0\\.42/.test(text), /대기\\s*2/.test(text), !!bar.querySelector('.stat.usage'), !bar.querySelector('.stat-path, .stat-clock, .stat-branch')]`), [true, true, true, true, true, true]);
  check('S3 it shows what is left per account with the time to the reset, or says there is nothing to show', await c.ev(`const bar = document.querySelector('.orch:not([hidden]) .orch-status'); const chip = bar.querySelector('.stat.usage'); return /\\d+%/.test(chip.textContent) || /사용량|—|크레딧/.test(chip.textContent)`), true);
  check('S4 the runners and the cost are at the left of the bar, what is left to spend at the right', await c.ev(`const bar = document.querySelector('.orch:not([hidden]) .orch-status'); return [/러너/.test(bar.querySelector('.status-left').textContent), !!bar.querySelector('.status-right .stat.usage'), !bar.querySelector('[aria-label^="대화를"]')]`), [true, true, true]);
  if (results.slice(-2).includes(false)) console.log('status bar:', JSON.stringify(await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-status')?.innerText`)));
  await c.shot('orchestration-status');

  // ---- a runner's conversation ----
  await clickIn('.orch-detail .orch-runner-row', RUNNER);
  check('R1 a runner opens in a drawer over the board', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane[data-embed=reader]')`, 8000));
  check('R2 its conversation is there in full, with nothing to type into', await waitFor(`document.querySelector('.orch-drawer .chat-pane')?.textContent.includes(${JSON.stringify(SAID)})`, 10000) && await c.ev(`return [document.querySelector('.orch-drawer .orch-pane-head strong')?.textContent, getComputedStyle(document.querySelector('.orch-drawer .chat-dock')).display, !!document.querySelector('.orch-drawer .chat-digest')]`), [RUNNER, 'none', false]);
  await c.shot('orchestration-board-runner');
  await c.key('Escape', 'Escape');
  check('R3 Esc closes it', await waitFor(`!document.querySelector('.orch-drawer')`, 3000));
  await clickIn('.orch-detail .orch-runner-row', RUNNER);
  check('R4 the task\'s runner row opens it too', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane')`, 8000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-drawer')`, 3000);
  await clickIn('.orch-main .orch-loose .orch-runner-chip', '쉬는 러너');
  check('R5 a runner that rests is read from what it left, and still rests', await waitFor(`document.querySelector('.orch-drawer .chat-pane')?.textContent.includes(${JSON.stringify(RESTED)})`, 10000) && (await call('orch/board', { id: orch.id })).runners?.find(item => item.id === R3)?.state, 'parked');
  await c.ev(`document.querySelector('.orch:not([hidden]) .orch-drawer-backdrop').click(); return 1`);
  check('R5b a click beside the drawer closes it', await waitFor(`!document.querySelector('.orch-drawer')`, 3000));
  await clickIn('.orch-detail .orch-runner-row', RUNNER); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane')`, 8000);
  await clickIn('.orch-drawer .orch-pane-head .icon-btn', 'ADE 모드에서 열기'); tabOpened = true;
  check('R6 taken out: the ADE screen, the runner\'s project, its chat in a tab', await waitFor(`document.querySelector('.mode-switch [role=tab]')?.getAttribute('aria-selected') === 'true' && [...document.querySelectorAll('.folder-tab.active')].some(e => e.textContent.includes(${JSON.stringify(RUNNER)})) && [...document.querySelectorAll('.chat-pane:not([data-embed])')].some(e => e.getClientRects().length && e.textContent.includes(${JSON.stringify(SAID)}))`, 12000));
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
