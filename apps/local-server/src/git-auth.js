// Whether `git push` from a folder would be turned away for its login. A runner that pushes with a rejected saved login does not get a clear error:
// git asks the credential helper again, the helper hands back the same token, and git ends on "could not read Username ... terminal prompts
// disabled" (there is no terminal). The runner then sees only a prompt problem and stalls or retries. ADE asks once, before the task starts, so it
// can tell the runner what the failure means (and that it is the user's login, not the runner's environment).
import { execFile } from 'node:child_process';

// Git's wording when the server did not accept the credentials, or none could be read. Network trouble ("Could not resolve host", timeouts) is not here.
const LOGIN_FAILURE = /could not read (?:username|password)|terminal prompts disabled|authentication failed|invalid username (?:or|and) password|bad credentials|http(?:\/\d)? 401|error: 401|returned error: 401|repository not found/i;
export const isLoginFailure = text => LOGIN_FAILURE.test(String(text ?? ''));

// A dry run talks to the server's push endpoint (a public repository answers a read without any login, a push needs one) and changes nothing.
const PROBE_ARGS = ['push', '--dry-run', '--no-verify', 'origin', 'HEAD:refs/heads/ade-login-check'];
const PROBE_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1', GIT_ASKPASS: '', SSH_ASKPASS: '', LC_ALL: 'C', LANGUAGE: 'C' };
const probeGit = (cwd, args) => new Promise(resolve => execFile('git', ['-C', cwd, ...args], { windowsHide: true, timeout: 12_000, maxBuffer: 1 << 20, env: { ...process.env, ...PROBE_ENV } },
  (error, _stdout, stderr) => resolve({ ok: !error, text: `${stderr ?? ''}${error && !stderr ? error.message : ''}` })));

// 'ok' | 'rejected'. Anything else that goes wrong (no network, no remote, a detached HEAD, a timeout) counts as 'ok': this only warns when the login is
// known to be the problem. `run(cwd, args)` -> { ok, text } is replaceable for tests.
export async function pushLogin(cwd, { run = probeGit, platform, env, query } = {}) {
  try {
    const result = await run(cwd, PROBE_ARGS);
    if (result.ok || !isLoginFailure(result.text)) return 'ok';
    // The saved login is turned away: the user's GH_TOKEN (gh's credential helper prefers it) may still work. Try it before asking the user to sign in.
    if (!await adoptUserToken({ platform, env, query })) return 'rejected';
    const again = await run(cwd, PROBE_ARGS);
    return again.ok || !isLoginFailure(again.text) ? 'ok' : 'rejected';
  } catch { return 'ok'; }
}

// ADE only reads the user's environment variables when it starts. A GH_TOKEN the user sets afterwards (Windows: System Properties) is in the registry but not in
// ADE's process, so no runner it starts has it. `userGhToken` reads it from where the OS keeps it (Windows only: other systems have no such store to re-read
// without a restart), and `adoptUserToken` puts it into ADE's own environment so the agents and git commands started from now on inherit it. The value is
// never logged, never put in a command line or a prompt: it only lives in the environment of child processes, like any variable the user set.
const regQuery = name => new Promise(resolve => execFile('reg', ['query', 'HKCU\\Environment', '/v', name], { windowsHide: true, timeout: 5000, maxBuffer: 1 << 16 }, (error, stdout) => resolve(error ? '' : String(stdout))));
export async function userGhToken({ platform = process.platform, env = process.env, query = regQuery } = {}) {
  if (env.GH_TOKEN) return env.GH_TOKEN;
  if (platform !== 'win32') return '';
  const match = /^\s*GH_TOKEN\s+REG_(?:EXPAND_)?SZ\s+(\S.*?)\s*$/m.exec(await query('GH_TOKEN').catch(() => ''));
  return match ? match[1] : '';
}
// true when GH_TOKEN was missing from ADE's environment and now is there.
export async function adoptUserToken({ env = process.env, ...options } = {}) {
  if (env.GH_TOKEN) return false;
  const token = await userGhToken({ ...options, env });
  if (!token) return false;
  env.GH_TOKEN = token;
  return true;
}

// One answer per folder for a minute: every message to a runner asks, and a login does not change that fast.
const kept = new Map(), KEEP_MS = 60_000;
export function sharedPushLogin(cwd, { run, now = Date.now, ...rest } = {}) {
  const seen = kept.get(cwd);
  if (seen && now() - seen.at < KEEP_MS) return seen.promise;
  const promise = pushLogin(cwd, { run, ...rest });
  kept.set(cwd, { at: now(), promise });
  if (kept.size > 64) kept.delete(kept.keys().next().value);
  return promise;
}

// A runner's first message starts its process, and every later one goes through here too: whatever GH_TOKEN the user set after ADE started is taken up before
// the process is made, not only when a push is already refused. At most once a minute, and only while ADE has none (a registry read each time would be waste).
let adoptedAt = -Infinity;
export async function refreshUserToken({ now = Date.now, ...options } = {}) {
  const env = options.env ?? process.env;
  if (env.GH_TOKEN || now() - adoptedAt < KEEP_MS) return false;
  adoptedAt = now();
  return adoptUserToken(options).catch(() => false);
}
