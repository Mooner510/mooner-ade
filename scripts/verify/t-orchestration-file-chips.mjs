// A path in a result card (and a report) is a chip that opens the file: the real server, a seeded ledger, no AI.
// Usage: VERIFY_OUT=<session> [CHIP_SHOTS=<folder>] [CHIP_LABEL=before|after] node scripts/verify/t-orchestration-file-chips.mjs
// It seeds one orchestrator with one finished task whose texts name designs/lobby-board.html (bare, in backticks, absolute), counts the chips on the card, clicks the first
// one, reads the menu it opens, and (when the menu offers "ADE에서 열기") takes it and reads what the editor shows; then reads the menu of the same
// file in a project chat (ADE mode) and of a full path outside every runner on the board: all three must be the same menu, with the browser for HTML.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), LABEL = process.env.CHIP_LABEL ?? 'run', SHOTS = process.env.CHIP_SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); try { return JSON.parse(text); } catch { return { status: r.status, text }; }`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `e.textContent.includes(${JSON.stringify(words)})` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]`);
  if (!at) return false; await c.click(...at); await sleep(600); return true;
};
const shot = async name => { await sleep(600); if (!SHOTS) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, `${LABEL}-${name}.png`), Buffer.from(r.data, 'base64')); };
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };

// A fresh isolated session starts at the welcome dialog: skip it and open the recent project.
for (let i = 0; i < 4 && !await has('.mode-switch'); i++) { await clickIn('button', '건너뛰기'); await sleep(800); }
if (!await has('.mode-switch')) { await clickIn('button', 'repo'); await waitFor(`document.querySelector('.mode-switch')`, 60000); }
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `경로 칩 ${Date.now().toString(36)}`, id = () => randomUUID(), made = [];
const [TA, TB, RA, PA] = [id(), id(), id(), id()];
const FOLDER = join(dirname(e.repo), `chips-${Date.now().toString(36)}`);
const OUTSIDE = join(dirname(e.repo), `outside-${Date.now().toString(36)}`);
let orchId = '', project = null;
try {
  mkdirSync(join(FOLDER, 'designs'), { recursive: true });
  writeFileSync(join(FOLDER, 'designs', 'lobby-board.html'), '<!doctype html>\n<title>Lobby board</title>\n<h1>Lobby board mockup</h1>\n<p>시안 본문</p>\n');
  const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  orchId = created.id; made.push(orchId);
  project = await call('project/open', { path: FOLDER });
  await call('chat/open', { projectId: project.id, id: RA, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id: RA, title: '로비 러너' });
  const now = Date.now(), H = 3600_000, abs = join(FOLDER, 'designs', 'lobby-board.html');
  const ledger = join(e.data, 'orchestration', 'o', orchId, 'ledger.json'), reports = join(e.data, 'orchestration', 'o', orchId, 'reports');
  mkdirSync(dirname(ledger), { recursive: true }); mkdirSync(join(reports, PA), { recursive: true });
  const report = { id: PA, orchId, taskId: TA, title: '로비 보드 시안', verdict: '시안 한 장을 만들었어요', by: { kind: 'runner', id: RA, title: '로비 러너' }, createdAt: now - 2 * H, updatedAt: now - 2 * H,
    blocks: [{ type: 'text', text: `시안은 designs/lobby-board.html 에 있고, 절대 경로는 \`${abs}\` 예요.` }] };
  writeFileSync(join(reports, PA, 'report.json'), JSON.stringify(report));
  writeFileSync(ledger, JSON.stringify({ rev: 0, asks: [], reports: [{ id: PA, taskId: TA, title: report.title, verdict: report.verdict, by: report.by, createdAt: report.createdAt, updatedAt: report.updatedAt, blocks: 1 }],
    tasks: [{ id: TA, title: '로비 보드 시안', status: 'done', steps: [{ text: '시안 만들기', state: 'done' }], runnerIds: [RA], reportIds: [PA], createdAt: now - 3 * H, updatedAt: Date.now(), closedAt: Date.now(), topicId: 'lobby',
      summary: '시안을 designs/lobby-board.html 에 만들었어요. 병합은 하지 않았어요.', check: ['`designs/lobby-board.html` 을 열어 보기', `절대 경로로도: ${abs}`, '```\ndesigns/lobby-board.html\n```'], unverified: [] },
      { id: TB, title: '로비 보드 다듬기', status: 'waiting', steps: [{ text: '다듬기', state: 'todo' }], runnerIds: [], reportIds: [], createdAt: now - 3 * H, updatedAt: now - 20 * 60_000, topicId: 'lobby', blockedOn: { kind: 'external', who: '디자인', what: '시안 검토를 기다려요', since: now - 20 * 60_000, recheckAt: now + 40 * 60_000 } }],
    runners: [{ id: RA, orchId, chatId: RA, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title: '로비 러너', task: '시안을 만들어라', state: 'archived', startedAt: now - 3 * H, turns: 2, costUsd: 0.1, taskId: TA, report: { status: 'done', summary: '시안 완료', at: now - 2 * H } }] }));
  restart();
  await sleep(1500);
  await c.ev(`localStorage.setItem('ade.orch.seen.${orchId}', JSON.stringify({ base: ${now - 6 * H}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])'); i++) { await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {});
  await waitFor(`document.querySelector('.orch .seg, .orch [role=radio], .orch button')`, 20000); await clickIn('button', '목록');
  await waitFor(`document.querySelector('.tp-board .tp-blk')`, 20000);
  await sleep(800);
  await shot('1-card');
  const chips = await c.ev(`return [...document.querySelectorAll('.tp-qlist .md-file')].map(el => el.textContent.trim())`);
  console.log('chips on the card:', JSON.stringify(chips));
  const plainPaths = await c.ev(`return (document.querySelector('.tp-qlist')?.innerText.match(/lobby-board\\.html/g) ?? []).length`);
  console.log('mentions of the file on the card:', plainPaths);
  if (chips.length) {
    await c.ev(`window.__log = []; const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (String(a[0]).includes('/api/ide/')) { const t = await r.clone().text(); window.__log.push(String(a[0]) + ' ' + String(a[1]?.body) + ' -> ' + r.status + ' ' + t.slice(0, 200)); } return r; }; return 1`);
    await clickIn('.tp-qlist .md-file'); await sleep(900);
    console.log('ide requests:', JSON.stringify(await c.ev(`return window.__log`), null, 1));
    const menu = await c.ev(`return [...document.querySelectorAll('.quick [role=option]')].map(el => el.textContent.trim())`);
    console.log('menu after one click:', JSON.stringify(menu));
    await shot('2-menu');
    console.log(menu.length ? 'a menu came first' : 'no menu: the click opened the file at once');
    if (!menu.length || menu.some(item => item.includes('ADE에서 열기'))) {
      if (menu.length) await clickIn('.quick [role=option]', 'ADE에서 열기'); await sleep(2500);
      console.log('mode after open:', await c.ev(`return document.querySelector('.mode-switch [aria-selected=true]')?.textContent.trim() ?? ''`));
      console.log('editor tab:', await c.ev(`return [...document.querySelectorAll('[role=tab]')].map(el => el.textContent.trim()).filter(t => t.includes('lobby')).join(' | ')`));
      console.log('editor shows:', await c.ev(`return (document.querySelector('.monaco-editor')?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 120)`));
      await shot('3-opened');
      // The same file from the project tree by double click: close its tab first, then double click the row.
      const tabButton = await c.ev(`const tab = [...document.querySelectorAll('[role=tab]')].find(el => el.textContent.includes('lobby-board.html')); const b = tab?.querySelector('button, [role=button], .tab-close'); if (!b) return null; const r = b.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]`);
      if (tabButton) { await c.click(...tabButton); await sleep(800); }
      console.log('editor tab after close:', await c.ev(`return [...document.querySelectorAll('[role=tab]')].some(el => el.textContent.includes('lobby-board.html'))`));
      const rowAt = async path => c.ev(`const el = document.querySelector('[role=treeitem][data-path=${JSON.stringify(path)}] .project-tree-row'); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]`);
      const dbl = async ([x, y]) => { for (const n of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: n }); await sleep(900); };
      if (!await c.ev(`return [...document.querySelectorAll('button[aria-label="프로젝트 파일 트리"]')].some(el => el.getClientRects().length && el.getAttribute('aria-pressed') === 'true')`)) { await clickIn('button[aria-label="프로젝트 파일 트리"]'); await sleep(1200); }
      const folderRow = await rowAt('designs'); console.log('tree row designs:', Boolean(folderRow));
      if (folderRow && !await rowAt('designs/lobby-board.html')) await dbl(folderRow);
      const fileRow = await rowAt('designs/lobby-board.html'); console.log('tree row file:', Boolean(fileRow));
      if (fileRow) { await dbl(fileRow); await sleep(1500); }
      console.log('after tree double click, tab:', await c.ev(`return [...document.querySelectorAll('[role=tab]')].some(el => el.textContent.includes('lobby-board.html'))`), '| editor shows:', await c.ev(`return (document.querySelector('.monaco-editor')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 100)`));
      await shot('4-tree');
    } else await clickIn('.quick [role=option]', '취소');
  }
  // The same file named in a project's chat (ADE mode answers the chip, Workspace.tsx): the menu must be the board's.
  const menuOf = async (detail, name) => {
    await c.ev(`window.dispatchEvent(new CustomEvent('ade:file', { detail: ${JSON.stringify(detail)} })); return 1`); await sleep(1500);
    const items = await c.ev(`return [...document.querySelectorAll('.quick [role=option]')].map(el => el.textContent.trim())`);
    await shot(name); if (items.length) await clickIn('.quick [role=option]', '취소');
    return items;
  };
  for (let i = 0; i < 5 && await has('.orch:not([hidden])'); i++) { await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {}); await sleep(1500); }
  console.log('chat chip menu (ADE mode):', JSON.stringify(await menuOf({ path: 'designs/lobby-board.html', chatId: RA }, '5-chat-menu')));
  // A full path that no runner holds (a report a runner wrote to Documents, its runner since gone): still offers the browser on the board.
  mkdirSync(OUTSIDE, { recursive: true }); writeFileSync(join(OUTSIDE, 'initial-context.html'), '<!doctype html>\n<h1>outside</h1>\n');
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])'); i++) { await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(1500); }
  console.log('board menu, full path outside every runner:', JSON.stringify(await menuOf({ path: join(OUTSIDE, 'initial-context.html'), chatId: 'gone' }, '6-outside-menu')));
} finally {
  rmSync(OUTSIDE, { recursive: true, force: true, maxRetries: 5 });
  if (project?.id) await call('chat/close', { projectId: project.id, id: RA, forget: true }).catch(() => {});
  if (project?.id) await call('project/close', { projectId: project.id, force: true }).catch(() => {});
  if (orchId) await c.ev(`localStorage.removeItem('ade.orch.seen.${orchId}'); return 1`).catch(() => {});
  for (const orch of made) await call('orch/delete', { id: orch }).catch(() => {});
  rmSync(FOLDER, { recursive: true, force: true, maxRetries: 5 });
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
process.exit(0);
