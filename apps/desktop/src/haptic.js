// Trackpad haptics (macOS): the page asks for one of three patterns, a small helper process (native/haptic.swift) performs it.
// The helper is started on the first request and restarted if it dies; it ends by itself when this process goes away (stdin closes).
// Without a helper (Windows, a dev run without the Xcode tools) nothing is exposed and every request is ignored.

export const HAPTIC_KINDS = new Set(['alignment', 'levelChange', 'generic']);
const MIN_GAP_MS = 50; // whatever the page does, the pad never buzzes faster than this

export function setupHaptic({ ipcMain, spawn, file, exists, trusted, platform = process.platform, now = Date.now }) {
  const available = platform === 'darwin' && Boolean(file) && exists(file);
  ipcMain.on('ade:haptic-available', event => { event.returnValue = available && trusted(event); });
  if (!available) return { available };
  let child = null, last = 0;
  const start = () => {
    const next = spawn(file, [], { stdio: ['pipe', 'ignore', 'ignore'] });
    next.on('error', () => { if (child === next) child = null; });
    next.on('exit', () => { if (child === next) child = null; });
    next.stdin.on('error', () => {});
    return next;
  };
  ipcMain.on('ade:haptic', (event, kind) => {
    if (!trusted(event) || !HAPTIC_KINDS.has(kind)) return;
    const time = now();
    if (time - last < MIN_GAP_MS) return;
    last = time;
    child ??= start();
    child.stdin.write(`${kind}\n`);
  });
  return { available };
}
