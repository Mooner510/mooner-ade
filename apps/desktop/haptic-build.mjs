import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

// The macOS trackpad haptic helper (native/haptic.swift), built for the machine running this. Windows builds never call this.
// `pnpm dev` and `pnpm start` build it next to the dev bundle (skipped while it is newer than the source); packaging puts it in resources/runtime.
const source = path.join(import.meta.dirname, 'native/haptic.swift');

export function buildHaptic(out) {
  mkdirSync(path.dirname(out), { recursive: true });
  try { if (statSync(out).mtimeMs > statSync(source).mtimeMs) return out; } catch { /* not built yet */ }
  execFileSync('/usr/bin/swiftc', ['-O', source, '-o', out], { stdio: 'inherit' });
  return out;
}
