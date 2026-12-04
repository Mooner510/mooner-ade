// Projects, claims and notes in the orchestration mode (docs/ORCHESTRATOR.md, "프로젝트 접근", "선점표", "프로젝트 메모"): an orchestrator's
// request for a project and ADE's notices as cards in "확인 필요", the projects under the tasks, and one project's worktree rule, notes and
// claims in the detail.
// The shared session has no built-in plugins, so no agent can call project_request or claim in it: the cards, the runners and the claims are
// written into the session's data as the server keeps them, and its server is restarted to read them. The projects are two folders of the
// driver's own beside the session's sample project.
// It leaves the session as it found it: its orchestrator (with its claims), its folders and their notes are removed, the mode and the dev
// folder setting are put back.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-access.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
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
// The card that holds `text`: a click inside it, by a selector and the words on the control.
const inCard = async (text, selector, words) => {
  const at = await c.ev(`const card = [...document.querySelectorAll('.orch:not([hidden]) .orch-need')].find(e => e.textContent.includes(${JSON.stringify(text)})); const el = card && [...card.querySelectorAll(${JSON.stringify(selector)})].find(e => ${words ? `e.textContent.includes(${JSON.stringify(words)})` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(350); return true;
};
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
// The words of an element without its icons (an icon's name is text too).
const WORDS = `const words = el => { if (!el) return null; const copy = el.cloneNode(true); copy.querySelectorAll('.icon').forEach(icon => icon.remove()); return copy.textContent.trim(); };`;

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const stamp = Date.now().toString(36), name = `접근 ${stamp}`, made = [];
const BASE = realpathSync(dirname(e.repo)), FOLDER = join(BASE, `access-${stamp}`), OTHER = join(BASE, `access-other-${stamp}`);
const T1 = randomUUID(), R1 = randomUUID(), R2 = randomUUID(), A1 = randomUUID(), A2 = randomUUID(), A3 = randomUUID(), C1 = randomUUID(), C2 = randomUUID(), now = Date.now();
const REASON = '결제 API가 이 저장소에 있습니다.', FAR = join(BASE, `far-${stamp}`);
const notesDir = root => join(e.data, 'orchestration', 'projects', createHash('sha256').update(root).digest('hex').slice(0, 32));
try {
  await sleep(800); await expand();
  mkdirSync(join(FOLDER, 'src'), { recursive: true }); mkdirSync(OTHER);
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  // ---- two resting runners on a task, three cards, two claims: as the server keeps them ----
  const folder = join(e.data, 'orchestration', 'o', orch.id);
  mkdirSync(folder, { recursive: true });
  const runner = (id, title) => ({ id, orchId: orch.id, chatId: id, projectId: 'seed-project', root: FOLDER, cwd: FOLDER, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task: '맡은 일', state: 'parked', startedAt: now, turns: 1, costUsd: 0 });
  writeFileSync(join(folder, 'ledger.json'), JSON.stringify({ rev: 0, reports: [], runners: [runner(R1, '정렬 담당'), runner(R2, '문서 담당')],
    tasks: [{ id: T1, title: '로그인 버튼 정렬', status: 'active', steps: [{ text: '간격 고치기', state: 'doing' }], runnerIds: [R1, R2], reportIds: [], createdAt: now, updatedAt: now }],
    asks: [
      { id: A1, kind: 'project', by: 'orchestrator', project: OTHER, question: REASON, state: 'open', at: now },
      { id: A2, kind: 'notice', by: R2, question: 'changed files another runner holds', notice: { type: 'claimed', folder: FOLDER, files: ['src/a.ts', 'src/b.ts'], count: 5, holder: '정렬 담당' }, state: 'open', at: now + 1 },
      { id: A3, kind: 'notice', by: R1, question: 'changed files outside the projects', notice: { type: 'outside', folder: FAR, files: ['x.txt'], count: 1 }, state: 'open', at: now + 2 }] }));
  const claimsFile = join(e.data, 'orchestration', 'claims.json'), kept = existsSync(claimsFile) ? JSON.parse(readFileSync(claimsFile, 'utf8')) : [];
  const claim = (id, runnerId, path, kind, note) => ({ id, folder: FOLDER, path, kind, projectId: 'seed-project', chatId: runnerId, orchId: orch.id, runnerId, taskId: T1, at: now, ...(note && { note }) });
  writeFileSync(claimsFile, JSON.stringify([...kept, claim(C1, R1, 'src', 'dir', '로그인 화면'), claim(C2, R2, 'README.md', 'file')]));
  // The session this runs on (VERIFY_OUT names a separate one): a bare `restart` would restart tmp/main instead.
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.claims?.length === 2 ? board : null; }, 60000);
  check('S1 the board carries the projects and who holds what', [seeded?.projects, seeded?.claims.map(item => [item.path, item.kind, item.runner, item.mine])], [[{ root: FOLDER, listed: true, worktree: 'auto', notes: 0 }], [['src', 'dir', '정렬 담당', true], ['README.md', 'file', '문서 담당', true]]]);
  check('S2 three cards wait', (await call('orch/state')).orchestrators.find(item => item.id === orch.id)?.needs, 3);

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

  // ---- the cards ----
  check('I1 a project request and two notices wait beside each other', await waitFor(`document.querySelectorAll('.orch:not([hidden]) .orch-inbox .orch-need').length === 3`, 15000) && await c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .orch-need')].map(e => e.dataset.kind)`), ['project', 'notice', 'notice']);
  if (!results.at(-1)) { await c.shot('orchestration-access-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 500)`)); throw new Error('the cards are not shown'); }
  check('I2 the request says in a sentence which project, shows its folder and the reason, and is answered with one of two buttons', await c.ev(`${WORDS} const card = document.querySelector('.orch-need[data-kind=project]'); return [card.querySelector('.orch-need-detail')?.textContent, words(card.querySelector('.orch-project-ask > p')), card.querySelector('.orch-project-ask > code')?.textContent.replace(/^\\u200e/, ''), [...card.querySelectorAll('.orch-actions button')].map(e => e.textContent)]`),
    [REASON, `오케스트레이터가 ${basename(OTHER)} 프로젝트에서도 일하려고 해요`, OTHER, ['거절', '허용']]);
  check('I3 a notice says who did what, where, to which files', await c.ev(`${WORDS} return [...document.querySelectorAll('.orch-need[data-kind=notice]')].map(e => [e.querySelector('.orch-need-from b')?.textContent, words(e.querySelector('.orch-notice > p')), e.querySelector('.orch-notice > code')?.textContent, [...e.querySelectorAll('.orch-notice li')].map(li => li.textContent)])`),
    [['문서 담당', '다른 러너(정렬 담당)가 선점한 파일 5개를 바꿨습니다.', FOLDER, ['src/a.ts', 'src/b.ts', '외 3개']], ['정렬 담당', '프로젝트 밖의 폴더에서 파일 1개를 바꿨습니다.', FAR, ['x.txt']]]);
  await c.shot('orchestration-access-cards');
  const asks = async () => Object.fromEntries((await call('orch/board', { id: orch.id })).asks.map(item => [item.id, item.state]));
  await inCard('프로젝트 밖의 폴더', '.orch-notice button', '확인');
  check('I4 a notice is read and closed', await waitFor(`document.querySelectorAll('.orch:not([hidden]) .orch-need').length === 2`, 5000) && (await until(async () => (await asks())[A3] === 'dismissed' || null)));
  check('I5 nothing is sent before a button is pressed', (await asks())[A1], 'open');
  await inCard(REASON, '.orch-actions button', '허용');
  check('I6 allowed: the project is the orchestrator\'s from now on', await until(async () => JSON.stringify((await call('orch/state')).orchestrators.find(item => item.id === orch.id)?.config.projects) === JSON.stringify([FOLDER, OTHER]) || null));
  check('I7 the orchestrator reads the answer as the user\'s message', await until(async () => (await call('chat/open', { projectId: (await call('orch/state')).homeId, id: orch.chatId })).events?.some(event => event.kind === 'user' && !event.by && event.text.startsWith(`> May I use the project ${OTHER}? ${REASON}`) && event.text.includes('Yes, use it.')) || null));

  // ---- the projects under the tasks, and one in full ----
  const LIST = `[...document.querySelectorAll('.orch-list .orch-projects .orch-project')]`;
  check('P1 the projects are listed under the tasks, with how much is held there', await waitFor(`${LIST}.length === 2`, 8000) && await c.ev(`return ${LIST}.map(e => [e.querySelector(':scope > span:not(.icon)').textContent, e.querySelector('small')?.textContent ?? '', e.querySelector('em')?.textContent ?? ''])`), [[basename(FOLDER), '2', ''], [basename(OTHER), '', '']]);
  await clickIn('.orch-list .orch-projects .orch-project', basename(FOLDER));
  const DETAIL = `document.querySelector('.orch:not([hidden]) .orch-detail[aria-label="프로젝트 상세"]')`;
  check('P2 a project in full: its folder, the worktree rule, its notes, the claims', await waitFor(`${DETAIL}?.querySelector('.orch-claims li')`, 8000) && await c.ev(`const d = ${DETAIL}; return [d.querySelector('.orch-pane-head strong').textContent, d.querySelector('.orch-pane-head small').textContent, [...d.querySelectorAll('.orch-seg [role=radio]')].map(e => e.textContent + (e.getAttribute('aria-checked') === 'true' ? '*' : '')), d.querySelector('.orch-notes .orch-muted')?.textContent, [...d.querySelectorAll('.orch-claims li')].map(e => [e.querySelector('code').textContent, e.querySelector(':scope > span:not(.icon)').textContent, e.querySelector('small')?.textContent ?? ''])]`),
    [basename(FOLDER), FOLDER, ['자동*', '항상 분리', '분리 안 함'], '아직 메모가 없어요. 러너가 일하며 알아낸 것을 여기에 남깁니다.', [['src/', '정렬 담당', '로그인 화면'], ['README.md', '문서 담당', '']]]);
  check('P3 it takes the task\'s place, and the task is no longer marked', await c.ev(`return [!!document.querySelector('.orch:not([hidden]) .orch-detail[aria-label="작업 상세"]'), !!document.querySelector('.orch-side-task[aria-current]'), !!document.querySelector('.orch-list .orch-project[aria-current]')]`), [false, false, true]);
  await c.shot('orchestration-access-project');
  await clickIn('.orch-detail .orch-seg [role=radio]', '항상');
  check('P4 the rule is the user\'s to fix, and the list shows it', await until(async () => (await call('orch/project', { id: orch.id, project: FOLDER })).worktree === 'always' || null) && await waitFor(`${LIST}[0].querySelector('em')?.textContent === '분리' && ${DETAIL}.querySelector('.orch-seg [aria-checked=true]').textContent === '항상 분리'`, 6000));
  await clickIn('.orch-detail .orch-notes .icon-btn', '편집');
  check('P5 the notes are edited as text', await waitFor(`${DETAIL}.querySelector('textarea.orch-notes-edit')`, 4000));
  await clickIn('.orch-detail textarea.orch-notes-edit'); await c.type('실행은 **pnpm dev** 입니다'); await sleep(300);
  await clickIn('.orch-detail .orch-notes .primary', '저장');
  check('P6 saved, and read as Markdown', await waitFor(`!${DETAIL}.querySelector('textarea') && ${DETAIL}.querySelector('.orch-notes-text strong')?.textContent === 'pnpm dev'`, 8000) && (await call('orch/project', { id: orch.id, project: FOLDER })).notes, '실행은 **pnpm dev** 입니다\n');
  check('P7 kept in the session\'s data, not in the project', [existsSync(join(notesDir(FOLDER), 'notes.md')), existsSync(join(FOLDER, 'notes.md'))], [true, false]);
  await c.ev(`const row = [...${DETAIL}.querySelectorAll('.orch-claims li')].find(e => e.textContent.includes('README.md')); row?.scrollIntoView({ block: 'center' }); return 1`);
  const at = await c.ev(`const el = [...${DETAIL}.querySelectorAll('.orch-claims li')].find(e => e.textContent.includes('README.md'))?.querySelector('.icon-btn'); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (at) await c.click(...at);
  check('P8 the user releases a claim', await waitFor(`${DETAIL}.querySelectorAll('.orch-claims li').length === 1 && ${LIST}[0].querySelector('small')?.textContent === '1'`, 8000) && (await call('orch/board', { id: orch.id })).claims.map(item => item.path), ['src']);
  await c.shot('orchestration-access-notes');
  await clickIn('.orch-side-task', '로그인 버튼 정렬');
  check('P9 picking a task brings its detail back', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-detail[aria-label="작업 상세"]') && !${DETAIL}`, 5000));
} finally {
  // Leave the shared session as it was: nothing of this run (the orchestrator takes its claims along), its folders and notes, the mode and the dev folder setting of before.
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  for (const root of [FOLDER, OTHER]) { rmSync(notesDir(root), { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1500);
  const after = await call('app/state').catch(() => ({}));
  if (after.settings && (JSON.stringify(after.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || after.settings.appMode !== (before.settings?.appMode ?? 'ade'))) {
    const settings = { ...after.settings, appMode: before.settings?.appMode ?? 'ade' };
    if (before.settings?.orchestration === undefined) delete settings.orchestration; else settings.orchestration = before.settings.orchestration;
    await call('app/state', { state: { openProjects: after.openProjects, activeProjectId: after.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
