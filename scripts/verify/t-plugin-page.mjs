// A plugin's page in the scheduler (plugin API v6 `ui.page` + `scheduler`, docs/PLUGINS.md "플러그인 페이지"), with a probe plugin written for the run:
// the sidebar gains 화면, the page draws in its sandboxed frame, makes the DB it declared and saves a record there (the sidebar's DB list follows),
// runs its declared workflow with an input, is refused what it did not declare, talks to its own process both ways, hears a change of its data,
// and a draft run waits on ADE's own dialog (cancelled here: nothing is sent). Turned off, the page goes away.
// The probe plugin, its DBs and workflow are removed at the end; the session is shared.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-plugin-page.mjs   (shots in <session>/shots/plugin-page-*.png)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, env } from './cdp.mjs';
import { S, WebSocket } from './lib.mjs';

const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const shot = async name => { const { data } = await c.send('Page.captureScreenshot', { format: 'png' }); mkdirSync(join(S, 'shots'), { recursive: true }); writeFileSync(join(S, 'shots', `plugin-page-${name}.png`), Buffer.from(data, 'base64')); };

// The page's frame is sandboxed, so it runs as its own target (OOPIF): attached to directly.
async function pageFrame() {
  const tabs = (() => { try { return JSON.parse(readFileSync(join(S, 'tabs.json'), 'utf8')); } catch { return {}; } })();
  const mine = tabs[process.env.VERIFY_TAB]?.targetId;
  const list = await (await fetch(`${e.cdp}/json/list`)).json();
  const target = list.find(item => item.type === 'iframe' && item.url.includes('/plugin-page-frame.html') && (!mine || item.parentId === mine));
  if (!target) return null;
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let id = 0; const waiting = new Map();
  ws.on('message', raw => { const m = JSON.parse(raw); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
  const send = (method, params = {}) => new Promise(resolve => { const k = ++id; waiting.set(k, resolve); ws.send(JSON.stringify({ id: k, method, params })); });
  const ev = async expr => { const m = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true }); if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.text); return m.result?.result?.value; };
  return { ev, close: () => ws.close() };
}

const ID = 'page-probe', TABLE = '검증 표', ISSUES = '검증 일감', FLOW = '검증 입력';
const pluginDir = join(S, 'data', 'verify-plugins', 'plugins', ID);
const PAGE = String.raw`
const out = document.createElement('main'); out.className = 'stack'; document.body.append(out);
const state = { said: '', heard: [], changes: 0, error: '' };
window.probe = state;
async function table() {
  const { dbs } = await ade.sched('sched/db/list');
  return dbs.find(db => db.name === '${TABLE}') ?? (await ade.sched('sched/db/create', { db: { template: 'table', name: '${TABLE}', fields: [{ id: 'kind', name: '종류', type: 'select', options: ['메일', 'Jira'] }, { id: 'done', name: '끝남', type: 'bool' }] } })).db;
}
async function draw() {
  const db = await table();
  const { issues } = await ade.sched('sched/issue/find', { db: db.id });
  out.innerHTML = '<h1>할 일 모음</h1><div class="row"><input id="title" placeholder="할 일"><select id="kind"><option>메일</option><option>Jira</option></select><button class="primary" id="add">더하기</button></div>'
    + '<div class="card"><table><thead><tr><th>할 일</th><th>종류</th><th>끝남</th></tr></thead><tbody>' + issues.map(item => '<tr data-id="' + item.id + '"><td>' + item.title + '</td><td><span class="badge">' + (item.fields.kind ?? '') + '</span></td><td>' + (item.fields.done ? '<span class="ok">예</span>' : '<span class="muted">아니오</span>') + '</td></tr>').join('') + '</tbody></table></div>'
    + '<div class="row"><button id="run">초안 만들기 실행</button><button id="ping">플러그인에 묻기</button><span id="said" class="muted"></span></div>';
  out.querySelector('#add').onclick = async () => { await ade.sched('sched/issue/save', { db: db.id, issue: { title: out.querySelector('#title').value, fields: { kind: out.querySelector('#kind').value } } }); };
  out.querySelector('#run').onclick = async () => { const done = await ade.run('${FLOW}', { say: '그대로 진행' }, { wait: 20 }); state.said = done.output?.text ?? ''; out.querySelector('#said').textContent = '실행: ' + (done.run?.status ?? ''); };
  out.querySelector('#ping').onclick = () => ade.send({ ping: issues.length });
  state.rows = issues.length; state.db = db.id;
}
ade.on('message', data => { state.heard.push(data); const el = document.querySelector('#said'); if (el) el.textContent = '플러그인: ' + JSON.stringify(data); });
ade.on('changed', () => { state.changes++; draw().catch(error => { state.error = error.message; }); });
draw().catch(error => { state.error = error.message; out.textContent = error.message; });
`;
const HOST = `process.on('message', message => {
  if (message?.type === 'init') process.send({ type: 'ready' });
  else if (message?.type === 'page' && message.op === 'message') process.send({ type: 'page', data: { pong: message.data?.ping ?? null, at: 'host' } });
  else if (message?.type === 'shutdown') process.exit(0);
});`;

