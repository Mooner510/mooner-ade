import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readAliasTargets, readModelCatalog } from '../apps/local-server/src/chat.js';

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
