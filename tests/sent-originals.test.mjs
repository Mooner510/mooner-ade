import test from 'node:test';
import assert from 'node:assert/strict';
import { forgetOriginals, ORIGINALS_MAX_CHARS, ORIGINALS_MAX_ITEMS, originalOf, rememberOriginal } from '../apps/web/src/sent-originals.ts';

test('the enlarged view gets the full picture behind a preview, and the preview itself for anything else', () => {
  forgetOriginals();
  rememberOriginal('data:image/jpeg;base64,small', 'data:image/png;base64,full');
  assert.equal(originalOf('data:image/jpeg;base64,small'), 'data:image/png;base64,full');
  assert.equal(originalOf('data:image/jpeg;base64,other'), 'data:image/jpeg;base64,other');
});

test('only the most recent pictures are kept', () => {
  forgetOriginals();
  for (let i = 0; i < ORIGINALS_MAX_ITEMS + 3; i++) rememberOriginal(`p${i}`, `o${i}`);
  assert.equal(originalOf('p0'), 'p0');
  assert.equal(originalOf('p2'), 'p2');
  assert.equal(originalOf('p3'), 'o3');
  assert.equal(originalOf(`p${ORIGINALS_MAX_ITEMS + 2}`), `o${ORIGINALS_MAX_ITEMS + 2}`);
});

test('the memory cap drops the oldest, but a single large picture stays', () => {
  forgetOriginals();
  const big = 'x'.repeat(Math.floor(ORIGINALS_MAX_CHARS * 0.6));
  rememberOriginal('a', big); rememberOriginal('b', big);
  assert.equal(originalOf('a'), 'a');
  assert.equal(originalOf('b'), big);
  forgetOriginals();
  rememberOriginal('huge', 'y'.repeat(ORIGINALS_MAX_CHARS + 10));
  assert.equal(originalOf('huge').length, ORIGINALS_MAX_CHARS + 10);
});

test('a preview that is its own original is not stored', () => {
  forgetOriginals();
  rememberOriginal('same', 'same');
  assert.equal(originalOf('same'), 'same');
});
