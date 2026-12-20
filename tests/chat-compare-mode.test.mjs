// The way of looking at before/after pairs is one choice for all of them (apps/web/src/chat-compare-mode.ts).
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, String(value)); }, removeItem: key => { store.delete(key); } };
globalThis.window = { addEventListener() {} };
const { setCompareMode } = await import('../apps/web/src/chat-compare-mode.ts');

test('a choice is kept for the next start and a wrong value is refused', () => {
  setCompareMode('slide');
  assert.equal(store.get('ade-compare-mode'), 'slide');
  setCompareMode('nonsense');
  assert.equal(store.get('ade-compare-mode'), 'slide', 'unchanged');
  setCompareMode('flip');
  assert.equal(store.get('ade-compare-mode'), 'flip');
});
