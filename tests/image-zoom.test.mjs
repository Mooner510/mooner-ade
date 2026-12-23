import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clampZoom, IMAGE_ZOOM_HOME, isZoomed, wheelFactor, zoomAt } from '../apps/web/src/image-zoom.ts';

test('zooming keeps the point under the pointer fixed', () => {
  const next = zoomAt(IMAGE_ZOOM_HOME, 2, 100, 50, 800, 600);
  assert.equal(next.scale, 2);
  // point q under p satisfies p = pan + scale * q: q was (100, 50) before and still is.
  assert.equal((100 - next.x) / next.scale, 100);
  assert.equal((50 - next.y) / next.scale, 50);
});

test('zoom is limited and the picture cannot be dragged off its frame', () => {
  assert.equal(zoomAt(IMAGE_ZOOM_HOME, 1000, 0, 0, 800, 600).scale, 8);
  assert.equal(zoomAt(IMAGE_ZOOM_HOME, 0.0001, 0, 0, 800, 600).scale, 1);
  assert.deepEqual(clampZoom({ scale: 2, x: 5000, y: -5000 }, 800, 600), { scale: 2, x: 400, y: -300 });
  assert.deepEqual(clampZoom({ scale: 0.5, x: 50, y: 50 }, 800, 600), { scale: 1, x: 0, y: 0 });
  // Zoomed out from the original size is impossible, even after a zoom in.
  assert.equal(zoomAt({ scale: 2, x: 0, y: 0 }, 0.01, 0, 0, 800, 600).scale, 1);
});

test('a picture may grow past its own frame up to the window edge', () => {
  const view = { cx: 500, cy: 400, width: 1000, height: 800 };
  // 800x600 frame centered in a 1000x800 window: at 2x it is 1600x1200, wider than the window, so it can move until its edge meets the window's.
  assert.deepEqual(clampZoom({ scale: 2, x: 5000, y: -5000 }, 800, 600, view), { scale: 2, x: 300, y: -200 });
  // At 1.2x it is 960x720, still inside the window: it may sit anywhere inside the window (not cut at the original frame), but not leave it.
  assert.deepEqual(clampZoom({ scale: 1.2, x: 10, y: -10 }, 800, 600, view), { scale: 1.2, x: 10, y: -10 });
  assert.deepEqual(clampZoom({ scale: 1.2, x: 50, y: 50 }, 800, 600, view), { scale: 1.2, x: 20, y: 40 });
  assert.equal(zoomAt(IMAGE_ZOOM_HOME, 2, 0, 0, 800, 600, view).scale, 2);
});

test('a pinch on a picture smaller than the window follows the fingers on both axes', () => {
  // A phone (390x844) with a wide 382x215 picture: after 2x it is 764x430: wider than the window, but still shorter than it.
  const view = { cx: 195, cy: 422, width: 390, height: 844 };
  const next = zoomAt(IMAGE_ZOOM_HOME, 2, -150, -80, 382, 215, view);
  assert.equal(next.scale, 2);
  assert.equal((-150 - next.x) / next.scale, -150);
  assert.equal((-80 - next.y) / next.scale, -80);
  // Back at the original size it is centered again.
  assert.deepEqual(zoomAt(next, 0.01, -150, -80, 382, 215, view), IMAGE_ZOOM_HOME);
});

test('the original size is the home state', () => {
  assert.equal(isZoomed(IMAGE_ZOOM_HOME), false);
  assert.equal(isZoomed({ scale: 1, x: 3, y: 0 }), true);
});

test('wheel up zooms in, wheel down zooms out, pinch is finer per pixel step', () => {
  assert.ok(wheelFactor(-100, 0, false) > 1);
  assert.ok(wheelFactor(100, 0, false) < 1);
  assert.ok(wheelFactor(-1, 0, true) > wheelFactor(-1, 0, false));
});

test('the enlarged picture keeps the invisible ring that stops drag trails', () => {
  // Without it a drag leaves 1px lines around the picture on a 1x screen (Chromium repaints too small an area).
  const css = readFileSync(new URL('../apps/web/src/style.css', import.meta.url), 'utf8');
  assert.match(css, /dialog\.image-modal \.image-zoom img \{[^}]*box-shadow: 0 0 0 2px transparent/);
});
