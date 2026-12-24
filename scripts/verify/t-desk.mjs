// The desk (docs/DESK.md) in the real window with the fake AI: words become chats, a correction goes into the running turn, another job waits, "stop" holds
// what stood in line, an answer read at the desk is read in its tab too. Usage: VERIFY_TAB=<이름> node scripts/verify/t-desk.mjs
import { readFileSync, writeFileSync } from 'node:fs'; import { join } from 'node:path';
import { connect } from './cdp.mjs';
import { enterDesk } from './desk-steps.mjs';
import { S, check, eq, getResults, ok, sleep, until } from './lib.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const api = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(input)}) }); const v = await r.json(); if (!r.ok) throw new Error(JSON.stringify(v)); return v`);
const state = async () => { const v = await api('desk/state'); return v.data ?? v.result ?? v; };
const last = async words => (await state()).requests.findLast(item => item.text === words);
const say = async words => { await c.ev(`document.querySelector('.desk-view textarea').focus(); return 1`); await c.type(words); await sleep(120); await c.key('Enter', 'Enter', 0, '\r'); };
const reach = (words, ...states) => until(async () => { const item = await last(words); return item && states.includes(item.state) && item; }, 30_000, 250);
const tag = Date.now().toString(36).slice(-4), job = `slow ${tag}`;
await enterDesk(c);
// The tab of the chat a request went to, by the chat's name (it names itself after its first turn).
const tabRow = async words => { const id = (await last(words))?.to?.chatId, name = (await state()).chats.find(chat => chat.chatId === id)?.title; return name && c.ev(`const row = [...document.querySelectorAll('.folder-tab')].findLast(e => e.querySelector('.folder-tab-label')?.textContent === ${JSON.stringify(name)}); if (!row) return null; row.scrollIntoView({ block: 'nearest' }); const box = row.getBoundingClientRect(); return { dot: !!row.querySelector('.attn-dot'), at: [box.x + box.width / 2, box.y + box.height / 2] }`); };
// The fake's turn stays open long enough to speak into it.
const ctl = join(S, 'ctl.json'), before = readFileSync(ctl, 'utf8'); writeFileSync(ctl, JSON.stringify({ ...JSON.parse(before || '{}'), slowms: 20_000 }));

try {
await c.clickSel('.desk-row'); await c.waitFor(`!!document.querySelector('.desk-view:not([hidden]) textarea')`);
await check('D1', '새 말은 새 채팅이 되고 탭이 생긴다', async () => {
  await say(job); const item = await reach(job, 'working'); eq(item.how, 'new');
  await until(() => c.ev(`return [...document.querySelectorAll('.folder-tab-label')].some(e => e.textContent.includes('${tag}'))`), 15_000);
});
await check('D2', '정정은 진행 중인 턴에 바로, 다른 일은 줄을 선다', async () => {
  await say(`정정 ${tag}`); eq((await reach(`정정 ${tag}`, 'working')).how, 'steer');
  await say(`추가 ${tag}`); await reach(`추가 ${tag}`, 'waiting');
});
await check('D3', '그만하면 멈추고, 줄 서 있던 일은 사용자가 정한다', async () => {
  await say(`그만 ${tag}`); await reach(job, 'stopped'); await reach(`그만 ${tag}`, 'done');
  ok((await last(`추가 ${tag}`)).hold, '줄이 멈춰야 한다'); ok(await c.ev(`return !!document.querySelector('.desk-row em')`), '사이드바 숫자');
  await api('desk/now', { id: (await last(`추가 ${tag}`)).id }); await reach(`추가 ${tag}`, 'done');
});
await check('D4', '정하지 못하면 채팅을 고르게 한다', async () => {
  await say(`애매 ${tag}`); const item = await reach(`애매 ${tag}`, 'choose'); await c.waitFor(`!!document.querySelector('.desk-said[data-state=choose] .desk-pick')`); await api('desk/cancel', { id: item.id });
});
await check('D5', '창구에서 읽은 답은 탭에서도 읽은 것이다', () => until(async () => (await state()).requests.every(item => item.state !== 'done' || item.seen) && (await tabRow(job))?.dot === false, 12_000));
await c.shot('desk'); await c.click(...(await tabRow(job)).at); await c.waitFor(`document.querySelector('.desk-view').hidden`, 5000);
} finally { writeFileSync(ctl, before); } if (c.problems.length) console.log(c.problems); c.close(); process.exit(getResults().some(item => !item.ok) ? 1 : 0);
