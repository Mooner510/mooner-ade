// The orchestration screen's plugin view (plugin API v5 `ui.orchestration`, docs/PLUGINS.md "오케스트레이션 화면"), with the orch-stage plugin of
// mooner-ade-plugins: the view switch gains "무대" in front, the first time it opens by itself, the stage draws the board (the orchestrator in the middle,
// a character per runner in the canvas's states), pressing a runner opens its drawer, a task opens beside it, the answer is the orchestrator's speech, a
// runner taking work and one leaving move, and a plugin turned off takes the view away.
// The plugin is installed from its built zip for the run only (`node scripts/build-plugins.mjs` in mooner-ade-plugins) and removed at the end: the session
// is shared, and a branch without API v5 cannot start its server with a v5 plugin in the folder.
// The board is seeded as t-orchestration-board.mjs does (the ledger written, the server restarted). It leaves the session as it found it.
// Usage: STAGE_ZIP=<mooner-ade-plugins>/dist/plugins/mooner-ade-orch-stage-plugin-api-v5.zip VERIFY_TAB=<name> node scripts/verify/t-orchestration-stage.mjs
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
import { S, WebSocket } from './lib.mjs';

const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });

// The stage's frame is sandboxed, so it runs as its own target (OOPIF): attached to directly, the one whose page is the stage frame.
async function stageFrame() {
  const tabs = (() => { try { return JSON.parse(readFileSync(join(S, 'tabs.json'), 'utf8')); } catch { return {}; } })();
  const mine = tabs[process.env.VERIFY_TAB]?.targetId;
  const list = await (await fetch(`${e.cdp}/json/list`)).json();
  const target = list.find(item => item.type === 'iframe' && item.url.includes('/orch-stage-frame.html') && (!mine || item.parentId === mine));
  if (!target) return null;
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let id = 0; const waiting = new Map();
  ws.on('message', raw => { const m = JSON.parse(raw); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
  const send = (method, params = {}, ms = 60000) => new Promise((resolve, reject) => { const k = ++id; const t = setTimeout(() => { waiting.delete(k); reject(new Error(`frame ${method} timed out`)); }, ms); waiting.set(k, m => { clearTimeout(t); resolve(m); }); ws.send(JSON.stringify({ id: k, method, params })); });
  ws.on('close', () => { for (const [k, done] of waiting) { waiting.delete(k); done({ result: { exceptionDetails: { text: 'frame closed' } } }); } });
  const ev = async expr => { const m = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true }); if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.text); return m.result?.result?.value; };
  return { ev, close: () => ws.close() };
}
// A point inside the stage frame, in the page's coordinates (for a real click through CDP Input).
const framePoint = async (frame, selector) => {
  const inner = await frame.ev(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  const outer = await c.ev(`const r = document.querySelector('.plugin-stage iframe').getBoundingClientRect(); return [r.x, r.y]`);
  return inner && outer ? [outer[0] + inner[0], outer[1] + inner[1]] : null;
};

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const name = `무대 ${Date.now().toString(36)}`, made = [], T1 = randomUUID(), T2 = randomUUID(), T3 = randomUUID(), R1 = randomUUID(), R2 = randomUUID(), R3 = randomUUID();
const FOLDER = join(dirname(e.repo), `stage-${Date.now().toString(36)}`);
let project = null, approved = false, installed = false;
const savedView = await c.ev(`return [localStorage.getItem('ade.orch.view'), localStorage.getItem('ade.orch.stage-seen')]`);
try {
  // ---- the plugin: installed from its zip, approved and on, offered to the server; it runs no process ----
  if (!process.env.STAGE_ZIP) throw new Error('STAGE_ZIP=<mooner-ade-plugins>/dist/plugins/mooner-ade-orch-stage-plugin-api-v5.zip');
  const answer = async () => { for (let i = 0; i < 40; i++) { const poll = await call('verify/plugins/poll', { revision: -1 }); for (const request of poll.confirmations ?? []) await call('verify/plugins/confirm', { id: request.id, accept: true }); await sleep(150); } };
  if (!(await call('verify/plugins/state')).enabled) { const on = call('verify/plugins/setEnabled', { args: [true] }); await answer(); await on; }
  installed = true;
  { const put = call('verify/plugins/uploadZip', { zip: readFileSync(process.env.STAGE_ZIP).toString('base64') }); await answer(); const done = await put; if (done?.error) throw new Error(`uploadZip: ${JSON.stringify(done.error)}`); }
  const state = await until(async () => { const now = await call('verify/plugins/state'); return now.plugins?.some(item => item.id === 'orch-stage') ? now : null; }, 10000);
  if (!state) throw new Error('orch-stage did not install from the zip');
  if (state.plugins.find(item => item.id === 'orch-stage').state !== 'ready') { const grant = call('verify/plugins/approve', { args: ['orch-stage'] }); await answer(); await grant; approved = true; }
  const row = (await call('verify/plugins/state')).plugins.find(item => item.id === 'orch-stage');
  check('P1 the screen-only plugin is on without a process, and says what it adds', [row.state, row.orchestration], ['ready', { name: '무대' }]);
  check('P2 the server offers its screen, and its files are only the screen folder', await until(async () => { const list = await call('plugins/ui'); const files = list.screens?.length ? await call('plugins/ui-files', { id: 'orch-stage' }) : null; return files && [list.screens.map(item => item.name), files.entry, files.files.some(file => file.path === 'plugin.json')]; }), [['무대'], 'stage.js', false]);

  // ---- an orchestrator with three tasks and three runners: one working, one asking, one parked ----
  await expand();
  mkdirSync(FOLDER);
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  project = await call('project/open', { path: FOLDER });
  for (const [id, title] of [[R1, '정렬 러너'], [R2, '결제 러너'], [R3, '조사 러너']]) { await call('chat/open', { projectId: project.id, id, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id, title }); }
  const now = Date.now();
  const state0 = await call('orch/state'), orchChat = state0.orchestrators?.find(item => item.id === orch.id)?.chatId;
  const orchEvents = join(e.data, state0.homeId, 'chat', orchChat ?? '', 'events.jsonl');
  const stored0 = await until(async () => { try { return readFileSync(orchEvents, 'utf8').split('\n').filter(Boolean); } catch { return null; } }, 8000) ?? [];
  { let seq = stored0.length; const usage = { input: 10, output: 5, cacheRead: 0, cacheCreate: 0 };
    appendFileSync(orchEvents, [
      { kind: 'user', text: '로그인 정렬과 결제 조사를 맡겨 줘', images: 0, previews: [], shells: 0, by: 'plugin', seq: ++seq, at: now },
      { kind: 'message', role: 'assistant', id: 'stage-seed', parentToolUseId: null, blocks: [{ type: 'text', text: '정렬은 정렬 러너에게, 결제 조사는 결제 러너에게 맡겼어요. 결제 쪽은 확인이 하나 필요해요.' }], usage, seq: ++seq, at: now + 1 },
      { kind: 'result', status: 'success', text: 'done', sessionId: 'seed', costUsd: 0.01, usage, contextWindow: null, durationMs: 5, turns: 1, auth: 'login', seq: ++seq, at: now + 2 }
    ].map(line => JSON.stringify(line)).join('\n') + '\n'); }
  const ledgerFile = join(e.data, 'orchestration', 'o', orch.id, 'ledger.json');
  mkdirSync(dirname(ledgerFile), { recursive: true });
  const runner = (id, title, more = {}) => ({ id, orchId: orch.id, chatId: id, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'claude-opus-5-5', effort: 'low', account: '', title, task: '맡은 일', state: 'live', startedAt: now, turns: 1, costUsd: 0.2, ...more });
  const ledger = { rev: 0,
    asks: [{ id: 'k-stage', state: 'open', taskId: T2, by: R2, question: '결제 API를 테스트 키로 불러도 될까요?', at: now, options: [{ label: '네' }, { label: '아니요' }] }],
    tasks: [
      { id: T1, title: '로그인 버튼 정렬', status: 'active', steps: [{ text: '원인 찾기', state: 'done' }, { text: '간격 고치기', state: 'doing' }, { text: '스크린샷', state: 'todo' }], runnerIds: [R1], reportIds: [], createdAt: now, updatedAt: now },
      { id: T2, title: '결제 화면 조사', status: 'waiting', steps: [{ text: 'API 확인', state: 'doing' }], runnerIds: [R2], reportIds: [], createdAt: now + 1, updatedAt: now + 1, blockedOn: { kind: 'user_decision', what: '테스트 키 사용', since: now } },
      { id: T3, title: '의존성 조사', status: 'waiting', steps: [], runnerIds: [], reportIds: [], createdAt: now + 2, updatedAt: now + 2 },
      { id: randomUUID(), title: '빌드 경고 정리', status: 'done', steps: [{ text: '정리', state: 'done' }], runnerIds: [], reportIds: [], createdAt: now - 3600_000, updatedAt: now - 600_000, closedAt: now - 600_000, summary: '경고 12개를 없앴어요' }
    ],
    runners: [runner(R1, '정렬 러너', { taskId: T1, model: 'claude-opus-5-5' }), runner(R2, '결제 러너', { taskId: T2, model: 'claude-sonnet-5-5' }), runner(R3, '조사 러너', { state: 'parked', model: 'claude-haiku-5-5', keep: true })] };
  writeFileSync(ledgerFile, JSON.stringify(ledger));
  restart();
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.runners?.length === 3 ? board : null; }, 60000);
  check('S1 the server reads the seeded board back', seeded && seeded.tasks.length, 4);
  // The view is chosen fresh: the canvas as the last pick, the stage never opened by itself yet.
  await c.ev(`localStorage.setItem('ade.orch.view', 'space'); localStorage.removeItem('ade.orch.stage-seen'); localStorage.setItem('ade.orch.seen.${orch.id}', JSON.stringify({ base: ${Date.now()}, at: {} })); return 1`);
  await c.ev('location.reload(); return 1').catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.ev(`[...document.querySelectorAll('.orch-list .folder-head')].find(e => e.textContent.includes(${JSON.stringify(name)}))?.click(); return 1`);

  // ---- the view switch and the first opening ----
  check('V1 the switch offers the plugin\'s view first: 무대 | 스페이스 | 목록', await until(() => c.ev(`const s = document.querySelector('.orch:not([hidden]) .sp-seg'); return s && s.textContent.includes('무대') ? [...s.querySelectorAll('button')].map(b => b.textContent) : null`)), ['무대', '스페이스', '목록']);
  check('V2 the first time a stage is there it opens by itself, sandboxed without same-origin', await until(() => c.ev(`const f = document.querySelector('.orch:not([hidden]) .orch-stage iframe'); return f && document.querySelector('.orch-stage[data-ready]') ? [f.getAttribute('sandbox'), f.getAttribute('src'), document.querySelector('.sp-seg [aria-pressed=true]')?.textContent] : null`), 20000), ['allow-scripts', '/orch-stage-frame.html', '무대']);
  check('V3 over the stage the answer is not drawn twice: the composer\'s stream is hidden', await has('.orch:not([hidden]) .orch-hud'), false);
  await sleep(1200);
  const frame = await until(stageFrame, 10000);
  if (!frame) throw new Error('the stage frame target was not found');
  check('F1 the stage draws the orchestrator and every runner in the canvas\'s states', await until(() => frame.ev(`const u = [...document.querySelectorAll('.st-unit')]; return u.length === 4 ? u.map(el => el.dataset.id === 'orch' ? 'orch' : el.dataset.state + (el.dataset.parked === '1' ? ':parked' : '')).sort() : null`)), ['idle:parked', 'need', 'orch', 'wait'].sort());
  check('F2 a runner shows its piece of work, its steps and its question; the bar counts', await frame.ev(`const by = s => [...document.querySelectorAll('.st-unit')].find(el => el.dataset.state === s); return [by('wait').querySelector('.st-title').textContent, by('wait').querySelector('.st-feet').textContent.includes('1/3'), by('need').querySelector('.st-say')?.textContent, /확인 필요 1/.test(document.querySelector('.st-bar').textContent)]`), ['로그인 버튼 정렬', true, '결제 API를 테스트 키로 불러도 될까요?', true]);
  check('F3 the orchestrator speaks the last answer', await until(() => frame.ev(`return document.querySelector('.st-speech .st-answer')?.textContent.includes('정렬 러너에게') || null`)), true);
  check('F5 the wall board lists the work by column, the ended one under 종료', await frame.ev(`const cols = [...document.querySelectorAll('.sc-col')].map(c => c.textContent); return [document.querySelectorAll('.sc-note').length >= 4, cols.some(t => t.includes('종료') && t.includes('빌드 경고 정리')), /24시간 내 완료 1/.test(document.querySelector('.st-bar').textContent)]`), [true, true, true]);
  check('F6 a desk shows its model and since when; free desks show the room left', await frame.ev(`const d = document.querySelector('.st-unit[data-state="wait"]'); return [/Opus 5\.5/.test(d.textContent), !!d.querySelector('[data-since]'), document.querySelectorAll('.sc-empty').length > 0]`), [true, true, true]);
  check('F6b the desk uses the chat colours for model and effort', await frame.ev(`const d = document.querySelector('.st-unit[data-state="wait"]'), fields = ['.sc-model', '.sc-effort'].map(s => d.querySelector(s)); return fields.every(Boolean) && fields.map(f => getComputedStyle(f).color).every((color, i, pair) => color !== pair[1-i] && color !== getComputedStyle(d).color)`));
  check('F7 no seam: the stage runs on under the composer (no band of another colour)', await c.ev(`const f = document.querySelector('.orch:not([hidden]) .orch-stage iframe').getBoundingClientRect(), t = document.querySelector('.orch:not([hidden]) .orch-talk').getBoundingClientRect(); return f.bottom >= t.bottom - 2 && f.top < t.top`), true);
  check('F4 the frame has no network: fetch is refused by its policy', await frame.ev(`try { await fetch('/api/orch/state'); return 'reached'; } catch { return 'refused'; }`), 'refused');
  await c.shot('orchestration-stage');

  // ---- pressing: a runner opens its drawer, a task tag opens the task beside the stage ----
  const runnerAt = await framePoint(frame, '.st-unit[data-state="wait"] .st-body');
  await c.click(...runnerAt); await sleep(900);
  check('C1 pressing a runner zooms in and opens its conversation drawer', [await frame.ev(`return document.querySelector('.st').dataset.focus`), await waitFor(`document.querySelector('.orch:not([hidden]) .orch-drawer')?.textContent.includes('정렬 러너')`, 5000)], ['1', true]);
  await sleep(900);
  const seenAt = await framePoint(frame, '.st-unit[data-focused="1"] .st-body'), drawerLeft = await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-drawer:not([data-leaving])')?.getBoundingClientRect().left ?? null`);
  check('C1b the runner zoomed in on stays in sight, left of the drawer', Boolean(seenAt && drawerLeft && seenAt[0] > 0 && seenAt[0] < drawerLeft - 40), true);
  await c.shot('orchestration-stage-focus');
  await c.ev(`[...document.querySelectorAll('.orch:not([hidden]) .orch-drawer button')].find(b => b.getAttribute('aria-label') === '닫기' || b.title === '닫기')?.click(); return 1`);
  check('C2 closing the drawer on ADE\'s side zooms the stage back out', await until(() => frame.ev(`return document.querySelector('.st').dataset.focus === '' || null`), 5000), true);
  await sleep(800); // the zoom eases back (.5s) before a point is read
  const tagAt = await framePoint(frame, '.st-unit[data-state="need"] .st-tag');
  await c.click(...tagAt); await sleep(900);
  check('C3 pressing a task\'s name opens that piece of work beside the stage', await waitFor(`document.querySelector('.orch:not([hidden]) .sp-peek')?.textContent.includes('결제 화면 조사')`, 5000), true);
  await c.key('Escape', 'Escape'); await sleep(500);

  // ---- motion: ADE works out what happened between two boards (stageEvents, tests/orch-stage-bridge.test.mjs); here the stage gets such a pair as ADE
  // sends it (a message from its parent) and plays it: a card thrown to the runner taking the waiting task, the ended runner walking off. Done inside the
  // frame because changing the board on the server means restarting it, which reloads the page and starts the stage over (no motion on a first board).
  const motion = await frame.ev(`
    const board = await new Promise(resolve => window.ade.on('board', resolve));
    const next = JSON.parse(JSON.stringify(board));
    const gone = next.runners.find(r => r.task?.title === '로그인 버튼 정렬'), taker = next.runners.find(r => r.parked);
    next.runners = next.runners.filter(r => r !== gone);
    Object.assign(taker, { parked: false, state: 'run', task: { id: '${T3}', title: '의존성 조사' }, steps: { done: 0, total: 1 } });
    const seen = { card: false, leave: false, takerRuns: false };
    const o = new MutationObserver(() => { if (document.querySelector('.st-card')) seen.card = true; if (document.querySelector('.st-unit[data-leaving="1"]')) seen.leave = true; });
    o.observe(document.body, { subtree: true, childList: true, attributes: true });
    const send = (type, value) => window.dispatchEvent(new MessageEvent('message', { source: parent, data: { ade: 1, stage: 1, type, value } }));
    send('board', next); send('events', [{ kind: 'assign', runner: taker.id, task: '${T3}', title: '의존성 조사' }, { kind: 'leave', runner: gone.id }]);
    await new Promise(r => setTimeout(r, 400));
    seen.takerRuns = document.querySelector('.st-unit[data-id="' + taker.id + '"]')?.dataset.state === 'run';
    await new Promise(r => setTimeout(r, 1800));
    o.disconnect();
    seen.goneAfter = !document.querySelector('.st-unit[data-id="' + gone.id + '"]');
    return seen;`);
  check('M1 the runner taking work gets a card thrown to it and starts working; the one that ended walks off and is gone', motion, { card: true, leave: true, takerRuns: true, goneAfter: true });
  await c.shot('orchestration-stage-motion');
  frame.close();

  // ---- turned off: the view goes away, the canvas stands in ----
  { const off = call('verify/plugins/revoke', { args: ['orch-stage'] }); for (let i = 0; i < 20; i++) { for (const request of (await call('verify/plugins/poll', { revision: -1 })).confirmations ?? []) await call('verify/plugins/confirm', { id: request.id, accept: true }); await sleep(150); } await off; approved = false; }
  check('O1 with the plugin off the switch is the canvas and the list again', await until(() => c.ev(`const s = document.querySelector('.orch:not([hidden]) .sp-seg'); return s && !s.textContent.includes('무대') ? [...s.querySelectorAll('button')].map(b => b.textContent) : null`), 30000), ['스페이스', '목록']);
  check('O2 and the server offers no screen', (await call('plugins/ui')).screens, []);
} catch (error) { results.push(false); console.log('ERROR', error?.stack ?? error); } finally {
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  if (project?.id) { await call('project/close', { projectId: project.id, force: true }).catch(() => {}); }
  rmSync(FOLDER, { recursive: true, force: true });
  if (before?.openProjects) await call('app/state', { state: before }).catch(() => {});
  await c.ev(`const [view, seen] = ${JSON.stringify(savedView)}; if (view === null) localStorage.removeItem('ade.orch.view'); else localStorage.setItem('ade.orch.view', view); if (seen === null) localStorage.removeItem('ade.orch.stage-seen'); else localStorage.setItem('ade.orch.stage-seen', seen); return 1`).catch(() => {});
  if (approved) await call('verify/plugins/revoke', { args: ['orch-stage'] }).catch(() => {});
  // Out of the shared folder again (checked to be this plugin's folder first), and the list read again.
  if (installed) {
    const folder = join(e.data, 'verify-plugins', 'plugins', 'orch-stage');
    try { if (JSON.parse(readFileSync(join(folder, 'plugin.json'), 'utf8')).id === 'orch-stage') rmSync(folder, { recursive: true }); } catch { /* not there */ }
    await call('verify/plugins/rescan').catch(() => {});
  }
  console.log(`${results.filter(Boolean).length}/${results.length} PASS`, c.problems.length ? `\nproblems: ${c.problems.slice(0, 5).join('\n')}` : '');
  c.close();
  process.exit(results.every(Boolean) ? 0 : 1);
}
