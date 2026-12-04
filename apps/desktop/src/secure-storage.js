import { createRequire } from 'node:module';
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CHECK_PLUGIN_STORAGE = '--ade-check-plugin-storage';
export const REPAIR_KEYCHAIN = '--ade-repair-keychain';
const helperName = 'keychain-helper';
const version = Buffer.from('v10');
const iv = Buffer.alloc(16, 0x20);

// The installed copy keeps its original code hash. Updating the app must not replace this
// binary because macOS's keychain partition uses the helper's code hash.
function installedHelper(source, userData, install) {
  const directory = path.join(userData, 'secure-storage');
  const target = path.join(directory, helperName);
  if (install) {
    try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const location = fs.lstatSync(directory);
  if (!location.isDirectory() || location.uid !== process.getuid() || location.mode & 0o077) throw new Error('보안 저장소 폴더 권한이 올바르지 않습니다.');
  if (install && !fs.existsSync(target)) {
    const temporary = path.join(directory, randomUUID());
    try {
      fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(temporary, 0o700);
      try { fs.linkSync(temporary, target); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  const binary = fs.lstatSync(target);
  if (!binary.isFile() || binary.uid !== process.getuid() || binary.mode & 0o077) throw new Error('키체인 도우미 파일 권한이 올바르지 않습니다.');
  return target;
}

// Why the key could not be read. `locked`: the login keychain is locked, which ends by itself when the Mac unlocks.
// `approval`: the keychain item was made by an earlier build and has not approved our helper yet. Normal starts cannot
// ask for that (no dialog is allowed there), so the app offers it once and runs the repair in a process of its own.
// `busy`: the read got no answer (the helper timed out or could not run), or a "no" has not lasted long enough to trust.
// That is what follows an update: for a while after the new bundle is in place macOS can be slow to check its signature
// and the helper misses its 15 s (the keychain itself is fine and the next read opens it). It is never shown as something
// to approve, since an update may have been started remotely with nobody at the Mac; the app looks again by itself.
export const KEYCHAIN_LOCKED = 'KEYCHAIN_LOCKED';
export const KEYCHAIN_APPROVAL = 'KEYCHAIN_APPROVAL';
export const KEYCHAIN_BUSY = 'KEYCHAIN_BUSY';

// A "no" means the approval is missing only when it is still a "no" this long after the first one.
const CONFIRM_DENIAL_MS = 15_000;
// The checks after a start or an action that could not open the key, each this long after the one before.
const FOLLOW_UPS_MS = [5_000, 15_000, 40_000];

export function macKeychainStorage(readPassword, { locked = () => false, onApproval, onRecovered, securityWindows, now = Date.now,
  schedule = (run, ms) => { const timer = setTimeout(run, ms); timer.unref?.(); return () => clearTimeout(timer); } } = {}) {
  let key;
  let lastFailure;
  let failure;
  let deniedSince;   // when the current run of "no" answers began
  let followUp;      // cancels the pending check
  const cancelFollowUp = () => { followUp?.(); followUp = undefined; };
  const offer = () => { try { onApproval?.(); } catch { /* the offer must never turn a read failure into a crash */ } };
  // After a start or something the user did could not open the key for a reason that may pass, look again a few times
  // without asking anyone. A key that opens tells the app (the plugins come back at once); a "no" that stays makes the offer.
  function checkLater(step = 0) {
    cancelFollowUp();
    if (step >= FOLLOW_UPS_MS.length || (!onApproval && !onRecovered)) return;
    followUp = schedule(() => {
      followUp = undefined;
      try { getKey('read', true); }
      catch {
        if (failure === KEYCHAIN_APPROVAL) offer();
        else if (failure === KEYCHAIN_BUSY) checkLater(step + 1);
        return;
      }
      try { onRecovered?.(); } catch { /* the app's own retry timer brings the plugins back as well */ }
    }, FOLLOW_UPS_MS[step]);
  }
  function classify(error, operation) {
    // A failure that already names itself (the helper could not even be installed) is not something an approval fixes.
    if (error.code === 'KEYCHAIN_SETUP') return error.code;
    let isLocked = false;
    try { isLocked = locked(); } catch { /* unknown: decided by the answer below */ }
    if (isLocked) { deniedSince = undefined; return KEYCHAIN_LOCKED; }
    // The repair was the approval itself; its failure is reported as it is.
    if (operation === 'repair') return KEYCHAIN_APPROVAL;
    // No answer is not a "no": a timeout or a helper that did not run says nothing about the item's access list.
    // (An error without a code comes from a guard that cannot tell; it counts as a "no", which still has to last.)
    if (error.code === 'KEYCHAIN_TIMEOUT' || error.code === 'KEYCHAIN_HELPER') return KEYCHAIN_BUSY;
    deniedSince ??= now();
    return now() - deniedSince >= CONFIRM_DENIAL_MS ? KEYCHAIN_APPROVAL : KEYCHAIN_BUSY;
  }
  // `quiet`: a background probe (the retry timer) must never open the approval offer; only a start or something the user did may.
  function getKey(operation, quiet = false) {
    if (key && operation !== 'repair') return key;
    if (operation === 'read' && lastFailure && now() < lastFailure.until) throw lastFailure.error;
    let password;
    try { password = readPassword(operation); }
    catch (error) {
      failure = classify(error, operation);
      error.code = failure;
      if (operation === 'read') lastFailure = { error, until: now() + 2000 };
      if (operation !== 'repair' && !quiet) {
        if (failure === KEYCHAIN_APPROVAL) { cancelFollowUp(); offer(); }
        else if (failure === KEYCHAIN_BUSY && !followUp) checkLater();
      }
      throw error;
    }
    lastFailure = undefined;
    failure = undefined;
    deniedSince = undefined;
    cancelFollowUp();
    try {
      // Electron's synchronous macOS format. Retain compatibility with the existing
      // sealed files and with the previous app if an update needs to roll back.
      return key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
    } finally { password.fill(0); }
  }
  return {
    get failure() { return failure; },
    // Where macOS's Keychain window is on screen, for the guide beside it (keychain-guide.js).
    securityWindows: () => securityWindows?.() ?? [],
    // After the one-time approval: forget the cached failure so the next read asks the helper again at once.
    reset() { lastFailure = undefined; failure = undefined; key = undefined; deniedSince = undefined; cancelFollowUp(); },
    isEncryptionAvailable(options) {
      try { getKey('read', options?.quiet === true); return true; } catch { return false; }
    },
    // Something the user did needs the saved data: offer the one-time approval again if that is what is missing,
    // or look again shortly if the keychain has not given an answer that can be trusted yet.
    requestApproval() {
      if (failure === KEYCHAIN_APPROVAL) offer();
      else if (failure === KEYCHAIN_BUSY && !followUp) checkLater();
    },
    decryptString(blob) {
      if (!blob.subarray(0, version.length).equals(version)) throw new Error('보안 저장소 형식을 읽을 수 없습니다.');
      const decipher = createDecipheriv('aes-128-cbc', getKey('read'), iv);
      return Buffer.concat([decipher.update(blob.subarray(version.length)), decipher.final()]).toString('utf8');
    },
    encryptString(value) {
      const cipher = createCipheriv('aes-128-cbc', getKey('create'), iv);
      return Buffer.concat([version, cipher.update(value, 'utf8'), cipher.final()]);
    },
    repair() {
      getKey('repair');
      key = undefined;
      getKey('read'); // a one-time Allow is not sufficient for unattended operation
    }
  };
}

// A Mac without the guard must fail closed even if Electron could otherwise show a dialog.
export function initializeSecureStorage({ packaged, safeStorage, userData, probe, onApproval, onRecovered }) {
  if (process.platform !== 'darwin') return safeStorage;
  const directory = packaged ? path.join(process.resourcesPath, 'runtime') : path.join(import.meta.dirname, '../dist');
  try {
    const guard = createRequire(import.meta.url)(path.join(directory, 'keychain-interaction.node'));
    const helper = path.join(directory, helperName);
    if (packaged && fs.existsSync(helper)) {
      return macKeychainStorage(operation => {
        let file;
        try { file = installedHelper(helper, userData, !probe); }
        catch (error) { throw Object.assign(error, { code: 'KEYCHAIN_SETUP' }); }
        return guard.readKey(file, operation);
      }, { locked: guard.locked, onApproval, onRecovered, securityWindows: guard.securityWindows });
    }
    return safeStorage;
  } catch (error) {
    console.warn(`키체인 대화상자를 차단하지 못해 보안 저장소를 사용하지 않습니다: ${error.message}`);
    const unavailable = () => { throw new Error('보안 저장소를 사용할 수 없습니다.'); };
    return { isEncryptionAvailable: () => false, decryptString: unavailable, encryptString: unavailable };
  }
}
