// The orchestration mode's motion (apps/web/src/orchestration/motion.ts): an item that leaves a list stays where it was, marked leaving, until
// its fade ends; one that comes back is simply there again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { presence } from '../apps/web/src/orchestration/motion.ts';

const key = item => item.id;
const shown = list => list.map(entry => `${entry.key}${entry.leaving ? '~' : ''}`);

test('an item that leaves stays at its place, marked leaving', () => {
  const ghosts = new Map();
  const first = presence([{ id: 'a' }, { id: 'b' }, { id: 'c' }], key, [], ghosts);
  assert.deepEqual(shown(first), ['a', 'b', 'c']);
  const second = presence([{ id: 'a' }, { id: 'c' }], key, first, ghosts);
  assert.deepEqual(shown(second), ['a', 'b~', 'c'], 'b fades where it was, c does not jump into its place yet');
  assert.ok(ghosts.has('b'));
  // A new item comes in while b is still fading.
  const third = presence([{ id: 'a' }, { id: 'c' }, { id: 'd' }], key, second, ghosts);
  assert.deepEqual(shown(third), ['a', 'b~', 'c', 'd']);
  // Its fade over (usePresence drops the ghost), b is gone.
  ghosts.delete('b');
  assert.deepEqual(shown(presence([{ id: 'a' }, { id: 'c' }, { id: 'd' }], key, third, ghosts)), ['a', 'c', 'd']);
});

test('an item that comes back while leaving is there again, once', () => {
  const ghosts = new Map();
  const first = presence([{ id: 'a' }, { id: 'b' }], key, [], ghosts);
  const gone = presence([{ id: 'a' }], key, first, ghosts);
  assert.deepEqual(shown(gone), ['a', 'b~']);
  const back = presence([{ id: 'a' }, { id: 'b', v: 2 }], key, gone, ghosts);
  assert.deepEqual(shown(back), ['a', 'b']);
  assert.equal(ghosts.size, 0);
  assert.equal(back[1].item.v, 2, 'the item as it is now, not the one that left');
});

test('a leaving item is not counted as leaving twice, and the last one out leaves the list empty after its fade', () => {
  const ghosts = new Map();
  const first = presence([{ id: 'a' }], key, [], ghosts);
  const gone = presence([], key, first, ghosts);
  assert.deepEqual(shown(gone), ['a~']);
  assert.deepEqual(shown(presence([], key, gone, ghosts)), ['a~'], 'still fading on the next render');
  ghosts.clear();
  assert.deepEqual(presence([], key, gone, ghosts), []);
});
