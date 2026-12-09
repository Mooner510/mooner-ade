// VERIFY_TAB=<name> node scripts/verify/t-chat-compare.mjs
// A before/after pair (```ade-compare, apps/web/src/ChatCompare.tsx) in a dummy Claude chat. It boots a server of its own (this checkout's apps/web/dist: run
// `pnpm --filter @mooner/ade-web exec vite build` first) and drives your tab of the shared Chrome there, so it does not depend on which checkout main serves.
import assert from 'node:assert/strict';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { boot, sleep, S } from './lib.mjs';
import { connect } from './cdp.mjs';

const s = await boot(), c = await connect();
try {
  await cp(join(S, 'repo/media'), join(s.repo, 'media'), { recursive: true });
  await c.send('Page.navigate', { url: `${s.origin}/#token=${s.token}` });
  await sleep(2500);
  await c.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === '건너뛰기')`);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '건너뛰기').click()`); await sleep(1000);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('/tmp/') || b.textContent.startsWith('repo') && b.textContent.includes('/Users')).click()`); await sleep(2000);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Claude')).click()`);
  const chat = '', box = `${chat} textarea[aria-label="메시지 입력"]`;
  await c.waitFor(`!!document.querySelector('${box}')`, 15000);
  await c.ev(`const t = document.querySelector('${box}'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'comparesho'); t.dispatchEvent(new Event('input', { bubbles: true }))`);
  await sleep(500);
  await c.waitFor(`!!document.querySelector('${chat} button[aria-label="보내기"]:enabled')`);
  await c.ev(`document.querySelector('${chat} button[aria-label="보내기"]:enabled').click()`);
  await c.waitFor(`document.querySelectorAll('${chat} .ba').length === 3`, 30000);
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '알겠어요')?.click()`);
  await c.waitFor(`[...document.querySelectorAll('.ba img')].filter(i => i.complete && i.naturalWidth).length >= 4`, 15000);
  // First-run tips blur the page behind them; close whichever is up before a picture is taken.
  const shot = async name => { for (let i = 0; i < 4; i++) { const hit = await c.ev(`const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '알겠어요'); b?.click(); return !!b`); if (!hit) break; await sleep(400); } await sleep(300); return c.shot(name); };
  const ba = n => `document.querySelectorAll('.ba')[${n}]`;
  const show = n => c.ev(`${ba(n)}.scrollIntoView({ block: 'center' })`).then(() => sleep(300));
  const rect = (n, sel) => c.ev(`const e = ${ba(n)}${sel ? `.querySelector('${sel}')` : ''}; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }`);
  // A mode change resizes the block: bring it back to the middle of the screen before the mouse touches it.
  const mode = (n, label) => c.ev(`[...${ba(n)}.querySelectorAll('.ba-modes button')].find(b => b.textContent === '${label}').click()`).then(() => sleep(250)).then(() => show(n));

  // 1. Default: both pictures side by side under the chips 이전 / 이후, the pictures open the enlarged view.
  await show(0);
  assert.deepEqual(await c.ev(`return [...${ba(0)}.querySelectorAll('.ba-side .ba-chip')].map(e => e.textContent)`), ['이전', '이후']);
  assert.equal(await c.ev(`return ${ba(0)}.querySelector('.ba-title').textContent`), '로그인 화면');
  const [left, right] = await c.ev(`return [...${ba(0)}.querySelectorAll('.ba-side')].map(e => e.getBoundingClientRect().x)`);
  assert.ok(right > left + 100, 'two columns');
  await shot('compare-1-side');
  // 2. Slider: the handle starts in the middle, a drag and the arrow keys move it, after the handle is the after picture.
  await mode(0, '슬라이더');
  const stage = await rect(0, '.ba-stage'), handle = () => c.ev(`return +${ba(0)}.querySelector('[role=slider]').getAttribute('aria-valuenow')`);
  assert.equal(await handle(), 50);
  const clip = () => c.ev(`return getComputedStyle(${ba(0)}.querySelector('.ba-img[data-side=after]')).clipPath`);
  assert.equal(await clip(), "inset(0px 0px 0px 50%)", 'the after picture starts at the handle: ' + await clip());
  await c.drag(stage.x + stage.w * 0.5, stage.y + stage.h / 2, stage.x + stage.w * 0.2, stage.y + stage.h / 2);
  assert.ok(Math.abs(await handle() - 20) <= 2, 'drag to 20%: ' + await handle());
  await c.ev(`${ba(0)}.querySelector('[role=slider]').focus()`);
  await c.key('ArrowRight', 'ArrowRight');
  assert.ok(Math.abs(await handle() - 25) <= 1, 'arrow +5: ' + await handle());
  await c.key('End', 'End'); assert.equal(await handle(), 100);
  await c.key('Home', 'Home'); assert.equal(await handle(), 0);
  await c.drag(stage.x + stage.w * 0.5, stage.y + stage.h / 2, stage.x + stage.w * 0.5, stage.y + stage.h / 2);
  await shot('compare-2-slide');
  // 3. Flip: one place, the chips choose (a tap on the picture flips too); the other picture is hidden.
  await mode(0, '전환');
  const visible = () => c.ev(`return [...${ba(0)}.querySelectorAll('.ba-img')].filter(i => getComputedStyle(i).visibility === 'visible').map(i => i.dataset.side)`);
  assert.deepEqual(await visible(), ['after']);
  await c.ev(`[...${ba(0)}.querySelectorAll('.ba-flip .ba-chip')].find(b => b.textContent === '이전').click()`); await sleep(150);
  assert.deepEqual(await visible(), ['before']);
  const stage2 = await rect(0, '.ba-stage');
  await c.click(stage2.x + stage2.w * 0.7, stage2.y + stage2.h * 0.7); await sleep(150);
  assert.deepEqual(await visible(), ['after'], 'a tap on the picture flips');
  await shot('compare-3-flip');
  // 4. A tall pair with labels: the stage keeps the picture's shape (no bars around it), and the labels replace 이전 / 이후.
  await show(1);
  assert.deepEqual(await c.ev(`return [...${ba(1)}.querySelectorAll('.ba-side .ba-chip')].map(e => e.textContent)`), ['수정 전', '수정 후']);
  await mode(1, '슬라이더');
  const tall = await rect(1, '.ba-stage');
  assert.ok(Math.abs(tall.w / tall.h - 300 / 640) < 0.02 && tall.w < 400, `stage ratio ${tall.w}x${tall.h}`);
  await shot('compare-4-tall');
  // 5. A missing picture: the pair falls back to side by side, with the server's reason, and no mode switch.
  await show(2);
  await c.waitFor(`${ba(2)}.querySelector('.ba-failed')`, 8000).catch(() => {});
  assert.equal(await c.ev(`return !!${ba(2)}.querySelector('.ba-modes')`), false);
  assert.match(await c.ev(`return ${ba(2)}.querySelector('.ba-failed').textContent`), /이미지를 불러올 수 없어요/);
  await shot('compare-5-missing');
  // 6. A narrow chat column stacks the sides.
  await c.send('Emulation.setDeviceMetricsOverride', { width: 560, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(600);
  await show(0); await mode(0, '나란히');
  const [top, bottom] = await c.ev(`return [...${ba(0)}.querySelectorAll('.ba-side')].map(e => e.getBoundingClientRect().y)`);
  console.log('narrow sides y:', top, bottom);
  await shot('compare-6-narrow');
  await c.send('Emulation.clearDeviceMetricsOverride');
  assert.deepEqual(c.problems, [], 'no console errors');
  console.log('OK');
} finally { c.close(); await s.stop(); }
