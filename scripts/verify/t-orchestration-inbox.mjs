// "확인 필요" in the orchestration mode (docs/ORCHESTRATOR.md): the questions asked with ask_user and a runner's approval as decision cards (7차 시안),
// the orchestrator's own above the topics' cards and a runner's inside the card of its work, the number on the mode switch, answering from there.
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

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state'), others = (await call('orch/state')).orchestrators.reduce((sum, item) => sum + (item.archivedAt ? 0 : item.needs + (item.status === 'attention' ? 1 : 0)), 0);
// The other orchestrators count as the server says until their board is read in this page; one read here also counts its unchecked new results
// (topic-nav.ts needOf), so after the reload the switch may show either. Both are right; the steps check the change this run makes on top of them.
const shownOthers = Number(await count()) || 0;
const sums = add => JSON.stringify([...new Set([others + add, shownOthers + add])].map(String));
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
  check('N2 the switch shows the number from the ADE screen', await waitFor(`${sums(3)}.includes(document.querySelector('.mode-switch .mode-count')?.textContent ?? '0')`, 8000));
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

  // ---- the cards: each decision inside the card of its topic, what belongs to no topic above the cards, the first one opened ----
  const O = '.orch:not([hidden])', LOOSE = `${O} .tp-board .tp-loose .tp-qlist`, RUNNER_CARD = `${O} .tp-blk[aria-label="빌드 러너"]`;
  const turnsIn = scope => c.ev(`return [...document.querySelectorAll(${JSON.stringify(`${scope} .tp-qlist > .tp-turn:not([data-leaving]) > .tp-qcard, ${scope} .tp-qlist > .tp-turn:not([data-leaving]) > .tp-line`)})].map(e => e.classList.contains('tp-line') ? ['line', e.querySelector('.tp-line-t')?.textContent ?? ''] : ['card', e.querySelector('.tp-dec-q')?.textContent ?? ''])`);
  check('C1 the orchestrator\'s own questions sit above the cards, the runner\'s question is inside the card of its work; no list of its own anywhere', await waitFor(`document.querySelectorAll(${JSON.stringify(`${LOOSE} > *`)}).length === 2 && document.querySelector(${JSON.stringify(`${RUNNER_CARD} .tp-turn`)})`, 15000) && await c.ev(`return !document.querySelector('.orch-inbox, .tp-orchask, .tp-needs, .orch-need')`), true);
  if (!results.at(-1)) { await c.shot('orchestration-inbox-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 400)`)); throw new Error('the cards are not shown'); }
  check('C2 one card is open at first, the first in line; the other questions are lines (the screen shows one card at a time)', [await turnsIn(`${O} .tp-board`).then(list => list.slice(0, 2)), await turnsIn(RUNNER_CARD)], [[['card', Q1], ['line', Q3]], [['line', Q2]]]);
  await c.shot('onecard-initial');
  check('C3 the card of the work is marked as waiting on a decision, and says how many', await c.ev(`const card = document.querySelector(${JSON.stringify(RUNNER_CARD)}); return [card?.dataset.tier, /결정\\s*1/.test(card?.querySelector('.tp-chips')?.textContent ?? '')]`), ['ask', true]);
  // A card's controls: by the question it shows, a selector and the words on the control.
  const inCard = async (text, selector, words) => {
    const at = await c.ev(`const card = [...document.querySelectorAll('${O} .tp-qcard')].find(e => e.querySelector('.tp-dec-q')?.textContent.includes(${JSON.stringify(text)})); const el = card && [...card.querySelectorAll(${JSON.stringify(selector)})].find(e => ${words ? `e.textContent.includes(${JSON.stringify(words)})` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    if (!at) return false; await c.click(...at); await sleep(350); return true;
  };
  // A card is open as it comes; only one put off (나중에 보기) is a line to open.
  const openLine = async text => { if (await c.ev(`return !!([...document.querySelectorAll('${O} .tp-qcard')].find(e => e.querySelector('.tp-dec-q')?.textContent.includes(${JSON.stringify(text)})))`)) return true; const at = await c.ev(`const el = [...document.querySelectorAll('${O} .tp-line')].find(e => e.textContent.includes(${JSON.stringify(text)})); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`); if (!at) return false; await c.click(...at); await sleep(350); return true; };
  check('C2b opening another folds the one before it (an accordion), across the cards of the board', (await openLine(Q2)) && await turnsIn(`${O} .tp-board`).then(async list => [list.slice(0, 2), await turnsIn(RUNNER_CARD)]), [[['line', Q1], ['line', Q3]], [['card', Q2]]]);
  await c.shot('onecard-after-open');
  const buttonsOf = text => c.ev(`const card = [...document.querySelectorAll('${O} .tp-qcard')].find(e => e.querySelector('.tp-dec-q')?.textContent.includes(${JSON.stringify(text)})); return card ? [...card.querySelectorAll('.tp-dec-acts button')].map(b => [b.textContent, b.classList.contains('pri') ? 'pri' : b.classList.contains('rec') ? 'rec' : b.classList.contains('ghost') ? 'ghost' : '']) : null`);
  const cardOf = text => `[...document.querySelectorAll('${O} .tp-qcard')].find(e => e.querySelector('.tp-dec-q')?.textContent.includes(${JSON.stringify(text)}))`;
  const shape = text => c.ev(`const card = ${cardOf(text)}; return card ? [[...card.querySelectorAll('.tp-opt')].map(li => [li.querySelector('.tp-opt-l')?.textContent, li.querySelector('.tp-opt-d')?.textContent ?? null]), !!card.querySelector('.tp-reply textarea'), [...card.querySelectorAll('.tp-dec-acts > button:not(.icon-btn)')].map(b => b.textContent.trim())] : null`);
  await openLine(Q1);
  check('C4 a decision card: 결정, the question, the background behind a press, the choices as rows (each with what it means), the box for own words', await c.ev(`const card = ${cardOf(Q1)}; return [card?.querySelector('.tp-dec-tag')?.textContent, card?.querySelector('.tp-dec-more .tp-dec-md')?.textContent.trim()]`).then(async head => [head, await shape(Q1)]), [['결정', '릴리스 직전입니다.'], [[['develop', '권장'], ['main', null]], true, []]]);
  // Words being written in a card keep it open when another card is opened (nothing typed is lost); with the box empty again it folds like the rest.
  const box1 = `[...document.querySelectorAll('${O} .tp-qcard')].find(e => e.querySelector('.tp-dec-q')?.textContent.includes(${JSON.stringify(Q1)}))?.querySelector('.tp-reply textarea')`;
  await c.ev(`const t = ${box1}; t.focus(); return 1`); await c.send('Input.insertText', { text: 'draft words' }); await sleep(200);
  await openLine(Q3);
  check('C4b a card with words typed in it stays open (with the words) when another is opened', await c.ev(`return [${box1}?.value ?? null]`).then(async value => [value, await turnsIn(`${O} .tp-board`).then(list => list.slice(0, 2))]), [['draft words'], [['card', Q1], ['card', Q3]]]);
  await c.ev(`const t = ${box1}; t.focus(); t.select(); return 1`); await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }); await sleep(200);
  check('C5 the runner\'s question is open in its card, with a quiet way to the runner\'s conversation', (await openLine(Q2)) && await shape(Q2), [[['예', null], ['아니오', null]], true, ['러너 대화']]);
  check('C6 a question without choices is answered in words', (await openLine(Q3)) && await shape(Q3), [[], true, []]);
  await openLine(Q1);
  await c.shot('orchestration-inbox');

  // ---- answering ----
  const board = async () => (await call('orch/board', { id: orch.id })).asks.map(item => [item.question, item.state, item.answer ?? null]);
  check('A1 one click answers: the card leaves at once', (await inCard(Q1, '.tp-opt', 'develop')) && await waitFor(`![...document.querySelectorAll('${O} .tp-dec-q, ${O} .tp-line-t')].some(e => e.textContent === ${JSON.stringify(Q1)})`, 5000), true);
  check('A2 the answer is recorded', await until(async () => (await board()).some(item => item[0] === Q1 && item[1] === 'answered' && item[2]?.[0] === 'develop')), true);
  check('A3 the orchestrator reads it as the user\'s message: the question quoted, then the answer', await until(async () => (await call('chat/open', { projectId: seeded.homeId, id: orch.chatId })).events?.some(event => event.kind === 'user' && !event.by && event.text === `> ${Q1}\n\ndevelop`)), true);
  check('A4 the switch counts one less', await waitFor(`${sums(2)}.includes(document.querySelector('.mode-switch .mode-count')?.textContent ?? '0')`, 8000));
  // The orchestrator's turn (whatever its `claude` says) is over before the next answer, so that one is a new message too.
  await until(async () => (await call('orch/state')).orchestrators.find(item => item.id === orch.id)?.status === 'idle', 30000);
  await openLine(Q3);
  check('A5 the box under the question takes the answer in words', await c.ev(`const box = ${cardOf(Q3)}?.querySelector('.tp-reply textarea'); if (!box) return false; box.focus(); return true`));
  await c.type('금요일 오후'); await sleep(300); await inCard(Q3, '.tp-reply button', '보내기');
  check('A6 a typed answer goes the same way', await until(async () => (await board()).some(item => item[0] === Q3 && item[1] === 'answered' && item[2]?.[0] === '금요일 오후')), true);
  await openLine(Q2); await inCard(Q2, 'button[aria-label="더 보기"]'); await inCard(Q2, '.tp-more [role=menuitem]', '나중에 보기');
  check('A7 "나중에 보기" (in the … menu) puts it off under its own heading; it still waits on the server', await waitFor(`/나중에 볼 것 1/.test(document.querySelector(${JSON.stringify(`${RUNNER_CARD} .tp-qlater`)})?.textContent ?? '')`, 4000) && (await board()).some(item => item[0] === Q2 && item[1] === 'open'), true);
  await openLine(Q2); await inCard(Q2, '.tp-opt', '아니오');
  check('A8 answered from there, it reaches the runner\'s question', await until(async () => (await board()).some(item => item[0] === Q2 && item[1] === 'answered' && item[2]?.[0] === '아니오')), true);
  // An answer wakes the orchestrator (a real one in an agent session): what it finishes comes back as a 새 결과 card, which waits like any result.
  check('A9 no decision waits any more: only results the answers brought, and the number is theirs', await waitFor(`!document.querySelector('${O} .tp-qcard:not([data-t=review]), ${O} .tp-line:not([data-t=review])') && [${others}, ${shownOthers}].map(base => String(base + document.querySelectorAll('${O} .tp-qcard[data-t=review]:not([data-done]), ${O} .tp-line[data-t=review]').length)).includes(document.querySelector('.mode-switch .mode-count')?.textContent ?? '0')`, 8000));

  // ---- a runner's approval (the fake `claude` only) ----
  await until(async () => (await call('chat/open', { projectId: project.id, id: runnerId })).state?.status === 'idle', 30000);
  await call('chat/send', { projectId: project.id, id: runnerId, text: 'bashperm 빌드를 돌려라' });
  if (!await waitFor(`[...document.querySelectorAll(${JSON.stringify(`${RUNNER_CARD} .tp-qcard[data-t=ask] .tp-dec-raw code`)})].some(e => e.textContent.includes('npm test'))`, 15000)) console.log('SKIP P1-P4  이 세션의 claude가 가짜 CLI가 아니라 승인 요청이 오지 않습니다(tests/orchestration-home.test.mjs가 같은 흐름을 가짜로 확인합니다)');
  else {
    check('P1 the approval is a decision card inside the card of its runner\'s work: what it runs, 허용 (filled), 거부, 러너 대화, the rest in the … menu', await c.ev(`const card = document.querySelector(${JSON.stringify(`${RUNNER_CARD} .tp-qcard[data-t=ask]`)}); return [[...card.querySelectorAll('.tp-dec-acts > button:not(.icon-btn)')].map(b => b.textContent.trim()), card.querySelector('.tp-dec-acts .pri')?.textContent.trim()]`), [['허용', '거부', '러너 대화'], '허용']);
    check('P2 the switch counts it', [String(others + 1), String(shownOthers + 1)].includes(await count()), true);
    await c.shot('orchestration-inbox-approval');
    const at = await c.ev(`const b = [...document.querySelectorAll(${JSON.stringify(`${RUNNER_CARD} .tp-qcard[data-t=ask] .tp-dec-acts button`)})].find(e => e.textContent === '허용'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`); await c.click(...at);
    check('P3 allowed from here: the card leaves and the runner goes on', await waitFor(`!document.querySelector(${JSON.stringify(`${RUNNER_CARD} .tp-qcard`)})`, 8000) && Boolean(await until(async () => (await call('chat/open', { projectId: project.id, id: runnerId })).events?.some(event => event.kind === 'approval' && event.phase === 'answer' && event.allow === true))));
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
