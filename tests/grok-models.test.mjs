import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { grokCatalogFromCache, pickGrokModelList, readGrokInstalledCatalog } from '../apps/local-server/src/grok-models.js';

const cache = (models) => ({ models: Object.fromEntries(models.map((model, index) => [String(index).padStart(4, '0'), model])) });

test('Grok model file becomes one row per model, variants and duplicate ids left out', () => {
  const catalog = grokCatalogFromCache(cache([
    { serverModelName: 'grok-4.7', clientDisplayName: 'Grok 4.7', contextTokenLimit: 256000, variants: Array.from({ length: 16 }, (_, i) => ({ variantStringRepresentation: `grok-4.7[reasoning_effort=${i}]`, displayName: `Grok 4.7 ${i}` })) },
    { serverModelName: 'auto-smart', clientDisplayName: 'Auto', contextTokenLimit: 200000 },
    { serverModelName: 'grok-4.7', clientDisplayName: 'again' },
    { name: 'not a model id' },
    { serverModelName: 'composer-2.5' }
  ]));
  assert.deepEqual(catalog.map(item => [item.id, item.name, item.window]), [
    ['grok-4.7', 'Grok 4.7', 256000],
    ['auto-smart', 'Auto', 200000],
    ['composer-2.5', 'composer-2.5', 0]
  ]);
});

test('a running chat wins, then a newer file, then the saved copy; nothing starts a process', () => {
  const live = { models: { '': 'grok-4.7' }, catalog: [{ id: 'grok-4.7' }], configOptions: [{ id: 'model' }] };
  const saved = { at: 200, models: {}, catalog: [{ id: 'saved' }], configOptions: [{ id: 'fast' }] };
  const installed = [{ id: 'from-file' }];
  assert.equal(pickGrokModelList({ live, saved, installed, installedAt: 999 }).source, 'live');
  assert.equal(pickGrokModelList({ saved, installed, installedAt: 201 }).source, 'file');
  assert.deepEqual(pickGrokModelList({ saved, installed, installedAt: 201 }).configOptions, [{ id: 'fast' }]);
  assert.equal(pickGrokModelList({ saved, installed, installedAt: 200 }).source, 'saved');
  assert.equal(pickGrokModelList({ installed: [] }), null);
});

test('the installed catalog is read from disk and reused until the file changes', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'ade-grok-models-'));
  const file = path.join(home, 'agent-host', 'models_cache.json');
  await mkdir(path.dirname(file), { recursive: true });
  const body = model => JSON.stringify(cache([{ serverModelName: model, clientDisplayName: model, contextTokenLimit: 1000 }]));
  await writeFile(file, body('grok-4.7'));
  const first = await readGrokInstalledCatalog(home);
  assert.deepEqual(first.catalog.map(item => item.id), ['grok-4.7']);
  const again = await readGrokInstalledCatalog(home);
  assert.equal(again.catalog, first.catalog);
  await writeFile(file, body('grok-4.6'));
  const past = new Date(Date.now() - 60_000);
  await utimes(file, past, past);
  const next = await readGrokInstalledCatalog(home);
  assert.deepEqual(next.catalog.map(item => item.id), ['grok-4.6']);
  assert.notEqual(next.catalog, first.catalog);
  await rm(home, { recursive: true, force: true });
});
