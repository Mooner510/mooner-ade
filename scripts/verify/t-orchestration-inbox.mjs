// "확인 필요" in the orchestration mode (docs/ORCHESTRATOR.md): the questions asked with ask_user and a runner's approval as cards over the
// conversation, the number on the mode switch, answering and closing a card from there.
// The shared session has no built-in plugins, so no agent can call ask_user in it: the questions (and one runner) are written into the
// orchestrator's ledger and the session's server is restarted to read them (`session.mjs restart`, what a server source edit does anyway).
// The approval part needs the session's `claude` to be the fake (it asks for a shell command on `bashperm`); with any other `claude` it is skipped.
// It leaves the session as it found it: its orchestrator and runner chat are deleted, the mode and the dev folder setting are put back.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-inbox.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
// The user keeps working, so the session's Chrome is often covered by other windows. A covered tab that is reloaded takes no pointer input any more;
// this makes the page itself count as shown and focused, without bringing the window to the front (cdp.mjs forbids that).
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const count = () => c.ev(`return document.querySelector('.mode-switch .mode-count')?.textContent ?? ''`);
const cards = () => c.ev(`return [...document.querySelectorAll('.orch:not([hidden]) .orch-need')].map(e => [e.dataset.kind, e.querySelector('.orch-need-from b')?.textContent ?? '', e.querySelector('.chat-q legend span')?.textContent ?? e.querySelector('.chat-approval header strong')?.textContent ?? ''])`);
// The card whose question is `text`: a click inside it, by a selector and the words on the control.
const inCard = async (text, selector, words) => {
  const at = await c.ev(`const card = [...document.querySelectorAll('.orch:not([hidden]) .orch-need')].find(e => e.textContent.includes(${JSON.stringify(text)})); const el = card && [...card.querySelectorAll(${JSON.stringify(selector)})].find(e => ${words ? `e.textContent.includes(${JSON.stringify(words)})` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(350); return true;
};

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state'), others = (await call('orch/state')).orchestrators.reduce((sum, item) => sum + (item.archivedAt ? 0 : item.needs + (item.status === 'attention' ? 1 : 0)), 0);
const name = `확인 ${Date.now().toString(36)}`, runnerId = randomUUID(), made = [];
const Q1 = '어느 브랜치에 올릴까요?', Q2 = '테스트 계정을 써도 되나요?', Q3 = '배포 메모를 적어 주세요';
try {
  await sleep(800); // the page has just been drawn: a click before its handlers are in place is lost
  if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); }

  // ---- what waits: an orchestrator with three questions (one of them a runner's) and a runner ----
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [e.repo] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  // The runner's chat is made the way a window makes one (no tab shows it); the ledger line is what makes it this orchestrator's runner.
  const project = await call('project/open', { path: e.repo });
  await call('chat/open', { projectId: project.id, id: runnerId, agent: 'claude' });
  const ledgerFile = join(e.data, 'orchestration', 'o', orch.id, 'ledger.json'), now = Date.now();
  const ask = (by, question, more = {}) => ({ id: randomUUID(), kind: 'question', by, question, state: 'open', at: now, ...more });
  mkdirSync(dirname(ledgerFile), { recursive: true });
  let ledger = { rev: 0, tasks: [], runners: [], asks: [] };
  try { ledger = { ...ledger, ...JSON.parse(readFileSync(ledgerFile, 'utf8')) }; } catch { /* not written yet */ }
  ledger.runners.push({ id: runnerId, orchId: orch.id, chatId: runnerId, projectId: project.id, root: e.repo, cwd: e.repo, agent: 'claude', account: '', title: '빌드 러너', task: '빌드를 돌린다', state: 'live', startedAt: now, turns: 0, costUsd: 0 });
  ledger.asks.push(ask('orchestrator', Q1, { detail: '릴리스 직전입니다.', options: [{ label: 'develop', description: '권장' }, { label: 'main' }] }), ask(runnerId, Q2, { options: [{ label: '예' }, { label: '아니오' }] }), ask('orchestrator', Q3));
  writeFileSync(ledgerFile, JSON.stringify(ledger));
  // The session this runs on (VERIFY_OUT names a separate one): a bare `restart` would restart tmp/main instead.
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  const seeded = await until(async () => { const state = await call('orch/state'); return state.orchestrators?.find(item => item.id === orch.id)?.needs === 3 ? state : null; }, 60000);
  check('N1 the server counts what waits on the user', Boolean(seeded));
  await c.ev('location.reload(); return 1').catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800);
  if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); }

  // ---- the number is on the switch whichever screen is in front ----
  await c.clickSel('.mode-switch [role=tab]', 'ADE'); await sleep(500);
  check('N2 the switch shows the number from the ADE screen', await waitFor(`document.querySelector('.mode-switch .mode-count')?.textContent === ${JSON.stringify(String(others + 3))}`, 8000));
  await c.clickSel('.mode-switch [role=tab]', '오케스트레이션');
  check('N3 the orchestration screen opens', await waitFor(`document.querySelector('.orch:not([hidden])')`));
  // The first time the mode is shown it proposes the dev folders: confirmed as proposed (the setting is put back at the end).
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-talk') || [...document.querySelectorAll('.orch-card h2')].some(e => e.textContent === '오케스트레이션 시작하기')`, 10000);
  if (!await has('.orch:not([hidden]) .orch-talk')) { // the button is live once the proposal has loaded
    await waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300);
    await c.clickSel('.orch-card .primary'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-talk')`, 8000);
  }
  check('N4 the list marks the orchestrator', await waitFor(`[...document.querySelectorAll('.orch-list .folder-head')].find(e => e.querySelector('.folder-name')?.textContent === ${JSON.stringify(name)})?.querySelector('.question-alert')`, 8000));
  await c.clickSel('.orch-list .folder-head', name);

  // ---- the cards ----
  check('C1 the cards sit right above the floating composer, not at the top of the screen', await waitFor(`document.querySelectorAll('.orch:not([hidden]) .orch-dock-top > .orch-inbox .orch-need').length === 3 && (() => { const inbox = document.querySelector('.orch:not([hidden]) .orch-dock-top > .orch-inbox').getBoundingClientRect(), composer = document.querySelector('.orch:not([hidden]) .orch-chat:not([hidden]) .chat-composer').getBoundingClientRect(); return inbox.bottom <= composer.top + 1 && composer.top - inbox.bottom < 80; })()`, 10000));
  if (!results.at(-1)) { await c.shot('orchestration-inbox-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 400)`)); throw new Error('the cards are not shown'); }
  check('C2 each says who asks and what', await cards(), [['ask', '', Q1], ['ask', '빌드 러너', Q2], ['ask', '', Q3]]);
  check('C3 the header counts them', await c.ev(`return document.querySelector('.orch-inbox > header')?.textContent.replace(/^[a-z_]+/, '').replace(/[a-z_]+$/, '')`), '확인 필요3');
  await c.clickSel('.orch-inbox > header button');
  check('C3b the header folds the cards to one line, and opens them again', await waitFor(`document.querySelector('.orch-inbox[data-folded] .orch-needs-fold[inert]') && document.querySelector('.orch-inbox').getBoundingClientRect().height < 48`, 3000) && (await c.clickSel('.orch-inbox > header button'), await waitFor(`!document.querySelector('.orch-inbox[data-folded]') && document.querySelectorAll('.orch-inbox .orch-need').length === 3`, 3000)), true);
  check('C3c a runner\'s card opens its conversation from its header line', await c.ev(`return [...document.querySelectorAll('.orch-inbox .orch-need[data-kind=approval] .orch-need-open, .orch-inbox .orch-need[data-kind=ask] .orch-need-open')].length > 0`), true);
  check('C4 a card is the chat\'s own question card: the choices, the recommendation, a row to type', await c.ev(`const card = document.querySelector('.orch-need'); return [card.querySelector('.orch-need-detail')?.textContent, [...card.querySelectorAll('.chat-q-option:not(.other) b')].map(e => e.textContent), card.querySelector('.chat-q-option small')?.textContent, !!card.querySelector('.chat-q-option.other .chat-q-input'), [...card.querySelectorAll('footer button')].map(e => e.textContent)]`), ['릴리스 직전입니다.', ['develop', 'main'], '권장', true, ['건너뛰기', '답변 보내기']]);
  check('C5 a runner\'s card names its project folder', await c.ev(`return document.querySelectorAll('.orch-need')[1]?.querySelector('.orch-need-from span')?.textContent`), e.repo.split('/').pop());
  check('C6 a question without choices is a text box', await c.ev(`const card = document.querySelectorAll('.orch-need')[2]; return [card.querySelectorAll('.chat-q-option:not(.other)').length, card.querySelector('.chat-q-input')?.placeholder]`), [0, '답변을 입력하세요']);
  await c.shot('orchestration-inbox');

  // ---- answering ----
  const board = async () => (await call('orch/board', { id: orch.id })).asks.map(item => [item.question, item.state, item.answer ?? null]);
  check('A1 nothing is sent before a choice is made', await c.ev(`return document.querySelector('.orch-need footer .primary')?.disabled`), true);
  await inCard(Q1, '.chat-q-option', 'develop'); await inCard(Q1, 'footer button', '답변 보내기');
  check('A2 the answered card leaves at once', await waitFor(`document.querySelectorAll('.orch:not([hidden]) .orch-need').length === 2`, 5000));
  check('A3 the answer is recorded', await until(async () => (await board()).some(item => item[0] === Q1 && item[1] === 'answered' && item[2]?.[0] === 'develop')), true);
  check('A4 the orchestrator reads it as the user\'s message: the question quoted, then the answer', await until(async () => (await call('chat/open', { projectId: seeded.homeId, id: orch.chatId })).events?.some(event => event.kind === 'user' && !event.by && event.text === `> ${Q1}\n\ndevelop`)), true);
  check('A5 the switch counts one less', await waitFor(`document.querySelector('.mode-switch .mode-count')?.textContent === ${JSON.stringify(String(others + 2))}`, 8000));
  // The orchestrator's turn (whatever its `claude` says) is over before the next answer, so that one is a new message too.
  await until(async () => (await call('orch/state')).orchestrators.find(item => item.id === orch.id)?.status === 'idle', 30000);
  await inCard(Q3, '.chat-q-input'); await c.type('금요일 오후'); await sleep(300); await inCard(Q3, 'footer button', '답변 보내기');
  check('A6 a typed answer goes the same way', await until(async () => (await board()).some(item => item[0] === Q3 && item[1] === 'answered' && item[2]?.[0] === '금요일 오후')), true);
  await inCard(Q2, 'footer button', '건너뛰기');
  check('A7 a closed question is recorded as closed, not answered', await until(async () => (await board()).some(item => item[0] === Q2 && item[1] === 'dismissed')), true);
  check('A8 its runner is told by ADE, not in the user\'s name', await until(async () => (await call('chat/open', { projectId: project.id, id: runnerId })).events?.some(event => event.kind === 'user' && event.by === 'ade' && event.text.startsWith('[ADE orchestration]') && event.text.includes('closed your question'))), true);
  check('A9 nothing waits: the cards and the number are gone', await waitFor(`!document.querySelector('.orch:not([hidden]) .orch-inbox') && !document.querySelector('.mode-switch .mode-count') === ${JSON.stringify(others === 0)}`, 8000));

  // ---- a runner's approval (the fake `claude` only) ----
  await until(async () => (await call('chat/open', { projectId: project.id, id: runnerId })).state?.status === 'idle', 30000);
  await call('chat/send', { projectId: project.id, id: runnerId, text: 'bashperm 빌드를 돌려라' });
  if (!await waitFor(`document.querySelector('.orch:not([hidden]) .orch-need[data-kind=approval] .chat-approval')`, 15000)) console.log('SKIP P1-P4  이 세션의 claude가 가짜 CLI가 아니라 승인 요청이 오지 않습니다(tests/orchestration-home.test.mjs가 같은 흐름을 서버에서 확인합니다).');
  else {
    check('P1 the approval is the chat\'s own card, under the runner that asks', await cards(), [['approval', '빌드 러너', 'Bash']]);
    check('P2 it shows the command', await c.ev(`return document.querySelector('.orch-need .chat-approval-body')?.textContent.includes('npm test')`), true);
    check('P3 the switch counts it', await count(), String(others + 1));
    await c.shot('orchestration-inbox-approval');
    await inCard('npm test', '.chat-approval footer button.primary');
    check('P4 allowed from here: the card leaves and the runner goes on', await waitFor(`!document.querySelector('.orch:not([hidden]) .orch-need')`, 8000) && Boolean(await until(async () => (await call('chat/open', { projectId: project.id, id: runnerId })).events?.some(event => event.kind === 'approval' && event.phase === 'answer' && event.allow === true))));
  }
} finally {
  // Leave the shared session as it was: nothing of this run (the orchestrator takes its runner's chat along), the mode and the dev folder setting of before.
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1500);
  const now = await call('app/state').catch(() => ({}));
  if (now.settings && JSON.stringify(now.settings.orchestration) !== JSON.stringify(before.settings?.orchestration)) {
    const settings = { ...now.settings, appMode: before.settings?.appMode ?? 'ade' };
    if (before.settings?.orchestration === undefined) delete settings.orchestration; else settings.orchestration = before.settings.orchestration;
    await call('app/state', { state: { openProjects: now.openProjects, activeProjectId: now.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
