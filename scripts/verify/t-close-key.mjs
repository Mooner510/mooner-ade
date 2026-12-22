// The close-tab key (⌘W, Ctrl+Shift+W) in a split tab closes the focused pane only: a console (관리자 셸), a terminal, a launcher or a file beside a chat
// goes alone and the chat stays. A tab with nothing else in it closes as before. Runs in a project of its own, removed at the end.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-close-key.mjs
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { connect, env } from './cdp.mjs';

const e = env(), c = await connect(p => p.type === 'page');
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const api = async (action, input = {}) => {
  const response = await fetch(`${e.origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: e.cookie, Origin: e.origin }, body: JSON.stringify(input) });
  const value = await response.json(); if (!response.ok) throw new Error(`${action}: ${JSON.stringify(value)}`); return value;
};
const until = async (read, ms = 8000) => { const end = Date.now() + ms; for (;;) { const value = await read(); if (value || Date.now() > end) return value; await sleep(150); } };

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'ade-closekey-')));
for (const name of ['a.txt', 'b.txt']) writeFileSync(join(folder, name), `${name}\n`);
const before = await api('app/state'), project = await api('project/open', { path: folder }), projectId = project.id;
const mac = process.platform === 'darwin', mods = mac ? 4 : 10; // ⌘ / Ctrl+Shift
const ON = 'main.app:not([hidden]) .tab-page:not([hidden])';
const panes = () => c.ev(`return [...document.querySelectorAll('${ON} [data-leaf], ${ON} [data-pane-id]')].map(el => el.dataset.leaf ?? el.dataset.paneId).filter((id, i, all) => all.indexOf(id) === i).sort()`);
const question = () => c.ev(`return document.querySelector('.quick .quick-message, .quick .quick-title')?.textContent ?? null`);
const chatIds = [];
// One tab: a chat and the pane under test beside it.
async function layout(...others) {
  const chat = randomUUID(); chatIds.push(chat); await api('chat/open', { projectId, id: chat, agent: 'claude' });
  const children = [{ id: chat, kind: 'chat', agent: 'claude' }, ...others];
  await api('ui/layout', { projectId, paneTabs: [{ id: `tab-${chat}`, pane: others.length ? { direction: 'row', sizes: children.map(() => 1), children } : children[0], focus: chat }] });
  await c.send('Page.navigate', { url: 'about:blank' }); await sleep(200); await c.send('Page.navigate', { url: e.url });
  const want = children.map(item => item.id).sort();
  if (!await until(() => (async () => !await c.ev(`return !!document.querySelector('.splash')`) && JSON.stringify(await panes()) === JSON.stringify(want))().catch(() => false), 15000)) console.log('layout not shown', await panes(), want);
  await sleep(700); return chat;
}
const focus = async id => { const at = await c.ev(`const el = document.querySelector('${ON} [data-leaf="${id}"]') ?? document.querySelector('${ON} [data-pane-id="${id}"]'); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height * .6]`); if (at) await c.click(...at); await sleep(250); };
const press = async (extra = 0) => { await c.key('w', 'KeyW', mods | extra); await sleep(700); };
const yes = async () => { const at = await c.centre('.quick [role=option]', '확인'); if (at) await c.click(...at); await sleep(800); };

try {
  await api('app/state', { state: { ...before, openProjects: [...before.openProjects, { id: projectId, root: folder }], activeProjectId: projectId } });

  const consoleId = randomUUID(); let chat = await layout({ id: consoleId, kind: 'console', plugin: 'admin-shell' });
  await c.shot('close-key-1-before');
  await focus(consoleId); await press(); check('console: it asks about the console alone', await question(), '이 콘솔을 닫을까요?');
  await yes(); check('console: it goes and the chat stays', await panes(), [chat]);
  await c.shot('close-key-1-after');

  const term = (await api('terminal/open', { projectId })).id; chat = await layout({ id: term, kind: 'terminal' });
  await focus(term); await press(); check('running terminal: it asks', await question(), '터미널 프로세스를 종료할까요?');
  await yes(); check('terminal: it goes and the chat stays', await panes(), [chat]);

  const launcher = randomUUID(); chat = await layout({ id: launcher, kind: 'launcher' });
  await focus(launcher); await press(mac ? 8 : 1); check('with the extra modifier: no question, the chat stays', [await question(), await panes()], [null, [chat]]);

  const editor = randomUUID(); chat = await layout({ id: editor, kind: 'editor', tabs: ['file:a.txt', 'file:b.txt'], active: 'file:a.txt' });
  await focus(editor); await press(); check('editor: only the open file goes', [await question(), await panes(), await c.ev(`return [...document.querySelectorAll('${ON} .editor-group [role=tab]')].map(el => el.textContent.match(/[ab]\\.txt/)?.[0])`)], [null, [chat, editor].sort(), ['b.txt']]);
  await press(); check('editor: its last file takes the pane, the chat stays', [await question(), await panes()], [null, [chat]]);
  await press(); check('then the focus is on the chat: the next press asks about it', await question(), '이 채팅을 닫을까요?');
  await c.key('Escape', 'Escape'); await sleep(300); check('cancelled, the chat stays', await panes(), [chat]);

  const other = randomUUID(); chat = await layout({ id: other, kind: 'launcher' });
  await focus(chat); await press(); await yes(); check('the chat focused: it goes and the other pane stays', await panes(), [other]);
  await press(); check('a tab with one pane closes whole, as before', /탭을 닫을까요/.test(await question() ?? ''));
  await yes(); check('and is gone', (await panes()).includes(other), false);
} finally {
  await c.send('Page.navigate', { url: 'about:blank' }).catch(() => {}); await sleep(700);
  const now = await api('app/state'); await api('app/state', { state: { ...now, openProjects: now.openProjects.filter(item => item.id !== projectId), activeProjectId: before.activeProjectId } });
  for (const id of chatIds) await api('chat/close', { projectId, id, forget: true }).catch(() => {});
  await api('project/close', { projectId, force: true }).catch(cause => console.log(String(cause)));
  await api('recent/remove', { root: folder }).catch(() => {});
  rmSync(join(e.data, projectId), { recursive: true, force: true }); rmSync(folder, { recursive: true, force: true });
}
if (c.problems.length) console.log('page problems:', c.problems.slice(0, 5));
console.log(`${results.filter(Boolean).length}/${results.length} passed`); c.close(); process.exit(results.every(Boolean) ? 0 : 1);
