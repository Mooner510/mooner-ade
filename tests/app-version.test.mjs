import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { installedVersion, restartVersion } from '../apps/local-server/src/app-version.js';

test('the installed version is read fresh from package.json, and an unreadable file gives null', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ade-app-version-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'package.json');
  assert.equal(await installedVersion(file), null, 'missing file');
  await writeFile(file, '{ not json'); assert.equal(await installedVersion(file), null, 'broken file');
  await writeFile(file, JSON.stringify({ name: 'x' })); assert.equal(await installedVersion(file), null, 'no version');
  await writeFile(file, JSON.stringify({ version: '0.7.0-beta7' })); assert.equal(await installedVersion(file), '0.7.0-beta7');
  await writeFile(file, JSON.stringify({ version: '0.7.0-beta8' })); assert.equal(await installedVersion(file), '0.7.0-beta8', 'follows the file after an update replaced it');
});

test('a restart is asked for only when the installed version is known and differs from the running one', () => {
  assert.equal(restartVersion('0.7.0-beta7', '0.7.0-beta8'), '0.7.0-beta8');
  assert.equal(restartVersion('0.7.0-beta7', '0.7.0-beta7'), null);
  assert.equal(restartVersion('0.7.0-beta7', null), null, 'unreadable: no claim');
  assert.equal(restartVersion('', '0.7.0-beta8'), null);
});
