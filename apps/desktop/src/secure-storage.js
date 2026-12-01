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

export function macKeychainStorage(readPassword) {
  let key;
  let lastFailure;
  function getKey(operation) {
    if (key && operation !== 'repair') return key;
    if (operation === 'read' && lastFailure && Date.now() < lastFailure.until) throw lastFailure.error;
    let password;
    try { password = readPassword(operation); }
    catch (error) {
      if (operation === 'read') lastFailure = { error, until: Date.now() + 2000 };
      throw error;
    }
    lastFailure = undefined;
    try {
      // Electron's synchronous macOS format. Retain compatibility with the existing
      // sealed files and with the previous app if an update needs to roll back.
      return key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
    } finally { password.fill(0); }
  }
  return {
    isEncryptionAvailable() {
      try { getKey('read'); return true; } catch { return false; }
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
export function initializeSecureStorage({ packaged, safeStorage, userData, probe }) {
  if (process.platform !== 'darwin') return safeStorage;
  const directory = packaged ? path.join(process.resourcesPath, 'runtime') : path.join(import.meta.dirname, '../dist');
  try {
    const guard = createRequire(import.meta.url)(path.join(directory, 'keychain-interaction.node'));
    const helper = path.join(directory, helperName);
    if (packaged && fs.existsSync(helper)) {
      return macKeychainStorage(operation => guard.readKey(installedHelper(helper, userData, !probe), operation));
    }
    return safeStorage;
  } catch (error) {
    console.warn(`키체인 대화상자를 차단하지 못해 보안 저장소를 사용하지 않습니다: ${error.message}`);
    const unavailable = () => { throw new Error('보안 저장소를 사용할 수 없습니다.'); };
    return { isEncryptionAvailable: () => false, decryptString: unavailable, encryptString: unavailable };
  }
}
