import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AUTH_VARIABLES } from './agent-accounts.js';
import { readCodexIdentity } from './codex-home.js';
import { fault } from './files.js';

// Adding a subscription account from Settings: ADE runs the CLI's own sign-in in a hidden terminal and the browser does the rest.
//   Claude: `claude setup-token` in an empty CLAUDE_CONFIG_DIR prints a long-lived token for that account (CLAUDE_CODE_OAUTH_TOKEN). The folder and
//           whatever login it left in the keychain are removed afterwards, so the user's own login is never touched.
//   Codex:  `codex login` with CODEX_HOME set to the account's own folder (codex-home.js), where its auth.json stays.
// The page polls `status(id)`: the address to open (the CLI opens the browser itself too), what the CLI printed last, and the result.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Z0-9]|\u001b[=>78]/g;
export const stripAnsi = value => String(value).replace(ANSI, '').replace(/\r/g, '\n');
const TOKEN = /sk-ant-oat01-[A-Za-z0-9_-]{20,}/;
const URL_PATTERN = /https:\/\/[^\s"'<>]+/g;
const LOGIN_MS = 10 * 60_000;

export function findToken(output) { return TOKEN.exec(stripAnsi(output))?.[0] ?? null; }
// The sign-in address the CLI printed (the last one: Ink redraws), never a token or anything else.
export function findLoginUrl(output) {
  const urls = stripAnsi(output).match(URL_PATTERN) ?? [];
  return urls.filter(url => /oauth|authorize|auth\.openai\.com|claude\.(ai|com)/.test(url)).at(-1) ?? null;
}
// The tail the page shows while waiting, with anything token-shaped masked.
const tail = output => stripAnsi(output).replace(TOKEN, 'sk-ant-oat01-••••').replace(/\n{3,}/g, '\n\n').trim().split('\n').slice(-8).join('\n').slice(-800);

const deleteKeychain = service => new Promise(resolve => {
  if (process.platform !== 'darwin') return resolve();
  execFile('security', ['delete-generic-password', '-s', service], { timeout: 10_000 }, () => resolve());
});

// `terminal`: a LocalTerminal (runtime.js). `resolve(file, args, env)`: the agent's command (agent-spawn.js). `baseEnv()`: the plugin environment.
// `onToken(token)` / `onCodexLogin({ id, home })` register the account and resolve to it (agent-accounts.js).
export function createAccountLogins({ terminal, resolve, baseEnv = () => ({}), dataRoot, onToken, onCodexLogin, fetchProfile, now = Date.now }) {
  const runs = new Map();
  const view = run => ({ id: run.id, agent: run.agent, state: run.state, url: run.url, output: tail(run.output), error: run.error, account: run.account ?? null });
  const cleanEnv = agent => { const env = { ...baseEnv() }; for (const name of AUTH_VARIABLES[agent]) env[name] = undefined; return env; };

  async function finishClaude(run) {
    const token = findToken(run.output);
    await fs.rm(run.dir, { recursive: true, force: true }).catch(() => {});
    await deleteKeychain(`Claude Code-credentials-${createHash('sha256').update(run.dir).digest('hex').slice(0, 8)}`);
    if (!token) throw new Error('토큰을 받지 못했습니다. 브라우저에서 승인을 마쳤는지 확인하세요.');
    const identity = await fetchProfile?.(token).catch(() => null) ?? null;
    // setup-token's token often cannot read its own profile (no e-mail): the e-mail of the row the user signed in from (`hint`) names it then.
    return onToken({ token, identity, label: identity?.email ? undefined : run.hint });
  }
  async function finishCodex(run) {
    const identity = await readCodexIdentity(path.join(run.home, 'auth.json'));
    if (!identity && !(await fs.stat(path.join(run.home, 'auth.json')).then(() => true, () => false)) && run.code !== 0) throw new Error('로그인을 마치지 못했습니다.');
    return onCodexLogin({ id: run.accountId, home: run.home, identity: identity && { accountKey: identity.accountKey, email: identity.email, plan: identity.plan } });
  }

  return {
    async start(agent, { hint } = {}) {
      if (agent !== 'claude' && agent !== 'codex') throw fault('INVALID_INPUT', '이 에이전트는 로그인을 추가할 수 없습니다. API 키를 등록하세요.');
      if ([...runs.values()].some(run => run.state === 'waiting')) throw fault('LOGIN_BUSY', '진행 중인 로그인이 있습니다. 먼저 끝내거나 취소하세요.', 409);
      const id = randomBytes(8).toString('hex'), run = { id, agent, state: 'waiting', url: null, output: '', error: null, startedAt: now(), hint: typeof hint === 'string' && /^[^\s@]+@[^\s@]+$/.test(hint.trim()) ? hint.trim().slice(0, 80) : '' };
      const env = cleanEnv(agent);
      let file, args;
      if (agent === 'claude') {
        run.dir = await fs.mkdtemp(path.join(dataRoot, 'login-claude-'));
        env.CLAUDE_CONFIG_DIR = run.dir;
        ({ file, args } = resolve('claude', ['setup-token'], env));
      } else {
        run.accountId = `c_${randomBytes(6).toString('hex')}`;
        run.home = path.join(dataRoot, 'codex-homes', run.accountId);
        await fs.mkdir(run.home, { recursive: true, mode: 0o700 });
        env.CODEX_HOME = run.home;
        ({ file, args } = resolve('codex', ['login'], env));
      }
      // Wide, so a token or an address is never wrapped across lines.
      try { run.pty = await terminal.open({ shell: file, args, cwd: dataRoot, cols: 1000, rows: 40, env: { ...env, NO_COLOR: '1' } }); }
      catch (error) { await this.cleanup(run); throw fault('LOGIN_FAILED', `로그인을 시작하지 못했습니다: ${error.message}`, 409); }
      runs.set(id, run);
      run.pty.onData(data => { run.output = (run.output + data).slice(-200_000); run.url = findLoginUrl(run.output) ?? run.url; });
      run.timer = setTimeout(() => { if (run.state === 'waiting') { run.error = '시간이 지나 로그인을 취소했습니다.'; run.pty.close(); } }, LOGIN_MS);
      run.timer.unref?.();
      run.pty.onExit(({ exitCode } = {}) => {
        clearTimeout(run.timer); run.code = exitCode;
        if (run.state !== 'waiting') return;
        (agent === 'claude' ? finishClaude(run) : finishCodex(run)).then(account => { run.account = account; run.state = 'done'; }, async error => {
          run.state = 'failed'; run.error ??= error.message;
          if (agent === 'codex') await fs.rm(run.home, { recursive: true, force: true }).catch(() => {});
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
      if (run.dir) { await fs.rm(run.dir, { recursive: true, force: true }).catch(() => {}); await deleteKeychain(`Claude Code-credentials-${createHash('sha256').update(run.dir).digest('hex').slice(0, 8)}`); }
      if (run.home && run.state !== 'done') await fs.rm(run.home, { recursive: true, force: true }).catch(() => {});
    },
    async closeAll() { for (const id of [...runs.keys()]) await this.cancel(id); }
  };
}
