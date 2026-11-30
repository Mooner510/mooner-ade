import test from 'node:test';
import assert from 'node:assert/strict';
import { noteBusy, resetTurns, soloTurn } from '../apps/local-server/src/usage-turns.js';

const t0 = 1_800_000_000_000;
test('usage turns: a pair counts only when no other chat of the agent worked between the readings', () => {
  resetTurns();
  noteBusy('claude', 'a', true, t0); noteBusy('claude', 'a', false, t0 + 60_000);
  assert.equal(soloTurn('claude', 'a', t0 + 500, t0 + 61_000, t0 + 62_000), true, 'alone');
  assert.equal(soloTurn('claude', 'a', t0 + 500, t0 + 30_000, t0 + 62_000), false, 'after reading cached from inside the turn');
  assert.equal(soloTurn('claude', 'a', t0 + 10_000, t0 + 61_000, t0 + 62_000), false, 'before reading taken well into the turn');
  noteBusy('codex', 'c', true, t0 + 10_000); noteBusy('codex', 'c', false, t0 + 20_000);
  assert.equal(soloTurn('claude', 'a', t0 + 500, t0 + 61_000, t0 + 62_000), true, 'another agent is another pool');
  noteBusy('claude', 'b', true, t0 + 30_000);
  assert.equal(soloTurn('claude', 'a', t0 + 500, t0 + 61_000, t0 + 62_000), false, 'another chat still working');
  noteBusy('claude', 'b', false, t0 + 40_000);
  assert.equal(soloTurn('claude', 'a', t0 + 500, t0 + 61_000, t0 + 62_000), false, 'another chat worked during the turn');
  assert.equal(soloTurn('claude', 'b', t0 + 30_000, t0 + 45_000, t0 + 46_000), false, 'and the other way round');
  noteBusy('claude', 'a', true, t0 + 100_000); noteBusy('claude', 'a', false, t0 + 160_000);
  assert.equal(soloTurn('claude', 'a', t0 + 100_200, t0 + 161_000, t0 + 162_000), true, 'a later turn alone counts again');
  assert.equal(soloTurn('claude', 'a', t0 + 50_000, t0 + 161_000, t0 + 162_000), false, 'before reading older than its own previous turn');
  assert.equal(soloTurn('claude', 'a', NaN, t0 + 161_000, t0 + 162_000), false, 'no reading time');
});
