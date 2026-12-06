import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { readAliasTargets, readModelCatalog, refreshModelCatalog } from '../apps/local-server/src/chat.js';

test('the model catalog is read from the newest file and read again when a file changes', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'ade-catalog-')), dir = path.join(home, '.claude', 'cache', 'model-catalog');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true });
  const write = (name, at, models, targets = {}) => writeFile(path.join(dir, name), JSON.stringify({ fetchedAt: at, catalog: { config: { models, provider_alias_targets: targets } } }));
  await write('a-cc.json', 1, [{ id: 'old-model', name: 'Old 1', section: 'main' }]);
  await write('b-cc.json', 2, [{ id: 'new-model', name: 'New 2', section: 'main' }], { opus: { default: 'new-model' } });
  assert.deepEqual((await readModelCatalog(home)).map(item => item.id), ['new-model']);
  assert.equal((await readAliasTargets(home)).opus.default, 'new-model');
  await write('a-cc.json', 3, [{ id: 'newest-model-x', name: 'Newest 3', section: 'main' }]);
  assert.deepEqual((await readModelCatalog(home)).map(item => item.id), ['newest-model-x']);
});

test('a stale catalog is refreshed by one short CLI start; a fresh or missing one is left alone', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'ade-catalog-')), dir = path.join(home, '.claude', 'cache', 'model-catalog'), file = path.join(dir, 'a-cc.json');
  t.after(() => rm(home, { recursive: true, force: true }));
  const write = (fetchedAt, staleAt, ids) => writeFile(file, JSON.stringify({ fetchedAt, staleAt, catalog: { config: { models: ids.map(id => ({ id, name: id, section: 'main' })) } } }));
  const started = [];
  // A CLI that rewrites the catalog (as the real one does when it starts on a stale file) shortly after it starts, or one that never does.
  const cli = rewrite => (command, args) => { const proc = new EventEmitter(); started.push([command, args]); if (rewrite) setTimeout(() => void write(2000, 9e15, ['claude-mythos-5-2', 'claude-opus-5-5']), 30); return proc; };
  const run = options => refreshModelCatalog({ home, now: () => 5000, pollMs: 10, waitMs: 300, ...options });
  assert.deepEqual(await run({ spawnProcess: cli(true) }), { status: 'missing' }, 'no catalog file: no CLI has run yet, nothing to refresh');
  await mkdir(dir, { recursive: true });
  await write(1000, 9e15, ['claude-opus-5-5']);
  assert.deepEqual(await run({ spawnProcess: cli(true) }), { status: 'fresh' });
  assert.equal(started.length, 0, 'a fresh catalog starts no CLI');
  await write(1000, 4000, ['claude-opus-5-5']);
  assert.deepEqual(await run({ spawnProcess: cli(true) }), { status: 'refreshed' });
  assert.deepEqual(started, [['claude', ['-p', '/cost', '--output-format', 'stream-json', '--verbose', '--no-session-persistence']]], 'the cheap local command: no model call');
  assert.deepEqual((await readModelCatalog(home)).map(item => item.id), ['claude-mythos-5-2', 'claude-opus-5-5']);
  await write(1000, 4000, ['claude-opus-5-5']);
  assert.deepEqual(await run({ spawnProcess: cli(false) }), { status: 'unchanged' }, 'a CLI that leaves the file alone until the wait is up');
  assert.deepEqual(await run({ spawnProcess: () => { throw new Error('no claude'); } }), { status: 'failed' });
});
