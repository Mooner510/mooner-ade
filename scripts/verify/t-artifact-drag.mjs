// A run's file in the scheduler's list can be dragged out of the window as a real file (into a browser's upload box, a mail window, the Finder).
// The window only asks the desktop app (`adeDesktop.startDrag`, preload); the native drag and the path check are in the desktop app (tests/drag-out.test.mjs).
// Here: without the desktop bridge (a plain browser, a phone) the rows stay plain buttons; with it a file row is draggable with a grip and a hint, a folder
// is not, and the dragstart hands the file's real path to the bridge and cancels the DOM drag. A Command that makes the files is seeded and deleted at the end.
// Usage: VERIFY_OUT=<세션> node scripts/verify/t-artifact-drag.mjs   (or VERIFY_TAB=<name> on the shared session)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const press = (selector, label) => c.ev(`const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${JSON.stringify(label ?? '')} === '' || e.textContent.includes(${JSON.stringify(label ?? '')})); if (!e) return false; e.click(); return true`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const rows = () => c.ev(`return [...document.querySelectorAll('.sched-artifacts li button')].map(b => ({ name: b.querySelector('span:not(.icon)')?.textContent, draggable: b.getAttribute('draggable'), grip: b.querySelectorAll('.icon').length, title: b.title }))`);
const stamp = Date.now().toString(36), name = `검증 드래그 아웃 ${stamp}`, dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-drag-')));
fs.mkdirSync(path.join(dir, 'bundle', 'UI개발'), { recursive: true });
fs.writeFileSync(path.join(dir, 'bundle', 'UI개발', 'main.html'), '<!doctype html><meta charset=utf-8><body>드래그 시험');
execFileSync('zip', ['-qr', path.join(dir, '[12월16일]와다다원정대_UI개발.zip'), 'UI개발'], { cwd: path.join(dir, 'bundle') });
fs.writeFileSync(path.join(dir, '미리보기.html'), '<!doctype html><meta charset=utf-8><body>미리보기');
fs.mkdirSync(path.join(dir, '폴더산출물'));
const zipPath = path.join(dir, '[12월16일]와다다원정대_UI개발.zip');
const made = await call('sched/workflow/upsert', { workflow: { name, scope: { type: 'global' }, settings: { concurrent: true }, nodes: [{ id: 'start', type: 'start', x: 0, y: 0 }, { id: 's', type: 'shell', name: 'make', script: 'echo ADE_ARTIFACT: 미리보기.html\necho "ADE_ARTIFACT: [12월16일]와다다원정대_UI개발.zip"\necho ADE_ARTIFACT: 폴더산출물', cwd: dir, x: 220, y: 0 }, { id: 'end', type: 'finish', status: 'success', x: 440, y: 0 }], edges: [{ id: 'e1', from: 'start', to: 's' }, { id: 'e2', from: 's', to: 'end' }] } });
if (!made?.workflow) throw new Error(JSON.stringify(made));
const id = made.workflow.id, appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
const openRun = async () => {
  await c.ev(`[...document.querySelectorAll('.sched-list-row')].find(e => e.title.startsWith(${JSON.stringify(name)})).click(); return true`);
  await press('.sched-tabs [role=tab]', '기록');
  await waitFor(`document.querySelector('.sched-runs li button')`);
  await press('.sched-runs li button');
  return waitFor(`document.querySelectorAll('.sched-artifacts li').length === 3`);
};
try {
  await c.ev(`delete window.adeDesktop; return true`); // a stub left by an earlier run of this script is not the plain browser
  await call('sched/run', { id });
  let done = null;
  for (let i = 0; i < 60 && !done; i++) { await sleep(300); done = (await call('sched/runs', { id })).runs?.find(run => run.status !== 'running' && run.artifacts); }
  check('D1 the run kept the page, the zip and the folder', done?.artifacts?.map(item => item.kind), ['html', 'zip', 'dir']);
  // A fresh session starts with its welcome screens and no project (the add-project screen, which still has the scheduler button): skip, then open the scheduler.
  for (let i = 0; i < 6 && await c.ev(`return !document.querySelector('.mode-switch') && ![...document.querySelectorAll('button')].some(b => b.textContent.includes('스케줄러'))`); i++) { await press('button', '건너뛰기'); await sleep(600); }
  if (!await press('.mode-switch [role=tab][aria-label="스케줄러"]')) await press('button', '스케줄러');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await press('.projects-head button', '펼치기'); await sleep(300); }
  await waitFor(`[...document.querySelectorAll('.sched-list-name')].some(e => e.textContent === ${JSON.stringify(name)})`);

  // ---- a plain browser: no desktop bridge, nothing is draggable ----
  check('D2 the list opens', await openRun());
  const plain = await rows();
  check('D3 without the desktop bridge no row is draggable and none has a grip', plain.map(row => [row.draggable, row.grip]), [[null, 1], [null, 1], [null, 1]]);

  // ---- the desktop app: the bridge exists (preload `startDrag`) ----
  await c.ev(`window.__drags = []; window.adeDesktop = { startDrag: file => window.__drags.push(file) }; return true`);
  // A click on a row draws the list again (the bridge is looked up when it draws): it opens the page's preview, as it always did.
  await press('.sched-artifacts li button', '미리보기.html');
  check('D4 a click still opens the preview, and the list draws again', await waitFor(`document.querySelector('.sched-art-preview')`));
  await c.shot('artifact-drag-list');
  const desktop = await rows();
  check('D5 the page and the zip are draggable with a grip and a hint', desktop.filter(row => row.draggable === 'true' && row.grip === 2 && /끌어서/.test(row.title)).map(row => row.name), ['미리보기.html', '[12월16일]와다다원정대_UI개발.zip']);
  check('D6 the folder is not draggable', desktop.find(row => row.name === '폴더산출물')?.draggable, null);

  // ---- dragstart: the real path goes to the bridge and the DOM drag is cancelled ----
  const result = await c.ev(`const button = [...document.querySelectorAll('.sched-artifacts li button')].find(b => b.textContent.includes('와다다원정대'));
    const event = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
    button.dispatchEvent(event);
    const folder = [...document.querySelectorAll('.sched-artifacts li button')].find(b => b.textContent.includes('폴더산출물'));
    const folderEvent = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
    folder.dispatchEvent(folderEvent);
    return { drags: window.__drags, prevented: event.defaultPrevented, folderPrevented: folderEvent.defaultPrevented }`);
  check('D7 dragstart hands the zip\'s real path to the desktop app, once', result.drags, [zipPath]);
  check('D8 and cancels the DOM drag (the system file drag takes over)', result.prevented, true);
  check('D9 a folder starts nothing', result.folderPrevented === false && result.drags.length === 1, true);
  check('D10 the window raised no error', c.problems.filter(item => !/favicon/.test(item)), []);
} finally {
  await c.ev(`delete window.adeDesktop; return true`).catch(() => {});
  await call('sched/workflow/delete', { id }).catch(() => {});
  await call('settings/set', { settings: { appMode } }).catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`${results.filter(Boolean).length}/${results.length} PASS`);
c.close();
process.exit(results.every(Boolean) ? 0 : 1);
