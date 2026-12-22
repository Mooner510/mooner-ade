import os from 'node:os';
import path from 'node:path';

// Anonymous feedback to the Hub leaves from this process (feedback-hub.js). Plugin children and the app process apply the same switch to their own Hub calls.
// The settings switch wins both ways: on forces the flag, off removes one inherited from the shell.
export function localServerEnv(env, enabled) {
  const next = { ...env };
  if (enabled) next.NODE_USE_SYSTEM_CA = '1';
  else delete next.NODE_USE_SYSTEM_CA;
  return next;
}

// The local server's data folder, as apps/local-server/src/index.js names it (the same rule: ADE_DATA_DIR, else the user's app data).
export function serverDataRoot(env = process.env, platform = process.platform) {
  return env.ADE_DATA_DIR || path.join(platform === 'win32' ? env.LOCALAPPDATA || os.homedir() : path.join(os.homedir(), 'Library', 'Application Support'), 'mooner-ade');
}
