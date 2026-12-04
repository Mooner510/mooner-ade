// Handing chats to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기"): the button in a chat's header opens the card with the other chats of the
// project ticked, one click makes an orchestrator, hands them over as runners on tasks and shows the orchestration mode; the handed-over chat keeps
// its tab with a mark, and the user takes it back from the same header. The shared session runs dummy agents, so no real AI is used.
// It leaves the session as it found it: its orchestrator, project, chats and tab are removed, the windows' projects and the mode are put back.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-promote.mjs
import { mkdirSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `(e.textContent.includes(${JSON.stringify(words)}) || (e.getAttribute('aria-label') ?? '').includes(${JSON.stringify(words)}))` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(400); return true;
};

if (!(await c.ev('return location.href')).startsWith(e.origin)) await c.send('Page.navigate', { url: e.url });
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const FOLDER = join(dirname(e.repo), `promote-${Date.now().toString(36)}`), OTHERS = [randomUUID(), randomUUID()], made = [];
let project = null, first = '';
try {
  mkdirSync(FOLDER);
  project = await call('project/open', { path: FOLDER });
  if (!project.id) throw new Error(`project/open: ${JSON.stringify(project)}`);
  // The two other chats of the project: open on the server, no tab of their own.
  for (const [index, id] of OTHERS.entries()) { await call('chat/open', { projectId: project.id, id, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id, title: `다른 채팅 ${index + 1}` }); }
  // The window shows the project, and a chat is started from its launcher.
  await call('app/state', { state: { openProjects: [...before.openProjects, { id: project.id, root: project.root ?? FOLDER }], activeProjectId: project.id, settings: { ...before.settings, appMode: 'ade' } } });
  await c.ev('location.reload(); return 1').catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(1200);
  // A Claude chat from the project's start screen, in Chat mode, the way a user starts one.
  if (!await waitFor(`[...document.querySelectorAll('.empty-tab .launchers button')].some(b => b.getClientRects().length)`, 30000)) throw new Error('no start screen in the project');
  await clickIn('.empty-tab .launcher-modes button', 'Chat');
  if (!await clickIn('.empty-tab .launchers button', 'Claude')) throw new Error('no Claude on the start screen');
  await sleep(1500);
  check('P1 a chat of the project has the hand-over button in its header', await waitFor(`[...document.querySelectorAll('.chat-pane[data-kind=chat] .pane-actions .icon-btn')].some(b => b.getClientRects().length && b.getAttribute('aria-label') === '오케스트레이터로 넘기기')`, 15000));
  await clickIn('.chat-pane[data-kind=chat] .pane-actions .icon-btn', '오케스트레이터로 넘기기');
  check('P2 the card opens at the end of the conversation with the other chats of the project ticked', await waitFor(`document.querySelectorAll('.chat-thread .orch-suggest .orch-suggest-chip input:checked').length === 2`, 8000)
    && await c.ev(`return [...document.querySelectorAll('.orch-suggest .orch-suggest-chip span')].map(e => e.textContent).sort()`), ['다른 채팅 1', '다른 채팅 2']);
  await c.shot('orchestration-promote-card');
  // One of them is left out.
  await clickIn('.orch-suggest .orch-suggest-chip', '다른 채팅 2');
  await clickIn('.orch-suggest .orch-suggest-actions button.primary', '넘기기');
  check('P3 one click shows the orchestration mode with the new orchestrator', await waitFor(`document.querySelector('.mode-switch [role=tab][aria-selected=true]')?.textContent.includes('오케스트레이션')`, 15000));
  const state = await until(async () => { const s = await call('orch/state'); return s.orchestrators?.find(item => item.config.projects.includes(project.root ?? FOLDER)); });
  if (state) made.push(state.id);
  const board = state ? await until(async () => { const b = await call('orch/board', { id: state.id }); return b.runners?.length === 2 ? b : null; }) : null;
  first = board?.runners.find(item => !OTHERS.includes(item.id))?.id ?? '';
  check('P4 the chat and the ticked one are its runners, handed over, each on a task; the unticked one is not', board && [board.runners.map(item => item.adopted).every(Boolean), board.runners.some(item => item.id === OTHERS[0]), board.runners.some(item => item.id === OTHERS[1]), board.tasks.length], [true, true, false, 2]);
  check('P5 the sidebar lists its tasks', await waitFor(`document.querySelectorAll('.orch-side-task').length >= 2`, 8000));
  check('P6 the orchestrator was told by ADE what it now watches', state && await until(async () => (await call('chat/open', { projectId: (await call('orch/state')).homeId, id: state.chatId, since: 0 })).events?.some(event => event.kind === 'user' && event.by === 'ade' && String(event.text).includes('handed you')), 10000), true);
  await c.shot('orchestration-promote-mode');

  // Back in the ADE mode the chat keeps its tab, with a mark, and the user takes it back from the same header.
  await c.clickSel('.mode-switch [role=tab]', 'ADE');
  check('P7 the handed-over chat keeps its tab and shows the mark', await waitFor(`[...document.querySelectorAll('.chat-pane[data-kind=chat] .pane-orch')].some(e => e.getClientRects().length)`, 8000));
  await c.shot('orchestration-promote-tab');
  await clickIn('.chat-pane[data-kind=chat] .pane-actions .icon-btn', '오케스트레이터에서 떼기');
  check('P8 taken back: no mark, the hand-over button again, and the board keeps it as retired', await waitFor(`![...document.querySelectorAll('.chat-pane[data-kind=chat] .pane-orch')].some(e => e.getClientRects().length) && [...document.querySelectorAll('.chat-pane[data-kind=chat] .pane-actions .icon-btn')].some(b => b.getClientRects().length && b.getAttribute('aria-label') === '오케스트레이터로 넘기기')`, 8000)
    && (await call('orch/board', { id: state.id })).runners.find(item => item.id === first)?.state, 'archived');
} finally {
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  if (project?.id) {
    const ids = [...OTHERS, ...(first ? [first] : [])];
    for (const id of ids) await call('chat/close', { projectId: project.id, id, forget: true }).catch(() => {});
    await call('project/close', { projectId: project.id, force: true }).catch(() => {});
    await call('recent/remove', { root: project.root ?? FOLDER }).catch(() => {});
    rmSync(join(e.data, project.id), { recursive: true, force: true });
  }
  rmSync(FOLDER, { recursive: true, force: true });
  // The window saves what it shows a moment after a change: put the projects and the mode back until they stay.
  for (let round = 0; round < 4; round++) {
    await sleep(1500);
    const now = await call('app/state').catch(() => ({}));
    if (JSON.stringify(now.openProjects) === JSON.stringify(before.openProjects) && now.activeProjectId === before.activeProjectId && (now.settings?.appMode ?? 'ade') === (before.settings?.appMode ?? 'ade')) break;
    await call('app/state', { state: { openProjects: before.openProjects, activeProjectId: before.activeProjectId, settings: { ...now.settings, appMode: before.settings?.appMode ?? 'ade' } } }).catch(() => {});
    await c.ev('location.reload(); return 1').catch(() => {});
    await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000).catch(() => {});
  }
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
