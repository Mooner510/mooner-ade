// A tool that waits for the user (plugin API v8 `mcp.waits`) and its card (`ui.cards`), docs/PLUGINS.md: the app knows no such tool by name, a plugin declares it.
// The probe plugin written for the run declares the fake claude's `mcp__mooner_server__handoff_wait`, as the server shell plugin does for the real one.
// Without it the call is a tool like any other; with it the chat is marked as waiting for the user and shows the plugin's card, and a wait that ran out is a grey row.
// The fake claude's triggers: no answer yet ("handoffwait"), a timed-out wait ("handoffwaiterr"), a finished one ("handoffwaitok").
// The plugin is removed at the end. Usage, with a chat open: VERIFY_TAB=<name> node scripts/verify/t-handoff-wait.mjs
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from './cdp.mjs';
import { S } from './lib.mjs';

const c = await connect(page => page.url.includes('127.0.0.1')), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(actual)}`}`); };
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const grant = async (name, args) => {
  let done = false; const work = call(`verify/plugins/${name}`, { args }).finally(() => { done = true; });
  while (!done) { for (const request of (await call('verify/plugins/poll', { revision: -1 })).confirmations ?? []) await call('verify/plugins/confirm', { id: request.id, accept: true }); await sleep(100); }
  return work;
};
const ID = 'wait-probe', dir = join(S, 'data', 'verify-plugins', 'plugins', ID);
const install = async () => {
  mkdirSync(join(dir, 'ui'), { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: ID, name: '기다림 시험', version: '0.0.1', apiVersion: 8, main: 'host.js',
    mcp: { name: 'mooner_server', script: 'mcp.js', waits: [{ tool: 'handoff_wait', by: 'name', label: '시험 실행을 기다리는 중', done: '모두 끝났습니다', expired: ['시작되지 않았습니다'] }] },
    ui: { cards: [{ id: 'run', tool: 'handoff_wait', name: '실행', entry: 'ui/run.js' }] } }));
  writeFileSync(join(dir, 'host.js'), `process.on('message', message => { if (message?.type === 'init') process.send({ type: 'ready' }); else if (message?.type === 'shutdown') process.exit(0); });`);
  writeFileSync(join(dir, 'mcp.js'), 'process.stdin.resume();');
  writeFileSync(join(dir, 'ui', 'run.js'), `document.body.textContent = ade.card.input.name;`);
  await call('verify/plugins/rescan'); if (!(await call('verify/plugins/state')).enabled) await grant('setEnabled', [true]);
  await grant('approve', [ID]);
};
const remove = async () => { await grant('revoke', [ID, { forget: true }]).catch(() => {}); rmSync(dir, { recursive: true, force: true }); await call('verify/plugins/rescan').catch(() => {}); };

const SCROLL = `[...document.querySelectorAll('.chat-scroll')].find(el => el.offsetParent)`, CARD = '.plugin-card-frame';
const press = label => c.ev(`[...document.querySelectorAll('button')].find(b => b.offsetParent && b.getAttribute('aria-label') === '${label}')?.click()`);
const fresh = async () => { await press('새 대화 (/clear)'); await sleep(1200); };
const send = async text => { await c.key('Escape', 'Escape'); await c.clickSel('textarea[aria-label="메시지 입력"]'); await c.type(text); await sleep(200); await c.ev(`[...document.querySelectorAll('button.chat-send')].find(b => b.offsetParent)?.click()`); };
const rows = `[...${SCROLL}.querySelectorAll('[data-tool="mcp__mooner_server__handoff_wait"]')]`;
const marked = () => c.ev(`return [...document.querySelectorAll('.terminal-pane[data-agent-state="attention"]')].some(el => el.offsetParent)`);
const says = text => c.ev(`return document.body.innerText.includes('${text}')`);
try {
  // 1. No plugin declares it: no mark, no card, no words of its own.
  await remove(); await fresh(); await send('handoffwait');
  await c.waitFor(`${SCROLL}.textContent.includes('handoff wait') || ${SCROLL}.textContent.includes('과정')`, 20000); await sleep(1500);
  check('undeclared: no card', await c.ev(`return document.querySelectorAll('${CARD}').length`), 0);
  check('undeclared: the chat is not marked as waiting for the user', await marked(), false);
  // 2. Declared while that call runs: the open chat follows.
  await press('응답 중단'); await sleep(1500); await install();
  await fresh(); await send('handoffwait');
  check('declared: the card', await c.waitFor(`document.querySelectorAll('${CARD}').length === 1`, 20000).then(() => true, () => false));
  await sleep(600);
  check('the chat is marked as waiting for the user', await marked());
  check('and says what its plugin says', await says('시험 실행을 기다리는 중…'));
  await c.shot('wait-card'); await press('응답 중단'); await sleep(1500);
  check('stopped: the card goes', await c.ev(`return document.querySelectorAll('${CARD}').length`), 0);
  // 3. A wait that ran out is no request any more: one grey row says so.
  await fresh(); await send('handoffwaiterr');
  check('ran out: a grey row', await c.waitFor(`${rows}.some(el => el.querySelector('.chat-tool-state')?.textContent.includes('만료됨'))`, 20000).then(() => true, () => false));
  check('and no card, no mark', [await c.ev(`return document.querySelectorAll('${CARD}').length`), await marked()], [0, false]);
  // 4. A finished wait is the ordinary row with its result.
  await fresh(); await send('handoffwaitok');
  await c.waitFor(`${SCROLL}.textContent.includes('끝났습니다.')`, 20000); await sleep(600);
  check('finished: an ordinary row', await c.ev(`return [document.querySelectorAll('${CARD}').length, ${rows}.length > 0 && !${SCROLL}.textContent.includes('만료됨')]`), [0, true]);
  check('no console errors', c.problems.filter(problem => !/favicon/.test(problem)), []);
} finally {
  await press('응답 중단').catch(() => {}); await remove(); c.close();
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`); process.exit(results.every(Boolean) ? 0 : 1);
