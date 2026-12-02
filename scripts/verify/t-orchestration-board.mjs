// The board of the orchestration mode (docs/ORCHESTRATOR.md): tasks with their steps and runners, the selected task in full, the two layouts,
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
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body') || [...document.querySelectorAll('.orch-card h2')].some(e => e.textContent === '개발 폴더')`, 10000);
  if (!await has('.orch:not([hidden]) .orch-body')) { // the first time the mode is shown it proposes the dev folders: confirmed as proposed, once loaded
    await waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300);
    await c.clickSel('.orch-card .primary'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 8000);
  }
  await c.clickSel('.orch-list .folder-head', name);

  // ---- the board ----
  check('B1 with tasks the board is shown beside the conversation', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body[data-board] > .orch-tasks') && document.querySelector('.orch:not([hidden]) .orch-body[data-board] > .orch-talk .chat-pane')`, 10000));
  if (!results.at(-1)) { await c.shot('orchestration-board-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 400)`)); throw new Error('the board is not shown'); }
  check('B2 open tasks as cards, closed ones folded away', await c.ev(`return [[...document.querySelectorAll('.orch-tasks-scroll > .orch-task-list .orch-task header strong')].map(e => e.textContent), document.querySelector('.orch-closed > button')?.textContent.replace(/^[a-z_]+/, ''), document.querySelector('.orch-closed > button')?.getAttribute('aria-expanded')]`), [['로그인 버튼 정렬', '결제 화면 조사'], '끝난 작업 1', 'false']);
  check('B3 a card shows its steps as a to-do list, how far it is, and its runners', await c.ev(`${WORDS} const card = document.querySelector('.orch-task'); return [card.querySelector('header small')?.textContent, [...card.querySelectorAll('.orch-steps li')].map(e => e.dataset.state + ':' + words(e)), [...card.querySelectorAll('.orch-runner-chip')].map(words), card.querySelector('.orch-runner-chip')?.dataset.tone]`), ['2/4', ['done:원인 찾기', 'doing:간격 고치기', 'todo:스크린샷 찍기', 'skipped:문서 갱신'], [RUNNER], 'done']);
  check('B4 a task that waits says so', await c.ev(`return document.querySelectorAll('.orch-task')[1]?.querySelector('header em')?.textContent`), '대기');
  check('B5 the first open task is shown in full: steps, its runner with model, turns, cost, context and compactions, what it reported', await c.ev(`${WORDS} const d = document.querySelector('.orch:not([hidden]) .orch-detail'); return [d.querySelector('.orch-pane-head strong')?.textContent, d.querySelector('.orch-pane-head em')?.textContent, d.querySelector('.orch-pane-head small')?.textContent, d.querySelectorAll('.orch-steps li').length, d.querySelector('.orch-runner-name b')?.textContent, /^haiku \\w+3턴\\$0\\.42컨텍스트 \\d+압축 1회$/.test(d.querySelector('.orch-runner-facts')?.textContent.replace(/\\s+(?=컨)/, '') ?? ''), words(d.querySelector('.orch-runner-state')), d.querySelector('.orch-runner-line')?.textContent, document.querySelector('.orch-task[aria-current]')?.querySelector('strong')?.textContent]`),
    ['로그인 버튼 정렬', '진행 중', '$0.42', 4, RUNNER, true, '완료 보고', '간격을 8px로 맞추고 푸시했습니다.', '로그인 버튼 정렬']);
  check('B5b the size before and after the last compaction is on hover', await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .orch-detail .orch-runner-facts span')].find(e => e.textContent.startsWith('압축'))?.title`), '마지막 압축 240k → 31k');
  check('B6 runners on no task are still on the board, a resting one too', await c.ev(`${WORDS} return [document.querySelector('.orch-loose h3')?.textContent, [...document.querySelectorAll('.orch-loose .orch-runner-chip')].map(words)]`), ['러너', ['문서 러너', '쉬는 러너']]);
  await c.shot('orchestration-board');
  await clickIn('.orch-task', '결제 화면 조사');
  check('B7 picking a task shows that one', await c.ev(`return [document.querySelector('.orch-detail .orch-pane-head strong')?.textContent, document.querySelector('.orch-task[aria-current] strong')?.textContent]`), ['결제 화면 조사', '결제 화면 조사']);
  await clickIn('.orch-closed > button');
  await clickIn('.orch-closed .orch-task', '의존성 올리기');
  check('B8 a closed task keeps its summary', await c.ev(`return [document.querySelector('.orch-detail .orch-pane-head em')?.textContent, document.querySelector('.orch-summary')?.textContent]`), ['완료', 'react를 19.2로 올렸습니다.']);
  await clickIn('.orch-task', '로그인 버튼 정렬');

  // ---- the two layouts ----
  const order = () => c.ev(`const x = s => Math.round(document.querySelector('.orch:not([hidden]) ' + s).getBoundingClientRect().x); const y = s => Math.round(document.querySelector('.orch:not([hidden]) ' + s).getBoundingClientRect().y); return { tasksLeftOfTalk: x('.orch-tasks') < x('.orch-talk'), talkLeftOfTasks: x('.orch-talk') < x('.orch-tasks'), detailOverTalk: y('.orch-detail') < y('.orch-talk') && x('.orch-detail') === x('.orch-talk'), detailRightOfTasks: x('.orch-tasks') < x('.orch-detail') }`);
  check('L1 the board: tasks at the left, the task over the conversation', await order(), { tasksLeftOfTalk: true, talkLeftOfTasks: false, detailOverTalk: true, detailRightOfTasks: true });
  await clickIn('.orch-tasks .orch-pane-head .icon-btn', '3열형');
  check('L2 three columns: the conversation, the progress, the task', await waitFor(`document.querySelector('.orch[data-layout=columns]')`, 3000) && await order(), { tasksLeftOfTalk: false, talkLeftOfTasks: true, detailOverTalk: false, detailRightOfTasks: true });
  await c.shot('orchestration-board-columns');
  check('L3 the choice is kept', await until(async () => (await call('app/state')).settings?.orchestrationLayout === 'columns', 5000), true);
  await clickIn('.orch-tasks .orch-pane-head .icon-btn', '보드형');
  check('L4 and back', await waitFor(`document.querySelector('.orch[data-layout=board]')`, 3000));

  // ---- a runner's conversation ----
  await clickIn('.orch-task .orch-runner-chip', RUNNER);
  check('R1 a runner opens in a drawer over the board', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane[data-embed=reader]')`, 8000));
  check('R2 its conversation is there in full, with nothing to type into', await waitFor(`document.querySelector('.orch-drawer .chat-pane')?.textContent.includes(${JSON.stringify(SAID)})`, 10000) && await c.ev(`return [document.querySelector('.orch-drawer .orch-pane-head strong')?.textContent, getComputedStyle(document.querySelector('.orch-drawer .chat-dock')).display, !!document.querySelector('.orch-drawer .chat-digest')]`), [RUNNER, 'none', false]);
  await c.shot('orchestration-board-runner');
  await c.key('Escape', 'Escape');
  check('R3 Esc closes it', await waitFor(`!document.querySelector('.orch-drawer')`, 3000));
  await clickIn('.orch-detail .orch-runner-row', RUNNER);
  check('R4 the task\'s runner row opens it too', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane')`, 8000));
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-drawer')`, 3000);
  await clickIn('.orch-loose .orch-runner-chip', '쉬는 러너');
  check('R5 a runner that rests is read from what it left, and still rests', await waitFor(`document.querySelector('.orch-drawer .chat-pane')?.textContent.includes(${JSON.stringify(RESTED)})`, 10000) && (await call('orch/board', { id: orch.id })).runners?.find(item => item.id === R3)?.state, 'parked');
  await c.key('Escape', 'Escape'); await waitFor(`!document.querySelector('.orch-drawer')`, 3000);
  await clickIn('.orch-task .orch-runner-chip', RUNNER); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer .chat-pane')`, 8000);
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
  if (now.settings && (JSON.stringify(now.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || now.settings.orchestrationLayout !== before.settings?.orchestrationLayout || now.settings.appMode !== (before.settings?.appMode ?? 'ade')
    || JSON.stringify(now.openProjects) !== JSON.stringify(before.openProjects) || now.activeProjectId !== before.activeProjectId)) {
    const settings = { ...now.settings, appMode: before.settings?.appMode ?? 'ade' };
    for (const key of ['orchestration', 'orchestrationLayout']) { if (before.settings?.[key] === undefined) delete settings[key]; else settings[key] = before.settings[key]; }
    await call('app/state', { state: { openProjects: before.openProjects, activeProjectId: before.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
