import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readSettingsFile } from '../apps/local-server/src/settings-file.js';

test('a settings layer is parsed once per version of the file', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ade-settings-file-')), file = path.join(dir, 'settings.json');
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await readSettingsFile(file), null);
  await writeFile(file, '{"model":"opus"}');
  const first = await readSettingsFile(file);
  assert.deepEqual(first, { model: 'opus' });
  assert.equal(await readSettingsFile(file), first, 'the same file gives the parsed value it already has');
  await writeFile(file, '{"model":"haiku"}'); await utimes(file, new Date(), new Date(Date.now() + 2000));
  assert.deepEqual(await readSettingsFile(file), { model: 'haiku' });
  await writeFile(file, '{broken'); await utimes(file, new Date(), new Date(Date.now() + 4000));
  assert.equal(await readSettingsFile(file), null);
  await rm(file);
  assert.equal(await readSettingsFile(file), null);
});
