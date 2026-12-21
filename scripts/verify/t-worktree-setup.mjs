// Chat worktree defaults, setup and ports (CHAT_MODE_FEATURES.md §20). Needs the tab on a fresh chat's start screen (t-open-chat.mjs) in a project that is a
// git repository. For the second half (VERIFY_SEND=1, a real message on the cheapest model) put in the repository first:
//   .ade/worktree.json  {"setup": "printf '%s' \"$ADE_PORT\" > ade-port.txt"}     .worktreeinclude + .gitignore naming an ignored file such as .env
// Usage: VERIFY_TAB=<이름> [VERIFY_SEND=1] node scripts/verify/t-worktree-setup.mjs
// Screens land in the session's shots/: wt-start-*, wt-setup-ask, wt-setup-done, wt-panel. The project's choice is put back to "매번 고름" at the end.
import assert from 'node:assert/strict';
import { connect } from './cdp.mjs';
const c = await connect(page => page.url.includes('127.0.0.1')), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const visible = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.offsetParent && ${text ? `e.textContent.includes(${JSON.stringify(text)})` : 'true'})`;
const pressed = async text => c.ev(`return ${visible('button.wt-start', text)}?.getAttribute('aria-pressed') ?? null`);
try {
  // 1. The start screen: the checkbox, and "이 프로젝트에서 항상" once it is ticked.
  assert.ok(await c.ev(`return Boolean(${visible('button.wt-start', 'worktree에서 시작')})`), 'the start screen has "worktree에서 시작"');
  if (await pressed('worktree에서 시작') !== 'true') { await c.clickSel('button.wt-start', 'worktree에서 시작'); await c.waitFor(`${visible('button.wt-start', 'worktree에서 시작')}?.getAttribute('aria-pressed') === 'true'`); }
  await c.waitFor(`Boolean(${visible('button.wt-always')})`, 4000);
  await c.shot('wt-start-ticked');
  await c.clickSel('button.wt-always'); await c.waitFor(`${visible('button.wt-always')}?.getAttribute('aria-pressed') === 'true'`);
  await c.shot('wt-start-always');
  assert.equal(await c.ev(`return ${visible('button.wt-always')}.title || ''`), '', 'no tooltip beyond the label');

  if (process.env.VERIFY_SEND === '1') {
    // 2. The first message: the setup question in the thread, answered "이번만 실행"; the agent answers after the setup card is done.
    await c.clickSel('textarea[aria-label="메시지 입력"]'); await c.type('한 단어로 답해 줘: 안녕'); await c.key('Enter', 'Enter');
    await c.waitFor(`Boolean(document.querySelector('.wt-setup-card[data-open]'))`, 60_000);
    await c.shot('wt-setup-ask');
    assert.ok(await c.ev(`return document.querySelector('.wt-setup-card[data-open]').innerText.includes('ADE_PORT')`), 'the card shows the exact command');
    await c.clickSel('.wt-setup-card button', '이번만 실행');
    await c.waitFor(`document.querySelector('[data-tool="WorktreeSetup"]')?.dataset.shellStatus === 'done'`, 120_000);
    await c.waitFor(`!document.querySelector('.wt-setup-card[data-open]')`, 5000);
    await c.shot('wt-setup-done');
    // 3. The worktree panel: ports, the setup's result, the project's choice.
    await c.clickSel('.pane-title button.wt-badge');
    await c.waitFor(`Boolean(document.querySelector('.wt-modal .wt-facts'))`);
    const facts = await c.ev(`return document.querySelector('.wt-modal .wt-facts').innerText`);
    assert.match(facts, /포트\s*2\d{4}-2\d{4}/, facts);
    assert.match(facts, /준비 명령\s*완료/, facts);
    assert.ok(await c.ev(`return Boolean(document.querySelector('.wt-modal [role=radiogroup] [role=radio][aria-checked=true]'))`), 'the three-way choice shows the project\'s value');
    await c.shot('wt-panel');
    await c.clickSel('.wt-modal [role=radio]', '매번 고름');
    await c.key('Escape', 'Escape');
  } else {
    await c.clickSel('button.wt-always'); // back to "매번 고름"
    await c.waitFor(`${visible('button.wt-always')}?.getAttribute('aria-pressed') === 'false'`);
  }
  assert.deepEqual(c.problems, []);
  console.log('PASS: worktree start choice' + (process.env.VERIFY_SEND === '1' ? ', setup card, panel ports and setup result' : ''));
} catch (error) { console.error(`FAIL: ${error.message}`); process.exitCode = 1; }
finally { c.close(); setTimeout(() => process.exit(process.exitCode ?? 0), 100); }
