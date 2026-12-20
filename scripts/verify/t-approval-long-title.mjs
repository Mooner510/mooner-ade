// A long tool name on the approval card (an ACP agent titles a shell request by the whole command): the header stays one line and the body (scrolling) and the buttons stay inside the card.
// Uses the fake claude's `titlelong` trigger; no model is called.
// Run: VERIFY_TAB=… node scripts/verify/t-approval-long-title.mjs  (opens its own Claude chat tab from the new-tab menu; a project holds 16 chats at most)
import assert from 'node:assert/strict';
import { connect } from './cdp.mjs';

const c = await connect(page => page.url.includes('127.0.0.1')), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const all = sel => `[...document.querySelectorAll('${sel}')].filter(e => !e.closest('[inert]') && e.getClientRects().length)`;
try {
  await c.waitFor(`!!document.querySelector('[aria-label="새 탭 종류 선택"]')`, 20000);
  if (!await c.ev(`return !!document.querySelector('.launcher-menu')`)) await c.ev(`document.querySelector('[aria-label="새 탭 종류 선택"]').click()`);
  await c.waitFor(`document.querySelectorAll('.launcher-menu button').length > 3`, 5000);
  await c.ev(`[...document.querySelectorAll('.launcher-menu button')].find(b => b.textContent.includes('Claude') && b.textContent.includes('채팅 모드')).click()`);
  await sleep(1500);
  await c.waitFor(`${all('textarea[aria-label="메시지 입력"]')}.length`, 15000);
  await c.ev(`${all('textarea[aria-label="메시지 입력"]')}[0].focus()`); await c.type('titlelong'); await sleep(300);
  const [x, y] = await c.ev(`const b = ${all('.chat-send')}[0].getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]`); await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await sleep(200); await c.click(x, y);
  await c.waitFor(`${all('.chat-approval footer')}.length`, 30000); await sleep(600);
  const m = await c.ev(`const card = ${all('.chat-approval')}[0], r = e => e.getBoundingClientRect(), body = card.querySelector('.chat-approval-body'), head = card.querySelector('header'), foot = card.querySelector('footer'), box = r(card);
    return { headH: r(head).height, bodyOverflows: body.scrollHeight > body.clientHeight, footInside: r(foot).bottom <= box.bottom + 1 && r(foot).top >= box.top, buttons: [...foot.querySelectorAll('button')].map(b => r(b).bottom <= box.bottom + 1), note: card.querySelector('.chat-approval-note').textContent, code: card.querySelector('.chat-approval-body').textContent.includes('$hash39') }`);
  assert.ok(m.headH < 50, `the header stays one line (${m.headH}px)`);
  assert.ok(m.footInside && m.buttons.every(Boolean), 'the buttons stay inside the card');
  assert.ok(m.bodyOverflows, 'the long command scrolls in the body');
  assert.ok(m.code, 'the whole command is in the body');
  assert.match(m.note, /실행하려면 허용이 필요합니다/);
  await c.shot('approval-long-title'); console.log('ok', JSON.stringify(m));
  await c.ev(`${all('.chat-approval footer button')}[0].click()`); await sleep(500);
} finally { c.close(); }
