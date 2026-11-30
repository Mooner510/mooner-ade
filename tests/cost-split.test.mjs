import test from 'node:test';
import assert from 'node:assert/strict';
import { costSplit, costPart } from '../apps/web/src/cost-split.ts';

const tokens = { input: 1000, output: 200, cacheRead: 50_000, cacheCreate: 4000 };
const sum = split => Object.values(split).reduce((a, b) => a + b, 0);

test('cost split: the parts add up to the reported total', () => {
  const split = costSplit(tokens, 0.42, 'claude-opus-4-1');
  assert.ok(Math.abs(sum(split) - 0.42) < 1e-12);
  // weights: input 1000, output 1000, read 5000 (0.1x), write 5000 (1.25x)
  assert.ok(Math.abs(split.input / split.output - 1) < 1e-12);
  assert.ok(Math.abs(split.cacheRead / split.cacheCreate - 1) < 1e-12);
});

test('cost split: cache read follows the model price', () => {
  const cheap = costSplit(tokens, 1, 'claude-sonnet-5-5'), plain = costSplit(tokens, 1, 'claude-sonnet-4-5');
  assert.ok(cheap.cacheRead < plain.cacheRead);
});

test('cost split: no cost or no tokens gives nothing', () => {
  assert.equal(costSplit(tokens, null, 'x'), null);
  assert.equal(costSplit(tokens, 0, 'x'), null);
  assert.equal(costSplit({ input: 0, output: 0, cacheRead: 0, cacheCreate: 0 }, 1, 'x'), null);
  assert.equal(costSplit(null, 1, 'x'), null);
});

test('cost part text', () => {
  assert.equal(costPart(0.1234, 0.4, v => v.toFixed(4)), '$0.1234 (31%)');
  assert.equal(costPart(0.0001, 0.4, v => v.toFixed(4)), '$0.0001 (<1%)');
});
