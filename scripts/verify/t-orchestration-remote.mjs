// The orchestration mode on a remote device (docs/ORCHESTRATOR.md "원격과 폰"), in a tab of the shared test Chrome, without a phone: this script is
// the app and the remote-access plugin, as t-remote-ui.mjs is (every request of the page passes the plugin's real allowlist, remote/lib/dispatch.js
// in mooner-ade-plugins, before it reaches this session's server). It writes an orchestrator with a task, a report (a picture, a running app), a
// runner and two questions into the session's data, restarts the server to read them, then checks with control: the switch, the device's own mode,
// a question answered, the report's picture over the link, the app block, a setting saved on the PC, the phone layout (390x844) and the back
// gesture; then with view: what waits is shown, nothing that changes it.
// It leaves the session as it found it: the orchestrator (with its runner's chat) is deleted, the settings and the mode are put back, the tab
// goes back to the normal page.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-remote.mjs [--plugins <mooner-ade-plugins>]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { connect, env } from './cdp.mjs';
import { WebSocket } from './lib.mjs';

const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const here = dirname(fileURLToPath(import.meta.url));
const plugins = resolve(opt('--plugins', join(here, '../../../mooner-ade-plugins')));
const { remoteApi, remoteMessage, scopeSummary } = await import(pathToFileURL(join(plugins, 'remote/lib/dispatch.js')).href);
const e = env(), origin = e.origin ?? new URL(e.url).origin, cookie = e.cookie;
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], refused = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const shown = selector => c.ev(`return [...document.querySelectorAll(${JSON.stringify(selector)})].some(e => e.getClientRects().length > 0)`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `(e.textContent.includes(${JSON.stringify(words)}) || (e.getAttribute('aria-label') ?? '').includes(${JSON.stringify(words)}))` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 150)); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(400); return true;
};
function png(width, height) {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([40 + Math.round(x / width * 160), 90 + Math.round(y / height * 120), 200, 255], y * (width * 4 + 1) + 1 + x * 4);
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// ---- the app and the plugin (t-remote-ui.mjs) ----
async function api(action, input) {
  const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(input ?? {}) });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error?.message ?? 'failed'), { code: value.error?.code ?? 'ERROR' });
  return value;
}
let scope = 'control', socket = null, backs = [];
const deliver = value => c.send('Runtime.evaluate', { expression: `window.__harnessDeliver?.(${JSON.stringify(JSON.stringify(value))})` }).catch(() => {});
await c.send('Runtime.addBinding', { name: '__adeHarness' });
const injected = await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top && location.hash.startsWith('#remote=')) { const listeners = []; window.AdeRemoteNative = { postMessage: text => window.__adeHarness(String(text)), addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } }; window.__harnessDeliver = text => listeners.forEach(fn => fn({ data: text })); }` });
c.ws.on('message', async raw => {
  const m = JSON.parse(raw);
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== '__adeHarness') return;
  let message; try { message = JSON.parse(m.params.payload); } catch { return; }
  if (message.k === 'call') {
    try { const request = remoteApi(message.action, message.input, scope); deliver({ k: 'result', id: message.id, ok: true, value: await api(request.action, request.input) }); }
    catch (error) { if (error.code === 'REMOTE_FORBIDDEN') refused.push(message.action); deliver({ k: 'result', id: message.id, ok: false, error: { code: error.code, message: error.message } }); }
  } else if (message.k === 'connect') {
    const previous = socket; socket = null; previous?.close();
    const mine = socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/ws`, { headers: { Origin: origin, Cookie: cookie } });
    mine.on('open', () => { if (socket === mine) deliver({ k: 'state', open: true }); });
    mine.on('message', data => { const text = String(data); if (socket === mine && !text.startsWith('{"type":"fs",')) deliver({ k: 'message', text }); });
    mine.on('close', () => { if (socket === mine) deliver({ k: 'state', open: false }); });
  } else if (message.k === 'send') {
    try { socket?.send(JSON.stringify(remoteMessage(message.message, scope))); } catch { /* refused: as the plugin would */ }
  } else if (message.k === 'back') backs.push(message.handled);
});
async function openRemote(as) {
  scope = as; refused.length = 0;
  const hello = Buffer.from(JSON.stringify({ ...scopeSummary(as), host: { name: 'Test PC', platform: process.platform } })).toString('base64url');
  await c.send('Page.navigate', { url: 'about:blank' });
  await c.send('Page.navigate', { url: `${origin}/#remote=${hello}` });
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800);
  if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기').catch(() => {}); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); }
}
const toOrchestration = async () => {
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  return waitFor(`document.querySelector('.orch:not([hidden]) .orch-body') || [...document.querySelectorAll('.orch-card h2')].some(e => e.textContent === '오케스트레이션 시작하기') || document.querySelector('.orch-empty')`, 10000);
};

