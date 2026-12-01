// Where this PC keeps what remote-link.js must not lose or leak: the Hub tokens, this PC's Noise key and the PCs it is paired with.
// One JSON file sealed with the OS (Electron safeStorage; `crypto` is injected so tests run without it). Open it on first use.
import fs from 'node:fs';
import path from 'node:path';

export function createRemoteStore({ file, crypto }) {
  let cache, unavailable = false;
  const storageError = () => Object.assign(new Error('이 PC에서는 보안 저장소를 쓸 수 없어 로그인 정보를 저장하지 못했습니다.'), { code: 'NO_SECURE_STORAGE' });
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
