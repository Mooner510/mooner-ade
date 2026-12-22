// A plugin's panels in the workspace (plugin API v7 `ui.panels`, docs/PLUGINS.md "플러그인 패널"), with a probe plugin of four panels written for the run:
// opened from the launcher and the palette, at most one of each, laid out 2×2 by dragging a header, each running only its own script; what a panel keeps
// (ade.setState) and the layout come back after a move, a maximize and a reload; it reads the lists it declared and goes to a chat; its process answers the panel that asked; app keys work inside a frame; turned off,
// the panes stay and say why, and come back when it is on again.
// The probe plugin and its tab are removed at the end; the session is shared.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-plugin-panels.mjs   (shots in <session>/shots/plugin-panels-*.png)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, env } from './cdp.mjs';
import { S, WebSocket } from './lib.mjs';

const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const began = Date.now(), check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${Math.round((Date.now() - began) / 1000)}s ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const until = async (read, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(150); } return null; };
// A tab in the background hardly paints: a mouse move takes 5 s, a closing pane never ends and a picture is an old one. Emulated focus makes this page
// count as visible; the window itself stays where it is.
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });
const shot = async name => { await sleep(350); const { data } = await c.send('Page.captureScreenshot', { format: 'png' }); mkdirSync(join(S, 'shots'), { recursive: true }); writeFileSync(join(S, 'shots', `plugin-panels-${name}.png`), Buffer.from(data, 'base64')); };

