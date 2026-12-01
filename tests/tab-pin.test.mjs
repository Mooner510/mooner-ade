import test from 'node:test';
import assert from 'node:assert/strict';
import { togglePin } from '../apps/web/src/tab-pin.ts';

test('pinning moves the tab to the front, after earlier pins', () => {
  const one = togglePin({ tabs: ['a', 'b', 'c'], pinned: [] }, 'c');
  assert.deepEqual(one, { tabs: ['c', 'a', 'b'], pinned: ['c'] });
  assert.deepEqual(togglePin(one, 'b'), { tabs: ['c', 'b', 'a'], pinned: ['c', 'b'] });
});
test('unpinning keeps the pinned run first and the tab right after it', () => {
  assert.deepEqual(togglePin({ tabs: ['c', 'b', 'a'], pinned: ['c', 'b'] }, 'c'), { tabs: ['b', 'c', 'a'], pinned: ['b'] });
});
test('a pin of a tab that is gone is dropped; an unknown tab is not pinned', () => {
  assert.deepEqual(togglePin({ tabs: ['a'], pinned: ['x'] }, 'a'), { tabs: ['a'], pinned: ['a'] });
  assert.deepEqual(togglePin({ tabs: ['a'], pinned: [] }, 'z'), { tabs: ['a'], pinned: [] });
});
