// A picture opens in the enlarged view (and a click on it or on the empty space closes it) wherever the app draws one: the chat's ```ade-media fence,
// a Markdown image, and the pictures of an orchestration report (a media block, a Markdown image inside a text block).
// Needs a session with the fake claude. Usage: VERIFY_TAB=<name> node scripts/verify/t-image-zoom.mjs   (VERIFY_OUT=... for an isolated session)
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { connect, env } from './cdp.mjs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
function png(width, height) {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([40 + Math.round(x / width * 160), 90 + Math.round(y / height * 120), 200, 255], y * (width * 4 + 1) + 1 + x * 4);
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
// Opens the enlarged view from the thumbnail button at `selector` (the nth match), checks it, then closes it with a click on the empty space.
const MODAL = `document.querySelector('dialog.image-modal, .image-modal')`;
async function zoom(label, selector, nth = 0, shot) {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => e.getClientRects().length)[${nth}]; if (!el) return null; el.scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 200)); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return check(`${label}: a thumbnail is there`, false);
  await c.click(...at);
  const opened = await waitFor(`${MODAL}?.querySelector('img')`, 3000);
  check(`${label}: a click opens the enlarged view`, opened);
  if (!opened) return;
  await until(async () => c.ev(`return ${MODAL}.querySelector('img').naturalWidth > 0`), 5000);
  if (shot) { await sleep(700); await c.shot(shot); } // after the opening animation
  // the empty space (the dialog's corner) closes it
  const box = await c.ev(`const r = ${MODAL}.getBoundingClientRect(); return [r.x + 6, r.y + 6]`);
  await c.click(...box);
  check(`${label}: a click on the empty space closes it`, await waitFor(`!${MODAL}`, 3000));
}

await c.waitFor(`!!document.querySelector('button')`, 60000);
if (!await has('.mode-switch [role=tab]')) { // a fresh session: close the welcome, open the project from the recent list
  if (await c.centre('button', '건너뛰기').catch(() => null)) { await c.clickSel('button', '건너뛰기'); await sleep(600); }
  const row = await c.ev(`const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent === 'repo' && e.getClientRects().length); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + 120, r.y + 6]; /* the card's blank part: its star and delete buttons sit at the right end */`);
  if (row) { await c.click(...row); await sleep(3000); }
}
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(500); await expand();

// ---- the chat ----
if (await has('.orch:not([hidden])')) { await c.clickSel('.mode-switch [role=tab]', 'ADE'); await sleep(800); }
mkdirSync(join(e.repo, 'media'), { recursive: true });
writeFileSync(join(e.repo, 'media', 'small.png'), png(320, 180));
await c.key('t', 'KeyT', 2 | 8); await sleep(800);
if (await c.ev(`return [...document.querySelectorAll('button')].some(b => b.offsetParent && b.textContent.includes('Chat 모드'))`)) { await c.clickSel('button', 'Chat 모드'); await sleep(400); }
await c.clickSel('button', 'Claude'); await sleep(2500); if (await c.centre('button', '알겠어요').catch(() => null)) await c.clickSel('button', '알겠어요');
const box = `[...document.querySelectorAll('textarea[aria-label="메시지 입력"]')].find(e => e.offsetParent)`;
const say = async text => { await c.ev(`${box}.focus()`); await c.type(text); await c.key('Enter', 'Enter'); };
await say('mediashow');
check('chat: the fenced pictures are drawn', await waitFor(`[...document.querySelectorAll('.md-media button img')].filter(e => e.getClientRects().length).length >= 1`, 30000));
await zoom('chat ```ade-media image', '.md-media button', 0, 'image-zoom-chat-fence');
await say('mdimage');
check('chat: the Markdown image is drawn', await waitFor(`[...document.querySelectorAll('.md-media button img')].filter(e => e.getClientRects().length).length >= 2`, 30000));
await zoom('chat Markdown image', '.md-media button', 1, 'image-zoom-chat-markdown');


