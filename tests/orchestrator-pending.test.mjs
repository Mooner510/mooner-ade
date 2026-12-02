// The orchestrator panel's requests shown at once (apps/web/src/orchestrator-pending.ts): until the server's overview shows the chat took the request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PENDING_KEEP, pendingEntry, settle, withPending } from '../apps/web/src/orchestrator-pending.ts';

const idle = { id: 'a', status: 'idle', turnAt: 100, lastEventAt: 200, flags: ['uncommitted'], finish: 'commit it' };

test('a request shows the card working, with nothing left to flag or finish', () => {
  const entry = pendingEntry(idle, 'finish', 5_000);
  const shown = withPending(idle, entry);
  assert.deepEqual([shown.status, shown.flags, shown.finish, shown.pending], ['working', [], undefined, 'finish']);
  assert.equal(withPending(idle, undefined), idle);
});

test('a request ends when the server catches up, never by comparing clocks', () => {
  const pending = { a: pendingEntry(idle, 'finish', 5_000) };
  // Nothing new yet: the same object back.
  assert.equal(settle(pending, [idle], 6_000), pending);
  // A phone's clock far ahead of the PC's does not end it early or keep it.
  assert.equal(settle(pending, [{ ...idle, lastEventAt: 9_999_999 - 1 }], 6_000).a, undefined);
  assert.deepEqual(settle(pending, [{ ...idle, status: 'working' }], 6_000), {});
  assert.deepEqual(settle(pending, [{ ...idle, turnAt: 101 }], 6_000), {});
  assert.deepEqual(settle(pending, [], 6_000), {});
  assert.deepEqual(settle(pending, [idle], 5_000 + PENDING_KEEP + 1), {});
});
