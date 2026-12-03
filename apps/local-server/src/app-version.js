import { promises as fs } from 'node:fs';

// The version written in the app's package.json right now. The running server read it once at start (`appVersion`), so after an update
// has replaced the files under it, the two differ until the app is restarted. null when the file cannot be read.
export async function installedVersion(file) {
  try {
    const version = JSON.parse(await fs.readFile(file, 'utf8')).version;
    return typeof version === 'string' && version ? version : null;
  } catch { return null; }
}

// What the screen shows: the installed version when it is not the one running (a restart applies it), else null.
export const restartVersion = (running, installed) => installed && running && installed !== running ? installed : null;
