import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.equal(zoomAt(IMAGE_ZOOM_HOME, 0.0001, 0, 0, 800, 600).scale, 0.5);
  assert.deepEqual(clampZoom({ scale: 2, x: 5000, y: -5000 }, 800, 600), { scale: 2, x: 400, y: -300 });
  assert.deepEqual(clampZoom({ scale: 0.5, x: 50, y: 50 }, 800, 600), { scale: 0.5, x: 0, y: 0 });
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
