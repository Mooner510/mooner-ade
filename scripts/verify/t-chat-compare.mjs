// VERIFY_TAB=<name> node scripts/verify/t-chat-compare.mjs   (or VERIFY_OUT=<folder with env.json {"cdp": "http://127.0.0.1:<port>"}> for a Chrome of your own)
// A before/after pair (```ade-compare, apps/web/src/ChatCompare.tsx) in a dummy Claude chat. It boots a server of its own (this checkout's apps/web/dist: run
// `pnpm --filter @mooner/ade-web exec vite build` first) and drives your tab of the shared Chrome there, so it does not depend on which checkout main serves.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import { join } from 'node:path';
import { boot, sleep } from './lib.mjs';
import { connect } from './cdp.mjs';

// Sample screens: flat rectangles on a dark page, enough to see what moved. `draw(rect)` paints one picture.
function png(width, height, draw) {
  const px = Array.from({ length: height }, () => Array.from({ length: width }, () => [24, 26, 30]));
  draw((x, y, w, h, color) => { for (let j = Math.max(0, y); j < Math.min(height, y + h); j++) for (let i = Math.max(0, x); i < Math.min(width, x + w); i++) px[j][i] = color; });
  const raw = Buffer.concat(px.map(row => Buffer.from([0, ...row.flat()])));
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const login = after => r => {
  r(0, 0, 640, 48, [40, 44, 52]); r(24, 16, 120, 16, [120, 126, 138]); r(180, 90, 280, 28, [70, 74, 84]); r(180, 140, 280, 28, [70, 74, 84]);
  r(180, 200, 280, 40, after ? [47, 179, 214] : [90, 94, 104]); r(300, 212, 40, 16, after ? [6, 20, 26] : [180, 184, 192]); r(180, 280, 200, 10, [60, 64, 72]);
  if (after) { r(180, 260, 140, 28, [63, 185, 80]); r(560, 8, 60, 32, [232, 121, 173]); }
};
const tallScreen = after => r => { r(0, 0, 300, 40, [40, 44, 52]); r(20, 80, 260, 30, [70, 74, 84]); r(20, 140, 260, 44, after ? [47, 179, 214] : [90, 94, 104]); if (after) r(20, 210, 260, 30, [63, 185, 80]); };

const s = await boot(), c = await connect();
try {
  await mkdir(join(s.repo, 'media'));
  for (const [name, data] of [['cmp-before', png(640, 400, login(false))], ['cmp-after', png(640, 400, login(true))], ['cmp-tall-before', png(300, 640, tallScreen(false))], ['cmp-tall-after', png(300, 640, tallScreen(true))]]) await writeFile(join(s.repo, 'media', `${name}.png`), data);
  await c.send('Page.navigate', { url: `${s.origin}/#token=${s.token}` });
  await sleep(2500);
  await c.ev(`localStorage.removeItem('ade-compare-mode'); return 1`);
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
  // The title is as far from the card's top edge as from its left edge (a row taller than its text left it floating in extra space).
  const gap = await c.ev(`const card = ${ba(0)}.getBoundingClientRect(), title = ${ba(0)}.querySelector('.ba-title').getBoundingClientRect(); return { top: title.top - card.top, left: title.left - card.left, bottom: ${ba(0)}.querySelector('.ba-side').getBoundingClientRect().top - title.bottom }`);
  assert.ok(Math.abs(gap.top - gap.left) <= 2 && Math.abs(gap.bottom - gap.top) <= 4, 'title spacing ' + JSON.stringify(gap));
  await shot('compare-1-side');
  // 2. Slider: the handle starts in the middle, a drag and the arrow keys move it, after the handle is the after picture.
  await mode(0, '슬라이더');
  // A chat at its bottom follows it: scroll up by the wheel once so it lets go, or the card leaves the screen before the drag.
  await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 800, y: 400, deltaX: 0, deltaY: -300 }); await sleep(600); await show(0);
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
  // The way of looking is one choice for every pair: flip was picked on the first, so the others flip too (the missing one has no modes), and it is kept.
  assert.deepEqual(await c.ev(`return [...document.querySelectorAll('.ba')].map(e => e.querySelector('.ba-stage')?.dataset.mode ?? 'side')`), ['flip', 'flip', 'side'], 'every pair follows the one choice');
  assert.deepEqual(await c.ev(`return [...document.querySelectorAll('.ba-modes')].map(e => e.querySelector('[aria-pressed=true]').textContent)`), ['전환', '전환']);
  assert.equal(await c.ev(`return localStorage.getItem('ade-compare-mode')`), 'flip', 'kept for the next start');
  // 3b. The zoom icon: the pair large in a window of its own, in the mode it is in, closed by Esc or the close button.
  assert.equal(await c.ev(`return !!document.querySelector('dialog.compare-modal')`), false);
  await c.ev(`${ba(0)}.querySelector('.ba-zoom').click()`); await sleep(500);
  assert.equal(await c.ev(`return !!document.querySelector('dialog.compare-modal[open]')`), true, 'the zoom icon opens the large view');
  const big = await c.ev(`const d = document.querySelector('dialog.compare-modal'), s = d.querySelector('.ba-stage'), r = s.getBoundingClientRect(), o = ${ba(0)}.querySelector('.ba-stage').getBoundingClientRect(); return { mode: s.dataset.mode, w: r.width, small: o.width, title: d.querySelector('.ba-title')?.textContent, close: !!d.querySelector('button[aria-label="닫기"]'), zoom: !!d.querySelector('.ba-zoom') }`);
  assert.equal(big.mode, 'flip', 'the large view is in the same mode'); assert.ok(big.w > big.small * 1.3, `larger than the card: ${big.w} vs ${big.small}`);
  assert.deepEqual([big.title, big.close, big.zoom], ['로그인 화면', true, false]);
  await shot('compare-3b-zoomed');
  // a change of mode inside the large view is the same choice
  await c.ev(`[...document.querySelector('dialog.compare-modal').querySelectorAll('.ba-modes button')].find(b => b.textContent === '나란히').click()`); await sleep(300);
  assert.equal(await c.ev(`return localStorage.getItem('ade-compare-mode')`), 'side');
  assert.equal(await c.ev(`return document.querySelectorAll('dialog.compare-modal .ba-side').length`), 2, 'both sides in the large view, whole');
  await c.key('Escape', 'Escape'); await sleep(500);
  assert.equal(await c.ev(`return !!document.querySelector('dialog.compare-modal')`), false, 'Esc closes it');
  await c.ev(`${ba(0)}.querySelector('.ba-zoom').click()`); await sleep(400);
  await c.ev(`document.querySelector('dialog.compare-modal button[aria-label="닫기"]').click()`); await sleep(500);
  assert.equal(await c.ev(`return !!document.querySelector('dialog.compare-modal')`), false, 'the close button closes it');
  await mode(0, '전환'); await show(1);
  // 4. A tall pair with labels: the stage keeps the picture's shape (no bars around it), and the labels replace 이전 / 이후.
  await show(1);
  await mode(1, '나란히');
  assert.deepEqual(await c.ev(`return [...${ba(1)}.querySelectorAll('.ba-side .ba-chip')].map(e => e.textContent)`), ['수정 전', '수정 후']);
  await mode(1, '슬라이더');
  const tall = await rect(1, '.ba-stage');
  assert.ok(Math.abs(tall.w / tall.h - 300 / 640) < 0.02 && tall.w < 400, `stage ratio ${tall.w}x${tall.h}`);
  await shot('compare-4-tall');
  // 4b. The same tall pair enlarged in a wide window.
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }); await sleep(400);
  await show(1); await shot('compare-4a-tall-card');
  // The picture sits in the middle of its card and of the large view, not against the left edge.
  const offCenter = root => c.ev(`const b = ${root}, o = b.getBoundingClientRect(), r = b.querySelector('.ba-stage').getBoundingClientRect(); return (r.x + r.width / 2) - (o.x + o.width / 2)`);
  assert.ok(Math.abs(await offCenter(ba(1))) <= 1, 'centred in the card: ' + await offCenter(ba(1)));
  await c.ev(`${ba(1)}.querySelector('.ba-zoom').click()`); await sleep(500);
  await shot('compare-4b-tall-zoomed');
  const zoomed = `document.querySelector('dialog.compare-modal .ba')`;
  assert.ok(Math.abs(await offCenter(zoomed)) <= 1, 'centred in the large view: ' + await offCenter(zoomed));
  const overflow = () => c.ev(`const d = document.querySelector('dialog.compare-modal'); return d.scrollHeight - d.clientHeight`);
  assert.equal(await overflow(), 0, 'the taller picture still fits without scrolling');
  const pick = label => c.ev(`[...document.querySelectorAll('dialog.compare-modal .ba-modes button')].find(b => b.textContent === '${label}').click()`).then(() => sleep(400));
  await pick('나란히'); await shot('compare-4c-tall-zoomed-side');
  assert.equal(await overflow(), 0, 'side by side fits too');
  await pick('슬라이더');
  await c.key('Escape', 'Escape'); await sleep(500);
  await c.send('Emulation.clearDeviceMetricsOverride'); await sleep(300);
  // 5. A missing picture: the pair falls back to side by side, with the server's reason, and no mode switch.
  await show(2);
  await c.waitFor(`${ba(2)}.querySelector('.ba-failed')`, 8000).catch(() => {});
  assert.equal(await c.ev(`return !!${ba(2)}.querySelector('.ba-modes')`), false);
  assert.match(await c.ev(`return ${ba(2)}.querySelector('.ba-failed').textContent`), /이미지를 불러올 수 없어요/);
  await shot('compare-5-missing');
  // 6. A narrow chat column stacks the sides (the pair's own width, not the window's, decides: a container query).
  await c.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(600);
  await show(0); await mode(0, '나란히');
  const [top, bottom] = await c.ev(`return [...${ba(0)}.querySelectorAll('.ba-side')].map(e => e.getBoundingClientRect().y)`);
  assert.ok(bottom > top + 50, `a narrow column stacks the sides: ${top} / ${bottom}`);
  await shot('compare-6-narrow');
  await c.send('Emulation.clearDeviceMetricsOverride');
  assert.deepEqual(c.problems, [], 'no console errors');
  console.log('OK');
} finally { c.close(); await s.stop(); }
