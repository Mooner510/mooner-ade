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
export async function pushLogin(cwd, { run = probeGit } = {}) {
  try {
    const result = await run(cwd, PROBE_ARGS);
    return !result.ok && isLoginFailure(result.text) ? 'rejected' : 'ok';
  } catch { return 'ok'; }
}

// One answer per folder for a minute: every message to a runner asks, and a login does not change that fast.
const kept = new Map(), KEEP_MS = 60_000;
export function sharedPushLogin(cwd, { run, now = Date.now } = {}) {
  const seen = kept.get(cwd);
  if (seen && now() - seen.at < KEEP_MS) return seen.promise;
  const promise = pushLogin(cwd, { run });
  kept.set(cwd, { at: now(), promise });
  if (kept.size > 64) kept.delete(kept.keys().next().value);
  return promise;
}
