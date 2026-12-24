// 답장 (apps/web/src/ChatReply.tsx) in the real window with the fake AI, on Orchestrator V2's screen and in an ordinary chat: what is replied to stands over the
// input, Esc and the x take it back without stopping the turn that runs, and the message that is sent carries it. Usage: VERIFY_TAB=<이름> node scripts/verify/t-reply.mjs
import { readFileSync, writeFileSync } from 'node:fs'; import { join } from 'node:path';
import { connect } from './cdp.mjs';
import { enterDesk } from './desk-steps.mjs';
import { S, check, eq, getResults, ok, sleep, until } from './lib.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
const api = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(input)}) }); const v = await r.json(); if (!r.ok) throw new Error(JSON.stringify(v)); return v`);
const state = async () => { const v = await api('desk/state'); return v.data ?? v.result ?? v; };
const esc = () => c.key('Escape', 'Escape');
const tag = Date.now().toString(36).slice(-4), DESK = '.desk-view:not([hidden])', DOCK = `${DESK} .desk-dock .chat-composer`;
const bar = root => c.ev(`return document.querySelector(${JSON.stringify(root)} + ' .chat-replying')?.innerText.replace(/\\s+/g, ' ') ?? null`);
const value = root => c.ev(`return document.querySelector(${JSON.stringify(root)} + ' textarea').value`);
const send = async (root, words) => { await c.ev(`document.querySelector(${JSON.stringify(root)} + ' textarea').focus(); return 1`); await c.type(words); await sleep(150); await c.key('Enter', 'Enter', 0, '\r'); };
// Text picked with the mouse: the selection, and the pointer coming up over it.
const pick = selector => c.ev(`const all = [...document.querySelectorAll(${JSON.stringify(selector)})], el = all.at(-1); el.scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 300)); const range = document.createRange(); range.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(range); el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' })); return s.toString().trim()`);
const ctl = join(S, 'ctl.json'), before = readFileSync(ctl, 'utf8'); writeFileSync(ctl, JSON.stringify({ ...JSON.parse(before || '{}'), slowms: 40_000 }));
await enterDesk(c);
try {
  await c.clickSel('.desk-row'); await c.waitFor(`!!document.querySelector('${DOCK} textarea')`);
  const first = `답장 시험 ${tag}`; await send(DOCK, first);
  const done = await until(async () => (await state()).requests.find(item => item.text === first && item.state === 'done'), 30_000, 300);
  const mine = `${DESK} .desk-reply[data-chat="${done.to.chatId}"]`; await c.waitFor(`!!document.querySelector(${JSON.stringify(mine)})`, 10_000);
  const press = () => c.ev(`[...document.querySelectorAll(${JSON.stringify(mine)} + ' footer .desk-act')].find(b => b.textContent === '답장').click(); return 1`);

  await check('R1', 'V2: 답장을 누르면 무엇에 답하는지 입력창 위에 뜬다', async () => {
    await press(); const text = await until(() => bar(DOCK), 3000); ok(text.includes('답장 AI가'), text);
    ok(!await c.ev(`return !!document.querySelector('${DOCK} .desk-target')`), '받을 채팅이 두 군데에 보인다'); await c.shot('reply-desk');
  });
  await check('R2', 'V2: Esc와 x가 답장만 취소하고 쓰던 글은 남긴다', async () => {
    await c.type('쓰던 글'); await esc(); await until(async () => await bar(DOCK) === null, 2000); eq(await value(DOCK), '쓰던 글');
    await press(); await until(() => bar(DOCK), 2000); await c.clickSel(`${DOCK} .chat-replying button`); await until(async () => await bar(DOCK) === null, 2000); eq(await value(DOCK), '쓰던 글');
    await press(); await until(() => bar(DOCK), 2000); await c.ev('document.activeElement.blur(); return 1'); await esc(); await until(async () => await bar(DOCK) === null, 2000);
    await c.ev(`document.querySelector('${DOCK} textarea').focus(); document.execCommand('selectAll'); document.execCommand('delete'); return 1`);
  });
  await check('R3', 'V2: 고른 문구에 답장하면 그 채팅으로 가고, 말풍선에 무엇의 답인지 남는다', async () => {
    const picked = await pick(`${mine} .desk-answer p`); await c.waitFor(`!!document.querySelector('.chat-quote')`, 3000); await c.clickSel('.chat-quote'); ok((await until(() => bar(DOCK), 2000)).includes(picked.slice(0, 20)), '고른 문구');
    await send(DOCK, `이어서 ${tag}`);
    const sent = await until(async () => (await state()).requests.find(item => item.text.endsWith(`이어서 ${tag}`)), 8000); eq(sent.to.chatId, done.to.chatId); ok(sent.text.startsWith('> '), sent.text); eq(await bar(DOCK), null);
    const shown = await until(() => c.ev(`const b = [...document.querySelectorAll('${DESK} .desk-said .chat-bubble')].find(b => b.textContent.endsWith('이어서 ${tag}')); return b?.querySelector('.chat-quoted')?.textContent`), 5000); ok(shown.includes(picked.slice(0, 20)), shown);
    await until(async () => (await state()).requests.find(item => item.id === sent.id)?.state === 'done', 30_000, 300); await c.shot('reply-desk-sent');
  });
  await c.ev(`[...document.querySelectorAll(${JSON.stringify(mine)} + ' footer .desk-act')].at(-1).closest('footer').querySelectorAll('.desk-act').forEach(b => { if (b.textContent.includes('채팅 보기')) b.click(); }); return 1`);
  const PANE = `${DESK} .desk-peek .chat-pane`, BOX = `${PANE} .chat-composer`; await c.waitFor(`!!document.querySelector('${BOX} textarea') && !document.querySelector('${BOX} textarea').disabled`, 10_000); await sleep(700);
  const working = async () => (await state()).chats.find(chat => chat.chatId === done.to.chatId)?.working;
  await check('R4', '일반 채팅: 일하는 중에 Esc는 답장만 취소하고, 답장이 없을 때만 중단한다', async () => {
    await send(BOX, `slow ${tag}`); await until(working, 10_000);
    await pick(`${PANE} .chat-turn .md p`); await c.waitFor(`!!document.querySelector('.chat-quote')`, 3000); await c.clickSel('.chat-quote'); await until(() => bar(BOX), 2000); await sleep(300); await c.shot('reply-chat');
    await c.type('쓰던 글'); await esc(); await until(async () => await bar(BOX) === null, 2000); eq(await value(BOX), '쓰던 글'); await sleep(1200); ok(await working(), 'Esc가 작업을 멈췄다');
    await esc(); await until(async () => !await working(), 8000);
  });
  await check('R5', '일반 채팅: 보내면 인용과 함께 가고 입력창이 비워진다', async () => {
    await c.ev(`document.querySelector('${BOX} textarea').focus(); document.execCommand('selectAll'); document.execCommand('delete'); return 1`);
    await pick(`${PANE} .chat-turn .md p`); await c.waitFor(`!!document.querySelector('.chat-quote')`, 3000); await c.clickSel('.chat-quote'); await until(() => bar(BOX), 2000);
    await send(BOX, `채팅 답장 ${tag}`); await until(() => c.ev(`return [...document.querySelectorAll('${PANE} .chat-bubble')].some(b => b.textContent.includes('채팅 답장 ${tag}') && b.querySelector('blockquote'))`), 8000); eq(await bar(BOX), null); eq(await value(BOX), ''); await c.shot('reply-chat-sent');
  });
  await c.ev("document.querySelector('.desk-peek > header [aria-label=\"닫기\"]').click(); return 1");
} finally { writeFileSync(ctl, before); } if (c.problems.length) console.log(c.problems); c.close(); process.exit(getResults().some(item => !item.ok) ? 1 : 0);
