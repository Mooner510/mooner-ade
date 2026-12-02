import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultSlots, takeSlot } from '../scripts/test.mjs';

test('a full test run takes one of a few machine-wide slots; a slot held by a dead run is free again', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-slots-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const live = new Set([101, 102]), isAlive = pid => live.has(pid);
  const first = takeSlot(root, 2, { pid: 101, isAlive }), second = takeSlot(root, 2, { pid: 102, isAlive });
  assert.ok(first && second && first.dir !== second.dir);
  assert.equal(takeSlot(root, 2, { pid: 103, isAlive }), null, 'both slots are held by live runs');
  first.release();
  const third = takeSlot(root, 2, { pid: 103, isAlive });
  assert.equal(third.dir, first.dir, 'a released slot is taken');
  live.delete(102);
  const fourth = takeSlot(root, 2, { pid: 104, isAlive: pid => pid === 103 || pid === 104 });
  assert.equal(fourth.dir, second.dir, 'a dead run\'s slot is taken over');
  assert.equal(fs.readFileSync(path.join(fourth.dir, 'pid'), 'utf8'), '104');
});

test('the number of slots follows the CPU count, between one and three', () => {
  assert.deepEqual([2, 4, 8, 12, 16, 64].map(defaultSlots), [1, 1, 2, 3, 3, 3]);
});
