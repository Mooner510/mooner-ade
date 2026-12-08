import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIRM_MS, coldMinutes, createBus } from '../apps/desktop/builtin-plugins/agent-bus/bus.mjs';

// One chat per message to another PC, and a Claude chat whose prompt cache ran out is woken only after the user said yes (the same message sent again).
const T0 = 10_000_000;
const chat = (id, agent, status = 'idle', extra = {}) => ({ id, projectId: 'p1', project: 'proj', agent, title: '', status, cwd: '/p', ...extra });
const cold = { cache: { at: T0 - 3_600_000 - 7 * 60_000, ttl: 3600 } };   // expired 7 minutes before T0
const warm = { cache: { at: T0 - 60_000, ttl: 300 } };
function pc(chats, peerIdOfOther) {
  const state = { chats, clock: T0, other: null, sends: [] };
  state.bus = createBus({
    settings: { remotePcs: { [peerIdOfOther]: true } }, now: () => state.clock, autoPump: false,
    api: async (action, input) => {
      if (action === 'chat/peers') return state.chats;
      if (action === 'chat/send') { state.sends.push(input); return {}; }
      throw new Error(`unexpected ${action}`);
    },
    remote: {
      list: async () => [{ id: peerIdOfOther, name: 'PC-B', scope: 'peer' }],
      call: async (_peer, action, input) => state.other.bus.incoming({ id: 'd:A', name: 'PC-A', scope: 'peer' }, action, JSON.parse(JSON.stringify(input)))
    }
  });
  return state;
}
const me = id => ({ chatId: id, projectId: 'p1', agent: 'claude' });

test('coldMinutes: Claude only, idle only, after the cache time', () => {
  assert.equal(coldMinutes(chat('x', 'claude', 'idle', cold), T0), 7);
  assert.equal(coldMinutes(chat('x', 'claude', 'idle', warm), T0), null);
  assert.equal(coldMinutes(chat('x', 'claude', 'working', cold), T0), null, 'a working chat has a warm cache');
  assert.equal(coldMinutes(chat('x', 'codex', 'idle', cold), T0), null, 'Codex and Cursor are not checked');
  assert.equal(coldMinutes(chat('x', 'claude', 'idle'), T0), null, 'no cache clock yet');
});

test('a cold chat on this PC: held first, delivered when the same message comes again, held again for another message', async () => {
  const a = pc([chat('me', 'claude'), chat('sleepy', 'claude', 'idle', cold), chat('awake', 'claude', 'idle', warm)], 'h:B');
  let { results } = await a.bus.send(me('me'), { to: 'sleepy', message: 'check the build' });
  assert.equal(results[0].status, 'cache_expired');
  assert.match(results[0].note, /expired 7 min ago[\s\S]*Ask your user[\s\S]*exactly the same message to "sleepy"/);
  assert.equal(a.sends.length, 0, 'nothing was sent');
  ({ results } = await a.bus.send(me('me'), { to: 'sleepy', message: 'something else' }));
  assert.equal(results[0].status, 'cache_expired', 'a different message is not the confirmation');
  ({ results } = await a.bus.send(me('me'), { to: 'sleepy', message: 'something else' }));
  assert.equal(results[0].status, 'delivered');
  assert.equal(a.sends.length, 1);
  ({ results } = await a.bus.send(me('me'), { to: 'awake', message: 'hi' }));
  assert.equal(results[0].status, 'delivered', 'a warm chat gets it at once');
});

test('the confirmation lasts 10 minutes', async () => {
  const a = pc([chat('me', 'claude'), chat('sleepy', 'claude', 'idle', cold)], 'h:B');
  await a.bus.send(me('me'), { to: 'sleepy', message: 'go' });
  a.clock += CONFIRM_MS + 1000;
  const { results } = await a.bus.send(me('me'), { to: 'sleepy', message: 'go' });
  assert.equal(results[0].status, 'cache_expired');
});

test('"all" skips the cold chats and says so; each is confirmed by its id', async () => {
  const a = pc([chat('me', 'claude'), chat('sleepy', 'claude', 'idle', cold), chat('codex', 'codex', 'idle', cold)], 'h:B');
  const { results } = await a.bus.send(me('me'), { to: 'all', message: 'heads up' });
  assert.deepEqual(results.map(result => [result.to, result.status]), [['sleepy', 'cache_expired'], ['codex', 'delivered']]);
  const again = await a.bus.send(me('me'), { to: 'sleepy', message: 'heads up' });
  assert.equal(again.results[0].status, 'delivered');
});

test('a scheduled step is not asked about the cache', async () => {
  const a = pc([chat('sleepy', 'claude', 'idle', cold)], 'h:B');
  const { results } = await a.bus.send({ scheduler: true, chatId: 'step', projectId: 'p1', title: 'nightly' }, { to: 'sleepy', message: 'run it' });
  assert.equal(results[0].status, 'delivered');
});

test('another PC: the receiving PC holds the first message for a cold chat, the same one again goes through', async () => {
  const a = pc([chat('me', 'claude')], 'h:B'), b = pc([chat('far', 'claude', 'idle', cold)], 'd:A');
  a.other = b; b.other = a;
  let { results } = await a.bus.send(me('me'), { to: 'far', message: 'deploy?' });
  assert.equal(results[0].status, 'cache_expired');
  assert.match(results[0].note, /Ask your user/);
  assert.equal(b.sends.length, 0);
  ({ results } = await a.bus.send(me('me'), { to: 'far', message: 'deploy?' }));
  assert.equal(results[0].status, 'delivered');
  assert.equal(b.sends.length, 1);
});

test('a chat of another PC is only messaged alone', async () => {
  const a = pc([chat('me', 'claude'), chat('near', 'codex')], 'h:B'), b = pc([chat('far', 'codex'), chat('far2', 'codex')], 'd:A');
  a.other = b; b.other = a;
  await assert.rejects(a.bus.send(me('me'), { to: ['far', 'near'], message: 'x' }), { code: 'ONE_REMOTE_CHAT' });
  await assert.rejects(a.bus.send(me('me'), { to: ['far', 'far2'], message: 'x' }), { code: 'ONE_REMOTE_CHAT' });
  const { results } = await a.bus.send(me('me'), { to: 'all', message: 'x' });
  assert.deepEqual(results.map(result => result.to), ['near'], '"all" never leaves this PC');
  assert.equal(b.sends.length, 0);
});
