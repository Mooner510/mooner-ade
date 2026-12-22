// VERIFY_TAB=<name> node scripts/verify/t-file-chip-drag.mjs   (or VERIFY_OUT=<folder with env.json {"cdp": "http://127.0.0.1:<port>"}> for a Chrome of your own)
// A file chip in a chat reply is dragged out as a real file (apps/web/src/drag-out.ts). Boots a server of its own (this checkout's apps/web/dist: build it first)
// with the fake Claude. The desktop app's `adeDesktop.startDrag` is stood in for by a recorder; what main.js would accept is checked with its own rule.
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { boot, sleep } from './lib.mjs';
import { connect } from './cdp.mjs';
import { draggablePath } from '../../apps/desktop/src/drag-out.js';

const s = await boot(), c = await connect();
try {
  await c.send('Page.navigate', { url: `${s.origin}/#token=${s.token}` });
  await sleep(2500);
  await c.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === '건너뛰기')`);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '건너뛰기').click()`); await sleep(1000);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('/tmp/') || b.textContent.startsWith('repo') && b.textContent.includes('/Users')).click()`); await sleep(2000);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Claude')).click()`);
  const box = 'textarea[aria-label="메시지 입력"]';
  await c.waitFor(`!!document.querySelector('${box}')`, 15000);
  await c.ev(`window.__dragged = []; window.adeDesktop = { startDrag: file => window.__dragged.push(file) }`);
  await c.ev(`const t = document.querySelector('${box}'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'filechips'); t.dispatchEvent(new Event('input', { bubbles: true }))`);
  await sleep(500);
  await c.waitFor(`!!document.querySelector('button[aria-label="보내기"]:enabled')`);
  await c.ev(`document.querySelector('button[aria-label="보내기"]:enabled').click()`);
  await c.waitFor(`document.querySelectorAll('.md-file').length >= 4`, 30000);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '알겠어요')?.click()`);
  await sleep(1500); // each chip asks the server where its file is
  const chips = await c.ev(`return [...document.querySelectorAll('.md-file')].map(e => ({ text: e.lastElementChild.textContent, drag: e.draggable, missing: e.hasAttribute('data-missing'), title: e.title }))`);
  // README.md is not in the dummy repo, src/ is a folder: neither is dragged.
  assert.deepEqual(chips.map(x => [x.text, x.drag, x.missing]), [['src/b.ts:2', true, false], ['README.md', false, true], ['src/', false, false], ['a.txt', true, false]], JSON.stringify(chips));
  assert.match(chips[0].title, /끌어서 파일로 내보내기/);
  assert.doesNotMatch(chips[2].title, /끌어서/);
  const at = text => c.ev(`const e = [...document.querySelectorAll('.md-file')].find(x => x.textContent === '${text}'); e.scrollIntoView({ block: 'center' }); const r = e.getClientRects()[0]; return { x: r.x + r.width / 2, y: r.y + r.height / 2 }`);
  for (const name of ['src/b.ts:2', 'a.txt']) {
    const p = await at(name);
    await c.drag(p.x, p.y, p.x + 120, p.y - 60); await sleep(300);
  }
  const dragged = await c.ev(`return window.__dragged`);
  assert.equal(dragged.length, 2, 'one native drag for each chip: ' + JSON.stringify(dragged));
  assert.match(dragged[0], /\/repo\/src\/b\.ts$/);
  assert.match(dragged[1], /\/repo\/a\.txt$/);
  for (const file of dragged) assert.equal(draggablePath(file, dirname(s.repo)), file, 'main.js takes this path');
  assert.equal(await c.ev(`return !!document.querySelector('.quick')`), false, 'a drag does not open the chip menu');
  const p = await at('a.txt'); await c.click(p.x, p.y);
  await c.waitFor(`!!document.querySelector('.quick')`);
  await c.shot('file-chip-drag');
  assert.deepEqual(c.problems, [], 'no console errors');
  console.log('OK');
} finally { c.close(); await s.stop(); }