const answer = async (count = 30) => { for (let i = 0; i < count; i++) { for (const request of (await call('verify/plugins/poll', { revision: -1 })).confirmations ?? []) await call('verify/plugins/confirm', { id: request.id, accept: true }); await sleep(150); } };
let installed = false, approved = false, flowId = '', frame = null;
const before = await c.ev(`return [localStorage.getItem('ade-sched-selected')]`);
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
try {
  // ---- the probe plugin: written into the session's plugin folder, approved and on ----
  rmSync(pluginDir, { recursive: true, force: true });
  mkdirSync(join(pluginDir, 'ui'), { recursive: true });
  writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({ id: ID, name: '페이지 검증', version: '0.1.0', apiVersion: 6, main: 'host.js', ui: { page: { entry: 'ui/page.js', name: '할 일 모음' } }, scheduler: { dbs: [TABLE, ISSUES], workflows: [FLOW] } }));
  writeFileSync(join(pluginDir, 'host.js'), HOST);
  writeFileSync(join(pluginDir, 'ui', 'page.js'), PAGE);
  installed = true;
  await call('verify/plugins/rescan');
  if (!(await call('verify/plugins/state')).enabled) { const on = call('verify/plugins/setEnabled', { args: [true] }); await answer(10); await on; }
  const row = await until(async () => (await call('verify/plugins/state')).plugins?.find(item => item.id === ID));
  check('the probe plugin is listed as new', row?.state, 'new');
  { const grant = call('verify/plugins/approve', { args: [ID] }); await answer(10); await grant; approved = true; }
  const ready = await until(async () => { const now = (await call('verify/plugins/state')).plugins.find(item => item.id === ID); return now?.state === 'running' && now; });
  check('approved, it runs and offers its page', ready?.page, { name: '할 일 모음' });
  // The session's own approval dialogs (answered above through the API) leave the window only at its next poll: a reload, so the shots show the page.
  await c.send('Page.reload'); await sleep(1500); await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
  // The workflow it declared: made here by the person (a plugin may not make one).
  flowId = (await call('sched/workflow/upsert', { workflow: { name: FLOW, scope: { type: 'global' }, nodes: [{ id: 's', type: 'start' }, { id: 'sh', type: 'shell', name: 'sh', script: 'printf "%s" "$ADE_INPUT"' }], edges: [{ from: 's', to: 'sh' }] } })).workflow?.id ?? '';
  check('the declared workflow exists', Boolean(flowId));

  // ---- the scheduler screen: 화면 in the sidebar, the page in its frame ----
  await c.ev(`document.querySelector('.mode-switch [aria-label="스케줄러"]')?.click(); return true`);
  const listed = await until(() => c.ev(`return [...document.querySelectorAll('.sched-list-row')].find(el => el.textContent.includes('할 일 모음')) ? true : null`));
  check('the sidebar lists the page under 화면', listed === true && await c.ev(`return [...document.querySelectorAll('.sched-list-group small')].some(el => el.textContent === '화면')`));
  await c.ev(`[...document.querySelectorAll('.sched-list-row')].find(el => el.textContent.includes('할 일 모음')).click(); return true`);
  check('the page frame comes up', await until(() => c.ev(`return document.querySelector('.sched-plugin-page[data-ready]') ? true : null`), 15000), true);
  check('the header names the page', await c.ev(`return document.querySelector('.sched-page-title > span:last-child')?.textContent`), '할 일 모음');
  frame = await until(pageFrame, 10000);
  check('the page made the DB it declared, as a table', await until(() => frame.ev(`return window.probe?.db ?? null`)) !== null);
  const dbs = (await call('sched/db/list')).dbs;
  check('the table is a collection DB', dbs.find(db => db.name === TABLE)?.kind, 'collection');
  check('the sidebar shows the new DB', await until(() => c.ev(`return [...document.querySelectorAll('.sched-list-row')].some(el => el.textContent.includes('${TABLE}')) || null`)), true);
  await shot('empty');

  // ---- a record saved from the page; the page hears the change and draws it ----
  await frame.ev(`document.querySelector('#title').value = 'OPS-1 회신'; document.querySelector('#kind').value = 'Jira'; document.querySelector('#add').click(); return true`);
  check('the page hears the change and shows the record', await until(() => frame.ev(`return window.probe.rows === 1 && window.probe.changes > 0 || null`)), true);
  const record = (await call('sched/issue/find', { db: dbs.find(db => db.name === TABLE).id })).issues[0];
  check('the record has its fields', [record?.title, record?.fields?.kind], ['OPS-1 회신', 'Jira']);
  await shot('record');

  // ---- its declared workflow, run with an input ----
  await frame.ev(`document.querySelector('#run').click(); return true`);
  const said = await until(() => frame.ev(`return window.probe.said || null`), 25000);
  check('the run read the input (ADE_INPUT), its workflow named as declared', typeof said === 'string' && said.includes('그대로 진행'), true);

  // ---- what it did not declare is refused ----
  const refused = await frame.ev(`try { await ade.sched('sched/db/create', { db: { template: 'table', name: '몰래' } }); return 'made'; } catch (error) { return error.code; }`);
  check('a DB it did not declare is refused', refused, 'FORBIDDEN');
  const hidden = await frame.ev(`try { await ade.sched('sched/workflow/upsert', { workflow: { name: 'x' } }); return 'made'; } catch (error) { return error.code; }`);
  check('changing a workflow is not there for it', hidden, 'NOT_FOUND');
  const wfs = await frame.ev(`return (await ade.sched('sched/list')).commands.map(item => item.name)`);
  check('it lists only its declared workflow', wfs, [FLOW]);

  // ---- its own process, both ways ----
  await frame.ev(`document.querySelector('#ping').click(); return true`);
  check('the process answers the page', await until(() => frame.ev(`return window.probe.heard.find(item => item.at === 'host') ?? null`)), { pong: 1, at: 'host' });

  // ---- a draft run waits on ADE's own dialog (cancelled: nothing is sent) ----
  const issueDb = await frame.ev(`const { dbs } = await ade.sched('sched/db/list'); return (dbs.find(db => db.name === '${ISSUES}') ?? (await ade.sched('sched/db/create', { db: { template: 'mine', name: '${ISSUES}' } })).db).id`);
  const issue = await frame.ev(`return (await ade.sched('sched/issue/save', { db: '${issueDb}', issue: { title: 'OPS-2 확인' } })).issue.id`);
  const drafted = await frame.ev(`return (await ade.sched('sched/draft/save', { db: '${issueDb}', issue: '${issue}', channel: 'jira-comment', body: '확인했습니다.', target: { args: { issue_key: 'OPS-2' } } })).draft`);
  check('the page makes a draft on its issue', drafted?.channel, 'jira-comment');
  const target = (await call('sched/draft/get', { db: issueDb, issue, id: drafted.id })).draft.target;
  await frame.ev(`window.probe.exec = ade.sched('sched/draft/exec', { db: '${issueDb}', issue: '${issue}', id: '${drafted.id}', reviewed: { body: '확인했습니다.', target: ${JSON.stringify(target)} } }).then(() => 'sent', error => error.code); return true`);
  const dialog = await until(() => c.ev(`const d = document.querySelector('dialog.sched-confirm'); return d ? d.textContent : null`));
  check('ADE asks first, showing where it goes and what', typeof dialog === 'string' && dialog.includes('이 초안을 보낼까요?') && dialog.includes('issue_key: OPS-2') && dialog.includes('확인했습니다.'), true);
  await shot('dialog');
  await c.ev(`[...document.querySelectorAll('dialog.sched-confirm button')].find(el => el.textContent === '취소').click(); return true`);
  check('취소 sends nothing', await until(() => frame.ev(`return window.probe.exec`)), 'CANCELLED');
  check('the draft is not sent', (await call('sched/draft/get', { db: issueDb, issue, id: drafted.id })).draft.sent ?? null, null);

  // ---- narrow window ----
  await c.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 700, deviceScaleFactor: 1, mobile: false });
  await sleep(600); await shot('narrow');
  await c.send('Emulation.clearDeviceMetricsOverride');

  // ---- turned off: the page goes away ----
  { const off = call('verify/plugins/revoke', { args: [ID] }); await answer(10); await off; approved = false; }
  check('revoked, the sidebar drops the page', await until(() => c.ev(`return [...document.querySelectorAll('.sched-list-row')].some(el => el.textContent.includes('할 일 모음')) ? null : true`)), true);
  check('the screen says the plugin is off', await until(() => c.ev(`return document.querySelector('.sched-welcome')?.textContent.includes('플러그인이 꺼져') || null`)), true);
} finally {
  frame?.close();
  if (approved) { const off = call('verify/plugins/revoke', { args: [ID] }).catch(() => {}); await answer(10); await off; }
  if (installed) { rmSync(pluginDir, { recursive: true, force: true }); await call('verify/plugins/rescan').catch(() => {}); }
  if (flowId) await call('sched/workflow/delete', { id: flowId }).catch(() => {});
  for (const db of (await call('sched/db/list').catch(() => ({ dbs: [] }))).dbs ?? []) if (db.name === TABLE || db.name === ISSUES) await call('sched/db/delete', { id: db.id }).catch(() => {});
  await c.ev(`${before[0] === null ? `localStorage.removeItem('ade-sched-selected')` : `localStorage.setItem('ade-sched-selected', ${JSON.stringify(before[0])})`}; return true`).catch(() => {});
}
const failed = results.filter(ok => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
c.close?.();
process.exit(failed ? 1 : 0);