// Every panel frame of this tab is a target of its own (OOPIF); `ade.panel` says which panel it is.
const open = [];
async function frames() {
  const mine = (() => { try { return JSON.parse(readFileSync(join(S, 'tabs.json'), 'utf8'))[process.env.VERIFY_TAB]?.targetId; } catch { return undefined; } })();
  const found = {};
  for (const target of (await (await fetch(`${e.cdp}/json/list`)).json()).filter(item => item.type === 'iframe' && item.url.includes('/plugin-page-frame.html') && (!mine || item.parentId === mine))) {
    const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    open.push(ws);
    let id = 0; const waiting = new Map();
    ws.on('message', raw => { const m = JSON.parse(raw); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
    const ev = async expr => { const m = await new Promise((resolve, reject) => { const k = ++id; waiting.set(k, resolve); setTimeout(() => reject(new Error('frame timeout')), 5000); ws.send(JSON.stringify({ id: k, method: 'Runtime.evaluate', params: { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true } })); }); if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? 'frame error'); return m.result?.result?.value; };
    const panel = await ev('return window.ade?.panel ?? null').catch(() => null);
    if (panel) found[panel] = { ev };
  }
  return found;
}
const all = count => until(async () => { const found = await frames(); return Object.keys(found).length === count && found; }, 15000);

const ID = 'panel-probe', PANELS = [['alpha', '프로젝트 판'], ['beta', '개요 판'], ['gamma', '요청 판'], ['delta', '채팅 판']];
const pluginDir = join(S, 'data', 'verify-plugins', 'plugins', ID);
const SCRIPT = id => String.raw`
(window.ran ??= []).push('${id}'); window.heard = [];
const main = document.createElement('main'); main.className = 'stack'; main.style.padding = '12px';
const title = document.createElement('strong'); title.textContent = '${id}';
const input = document.createElement('input'); input.id = 'text'; input.placeholder = '요청'; input.value = ade.state?.text ?? '';
input.oninput = () => ade.setState({ text: input.value });
const button = document.createElement('button'); button.className = 'primary'; button.textContent = '보내기'; button.onclick = () => ade.send({ ping: input.value });
main.append(title, input, button); document.body.append(main);
ade.on('message', data => window.heard.push(data));
window.changes = []; ade.on('changed', data => window.changes.push(data));`;
const HOST = `process.on('message', message => {
  if (message?.type === 'init') process.send({ type: 'ready' });
  else if (message?.type === 'page' && message.op === 'message') process.send({ type: 'page', panel: message.panel, data: { pong: message.data?.ping ?? null, panel: message.panel, project: message.projectId } });
  else if (message?.type === 'shutdown') process.exit(0);
});`;
// A change the person confirms: MoonerADE's own dialogs of this session are answered through its API until the change is done.
const grant = async (name, args) => {
  let done = false; const work = call(`verify/plugins/${name}`, { args }).finally(() => { done = true; });
  while (!done) { for (const request of (await call('verify/plugins/poll', { revision: -1 })).confirmations ?? []) await call('verify/plugins/confirm', { id: request.id, accept: true }); await sleep(100); }
  return work;
};
const reload = async () => { await c.send('Page.reload'); await sleep(1200); await c.waitFor(`!!document.querySelector('.mode-switch') && !document.querySelector('.splash')`, 60000); };
// Not the copy a closing pane leaves for its animation, which never ends in a background tab.
const PANEL = '.plugin-panel-pane:not(.pane-ghost *)', PANE = `main.app:not([hidden]) .tab-page:not([hidden]) ${PANEL}`;
const names = () => c.ev(`return [...document.querySelectorAll('${PANE} .pane-label')].map(el => el.textContent)`);
const rects = () => c.ev(`return Object.fromEntries([...document.querySelectorAll('${PANE}')].map(el => { const r = el.getBoundingClientRect(); return [el.querySelector('.pane-label').textContent, [r.left, r.top, r.width, r.height].map(Math.round)]; }))`);
const fromPalette = async text => {
  await c.ev(`document.activeElement?.blur?.(); window.focus(); return true`);
  await c.key('F1', 'F1'); await c.waitFor(`!!document.querySelector('.quick input')`);
  await c.type(`패널 열기: ${text}`); await sleep(250); await c.key('Enter', 'Enter'); await sleep(350);
};

// Every open panel of the session's projects, in any tab (a run that was cut short leaves some, and a panel is open once per project).
const closePanes = async () => { for (let i = 0; i < 12 && await c.ev(`const x = document.querySelector('${PANEL} [aria-label="pane 닫기"]'); x?.click(); return !!x`).catch(() => false); i++) await sleep(450); };

let installed = false, approved = false;
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
await sleep(1000); await closePanes();
try {
  rmSync(pluginDir, { recursive: true, force: true }); mkdirSync(join(pluginDir, 'ui'), { recursive: true });
  writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({ id: ID, name: '패널 검증', version: '0.1.0', apiVersion: 7, main: 'host.js', ui: { panels: PANELS.map(([id, name]) => ({ id, name, entry: `ui/${id}.js` })) }, read: ['chats'] }));
  writeFileSync(join(pluginDir, 'host.js'), HOST);
  for (const [id] of PANELS) writeFileSync(join(pluginDir, 'ui', `${id}.js`), SCRIPT(id));
  installed = true;
  await call('verify/plugins/rescan');
  if (!(await call('verify/plugins/state')).enabled) await grant('setEnabled', [true]);
  await grant('approve', [ID]); approved = true;
  check('approved, it offers its panels', (await until(async () => { const now = (await call('verify/plugins/state')).plugins.find(item => item.id === ID); return now?.state === 'running' && now; }))?.panels?.length, 4);
  await reload();
  await c.ev(`document.querySelector('.mode-switch [aria-label="ADE"]')?.click(); return true`);

  // ---- opened from the launcher, then beside it from the palette; asked again, the open one is shown ----
  await c.waitFor(`!!document.querySelector('main.app:not([hidden]) [aria-label="새 탭 종류 선택"]')`, 20000);
  await c.ev(`document.querySelector('main.app:not([hidden]) [aria-label="새 탭 종류 선택"]').click(); return true`);
  await c.waitFor(`[...document.querySelectorAll('.launcher-menu-item')].some(el => el.textContent.includes('프로젝트 판'))`);
  await shot('launcher');
  await c.ev(`[...document.querySelectorAll('.launcher-menu-item')].find(el => el.textContent.includes('프로젝트 판')).click(); return true`);
  check('the launcher opens a panel in a tab', await until(async () => { const list = await names(); return list.length && list; }), ['프로젝트 판']);
  for (const [, name] of PANELS.slice(1)) await fromPalette(name);
  await fromPalette('개요 판');
  check('the palette opens the others beside it, each once', (await names()).sort(), PANELS.map(([, name]) => name).sort());
  let frame = await all(4);
  if (!frame) console.log('frames:', JSON.stringify([Object.keys(await frames()), await c.ev(`return [...document.querySelectorAll('.plugin-frame, .plugin-frame-note')].map(el => el.className + (el.dataset.ready ?? '') + el.textContent)`)]));
  check('every panel draws', Object.keys(frame ?? {}).sort(), ['alpha', 'beta', 'delta', 'gamma']);
  check('each runs only its own script', await Promise.all(['alpha', 'beta', 'gamma', 'delta'].map(id => frame[id].ev('return window.ran'))), [['alpha'], ['beta'], ['gamma'], ['delta']]);
  await shot('row');

  // ---- moved by the header, with what was typed kept ----
  await frame.gamma.ev(`const input = document.querySelector('#text'); input.value = '쓰던 요청'; input.dispatchEvent(new Event('input')); return true`);
  await sleep(100);
  const move = async (from, to) => { const at = await rects(), [x, y] = at[from], [l, t, w, h] = at[to]; await c.drag(x + 90, y + 14, l + w / 2, t + h * .9); await sleep(700); };
  await move('요청 판', '프로젝트 판'); await move('채팅 판', '개요 판');
  const placed = await rects();
  const below = (a, b) => Math.abs(placed[a][0] - placed[b][0]) < 4 && placed[a][1] > placed[b][1] + 40;
  check('dragged under the others: 2×2', [below('요청 판', '프로젝트 판'), below('채팅 판', '개요 판')], [true, true]);
  frame = await all(4);
  check('a moved panel gets back what it kept', await until(() => frame.gamma.ev(`return document.querySelector('#text')?.value || null`)), '쓰던 요청');
  await shot('grid');

  // ---- its process, app keys inside a frame ----
  const project = await frame.gamma.ev('return ade.projectId');
  await frame.gamma.ev(`document.querySelector('button').click(); return true`);
  check('the process answers the panel that asked', await until(() => frame.gamma.ev('return window.heard[0] ?? null')), { pong: '쓰던 요청', panel: 'gamma', project });
  check('and no other', await frame.alpha.ev('return window.heard.length'), 0);
  const [bx, by, bw, bh] = placed['개요 판'];
  await c.click(bx + bw / 2, by + bh - 20); await sleep(250);
  check('a click in a frame makes its pane the focused one', await c.ev(`return document.querySelector('${PANE}.focused .pane-label')?.textContent`), '개요 판');
  await c.key('F1', 'F1');
  check('the palette key works inside a frame', await until(() => c.ev(`return document.querySelector('.quick input') ? true : null`), 3000), true);
  await c.key('Escape', 'Escape'); await sleep(200);

  // ---- the lists it declared, and going to a chat ----
  const chats = await frame.beta.ev(`return await ade.read('chats')`);
  check('it reads the open chats, only the named fields', chats.length > 0 && Object.keys(chats[0]).sort(), ['agent', 'cwd', 'id', 'projectId', 'status', 'title']);
  check('a list it did not declare is refused', await frame.beta.ev(`try { await ade.read('projects'); return 'read'; } catch (error) { return error.code; }`), 'FORBIDDEN');
  const mineNow = chats.filter(item => item.projectId === project);
  const madeId = crypto.randomUUID(); await call('chat/open', { projectId: project, id: madeId, agent: 'claude' });
  check('a chat that opens is told to the panels', await until(() => frame.beta.ev(`return window.changes.some(item => item.read === 'chats') && (await ade.read('chats')).some(item => item.id === '${madeId}') || null`)), true);
  await call('chat/close', { projectId: project, id: madeId, forget: true });
  check('and one that closes', await until(() => frame.beta.ev(`return !(await ade.read('chats')).some(item => item.id === '${madeId}') || null`)), true);
  const paned = await c.ev(`return [...document.querySelectorAll('main.app:not([hidden]) .pane-content[data-pane-id]')].map(el => el.dataset.paneId)`), goal = mineNow.find(item => paned.includes(item.id));
  if (goal) {
    const tab = await c.ev(`return document.querySelector('.folder-tab.active')?.textContent ?? ''`);
    await c.click(bx + bw / 2, by + bh - 20); await sleep(200);
    await frame.beta.ev(`ade.open('chat', '${goal.id}'); return true`);
    check('ade.open goes to the chat', await until(() => c.ev(`const el = document.querySelector('.pane-content[data-pane-id="${goal.id}"]'); return el && el.offsetParent ? true : null`)), true);
    await fromPalette('개요 판');
    check('and the palette back to the panels', (await names()).length, 4);
  } else console.log('SKIP ade.open (no chat with a pane in this project)');

  // ---- a divider dragged over a frame ----
  const dragAt = await rects(), left = dragAt['프로젝트 판'];
  await c.drag(left[0] + left[2] + 3, left[1] + 60, left[0] + left[2] + 120, left[1] + 60); await sleep(300);
  check('a divider can be dragged over a frame', (await rects())['프로젝트 판'][2] > left[2] + 60);

  // ---- a reload ----
  await sleep(900); const wide = await rects();
  await reload(); frame = await all(4);
  check('the layout comes back after a reload', Object.keys(await rects()).sort(), Object.keys(wide).sort());
  const back = await rects(); check('in the same places', Object.keys(wide).every(name => back[name]?.every((value, i) => Math.abs(value - wide[name][i]) < 4)));
  check('and so does what the panel kept', await until(() => frame?.gamma.ev(`return document.querySelector('#text')?.value || null`)), '쓰던 요청');

  // ---- narrow, light ----
  await c.send('Emulation.setDeviceMetricsOverride', { width: 820, height: 640, deviceScaleFactor: 0, mobile: false }); await sleep(400); await shot('narrow'); await c.send('Emulation.clearDeviceMetricsOverride');

  // ---- maximized and back (its frame loads again, what it kept stays) ----
  await c.ev(`[...document.querySelectorAll('${PANE}')].find(el => el.textContent.includes('요청 판')).querySelector('[aria-label="최대화"]').click(); return true`);
  check('a panel can be maximized', await until(async () => { const list = await names(); return list.length === 1 && list; }), ['요청 판']);
  await sleep(600); await shot('zoomed');
  await c.ev(`document.querySelector('${PANE} [aria-label="원래 크기로"]').click(); return true`);
  check('and put back', await until(async () => (await names()).length === 4 || null), true);

  // ---- off and on ----
  await grant('revoke', [ID]); approved = false;
  check('turned off, the panes stay and say why', await until(() => c.ev(`const list = [...document.querySelectorAll('${PANE} .plugin-frame-note')]; return list.length === 4 && list[0].textContent.includes('꺼져 있거나 없습니다') || null`)), true);
  await shot('off');
  await grant('approve', [ID]); approved = true;
  check('on again, they draw', Object.keys(await all(4) ?? {}).length, 4);
} finally {
  await closePanes();
  for (const ws of open) ws.close();
  if (approved) await grant('revoke', [ID]).catch(() => {});
  if (installed) { rmSync(pluginDir, { recursive: true, force: true }); await call('verify/plugins/rescan').catch(() => {}); }
  await sleep(600);
}
const failed = results.filter(ok => !ok).length;
if (c.problems.length) console.log('console:', [...new Set(c.problems)].slice(0, 5).join('\n'));
console.log(`${results.length - failed}/${results.length} passed`);
c.close?.();
process.exit(failed ? 1 : 0);