const before = await api('app/state');
const name = `원격 ${Date.now().toString(36)}`, made = [], T1 = randomUUID(), R1 = randomUUID(), runnerId = randomUUID(), now = Date.now();
const Q1 = '어느 브랜치로 올릴까요?', Q2 = '테스트 계정을 써도 되나요?', APP = 'http://127.0.0.1:9/login';
try {
  // ---- what the PC has: an orchestrator, a task with a report, a runner in this session's repo, two questions ----
  const orch = await api('orch/create', { title: name, access: 'manual', projects: [e.repo] });
  made.push(orch.id);
  const project = await api('project/open', { path: e.repo });
  await api('chat/open', { projectId: project.id, id: runnerId, agent: 'claude' });
  const folder = join(e.data, 'orchestration', 'o', orch.id), reportFile = (...rest) => join(folder, 'reports', R1, ...rest);
  mkdirSync(reportFile('assets'), { recursive: true });
  writeFileSync(reportFile('assets', 'aaaaaaaaaaaa.png'), png(320, 180));
  const report = { id: R1, orchId: orch.id, taskId: T1, title: '정렬 결과', by: { kind: 'orchestrator' }, createdAt: now, updatedAt: now, blocks: [
    { type: 'text', text: '간격을 **8px**로 맞췄습니다.' }, { type: 'media', kind: 'image', asset: 'aaaaaaaaaaaa.png', name: 'shot.png', alt: '고친 화면' }, { type: 'app', url: APP, title: '로그인 화면' }] };
  writeFileSync(reportFile('report.json'), JSON.stringify(report));
  const ask = (by, question, more = {}) => ({ id: randomUUID(), kind: 'question', by, question, state: 'open', at: now, ...more });
  writeFileSync(join(folder, 'ledger.json'), JSON.stringify({ rev: 0,
    runners: [{ id: runnerId, orchId: orch.id, chatId: runnerId, projectId: project.id, root: e.repo, cwd: e.repo, agent: 'claude', account: '', title: '정렬 러너', task: '간격 맞추기', taskId: T1, state: 'live', startedAt: now, turns: 0, costUsd: 0 }],
    asks: [ask('orchestrator', Q1, { options: [{ label: 'develop', description: '권장' }, { label: 'main' }] }), ask('orchestrator', Q2, { options: [{ label: '예' }, { label: '아니오' }] })],
    reports: [{ id: R1, taskId: T1, title: report.title, by: report.by, createdAt: now, updatedAt: now, blocks: report.blocks.length }],
    tasks: [{ id: T1, title: '로그인 버튼 정렬', status: 'active', steps: [{ text: '간격 고치기', state: 'doing' }], runnerIds: [runnerId], reportIds: [R1], createdAt: now, updatedAt: now }] }));
  execFileSync(process.execPath, [join(here, 'session.mjs'), 'restart'], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await api('orch/board', { id: orch.id }); return board.reports?.length === 1 && board.asks?.filter(item => item.state === 'open').length === 2 ? board : null; }, 60000);
  check('S1 the server reads the seeded task, report and questions', Boolean(seeded));
  check('S2 orch/state names the projects its runners work in (roots)', (await api('orch/state')).orchestrators.find(item => item.id === orch.id)?.roots, [e.repo]);

  // ---- control ----
  await openRemote('control');
  check('C1 a remote device with control has the mode switch', await shown('.mode-switch [role=tab]') && await c.ev(`return [...document.querySelectorAll('.mode-switch [role=tab]')].map(e => [...e.childNodes].filter(n => !n.classList?.contains('icon') && !n.classList?.contains('mode-count')).map(n => n.textContent).join('').trim())`), ['ADE', '오케스트레이션']);
  check('C2 the switch counts what waits', await waitFor(`Number(document.querySelector('.mode-switch .mode-count')?.textContent) >= 2`, 8000));
  await toOrchestration();
  let foldersSaved = null;
  if (!await has('.orch:not([hidden]) .orch-body')) { // the PC has never confirmed its dev folders: confirmed from here, and so saved on the PC
    await waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300);
    await c.clickSel('.orch-card .primary'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 8000);
    foldersSaved = Boolean(await until(async () => (await api('app/state')).settings?.orchestration?.devFoldersSet === true));
  }
  if (foldersSaved !== null) check('C3 the dev folders confirmed on the device are saved on the PC (orch/settings/set)', foldersSaved);
  check('C4 the mode is the device\'s own: the PC\'s window stays where it was', [(await api('app/state')).settings?.appMode ?? 'ade', await c.ev(`return JSON.parse(localStorage.getItem('ade-remote-orch') ?? '{}').appMode`)], [before.settings?.appMode ?? 'ade', 'orchestration']);
  await c.clickSel('.orch-list .folder-head', name);
  check('Q1 the questions are cards over the conversation', await waitFor(`document.querySelectorAll('.orch:not([hidden]) .orch-need').length === 2`, 10000));
  await c.shot('orchestration-remote-control');
  const answerIn = async (text, words) => {
    const at = await c.ev(`const card = [...document.querySelectorAll('.orch:not([hidden]) .orch-need')].find(e => e.textContent.includes(${JSON.stringify(text)})); const el = card && [...card.querySelectorAll('.chat-q-option, footer button')].find(e => e.textContent.includes(${JSON.stringify(words)})); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    if (at) { await c.click(...at); await sleep(350); } return Boolean(at);
  };
  await answerIn(Q1, 'develop'); await answerIn(Q1, '답변 보내기');
  check('Q2 an answer from the device is recorded on the PC', await until(async () => (await api('orch/board', { id: orch.id })).asks.some(item => item.question === Q1 && item.state === 'answered' && item.answer?.[0] === 'develop')), true);

  if (!await has('.orch:not([hidden]) .orch-detail')) await clickIn('.orch-side-task', '로그인 버튼 정렬');
  const REPORT = `document.querySelector('.orch:not([hidden]) .orch-detail .orch-report')`;
  check('M1 the report\'s picture comes over the link (orch/media), not from the PC\'s address', await waitFor(`${REPORT}?.querySelector('.md-media img')?.naturalWidth === 320`, 20000) && await c.ev(`return ${REPORT}.querySelector('.md-media img').getAttribute('src').startsWith('blob:')`));
  check('M2 the running app is a line with its address and a copy button, not a frame', await waitFor(`${REPORT}?.querySelector('.orch-app-away')`, 8000) && await c.ev(`const app = ${REPORT}.querySelector('.orch-app'); return [!!app.querySelector('iframe'), app.textContent.includes('127.0.0.1:9/login'), app.querySelector('.orch-app-away')?.textContent]`), [false, true, 'PC에서 실행 중인 앱이에요. PC에서 열어 주세요.']);
  await c.shot('orchestration-remote-report');

  // ---- a setting changed on the device is saved on the PC ----
  const notifyBefore = (await api('app/state')).settings?.orchestration?.notify?.done ?? true;
  await c.clickSel('.projects-head button[aria-label="설정"]');
  await waitFor(`[...document.querySelectorAll('dialog[open] .setting-group')].some(e => e.textContent === '알림')`, 15000);
  const flipped = await c.ev(`const el = document.querySelector('dialog[open] input[role=switch][aria-label="작업 완료"]'); if (!el) return false; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (flipped) await c.click(...flipped);
  check('G1 the device shows the orchestration settings and saves a change on the PC', Boolean(flipped) && Boolean(await until(async () => (await api('app/state')).settings?.orchestration?.notify?.done === !notifyBefore)));
  await c.key('Escape', 'Escape').catch(() => {}); await sleep(400);
  if (await has('dialog[open]')) { await c.key('Escape', 'Escape').catch(() => {}); await sleep(400); }

  // ---- the phone layout ----
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(900);
  check('P1 the phone has a bar with the drawer, the orchestrator\'s name and 대화 | 보드', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-mhead')?.getClientRects().length`, 8000) && await c.ev(`const head = document.querySelector('.orch-mhead'); return [head.textContent.includes(${JSON.stringify(name)}), [...head.querySelectorAll('.orch-mtabs button')].map(b => b.textContent.replace(/\\d+$/, ''))]`), [true, ['대화', '보드']]);
  await clickIn('.orch-mtabs button', '보드');
  check('P2 보드 shows the board alone', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')?.dataset.mpane === 'board'`, 5000) && await shown('.orch:not([hidden]) .orch-detail') && !await shown('.orch:not([hidden]) .orch-talk'));
  await c.shot('orchestration-remote-phone-board');
  backs = []; await deliver({ k: 'back' }); await sleep(500);
  check('P3 the back gesture goes from the board to the conversation, and says it handled it', [await c.ev(`return document.querySelector('.orch:not([hidden]) .orch-body')?.dataset.mpane`), backs[0]], ['talk', true]);
  await c.shot('orchestration-remote-phone-talk');
  await clickIn('.orch-mhead .icon-btn', '오케스트레이터 목록');
  check('P4 the drawer opens with the list', await waitFor(`[...document.querySelectorAll('.orch-list .folder-head')].some(e => e.getClientRects().length && e.getBoundingClientRect().right > 0 && e.getBoundingClientRect().left >= 0)`, 5000));
  await c.shot('orchestration-remote-phone-drawer');
  await clickIn('.orch-side-task', '로그인 버튼 정렬');
  check('P5 a task picked in the drawer closes it and shows the board', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')?.dataset.mpane === 'board'`, 5000));
  await c.send('Emulation.clearDeviceMetricsOverride'); await sleep(500);
  check('R1 nothing the page asked for was refused for control', [...new Set(refused)], []);

  // ---- view ----
  await openRemote('view');
  await toOrchestration();
  check('V1 a device paired for viewing has the mode too, and its own conversation list', await has('.orch:not([hidden]) .orch-body') || await has('.orch:not([hidden]) .orch-list'));
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  check('V2 what waits is shown', await waitFor(`[...document.querySelectorAll('.orch:not([hidden]) .orch-need')].some(e => e.textContent.includes(${JSON.stringify(Q2)}))`, 10000));
  check('V3 but nothing answers it', await c.ev(`const card = [...document.querySelectorAll('.orch-need')].find(e => e.textContent.includes(${JSON.stringify(Q2)})); return [...card.querySelectorAll('button, .chat-q-option, textarea, input')].filter(e => e.getClientRects().length).map(e => e.textContent.trim())`), []);
  check('V4 no new orchestrator, no composer', [await shown('.projects-head button[aria-label="새 오케스트레이터"]'), await shown('.orch:not([hidden]) .orch-talk .chat-dock')], [false, false]);
  await c.shot('orchestration-remote-view');
  check('V5 the report\'s picture is read with view too', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-detail .orch-report .md-media img')?.naturalWidth === 320`, 20000) || (await clickIn('.orch-side-task', '로그인 버튼 정렬') && await waitFor(`document.querySelector('.orch:not([hidden]) .orch-detail .orch-report .md-media img')?.naturalWidth === 320`, 20000)));
  check('V6 a viewer\'s page asks for nothing it may not', [...new Set(refused)], []);
} finally {
  for (const id of made) await api('orch/delete', { id }).catch(() => {});
  await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await c.ev(`localStorage.removeItem('ade-remote-orch'); return 1`).catch(() => {});
  await c.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier }).catch(() => {});
  socket?.close();
  const after = await api('app/state').catch(() => ({}));
  if (after.settings && (JSON.stringify(after.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || after.settings.appMode !== before.settings?.appMode)) {
    const settings = { ...after.settings, appMode: before.settings?.appMode ?? 'ade' };
    if (before.settings?.orchestration === undefined) delete settings.orchestration; else settings.orchestration = before.settings.orchestration;
    await api('app/state', { state: { openProjects: after.openProjects, activeProjectId: after.activeProjectId, settings } }).catch(error => console.log('could not put the settings back', error.message));
  }
  await c.send('Page.navigate', { url: 'about:blank' }).catch(() => {});
  await c.send('Page.navigate', { url: e.url }).catch(() => {});
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  await sleep(500); c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
