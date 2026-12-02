import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

const source = path.join(import.meta.dirname, 'native/keychain-interaction.c');
const signature = path.join(import.meta.dirname, 'native/keychain-signature.h');
const arch = process.arch === 'x64' ? 'x86_64' : process.arch;

export function buildKeychainGuard(out) {
  try {
    if (statSync(out).mtimeMs > Math.max(statSync(source).mtimeMs, statSync(signature).mtimeMs)) return out;
  } catch { /* not built yet */ }
  mkdirSync(path.dirname(out), { recursive: true });
  const headers = path.resolve(process.execPath, '../../include/node');
  execFileSync('/usr/bin/clang', ['-arch', arch, '-bundle', '-undefined', 'dynamic_lookup', '-Wno-deprecated-declarations',
    '-I', headers, source, '-framework', 'Security', '-framework', 'CoreFoundation', '-framework', 'CoreGraphics', '-o', out], { stdio: 'inherit' });
  return out;
}

export function buildKeychainHelper(out, identity) {
  const helper = path.join(import.meta.dirname, 'native/keychain-helper.c');
  execFileSync('/usr/bin/clang', ['-arch', arch, '-O2', '-Wno-deprecated-declarations', helper,
    '-framework', 'Security', '-framework', 'CoreFoundation', '-o', out], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--force', '--options', 'runtime', '--identifier', 'com.mooner.ade.keychain',
    '--sign', identity, out], { stdio: 'inherit' });
}
