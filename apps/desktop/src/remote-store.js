// Where this PC keeps what remote-link.js must not lose or leak: the Hub tokens, this PC's Noise key and the PCs it is paired with.
// One JSON file sealed with the OS (Electron safeStorage; `crypto` is injected so tests run without it). Open it on first use.
import fs from 'node:fs';
import path from 'node:path';

export function createRemoteStore({ file, crypto }) {
  let cache, unavailable = false;
  // `crypto.failure` (secure-storage.js, macOS) says what is missing, so the dialog can say what to do instead of only that it failed.
  const storageError = () => Object.assign(new Error(
    crypto.failure === 'KEYCHAIN_LOCKED' ? '로그인 키체인이 잠겨 있어 로그인 정보를 저장하지 못했습니다. Mac의 잠금을 푼 뒤 다시 시도해 주세요.'
    : crypto.failure === 'KEYCHAIN_APPROVAL' ? '키체인 접근을 허용해야 로그인 정보를 저장할 수 있습니다. 나타나는 안내에서 허용한 뒤 다시 시도해 주세요.'
    : '이 PC에서는 보안 저장소를 쓸 수 없어 로그인 정보를 저장하지 못했습니다.'), { code: 'NO_SECURE_STORAGE' });
  return {
    get unavailable() { return unavailable; },
    read() {
      if (cache !== undefined) return cache;
      let sealed;
      try { sealed = fs.readFileSync(file); }
      catch (error) {
        unavailable = error.code !== 'ENOENT';
        if (unavailable) return null;
        return cache = null;
      }
      let value = null;
      try {
        const parsed = JSON.parse(crypto.decryptString(sealed));
        unavailable = false;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed;
      } catch { unavailable = crypto.isEncryptionAvailable?.() === false; }
      if (unavailable) return null;
      return cache = value;
    },
    write(value) {
      this.read();
      if (unavailable) throw storageError();
      let sealed;
      try { sealed = crypto.encryptString(JSON.stringify(value)); }
      catch { throw storageError(); }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, sealed, { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      cache = value;
    }
  };
}
