import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, emptyView, reduce } from '../apps/web/src/chat-model.ts';
import { optimisticPatch, optimisticSettled, withOptimistic } from '../apps/web/src/chat-optimistic.ts';

// What a device draws before the PC answers (a sent message, a steer, /clear's divider) and how the server's own item takes its place.
const live = () => ({ ...emptyView(), ready: true });

test('a message drawn before the server confirms it is replaced by the server one without a second entrance', () => {
  let view = reduce(live(), { kind: 'pending', action: 'user', id: 'c1', text: 'hello', images: 0 });
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].pending, 'c1');
  view = reduce(view, { seq: 1, kind: 'user', text: 'hello', images: 0 });
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].pending, undefined);
  assert.equal(view.items[0].fresh, false);
  // Nothing drawn: a message from elsewhere still plays its entrance.
  view = reduce(view, { seq: 2, kind: 'user', text: 'other', images: 0 });
  assert.equal(view.items.at(-1).fresh, true);
});

test('a failed send takes its drawn message back', () => {
  let view = reduce(live(), { kind: 'pending', action: 'user', id: 'c1', text: 'hello' });
  view = reduce(view, { kind: 'pending-drop', id: 'c1' });
  assert.equal(view.items.length, 0);
  assert.equal(reduce(view, { kind: 'pending-drop', id: 'c1' }), view);
});

test('a drawn steer gives way to the queued one with the same client id, or to a new turn', () => {
  let view = reduce(live(), { kind: 'pending', action: 'steer', id: 'c1', text: 'more' });
  assert.deepEqual(view.steers.map(item => [item.uuid, item.pending]), [['c1', true]]);
  view = reduce(view, { seq: 1, kind: 'steer', phase: 'queued', uuid: 'u1', clientMessageId: 'c1', text: 'more' });
  assert.deepEqual(view.steers.map(item => item.uuid), ['u1']);
  let other = reduce(live(), { kind: 'pending', action: 'steer', id: 'c2', text: 'late' });
  other = reduce(other, { seq: 1, kind: 'user', text: 'late' });
  assert.equal(other.steers.length, 0);
  assert.equal(other.items.at(-1).fresh, false);
});

test('a queued steer that arrives without the client id still replaces the drawn one', () => {
  let view = reduce(live(), { kind: 'pending', action: 'steer', id: 'c1', text: 'more' });
  view = reduce(view, { seq: 1, kind: 'steer', phase: 'queued', uuid: 'u1', text: 'more' });
  assert.deepEqual(view.steers.map(item => [item.uuid, item.pending]), [['u1', undefined]]);
});

test('/clear draws its divider at once and the server divider takes its place', () => {
  let view = reduce(live(), { seq: 1, kind: 'user', text: 'a' });
  view = reduce(view, { kind: 'pending', action: 'clear', id: 'r1' });
  assert.deepEqual(view.items.map(item => [item.kind, item.pending]), [['user', undefined], ['divider', 'r1']]);
  view = reduce(view, { seq: 2, kind: 'divider', reason: 'clear' });
  assert.deepEqual(view.items.map(item => [item.kind, item.pending]), [['user', undefined], ['divider', undefined]]);
  assert.equal(view.items.at(-1).fresh, false);
});

test('a Codex sandbox and network pick shows at once and settles on the server state', () => {
  const patch = optimisticPatch({ sandbox: 'workspace-write', network: true });
  const state = { ...emptyState(), sandbox: 'read-only', network: false };
  assert.deepEqual([withOptimistic(state, patch).sandbox, withOptimistic(state, patch).network], ['workspace-write', true]);
  assert.equal(optimisticSettled(state, patch, 'network'), false);
  assert.equal(optimisticSettled({ ...state, network: true }, patch, 'network'), true);
});

test('a queued steer with a different client id does not remove a same-text pending steer', () => {
  let view = reduce(live(), { kind: 'pending', action: 'steer', id: 'local-a', text: 'continue' });
  view = reduce(view, { seq: 1, kind: 'steer', phase: 'queued', uuid: 'server-b', clientMessageId: 'remote-b', text: 'continue' });
  assert.deepEqual(view.steers.map(item => [item.uuid, item.pending]), [['local-a', true], ['server-b', undefined]]);
});
