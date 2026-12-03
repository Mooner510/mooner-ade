import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function load(t) {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-follow-queue-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'queue.cjs');
  await build({ entryPoints: [fileURLToPath(new URL('../apps/web/src/chat-follow-queue.ts', import.meta.url))], bundle: true, platform: 'node', format: 'cjs', outfile });
  return require(outfile);
}

const memoryStore = () => {
  const map = new Map();
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key), key: index => [...map.keys()][index] ?? null, get length() { return map.size; } };
};

test('follow-ups waiting at a reload come back once, in order, with the typed text', async t => {
  const { saveFollowQueue, takeFollowQueue } = await load(t), store = memoryStore();
  saveFollowQueue('p', 'c', [{ text: 'body one', draft: 'one' }, { text: 'two', images: [{}, {}] }], 1000, store);
  assert.deepEqual(takeFollowQueue('p', 'c', store), { texts: ['one', 'two'], skipped: 2 });
  assert.equal(store.map.size, 0, 'taken once');
  assert.deepEqual(takeFollowQueue('p', 'c', store), { texts: [], skipped: 0 });
});

test('an emptied queue removes its entry and chats do not share entries', async t => {
  const { saveFollowQueue, takeFollowQueue } = await load(t), store = memoryStore();
  saveFollowQueue('p', 'a', [{ text: 'a' }], 1000, store);
  saveFollowQueue('p', 'b', [{ text: 'b' }], 1000, store);
  saveFollowQueue('p', 'a', [], 1000, store);
  assert.deepEqual(takeFollowQueue('p', 'a', store).texts, []);
  assert.deepEqual(takeFollowQueue('p', 'b', store).texts, ['b']);
});

test('entries nobody reopened for a week are dropped and damaged ones are ignored', async t => {
  const { saveFollowQueue, takeFollowQueue, followQueueKey } = await load(t), store = memoryStore(), day = 24 * 60 * 60 * 1000;
  saveFollowQueue('p', 'old', [{ text: 'old' }], 0, store);
  store.setItem('unrelated', 'x');
  saveFollowQueue('p', 'new', [{ text: 'new' }], 8 * day, store);
  assert.equal(store.map.has(followQueueKey('p', 'old')), false);
  assert.equal(store.map.get('unrelated'), 'x');
  store.setItem(followQueueKey('p', 'bad'), '{not json');
  assert.deepEqual(takeFollowQueue('p', 'bad', store), { texts: [], skipped: 0 });
});

test('blocked storage does not throw', async t => {
  const { saveFollowQueue, takeFollowQueue } = await load(t);
  assert.doesNotThrow(() => saveFollowQueue('p', 'c', [{ text: 'x' }], 0, null));
  assert.deepEqual(takeFollowQueue('p', 'c', null), { texts: [], skipped: 0 });
});
