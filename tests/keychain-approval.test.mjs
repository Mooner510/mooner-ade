import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeychainApproval } from '../apps/desktop/src/keychain-approval.js';
import { createRemoteStore } from '../apps/desktop/src/remote-store.js';
import { KEYCHAIN_APPROVAL, KEYCHAIN_LOCKED, macKeychainStorage } from '../apps/desktop/src/secure-storage.js';

const refuse = message => () => { throw new Error(message); };
const flush = () => new Promise(resolve => setImmediate(resolve));

test('a keychain the helper has not been approved on asks for approval, once per failed read', () => {
  let asked = 0;
  const storage = macKeychainStorage(refuse('Keychain key unavailable'), { locked: () => false, onApproval: () => asked++ });
  assert.throws(() => storage.decryptString(Buffer.from('v10x')), error => error.code === KEYCHAIN_APPROVAL);
  assert.equal(storage.failure, KEYCHAIN_APPROVAL);
  assert.equal(asked, 1);
  assert.equal(storage.isEncryptionAvailable(), false);
  assert.equal(asked, 1, 'the cached failure of the last two seconds is not a new request');
});

test('a locked login keychain is not something an approval fixes', () => {
  let asked = 0;
  const storage = macKeychainStorage(refuse('Keychain key unavailable'), { locked: () => true, onApproval: () => asked++ });
  assert.equal(storage.isEncryptionAvailable(), false);
  assert.equal(storage.failure, KEYCHAIN_LOCKED);
  assert.equal(asked, 0);
});

test('a helper that could not be installed, and a repair that fails, never offer another repair', () => {
  let asked = 0;
  const storage = macKeychainStorage(operation => { throw Object.assign(new Error(operation), { code: operation === 'repair' ? undefined : 'KEYCHAIN_SETUP' }); },
    { onApproval: () => asked++ });
  assert.equal(storage.isEncryptionAvailable(), false);
  assert.equal(storage.failure, 'KEYCHAIN_SETUP');
  assert.throws(() => storage.repair(), /repair/);
  assert.equal(asked, 0);
});

test('after the approval the next read opens the key at once and clears the failure', () => {
  let approved = false;
  const storage = macKeychainStorage(() => { if (!approved) throw new Error('no'); return Buffer.from('fixture'); });
  const sealed = macKeychainStorage(() => Buffer.from('fixture')).encryptString('saved');
  assert.equal(storage.isEncryptionAvailable(), false);
  approved = true;
  assert.equal(storage.isEncryptionAvailable(), false, 'still inside the two second memory of the failure');
  storage.reset();
  assert.equal(storage.decryptString(sealed), 'saved');
  assert.equal(storage.failure, undefined);
});

test('the sign-in dialog is told what to do when the keychain needs approval or is locked', () => {
  const crypto = { failure: KEYCHAIN_APPROVAL, isEncryptionAvailable: () => false, decryptString: refuse('no'), encryptString: refuse('no') };
  const store = createRemoteStore({ file: '/nonexistent/remote.bin', crypto });
  assert.throws(() => store.write({ a: 1 }), error => error.code === 'NO_SECURE_STORAGE' && /허용/.test(error.message));
  crypto.failure = KEYCHAIN_LOCKED;
  assert.throws(() => store.write({ a: 1 }), error => error.code === 'NO_SECURE_STORAGE' && /잠겨/.test(error.message));
  crypto.failure = undefined;
  assert.throws(() => store.write({ a: 1 }), error => error.code === 'NO_SECURE_STORAGE' && /보안 저장소를 쓸 수 없어/.test(error.message));
});

function approval(overrides = {}) {
  const log = [];
  let time = 0;
  const request = createKeychainApproval({
    offer: async () => { log.push('offer'); return overrides.accept ?? true; },
    repair: async () => { log.push('repair'); if (overrides.throws) throw new Error('no'); return overrides.ok ?? true; },
    finished: async ok => { log.push(`finished:${ok}`); },
    retry: () => log.push('retry'),
    now: () => time, spacing: 1000,
  });
  return { request, log, advance: ms => { time += ms; } };
}

test('an accepted offer runs the repair, reads again and reports', async () => {
  const { request, log } = approval();
  assert.equal(request(), true);
  assert.equal(request(), false, 'only one offer at a time');
  await flush();
  assert.deepEqual(log, ['offer', 'repair', 'retry', 'finished:true']);
});

test('a failed repair reports the failure and does not read again', async () => {
  for (const overrides of [{ ok: false }, { throws: true }]) {
    const { request, log } = approval(overrides);
    request();
    await flush();
    assert.deepEqual(log, ['offer', 'repair', 'finished:false']);
  }
});

test('"나중에" starts nothing and is not asked again for a while', async () => {
  const { request, log, advance } = approval({ accept: false });
  request();
  await flush();
  assert.deepEqual(log, ['offer']);
  assert.equal(request(), false);
  advance(1001);
  assert.equal(request(), true);
});

test('a background probe never opens the approval offer; something the user did can', () => {
  let asked = 0;
  const storage = macKeychainStorage(refuse('Keychain key unavailable'), { locked: () => false, onApproval: () => asked++ });
  assert.equal(storage.isEncryptionAvailable({ quiet: true }), false);
  assert.equal(asked, 0, 'the retry timer must not bring the dialog back every minute');
  assert.equal(storage.failure, KEYCHAIN_APPROVAL);
  storage.requestApproval();
  assert.equal(asked, 1);
  const locked = macKeychainStorage(refuse('locked'), { locked: () => true, onApproval: () => asked++ });
  locked.isEncryptionAvailable();
  locked.requestApproval();
  assert.equal(asked, 1, 'a locked keychain is not offered an approval');
});

test('a remote file that does not open although the key works is kept before the new state replaces it', async t => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-remote-bad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'remote.bin');
  fs.writeFileSync(file, 'sealed with another key');
  const crypto = { encryptString: text => Buffer.from(`sealed:${text}`), decryptString: () => { throw new Error('bad'); }, isEncryptionAvailable: () => true };
  const store = createRemoteStore({ file, crypto });
  assert.equal(store.read(), null);
  store.write({ account: 'x' });
  const copies = fs.readdirSync(dir).filter(name => name.startsWith('remote.bin.bad-'));
  assert.equal(copies.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, copies[0]), 'utf8'), 'sealed with another key');
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('sealed:'));
});
