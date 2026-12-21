import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readClaudeStateIdentity } from './claude-home.js';
import { readCodexIdentity } from './codex-home.js';

// The CLI's own login is an account like the others (agent-accounts.js `cli`), but it is never copied into a folder of ADE's own: a login renews its
// tokens, and two folders holding the same refresh token would sign each other out. So it stays the one built-in account that follows whatever the CLI
// is signed in as, and this tells who that is (from the files the CLI keeps, no token and no network) so it is shown like the others and an account
// added by signing in with the same login is recognised as it.

// Where a Claude config folder keeps its state file (.claude.json): inside it, except the default folder, whose file is ~/.claude.json.
export function claudeStateFile(configDir, home = os.homedir()) {
  const inside = path.join(configDir, '.claude.json');
  return configDir === path.join(home, '.claude') && !fsSync.existsSync(inside) ? path.join(home, '.claude.json') : inside;
}

// { accountKey, email, plan, org } of the login the CLI uses on this PC (the server's CLAUDE_CONFIG_DIR / CODEX_HOME, else the default folder), or null.
export async function readCliIdentity(agent, { env = process.env, home = os.homedir() } = {}) {
  if (agent === 'claude') {
    const read = await readClaudeStateIdentity(claudeStateFile(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), home)).catch(() => null);
    return read?.accountKey ? { accountKey: read.accountKey, email: read.email, plan: read.plan, ...(read.org && { org: read.org }) } : null;
  }
  if (agent === 'codex') {
    const read = await readCodexIdentity(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'auth.json')).catch(() => null);
    return read?.accountKey ? { accountKey: read.accountKey, email: read.email, plan: read.plan } : null;
  }
  return null;
}
