// The server handoff wait (mcp__mooner_server__handoff_wait) is a highlighted card with the line to run as a copyable code block, not a grey tool row.
// Run after t-open-chat.mjs (or with a chat open): VERIFY_OUT=… node scripts/verify/t-handoff-wait.mjs
// The fake claude's `handoffwait` triggers: no answer yet ("handoffwait"), a timed-out wait ("handoffwaiterr"), a finished one ("handoffwaitok").
import assert from 'node:assert/strict';
import { connect } from './cdp.mjs';

const c = await connect(page => page.url.includes('127.0.0.1')), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const card = '.chat-handoff', last = `[...document.querySelectorAll('${card}')].pop()`;
const fresh = async () => { await c.ev(`const b=[...document.querySelectorAll('button')].find(b=>b.offsetParent&&b.getAttribute('aria-label')==='새 대화 (/clear)'); if(b) b.click();`); await sleep(1200); };
const send = async text => { await c.key('Escape', 'Escape'); await c.clickSel('textarea[aria-label="메시지 입력"]'); await c.type(text); await c.key('Enter', 'Enter', 0, '\r'); };
const stop = () => c.ev(`const b=[...document.querySelectorAll('button')].find(b=>b.offsetParent&&b.getAttribute('aria-label')==='응답 중단'); if(b) b.click();`);
try {
  // 1. Still waiting: the card, the command as a code block with a copy button, a spinner.
  await fresh(); await send('handoffwait');
  await c.waitFor(`!!${last}`, 20000); await sleep(600);
  const text = await c.ev(`return ${last}.textContent`);
  assert.match(text, /sudo\s+bash\s+\/home\/ai\/handoff\/install-clone-switch\.sh/);
  assert.equal(await c.ev(`return ${last}.querySelectorAll('.md-code pre code').length`), 1, 'the command is a code block');
  assert.equal(await c.ev(`return !!${last}.querySelector('.md-code button[aria-label="코드 복사"]')`), true, 'with a copy button');
  assert.equal(await c.ev(`return !!${last}.querySelector('.chat-spin')`), true, 'still waiting');
  assert.equal(await c.ev(`const s=getComputedStyle(${last}); return s.borderTopColor !== 'rgba(0, 0, 0, 0)' && parseFloat(s.borderTopWidth) > 1`), true, 'drawn in the agent colour with a thick border');
  assert.equal(await c.ev(`return ${last}.closest('.in-process') === null`), true, 'not folded into 과정');
  await c.ev(`${last}.scrollIntoView({ block: 'center' })`); await sleep(400); await c.shot('handoff-wait');
  await stop(); await sleep(1500);
  // 2. A wait that timed out is still a script nobody ran: the card stays and says so, with the error text.
  await fresh(); await send('handoffwaiterr');
  await c.waitFor(`!!${last} && ${last}.textContent.includes('시간이 지났어요')`, 20000); await sleep(600);
  assert.match(await c.ev(`return ${last}.textContent`), /기다리는 시간이 지났습니다/);
  assert.equal(await c.ev(`return !!${last}.querySelector('.chat-spin')`), false, 'no spinner once the wait ended');
  await c.ev(`${last}.scrollIntoView({ block: 'center' })`); await sleep(400); await c.shot('handoff-timeout');
  // 3. A finished wait goes back to the ordinary tool row, which shows its result.
  await fresh(); await send('handoffwaitok');
  await c.waitFor(`document.querySelector('.chat-scroll').textContent.includes('끝났습니다.')`, 20000); await sleep(600);
  assert.equal(await c.ev(`return document.querySelectorAll('${card}').length`), 0, 'a finished wait is a normal row');
  assert.equal(await c.ev(`return !!document.querySelector('[data-tool="mcp__mooner_server__handoff_wait"] .chat-tool-head')`), true);
  assert.deepEqual(c.problems.filter(problem => !/favicon/.test(problem)), [], 'no console errors');
  console.log('PASS handoff wait card');
} finally { c.close(); }
