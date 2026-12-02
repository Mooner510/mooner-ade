import test from 'node:test';
import assert from 'node:assert/strict';

// The drawer's swipe-to-open gesture (apps/web/src/mobile.ts), driven with fake touch events and a fake element tree.
class FakeElement {
  constructor(options = {}) { Object.assign(this, { parentElement: null, scrollWidth: 300, clientWidth: 300, overflowX: 'visible', matches: false }, options); }
  closest() { return this.matches ? this : null; }
}

async function withDom(run) {
  const names = ['Element', 'document', 'getComputedStyle', 'requestAnimationFrame'];
  const saved = Object.fromEntries(names.map(name => [name, globalThis[name]]));
  const state = { dialogOpen: false };
  globalThis.Element = FakeElement;
  globalThis.document = { querySelector: selector => (state.dialogOpen && selector.includes('dialog[open]') ? {} : null) };
  globalThis.getComputedStyle = element => ({ overflowX: element.overflowX });
  globalThis.requestAnimationFrame = fn => fn();
  try { await run(state); } finally {
    for (const name of names) { if (saved[name] === undefined) delete globalThis[name]; else globalThis[name] = saved[name]; }
  }
}

async function make(target = new FakeElement()) {
  const { swipeOpen } = await import('../apps/web/src/mobile.ts');
  const handlers = {}, nav = { style: {}, offsetWidth: 300 }, opened = [];
  swipeOpen({ addEventListener: (type, fn) => { handlers[type] = fn; }, removeEventListener: () => {} }, nav, () => opened.push(1));
  const touch = (x, y, t, count = 1) => ({ touches: Array.from({ length: count }, () => ({ clientX: x, clientY: y })), timeStamp: t, target, cancelable: true, preventDefault() { this.prevented = true; } });
  const gesture = points => {
    handlers.touchstart(touch(...points[0]));
    const moves = points.slice(1).map(point => { const event = touch(...point); handlers.touchmove(event); return event; });
    handlers.touchend({ touches: [], timeStamp: points.at(-1)[2] });
    return moves;
  };
  return { nav, opened, gesture };
}

test('swipeOpen: a long or quick swipe to the right opens the drawer, a short slow one springs back', () => withDom(async () => {
  const slow = await make(); slow.gesture([[50, 400, 0], [80, 402, 200], [110, 402, 400], [150, 402, 600]]); // 100 of 300 px, slowly: not a third
  assert.equal(slow.opened.length, 0); assert.equal(slow.nav.style.transform, '');
  const far = await make(); const moves = far.gesture([[40, 400, 0], [140, 401, 300], [200, 401, 600], [250, 401, 900]]); // 210 px
  assert.equal(far.opened.length, 1); assert.ok(moves.at(-1).prevented, 'the drag takes the touch from the page');
  const flick = await make(); flick.gesture([[50, 400, 0], [80, 400, 20], [110, 400, 40]]); // 60 px in 40 ms
  assert.equal(flick.opened.length, 1);
}));

test('swipeOpen: a leftward, vertical or two-finger drag is not ours', () => withDom(async () => {
  const left = await make(); left.gesture([[250, 400, 0], [200, 400, 100], [100, 400, 200]]); assert.equal(left.opened.length, 0);
  const scroll = await make(); scroll.gesture([[50, 400, 0], [60, 440, 50], [80, 520, 100], [300, 600, 150]]); assert.equal(scroll.opened.length, 0);
  const pinch = await make(); pinch.gesture([[50, 400, 0, 2], [200, 400, 100, 2], [300, 400, 150, 2]]); assert.equal(pinch.opened.length, 0);
}));

test('swipeOpen: fields, the terminal, sideways scrollers and any open dialog keep the drag', () => withDom(async state => {
  const { swipeOpenBlocked } = await import('../apps/web/src/mobile.ts');
  const editor = await make(new FakeElement({ matches: true })); editor.gesture([[50, 400, 0], [200, 400, 100], [300, 400, 150]]);
  assert.equal(editor.opened.length, 0, 'a field, the terminal and the editor keep their own drag');
  const scroller = new FakeElement({ scrollWidth: 900, overflowX: 'auto' });
  assert.equal(swipeOpenBlocked(new FakeElement({ parentElement: scroller })), true);
  assert.equal(swipeOpenBlocked(new FakeElement({ scrollWidth: 900, overflowX: 'visible' })), false);
  state.dialogOpen = true;
  const modal = await make(); modal.gesture([[50, 400, 0], [200, 400, 100], [300, 400, 150]]);
  assert.equal(modal.opened.length, 0, 'nothing opens under settings or another dialog');
}));