// ---- an orchestration report ----
// The shared session has no built-in plugins: a task and its report are written into the orchestrator's folder as reports.js keeps them, and the server is restarted to read them.
const before = await call('app/state'), made = [], T1 = randomUUID(), R1 = randomUUID(), now = Date.now(), name = `그림 ${Date.now().toString(36)}`;
try {
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [e.repo] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  const folder = join(e.data, 'orchestration', 'o', orch.id), reportFile = (...rest) => join(folder, 'reports', R1, ...rest);
  mkdirSync(reportFile('assets'), { recursive: true });
  writeFileSync(reportFile('assets', 'aaaaaaaaaaaa.png'), png(320, 180)); writeFileSync(reportFile('assets', 'cccccccccccc.png'), png(200, 300));
  const report = { id: R1, orchId: orch.id, taskId: T1, title: '그림이 든 보고서', by: { kind: 'orchestrator' }, createdAt: now, updatedAt: now + 10, blocks: [
    { type: 'text', text: '글 안의 그림:'+String.fromCharCode(10,10)+'![글 속 그림](media/small.png)' },
    { type: 'media', kind: 'image', asset: 'aaaaaaaaaaaa.png', name: 'shot.png', alt: '고친 화면' },
    { type: 'media', kind: 'image', asset: 'cccccccccccc.png', name: 'second.png', alt: '두 번째 화면' }] };
  writeFileSync(reportFile('report.json'), JSON.stringify(report));
  writeFileSync(join(folder, 'ledger.json'), JSON.stringify({ rev: 0, asks: [], runners: [], reports: [{ id: R1, taskId: T1, title: report.title, by: report.by, createdAt: now, updatedAt: now + 10, blocks: report.blocks.length }],
    tasks: [{ id: T1, title: '그림 보고', status: 'done', steps: [{ text: '그림 남기기', state: 'done' }], runnerIds: [], reportIds: [R1], summary: '그림을 남겼습니다.', createdAt: now, updatedAt: now, closedAt: now }] }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart'], { stdio: 'ignore', env: process.env });
  await until(async () => (await call('orch/board', { id: orch.id })).reports?.length === 1, 60000);
  await c.ev('location.reload(); return 1').catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body') || [...document.querySelectorAll('.orch-card h2')].some(e => e.textContent === '오케스트레이션 시작하기')`, 10000);
  if (!await has('.orch:not([hidden]) .orch-body')) { await waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300); await c.clickSel('.orch-card .primary'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 8000); }
  await c.clickSel('.orch-list .folder-head', name);
  // the dashboard card of the finished topic: its sub-tasks, the finished group, then the task's result drawer
  const clickIn = async (selector, words) => {
    const at = await until(() => c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && new RegExp(${JSON.stringify(words)}).test(e.textContent.trim())); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`), 10000);
    if (at) { await c.click(...at); await sleep(500); } return Boolean(at);
  };
  await clickIn('.orch button', '^하위 작업'); await clickIn('.orch button', '^끝남'); await clickIn('.orch button', '^결과 보기');
  const REPORT = `.orch:not([hidden]) .orch-drawer .orch-report`;
  check('report: the pictures are drawn', await waitFor(`document.querySelectorAll(${JSON.stringify(REPORT + ' .md-media img')}).length >= 2`, 20000));
  await c.shot('image-zoom-report-before');
  await zoom('report media block', `${REPORT} .md-media button`, 1, 'image-zoom-report-media');
  if (await has(`${REPORT} .orch-report-text .md-media button`)) await zoom('report Markdown image', `${REPORT} .orch-report-text .md-media button`, 0, 'image-zoom-report-markdown');
  else console.log('SKIP report Markdown image: the author chat cannot resolve media/small.png here');
} finally {
  if (!process.env.KEEP) for (const id of made) await call('orch/delete', { id }).catch(() => {});
  if (!process.env.KEEP && (before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
}

console.log(c.problems.length ? 'page problems ' + JSON.stringify(c.problems.slice(0, 6)) : '');
c.close();
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
