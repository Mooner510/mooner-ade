// 새 작업 보내기 and 시작 전 대기열 (CHAT_MODE_FEATURES.md §3). Needs the tab on the ADE screen with one project open (not the target), and
// VERIFY_TARGET=<absolute folder> of another project that is NOT open in this window (the driver puts it in the recent list). Without VERIFY_SEND only the
// walk up to the request box is checked and nothing is sent. VERIFY_SEND=1 sends to the session's fake claude (no AI use; a request with `slow` keeps
// its turn working for ctl.json slowms, default 4 s):
//   A from the palette (starts at once, the screen in front stays), then with 동시에 일하는 채팅 수 = 1 while A works: B, C, D wait; C is edited and then
//   cancelled with its row's close button, D starts from its row menu's 지금 시작, B starts by itself once a slot frees.
// Usage: VERIFY_TAB=<이름> VERIFY_TARGET=/abs/folder [VERIFY_SEND=1] node scripts/verify/t-task-dispatch.mjs
// Screens land in the session's shots/: td-project, td-agent, td-input, td-started, td-waiting, td-menu, td-edit, td-done. The cap is put back at the end.
// The chats it made stay in the target project (close them from the sidebar).
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { connect } from './cdp.mjs';
const target = process.env.VERIFY_TARGET, send = process.env.VERIFY_SEND === '1';
if (!target) { console.error('FAIL: VERIFY_TARGET=<이 창에 열려 있지 않은 프로젝트의 절대 경로>가 필요합니다.'); process.exit(1); }
const c = await connect(page => page.url.includes('127.0.0.1')), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); const v = await r.json(); if (!r.ok) throw new Error(v.message || r.status); return v`);
const title = () => c.ev(`return document.querySelector('.quick .quick-head p')?.textContent ?? ''`);
const folder = name => `[...document.querySelectorAll('.folders .folder')].find(f => f.querySelector('.folder-name')?.textContent === ${JSON.stringify(name)})`;
const rows = (name, sel) => c.ev(`const f = ${folder(name)}; return f ? [...f.querySelectorAll(${JSON.stringify(sel)})].map(e => ({ label: e.querySelector('.folder-tab-label')?.textContent ?? '', state: e.dataset.taskState ?? e.dataset.agentState ?? '' })) : null`);
const name = basename(target.replace(/[\\/]+$/, ''));
let cap = null;
try {
  const opened = await call('project/open', { path: target }); // into the recent list; the window does not show it
  const before = await c.ev(`return [...document.querySelectorAll('.folders .folder-name')].map(e => e.textContent)`);
  assert.ok(!before.includes(name), `${name} must not be open in this window yet`);
  const front = await c.ev(`return document.querySelector('.folders .folder.active .folder-name')?.textContent ?? ''`);
  // 1. The palette's command, then the project (closed ones are offered), the agent step (Enter keeps the last one) and the request box.
  await c.key('F1', 'F1'); await c.waitFor(`Boolean(document.querySelector('.quick input'))`);
  await c.type('>새 작업 보내기'); await sleep(200); await c.key('Enter', 'Enter');
  await c.waitFor(`document.querySelector('.quick .quick-head p')?.textContent === '새 작업 보내기'`);
  await c.type(name); await sleep(200);
  await c.shot('td-project');
  await c.key('Enter', 'Enter');
  await c.waitFor(`document.querySelector('.quick .quick-head p')?.textContent === 'AI 에이전트'`);
  await c.shot('td-agent');
  await c.key('Enter', 'Enter');
  await c.waitFor(`(document.querySelector('.quick .quick-head p')?.textContent ?? '').endsWith('에 보낼 작업')`);
  await c.shot('td-input');
  if (!send) {
    await c.key('Escape', 'Escape');
    assert.equal(await c.ev(`return Boolean(${folder(name)})`), false, 'nothing opened when the request was not sent');
    assert.deepEqual(c.problems, []);
    console.log('PASS: 새 작업 보내기 walk (project, agent, request box); nothing sent');
  } else {
    await c.type('slow A'); await c.key('Enter', 'Enter');
    // 2. The project joins the sidebar unselected, a chat tab appears in it and works; the screen in front stays.
    await c.waitFor(`Boolean(${folder(name)}?.querySelector('.folder-tab[data-kind="chat"]:not([data-task-state])'))`, 30_000);
    assert.equal(await c.ev(`return document.querySelector('.folders .folder.active .folder-name')?.textContent ?? ''`), front, 'the project in front did not change');
    await c.shot('td-started');
    // 3. The queue: cap 1 while A works (its slow turn), so B, C, D wait under the project.
    cap = (await call('app/state')).settings?.chatConcurrency ?? 4;
    await call('settings/patch', { settings: { chatConcurrency: 1 } });
    const sent = [];
    for (const word of ['B', 'C', 'D']) sent.push(await call('task/send', { root: opened.root, agent: 'claude', text: `slow ${word}` }));
    assert.deepEqual(sent.map(item => item.state), ['waiting', 'waiting', 'waiting'], `A was still working: ${JSON.stringify(sent)}`);
    const waiting = `${folder(name)}?.querySelectorAll('.folder-tab[data-task-state]')`;
    await c.waitFor(`(${waiting}?.length ?? 0) === 3`);
    await c.shot('td-waiting');
    // C's row opens its menu with the text as the title; 내용 고치기 shows the text to edit.
    await c.ev(`${waiting}[1].click(); return 1`);
    await c.waitFor(`document.querySelector('.quick .quick-head p')?.textContent === 'slow C'`);
    assert.deepEqual(await c.ev(`return [...document.querySelectorAll('.quick li')].map(li => li.textContent.trim())`), ['지금 시작', '내용 고치기…', '취소']);
    await c.shot('td-menu');
    await c.clickSel('.quick li', '내용 고치기');
    await c.waitFor(`document.querySelector('.quick .quick-head p')?.textContent === '내용 고치기'`);
    assert.equal(await c.ev(`return document.querySelector('.quick input').value`), 'slow C');
    await c.type(' 고침'); await c.key('Enter', 'Enter');
    await c.waitFor(`${waiting}?.[1]?.querySelector('.folder-tab-label')?.textContent === 'slow C 고침'`);
    await c.shot('td-edit');
    // C is cancelled with its row's close button; D starts now, past the cap.
    await c.ev(`${waiting}[1].querySelector('.ptab-close').click(); return 1`);
    await c.waitFor(`(${waiting}?.length ?? 0) === 2`);
    await c.ev(`${waiting}[1].click(); return 1`);
    await c.waitFor(`document.querySelector('.quick .quick-head p')?.textContent === 'slow D'`);
    await c.clickSel('.quick li', '지금 시작');
    await c.waitFor(`(${waiting}?.length ?? 0) === 1`, 20_000);
    // B by itself once a slot frees.
    await c.waitFor(`(${waiting}?.length ?? 1) === 0`, 60_000);
    const tabs = await rows(name, '.folder-tab[data-kind="chat"]:not([data-task-state])');
    assert.equal(tabs.length, 3, `A, D and B became chats: ${JSON.stringify(tabs)}`);
    assert.deepEqual((await call('task/list')).tasks, []);
    assert.equal(await c.ev(`return document.querySelector('.folders .folder.active .folder-name')?.textContent ?? ''`), front, 'still the same project in front');
    await c.shot('td-done');
    assert.deepEqual(c.problems, []);
    console.log('PASS: 새 작업 보내기 started a chat in a closed project without moving; the queue waited, edited, cancelled, started now and started by itself');
  }
} catch (error) { console.error(`FAIL: ${error.message}`); process.exitCode = 1; }
finally {
  if (cap !== null) await call('settings/patch', { settings: { chatConcurrency: cap } }).catch(() => {});
  c.close(); setTimeout(() => process.exit(process.exitCode ?? 0), 100);
}
