import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AUTH_VARIABLES } from './agent-accounts.js';
import { derivedClaudeHomes, readClaudeHomeIdentity, removeClaudeHome, unlinkClaudeHome } from './claude-home.js';
import { readCodexIdentity } from './codex-home.js';
import { fault } from './files.js';
import { createScreen } from './screen-text.js';

// Adding a subscription account from Settings: ADE runs the CLI's own sign-in in a hidden terminal and the browser does the rest.
//   Claude: `claude auth login` with CLAUDE_CONFIG_DIR set to the account's own folder (claude-home.js), where the login stays: it knows the e-mail and
//           plan, and the usage API answers it. (`method: 'token'`: `claude setup-token` in an empty folder prints a long-lived, inference-only token
//           instead, a year's. The folder and whatever login it left in the keychain are removed afterwards, so the user's own login is never touched.)
//   Codex:  `codex login` with CODEX_HOME set to the account's own folder (codex-home.js), where its auth.json stays.
// The page polls `status(id)`: the address to open (the CLI opens the browser itself too), what the CLI printed last, and the result.
const TOKEN = /sk-ant-oat01-[A-Za-z0-9_-]{20,}/;
const URL_PATTERN = /https:\/\/[^\s"'<>]+/g;
const LOGIN_MS = 10 * 60_000, COLS = 1000, ROWS = 40;

// Both read what stands on the CLI's screen (screen-text.js), never its raw output.
export function findToken(shown) { return TOKEN.exec(shown)?.[0] ?? null; }
// The sign-in address the CLI printed (the last one: Ink redraws), never a token or anything else.
export function findLoginUrl(shown) {
  const urls = shown.match(URL_PATTERN) ?? [];
  return urls.filter(url => /oauth|authorize|auth\.openai\.com|claude\.(ai|com)/.test(url)).at(-1) ?? null;
}
// The tail the page shows while waiting, with anything token-shaped masked.
const tail = shown => shown.replace(/sk-ant-oat01-[A-Za-z0-9_-]+/g, 'sk-ant-oat01-••••').replace(/\n{3,}/g, '\n\n').trim().split('\n').slice(-8).join('\n').slice(-800);

const deleteKeychain = service => new Promise(resolve => {
  if (process.platform !== 'darwin') return resolve();
  execFile('security', ['delete-generic-password', '-s', service], { timeout: 10_000 }, () => resolve());
});
// macOS keeps a custom CLAUDE_CONFIG_DIR's login under a service named after a hash of the folder (usage.js claudeKeychainServices).
export const claudeKeychainService = dir => `Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;

// `terminal`: a LocalTerminal (runtime.js). `resolve(file, args, env)`: the agent's command (agent-spawn.js). `baseEnv()`: the plugin environment.
// `onToken({ token, hint, replace })` (`replace`: the token account it is the new token of) / `onClaudeLogin({ id, home, identity, label })` / `onCodexLogin({ id, home })` register the account and resolve to it (agent-accounts.js).
export function createAccountLogins({ terminal, resolve, baseEnv = () => ({}), dataRoot, onToken, onCodexLogin, onClaudeLogin, run: runCommand = execFile, now = Date.now }) {
  const runs = new Map();
  const view = run => ({ id: run.id, agent: run.agent, method: run.method, state: run.state, url: run.url, output: tail(run.screen.text()), error: run.error, account: run.account ?? null });
  const cleanEnv = agent => { const env = { ...baseEnv() }; for (const name of AUTH_VARIABLES[agent]) env[name] = undefined; return env; };

  // `claude setup-token` does not end when an approval fails: it says why and waits for Enter, which starts over and opens the browser again (what is typed
  // meanwhile is lost). After a code that was not accepted ADE presses it, so the next code counts; anything else (the user declined, say) ends the run.
  function refused(run, shown) {
    if (!/Press Enter to retry$/.test(shown)) { run.refused = false; return; }
    if (run.refused) return;
    run.refused = true; run.url = null;
    if (run.typed) { run.typed = false; run.error = '이 코드로는 승인되지 않아 처음부터 다시 시작했습니다. 새로 열린 브라우저 화면에서 승인하고 새 코드를 넣으세요.'; run.pty.write('\r'); return; }
    const reason = /error: *(\S.*)/i.exec(shown.split('\n').slice(-6).join('\n'))?.[1];
    run.error = `브라우저에서 승인을 마치지 못했습니다.${reason ? ` (Claude: ${reason})` : ''}`; run.pty.close();
  }
  async function finishClaude(run) {
    const { token } = run; run.token = null;
    await fs.rm(run.dir, { recursive: true, force: true }).catch(() => {});
    await deleteKeychain(claudeKeychainService(run.dir));
    if (!token) throw new Error('토큰을 받지 못했습니다. 브라우저에서 승인을 마쳤는지 확인하세요.');
    return onToken({ token, hint: run.hint, replace: run.replace });
  }
  async function finishClaudeLogin(run) {
    const identity = await readClaudeHomeIdentity(run.home);
    if (run.code !== 0 && !identity) throw new Error('로그인을 마치지 못했습니다. 브라우저에서 승인을 마쳤는지 확인하세요.');
    // The e-mail normally comes with the sign-in; if it did not, the row the user signed in from (`hint`) names the account.
    return onClaudeLogin({ id: run.accountId, home: run.home, identity: identity && { accountKey: identity.accountKey, email: identity.email, plan: identity.plan, ...(identity.org && { org: identity.org }) }, label: identity?.email ? undefined : run.hint });
  }
  async function finishCodex(run) {
    const identity = await readCodexIdentity(path.join(run.home, 'auth.json'));
    if (!identity && !(await fs.stat(path.join(run.home, 'auth.json')).then(() => true, () => false)) && run.code !== 0) throw new Error('로그인을 마치지 못했습니다.');
    return onCodexLogin({ id: run.accountId, home: run.home, identity: identity && { accountKey: identity.accountKey, email: identity.email, plan: identity.plan } });
  }

  return {
    async start(agent, { hint, method, replace } = {}) {
      if (agent !== 'claude' && agent !== 'codex') throw fault('INVALID_INPUT', '이 에이전트는 로그인을 추가할 수 없습니다. API 키를 등록하세요.');
      if (method === 'token' && agent !== 'claude') throw fault('INVALID_INPUT', 'Codex의 액세스 토큰은 ChatGPT 관리자 화면에서 발급해 붙여 넣으세요.');
      if ([...runs.values()].some(run => run.state === 'waiting')) throw fault('LOGIN_BUSY', '진행 중인 로그인이 있습니다. 먼저 끝내거나 취소하세요.', 409);
      const id = randomBytes(8).toString('hex'), run = { id, agent, method: method === 'token' ? 'token' : 'login', state: 'waiting', url: null, screen: createScreen({ cols: COLS, rows: ROWS }), token: null, error: null, startedAt: now(), hint: typeof hint === 'string' && /^[^\s@]+@[^\s@]+$/.test(hint.trim()) ? hint.trim().slice(0, 80) : '', ...(typeof replace === 'string' && replace && { replace }) };
      const env = cleanEnv(agent);
      let file, args;
      if (run.method === 'token') {
        run.dir = await fs.mkdtemp(path.join(dataRoot, 'login-claude-'));
        env.CLAUDE_CONFIG_DIR = run.dir;
        ({ file, args } = resolve('claude', ['setup-token'], env));
      } else if (agent === 'claude') {
        // The login lives in this folder for good (the macOS keychain entry is named after it), so it is made where it stays.
        run.accountId = `l_${randomBytes(6).toString('hex')}`;
        run.home = path.join(dataRoot, 'claude-homes', run.accountId);
        await fs.mkdir(run.home, { recursive: true, mode: 0o700 });
        env.CLAUDE_CONFIG_DIR = run.home;
        ({ file, args } = resolve('claude', ['auth', 'login'], env));
      } else {
        run.accountId = `c_${randomBytes(6).toString('hex')}`;
        run.home = path.join(dataRoot, 'codex-homes', run.accountId);
        await fs.mkdir(run.home, { recursive: true, mode: 0o700 });
        env.CODEX_HOME = run.home;
        ({ file, args } = resolve('codex', ['login'], env));
      }
      // Wide, so a token or an address is never wrapped across lines.
      try { run.pty = await terminal.open({ shell: file, args, cwd: dataRoot, cols: COLS, rows: ROWS, env: { ...env, NO_COLOR: '1' } }); }
      catch (error) {
        await this.cleanup(run);
        // What node-pty says on Windows when the CLI is not on Path (it names no file).
        const reason = /^File not found/.test(error.message) ? `${agent} 명령을 찾지 못했습니다. 설치되어 있는지 확인하세요.` : error.message;
        throw fault('LOGIN_FAILED', `로그인을 시작하지 못했습니다: ${reason}`, 409);
      }
      runs.set(id, run);
      run.pty.onData(data => {
        run.screen.write(data);
        const shown = run.screen.text(), token = run.method === 'token' ? findToken(shown) : null;
        run.url = findLoginUrl(shown) ?? run.url;
        if (token && !run.token?.startsWith(token)) run.token = token; // as last drawn; one that is only half drawn again does not replace the whole one
        if (run.method === 'token') refused(run, shown);
      });
      run.timer = setTimeout(() => { if (run.state === 'waiting') { run.error = '시간이 지나 로그인을 취소했습니다.'; run.pty.close(); } }, LOGIN_MS);
      run.timer.unref?.();
      run.pty.onExit(({ exitCode } = {}) => {
        clearTimeout(run.timer); run.code = exitCode;
        if (run.state !== 'waiting') return;
        (agent === 'codex' ? finishCodex(run) : run.method === 'token' ? finishClaude(run) : finishClaudeLogin(run)).then(account => { run.account = account; run.state = 'done'; }, async error => {
          run.error ??= error.message;
          if (run.home) await this.cleanup(run); // the page sees the failure only once the half-made folder (and keychain entry) is gone
          run.state = 'failed';
        });
      });
      return view(run);
    },
    status(id) { const run = runs.get(id); if (!run) throw fault('NOT_FOUND', '로그인을 찾지 못했습니다.', 404); return view(run); },
    // What the user types into the sign-in (a code the browser shows when it cannot call back).
    input(id, value) {
      const run = runs.get(id);
      if (!run || run.state !== 'waiting') throw fault('NOT_FOUND', '진행 중인 로그인이 없습니다.', 404);
      if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\u0000-\u001f]/.test(value)) throw fault('INVALID_INPUT', '코드를 확인하세요.');
      run.typed = true; run.error = null;
      run.pty.write(`${value.trim()}\r`);
      return view(run);
    },
    async cancel(id) {
      const run = runs.get(id);
      if (!run) return null;
      if (run.state === 'waiting') { run.state = 'failed'; run.error = '취소했습니다.'; clearTimeout(run.timer); try { run.pty.close(); } catch { /* already gone */ } await this.cleanup(run); }
      runs.delete(id);
      return view(run);
    },
    async cleanup(run) {
      if (run.dir) { await fs.rm(run.dir, { recursive: true, force: true }).catch(() => {}); await deleteKeychain(claudeKeychainService(run.dir)); }
      if (run.home && run.state !== 'done') {
        await fs.rm(run.home, { recursive: true, force: true }).catch(() => {});
        if (run.agent === 'claude') await deleteKeychain(claudeKeychainService(run.home));
      }
    },
    // Deleting a signed-in Claude account: its links first (the sign-out must not reach the shared folder), then the CLI's own sign-out, then the folder.
    // The folders made for the account's other history folders (claude-home.js claudeHomeFor) each have a sign-in of their own and go the same way.
    async removeClaudeLogin(home) {
      for (const other of await derivedClaudeHomes(home)) await this.removeClaudeLogin(other);
      await unlinkClaudeHome(home);
      try {
        const env = { ...cleanEnv('claude'), CLAUDE_CONFIG_DIR: home };
        const { file, args } = resolve('claude', ['auth', 'logout'], env);
        await new Promise(done => runCommand(file, args, { env: { ...process.env, ...env }, timeout: 15_000 }, () => done()));
      } catch { /* the folder and the keychain entry are removed below anyway */ }
      await removeClaudeHome(home);
      await deleteKeychain(claudeKeychainService(home));
    },
    async closeAll() { for (const id of [...runs.keys()]) await this.cancel(id); }
  };
}
