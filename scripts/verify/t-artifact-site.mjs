// An artifact page opened on a real server (docs/SCHEDULER.md "산출물" 화면 서버): a zip whose page draws itself with a script (main.html + app.js) shows its
// drawing instead of staying blank, a lone html file does too, and the server goes away when the preview is closed. A Command that makes the files is
// seeded and deleted at the end; the files are in a temp folder.
// Needs the shared session. Usage: VERIFY_TAB=<name> node scripts/verify/t-artifact-site.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const press = (selector, label) => c.ev(`const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${JSON.stringify(label ?? '')} === '' || e.textContent.includes(${JSON.stringify(label ?? '')})); if (!e) throw new Error('no ' + ${JSON.stringify(selector)}); e.click(); return true`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
// What a frame of the page draws, read from an isolated world of that frame (the page is another origin, so the window cannot read it).
async function frameText(url) {
  const { frameTree } = await c.send('Page.getFrameTree');
  const walk = node => [node, ...(node.childFrames ?? []).flatMap(walk)];
  const frame = walk(frameTree).find(item => item.frame.url.startsWith(url.split('/').slice(0, 3).join('/')));
  if (!frame) return null;
  const { executionContextId } = await c.send('Page.createIsolatedWorld', { frameId: frame.frame.id, worldName: 'verify' });
  const out = await c.send('Runtime.evaluate', { contextId: executionContextId, expression: 'document.body ? document.body.innerText : ""', returnByValue: true });
  return out.result.value;
}
const alive = url => fetch(url, { signal: AbortSignal.timeout(2000) }).then(r => r.status, () => 0);
const stamp = Date.now().toString(36), name = `검증 화면 서버 ${stamp}`, dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-site-')));
const page = '<!doctype html><meta charset=utf-8><body style="background:#fff;color:#000;font:24px sans-serif"><div id=root>로딩 전</div><script src="app.js"></script>';
fs.mkdirSync(path.join(dir, 'bundle', 'UI개발'), { recursive: true });
fs.writeFileSync(path.join(dir, 'bundle', 'UI개발', 'main.html'), page); // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- dir is this script's own mkdtemp folder, the page is a fixed test string
fs.writeFileSync(path.join(dir, 'bundle', 'UI개발', 'app.js'), "document.getElementById('root').textContent = '스크립트로 그려짐';");
fs.writeFileSync(path.join(dir, 'solo.html'), page.replace('로딩 전', '단독 로딩 전')); // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- dir is this script's own mkdtemp folder, the page is a fixed test string
fs.writeFileSync(path.join(dir, 'app.js'), "document.getElementById('root').textContent = '단독 스크립트로 그려짐';");
execFileSync('zip', ['-qr', path.join(dir, 'bundle.zip'), 'UI개발'], { cwd: path.join(dir, 'bundle') });
const made = await call('sched/workflow/upsert', { workflow: { name, scope: { type: 'global' }, settings: { concurrent: true }, nodes: [{ id: 'start', type: 'start', x: 0, y: 0 }, { id: 's', type: 'shell', name: 'make', script: 'echo ADE_ARTIFACT: bundle.zip\necho ADE_ARTIFACT: solo.html', cwd: dir, x: 220, y: 0 }, { id: 'end', type: 'finish', status: 'success', x: 440, y: 0 }], edges: [{ id: 'e1', from: 'start', to: 's' }, { id: 'e2', from: 's', to: 'end' }] } });
if (!made?.workflow) throw new Error(JSON.stringify(made));
const id = made.workflow.id, appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
try {
  await call('sched/run', { id });
  let done = null;
  for (let i = 0; i < 60 && !done; i++) { await sleep(300); done = (await call('sched/runs', { id })).runs?.find(run => run.status !== 'running' && run.artifacts); }
  check('S1 the run kept the zip and the page', done?.artifacts?.map(item => item.name), ['bundle.zip', 'solo.html']);
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
  await press('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await press('.projects-head button', '펼치기'); await sleep(300); }
  await waitFor(`[...document.querySelectorAll('.sched-list-name')].some(e => e.textContent === ${JSON.stringify(name)})`);
  await c.ev(`[...document.querySelectorAll('.sched-list-row')].find(e => e.title.startsWith(${JSON.stringify(name)})).click(); return true`);
  await press('.sched-tabs [role=tab]', '기록');
  await waitFor(`document.querySelector('.sched-runs li button')`);
  await press('.sched-runs li button');
  check('S2 the artifacts are listed', await waitFor(`document.querySelectorAll('.sched-artifacts li').length === 2`));

  // ---- a zip: its page is on a server, the script has drawn ----
  await press('.sched-artifacts li button', 'bundle.zip');
  check('S3 the zip lists its files with a button for the page', await waitFor(`document.querySelector('.sched-zip .set-btn.primary')`));
  await press('.sched-zip .set-btn.primary');
  check('S4 the page is a frame on a real address', await waitFor(`/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/UI/.test(document.querySelector('.sched-page-stage iframe')?.getAttribute('src') ?? '')`));
  const zipUrl = await c.ev(`return document.querySelector('.sched-page-stage iframe').getAttribute('src')`);
  check('S5 the script drew the page (it would stay blank without a server)', await (async () => { for (let i = 0; i < 30; i++) { if ((await frameText(zipUrl))?.includes('스크립트로 그려짐')) return true; await sleep(200); } return false; })());
  await c.shot('artifact-site-zip');
  check('S6 the server answers while the preview is open', await alive(zipUrl), 200);
  // ---- back to the file list: the server goes away ----
  await press('.sched-art-crumb .set-btn');
  check('S7 closing the preview takes the server down', await (async () => { for (let i = 0; i < 20; i++) { if (await alive(zipUrl) === 0) return true; await sleep(200); } return false; })());

  // ---- a lone html file ----
  await press('.sched-artifacts li button', 'solo.html');
  check('S8 a lone page is a frame on a real address too', await waitFor(`/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/solo\\.html$/.test(document.querySelector('.sched-page-stage iframe')?.getAttribute('src') ?? '')`));
  const soloUrl = await c.ev(`return document.querySelector('.sched-page-stage iframe').getAttribute('src')`);
  check('S9 its script drew it', await (async () => { for (let i = 0; i < 30; i++) { if ((await frameText(soloUrl))?.includes('단독 스크립트로 그려짐')) return true; await sleep(200); } return false; })());
  await press('.sched-artifacts li button', 'solo.html'); // the same row again closes the preview
  check('S10 closing it (the row again) takes its server down', await (async () => { for (let i = 0; i < 20; i++) { if (await alive(soloUrl) === 0) return true; await sleep(200); } return false; })());
  check('S11 the window raised no error', c.problems.filter(item => !/favicon/.test(item)), []);
} finally {
  await call('sched/workflow/delete', { id }).catch(() => {});
  await call('settings/set', { settings: { appMode } }).catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`${results.filter(Boolean).length}/${results.length} PASS`);
c.close();
process.exit(results.every(Boolean) ? 0 : 1);
