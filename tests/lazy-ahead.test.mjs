import assert from 'node:assert/strict';
import test from 'node:test';
import { AHEAD_MAX, aheadKey, createLazyAhead } from '../apps/web/src/lazy-ahead.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
test('a card on screen is fetched once, a few at a time, and one that left before its turn is not', async () => {
  const asked = [], answers = new Map();
  const ahead = createLazyAhead((ref, limit, withInput, max) => { asked.push([ref, limit, withInput, max]); return new Promise((resolve, reject) => answers.set(ref, { resolve, reject })); });
  for (const ref of ['a', 'b', 'c']) ahead.want(ref, 1000, true);
  ahead.want('a', 1000, true);
  const leave = ahead.want('d', 1000, true); ahead.want('e', undefined, false); leave();
  assert.deepEqual(asked, ['a', 'b', 'c'].map(ref => [ref, 1000, true, AHEAD_MAX]));
  assert.ok(ahead.pending(aheadKey('a', 1000, true)), 'opening it now waits for the one on its way');
  answers.get('a').resolve({ content: 'x', contentSize: 9 }); await tick(); await tick();
  assert.deepEqual(ahead.peek(aheadKey('a', 1000, true)), { content: 'x', contentSize: 9 });
  assert.equal(ahead.pending(aheadKey('a', 1000, true)), undefined);
  assert.equal(ahead.peek(aheadKey('a', 0, true)), undefined, 'another ask is another answer');
  assert.deepEqual(asked.at(-1), ['e', undefined, false, AHEAD_MAX]);

  answers.get('b').resolve({ skipped: true }); answers.get('c').reject(new Error('link')); await tick(); await tick();
  assert.equal(ahead.peek(aheadKey('b', 1000, true)), undefined);
  ahead.want('b', 1000, true); ahead.want('c', 1000, true);
  assert.equal(asked.filter(([ref]) => ref === 'b').length, 1, 'a big one is not asked for again');
  assert.equal(asked.filter(([ref]) => ref === 'c').length, 2, 'a failed one is');
});
