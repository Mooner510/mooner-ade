// Inline plugins (docs/SCHEDULER.md "인라인 플러그인"): making one in the editor (the example, the live preview of a bar and a panel), a page that
// lists Commands and hears their state, a run refused without a click and done with one, placing it on the top bar and the board, a change to its
// file made outside ADE showing at once, and deleting it (its spots go with it). It deletes what it made at the end.
// The page runs in a sandboxed frame of its own process: what it shows is read through that frame's own CDP target.
// Needs the shared session. Usage: VERIFY_TAB=<name> node scripts/verify/t-scheduler-inline.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);

// ---- reading inside the frames: each sandboxed frame is an iframe target whose parent is this tab ----
const e = env(), S = join(e.temp);
const myTab = (() => { try { return JSON.parse(readFileSync(join(S, 'tabs.json'), 'utf8'))[process.env.VERIFY_TAB]?.targetId; } catch { return undefined; } })();
async function inFrames(expr) {
  const list = await (await fetch(`${e.cdp}/json/list`)).json();
  const frames = list.filter(item => item.type === 'iframe' && item.url.includes('/ade-ui-frame.html') && (!myTab || item.parentId === myTab));
  const out = [];
  for (const frame of frames) {
    const ws = new WebSocket(frame.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    const value = await new Promise(resolve => {
      ws.addEventListener('message', event => { const m = JSON.parse(event.data); if (m.id === 1) resolve(m.result?.result?.value ?? null); });
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(() => { ${expr} })()`, returnByValue: true } }));
      setTimeout(() => resolve(null), 3000);
    });
    ws.close();
    out.push(value);
  }
  return out;
}
const framesFor = async (expr, test, ms = 8000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { last = await inFrames(expr); if (test(last)) return last; await sleep(200); } return last; };

const tag = `인라인 ${Date.now().toString(36)}`, A = `${tag} 빌드`, PAGE = `${tag} 화면`;
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
const a = (await call('sched/command/upsert', { command: { kind: 'shell', name: A, shell: { source: 'inline', script: 'printf inline-ok' }, once: { concurrent: true } } })).command;
const html = `<title>t</title>
<div class="row"><button id="go">실행</button><span id="st">-</span><span id="n"></span></div>
<script>
const A = ${JSON.stringify(a.id)};
ade.subscribe(list => { const c = list.find(x => x.id === A); document.getElementById('st').textContent = c ? (c.running ? 'running' : c.last ? c.last.status : 'idle') : 'missing'; document.getElementById('n').textContent = ' n=' + list.length; });
document.getElementById('go').onclick = () => ade.run(A).then(r => { document.body.dataset.ran = r.id; }, e => { document.body.dataset.err = e.message; });
ade.run(A).then(() => { document.body.dataset.auto = 'ran'; }, e => { document.body.dataset.auto = 'refused: ' + e.message; });
ade.runs(A).then(rs => { document.body.dataset.runs = String(rs.length); });
</script>`;
let made = null;
try {
  await sleep(800);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await c.clickSel('.projects-head button', '펼치기'); await sleep(300); }
  await c.clickSel('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  await c.clickSel('.sched-list-all');
  await waitFor(`[...document.querySelectorAll('.sched-overview-head button')].some(b => b.textContent.includes('새 인라인 플러그인'))`);

  // ---- the editor ----
  await c.clickSel('.sched-overview-head button', '새 인라인 플러그인');
  check('E1 a new one starts from the example', await waitFor(`document.querySelector('dialog.inline-modal textarea')?.value.includes('ade.subscribe')`));
  check('E2 the preview shows it in a bar and in a panel', await waitFor(`document.querySelectorAll('dialog.inline-modal iframe.inline-frame').length === 2`));
  await c.clickSel('dialog.inline-modal input[aria-label="이름"]'); await c.type(PAGE);
  await c.ev(`const box = document.querySelector('dialog.inline-modal textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(html)}); box.dispatchEvent(new Event('input', { bubbles: true })); return true`);
  // Only the frames of this page (#st): other inline plugins can be on the board behind the dialog.
  const mine = list => (list ?? []).filter(Boolean);
  const preview = mine(await framesFor(`return document.getElementById('st') ? [document.getElementById('st').textContent, document.body.dataset.auto ?? ''] : null`, list => mine(list).length >= 2 && mine(list).every(item => item[0] === 'idle' && item[1].startsWith('refused'))));
  check('E3 the preview runs the page as typed: it sees the Command, and a run without a click is refused', preview.length >= 2 && preview.every(item => item?.[0] === 'idle' && /버튼을 눌러야/.test(item[1])));
  await c.shot('inline-1-editor');
  await c.clickSel('dialog.inline-modal .wf-head button.primary', '저장');
  check('E4 saved: its page opens', await waitFor(`!document.querySelector('dialog.inline-modal') && document.querySelector('.sched-detail-title h2')?.textContent === ${JSON.stringify(PAGE)}`));
  made = (await call('sched/inline/list')).inline.find(item => item.name === PAGE);
  check('E5 kept as a file with the page as written', readFileSync(join(e.data, 'scheduler', 'inline', `${made?.id}.html`), 'utf8') === html);

  // ---- a click in the page runs the Command; the page hears it end ----
  const seen = await framesFor(`return document.getElementById('st')?.textContent`, list => list.includes('idle'));
  check('R0 its page lists the Command', seen.includes('idle'));
  const rect = await c.ev(`const r = document.querySelector('.inline-detail-frame iframe').getBoundingClientRect(); return [r.x, r.y]`);
  const inner = (await inFrames(`const r = document.getElementById('go').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`)).find(Boolean);
  await c.click(rect[0] + inner[0], rect[1] + inner[1]);
  const after = await framesFor(`return [document.getElementById('st')?.textContent, document.body.dataset.ran ?? '', document.body.dataset.err ?? '']`, list => list.some(item => item?.[0] === 'done' && item[1]), 10000);
  check('R1 a click in the page runs it, and the page shows it done', after.some(item => item?.[0] === 'done' && item[1] && !item[2]));
  const runs = (await call('sched/runs', { id: a.id })).runs;
  check('R2 exactly one run: the click, not the script on its own', [runs.length, runs[0]?.status], [1, 'done']);
  await c.shot('inline-2-ran');

  // ---- placed on the board and the top bar ----
  await c.clickSel('.quick-places button', '버튼 보드');
  await c.clickSel('.quick-places button', '상단 바');
  check('P1 its spots are saved', await waitFor(`[...document.querySelectorAll('.quick-places button[aria-pressed=true]')].length === 2`));
  await c.clickSel('.sched-detail-head button[aria-label="모든 Command"]');
  check('P2 the board shows it as a tile with its page', await waitFor(`document.querySelector('.quick-board .quick-tile[data-inline] iframe.inline-panel')`));
  await sleep(800);
  await c.shot('inline-3-board');
  await c.clickSel('.mode-switch [role=tab][aria-label="ADE"]');
  check('P3 the top bar shows it, sized to what it shows', await waitFor(`(() => { const f = document.querySelector('.quick-top .quick-inline iframe.inline-bar'); const w = f?.getBoundingClientRect().width ?? 0; return w > 40 && w < 360; })()`));
  await c.shot('inline-4-topbar');

  // ---- an edit made outside ADE shows at once ----
  writeFileSync(join(e.data, 'scheduler', 'inline', `${made.id}.html`), html.replace('<span id="st">-</span>', '<span id="st">-</span><b id="v2">밖에서 고침</b>'));
  const edited = await framesFor(`return document.getElementById('v2')?.textContent ?? ''`, list => list.some(text => text === '밖에서 고침'));
  check('X1 a change to its file outside ADE reaches the frame without a reload', edited.some(text => text === '밖에서 고침'));
  await c.shot('inline-5-edited');

  // ---- deleting it takes its spots ----
  await call('sched/inline/delete', { id: made.id });
  check('D1 deleted: gone from the bar and from the buttons list', await waitFor(`!document.querySelector('.quick-inline')`) && !(await call('sched/placements')).placements.some(item => item.ref === made.id));
  made = null;
  console.log('problems:', c.problems.length ? c.problems.join('\n') : 'none');
  check('Z1 no page errors', c.problems.filter(item => !/favicon/.test(item)).length, 0);
} finally {
  if (made) await call('sched/inline/delete', { id: made.id }).catch(() => {});
  for (const item of ((await call('sched/inline/list')).inline ?? []).filter(entry => entry.name.startsWith(tag))) await call('sched/inline/delete', { id: item.id });
  await call('sched/command/delete', { id: a.id });
  await call('settings/patch', { settings: { appMode } }).catch(() => {});
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
