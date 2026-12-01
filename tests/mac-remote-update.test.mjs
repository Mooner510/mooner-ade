import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { macKeychainStorage } from '../apps/desktop/src/secure-storage.js';
import { APPLY_MAC, confirmMacRemoteRestart } from '../apps/desktop/src/update-mac.js';

const run = promisify(execFile);

test('the fixed Keychain helper preserves the legacy macOS ciphertext and never repairs during startup', () => {
  const calls = [], password = Buffer.from('fixture');
  const readKey = operation => { calls.push(operation); return Buffer.from(password); };
  const previous = macKeychainStorage(readKey);
  const text = JSON.stringify({ version: 1, enabled: true });
  const sealed = previous.encryptString(text);
  assert.equal(sealed.toString('hex'), '763130f32067262843c7a9b93647720b39b3b513d6ef9333de8db9bc811ba5f21e7e02');
  const next = macKeychainStorage(readKey);
  assert.equal(next.decryptString(sealed), text);
  assert.deepEqual(calls, ['create', 'read']);
  next.repair();
  assert.deepEqual(calls, ['create', 'read', 'repair', 'read']);
});

test('an unavailable Keychain never silently creates a key for an existing ciphertext', () => {
  const calls = [];
  const storage = macKeychainStorage(operation => { calls.push(operation); throw new Error('locked'); });
  const previous = macKeychainStorage(() => Buffer.from('fixture'));
  assert.throws(() => storage.decryptString(previous.encryptString('saved')), /locked/);
  assert.equal(storage.isEncryptionAvailable(), false);
  assert.deepEqual(calls, ['read']);
});

for (const reconnect of [true, false]) {
  test(reconnect ? 'macOS remote update commits after the restarted app confirms readiness' : 'macOS remote update relaunches the previous version after startup fails',
    { skip: process.platform !== 'darwin', timeout: 15_000 }, async t => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-mac-update-'));
      t.after(() => fs.rm(root, { recursive: true, force: true }));
      const stage = path.join(root, 'stage'), next = path.join(stage, 'new.app'), target = path.join(root, 'installed.app');
      const backup = path.join(stage, 'previous.app'), work = path.join(root, 'work'), launch = path.join(root, 'launched');
      const binary = 'Test App', script = path.join(root, 'apply.sh');
      async function app(bundle, version, body) {
        const macOS = path.join(bundle, 'Contents', 'MacOS');
        await fs.mkdir(macOS, { recursive: true });
        await fs.writeFile(path.join(bundle, 'version'), version);
        await fs.writeFile(path.join(macOS, binary), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
      }
      await fs.mkdir(work);
      await app(target, 'previous', 'printf previous > "$ADE_TEST_LAUNCH"');
      await app(next, 'next', reconnect ? 'printf next > "$ADE_TEST_LAUNCH"; sleep 2' : 'exit 1');
      await fs.writeFile(script, APPLY_MAC);
      async function expectLaunch(version) {
        for (let n = 0; n < 100; n++) {
          if (await fs.readFile(launch, 'utf8').catch(() => '') === version) return;
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.fail(`the ${version} app did not start`);
      }
      const update = run('/bin/sh', [script, '999999', next, target, backup, stage, work, binary, 'yes', 'yes'],
        { env: { ...process.env, ADE_TEST_LAUNCH: launch }, timeout: 10_000 });
      if (reconnect) {
        await expectLaunch('next');
        assert.equal(await fs.readFile(path.join(backup, 'version'), 'utf8'), 'previous');
        confirmMacRemoteRestart(work);
      }
      await update;
      assert.equal(await fs.readFile(path.join(target, 'version'), 'utf8'), reconnect ? 'next' : 'previous');
      await expectLaunch(reconnect ? 'next' : 'previous');
      await assert.rejects(fs.stat(backup), { code: 'ENOENT' });
    });
}
