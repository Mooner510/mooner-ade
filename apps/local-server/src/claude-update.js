// Is an installed agent CLI behind its newest npm release, and update it from ADE.
// Claude Code runs `claude update`. Codex runs `codex update`, which picks the install channel (standalone script, npm, or Homebrew).
//
// A chat or terminal that is already running keeps the process it started; only a session started afterwards uses the new binary.
// Claude's native installer swaps `claude.exe` by renaming the one in use to `claude.exe.old.<time>` (on Windows an exe in use
// cannot be overwritten, only renamed). A package-manager install can still fail while a session runs; the CLI's own message is passed on as is.

import { realpathSync } from 'node:fs';
import path from 'node:path';

const CLIS = {
  claude: { command: 'claude', npm: '@anthropic-ai/claude-code', registry: 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest' },
  codex: { command: 'codex', npm: '@openai/codex', registry: 'https://registry.npmjs.org/@openai/codex/latest' },
};
const FRESH_MS = 30 * 60_000, RETRY_MS = 5 * 60_000;

// "2.1.326 (Claude Code)" or "2.1.326" -> [2, 1, 326]; null when no version is in the text.
export function parseVersion(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ''));
  return match ? match.slice(1).map(Number) : null;
}
export function isNewer(latest, current) {
  const a = parseVersion(latest), b = parseVersion(current);
  if (!a || !b) return false;
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index];
  return false;
}

export async function fetchLatestVersion({ fetchImpl = fetch, url = CLIS.claude.registry, timeoutMs = 8000 } = {}) {
  const response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`버전 조회 실패 (HTTP ${response.status})`);
  const version = (await response.json())?.version;
  if (!parseVersion(version)) throw new Error('버전 조회 결과를 읽지 못했습니다.');
  return parseVersion(version).join('.');
}

// The npm prefix that holds the `command` found first on PATH, or null when npm did not install it (standalone, Homebrew, bun, pnpm) or that is
// unknown (a shim). `codex update` only runs `npm install -g`, which writes to the prefix of whichever npm comes first on PATH. This process has
// /usr/local/bin before the folders only the login shell knows (nvm, …), so that npm can belong to another Node: the update then went to
// /usr/local (EACCES), or made a second copy there. Not on Windows, where every npm shares one prefix.
export function npmPrefixOf(command, npm, { env = process.env, platform = process.platform, realpath = realpathSync } = {}) {
  if (platform === 'win32') return null;
  for (const dir of String(env.PATH ?? '').split(':').filter(Boolean)) {
    let real; try { real = realpath(path.posix.join(dir, command)); } catch { continue; }
    const at = real.indexOf(`/lib/node_modules/${npm}/`);
    // Volta and Vite+ keep each package in a prefix of its own, named after the package, and install there themselves.
    return at > 0 && !real.slice(0, at).includes(`/${npm}`) ? real.slice(0, at) : null;
  }
  return null;
}
const npmEnv = (prefix, env = process.env) => ({ npm_config_prefix: prefix, PATH: [`${prefix}/bin`, env.PATH].filter(Boolean).join(':') });

// npm answers a folder it may not write to with a stack trace; say which folder and what to run instead. null for any other failure.
export function permissionMessage(output, { npm, prefix, platform = process.platform }) {
  if (platform === 'win32' || !/\b(EACCES|EPERM)\b/.test(output)) return null;
  const folder = prefix ? `${prefix}/lib/node_modules` : /path:? '?(\/[^'\n]+)/.exec(output)?.[1].trim();
  const where = `설치 폴더${folder ? `(${folder})` : ''}에 쓸 권한이 없습니다.`;
  return prefix ? `${where} 터미널에서 sudo npm install -g --prefix '${prefix}' ${npm}@latest 를 실행하세요.` : `${where} 처음 설치한 방법으로 터미널에서 업데이트하세요.`;
}

// `exec(file, args, { timeoutMs, env })` resolves { exitCode, stdout, stderr } (LocalProcesses.exec). `onUpdated` runs after a successful update
// so the caller can drop what it cached about the old CLI (readiness, model catalog). `agent` is `claude` or `codex`.
export function createCliUpdater({ agent = 'claude', exec, fetchLatest, fetchImpl, onUpdated = () => {}, now = Date.now, npmPrefix = npmPrefixOf } = {}) {
  const cli = CLIS[agent];
  if (!cli) throw new Error(`지원하지 않는 CLI입니다: ${agent}`);
  const lookup = fetchLatest ?? (() => fetchLatestVersion({ url: cli.registry, fetchImpl }));
  let cached = null, pending = null, updating = null;

  async function read() {
    let current = null, installed = true;
    try {
      const result = await exec(cli.command, ['--version'], { timeoutMs: 20_000 });
      current = result.exitCode === 0 ? parseVersion(result.stdout)?.join('.') ?? null : null;
    } catch (error) { if (error?.code === 'ENOENT') installed = false; }
    if (!installed) return { installed: false, current: null, latest: null, outdated: false, checkedAt: now() };
    try {
      const latest = await lookup();
      return { installed: true, current, latest, outdated: isNewer(latest, current), checkedAt: now() };
    } catch (error) {
      // A failed lookup (offline) must not read as "up to date" nor hide the installed version; it is retried sooner.
      return { installed: true, current, latest: null, outdated: false, checkedAt: now(), error: String(error?.message ?? error) };
    }
  }

  function check(force = false) {
    if (!force && cached && now() - cached.checkedAt < (cached.error ? RETRY_MS : FRESH_MS)) return Promise.resolve(cached);
    pending ??= read().then(value => (cached = value), value => value).finally(() => { pending = null; });
    return pending;
  }

  // Runs `<command> update` once at a time; a second call while one is running shares it.
  function update() {
    updating ??= (async () => {
      const before = (await check(true)).current;
      const prefix = npmPrefix(cli.command, cli.npm);
      let result;
      try { result = await exec(cli.command, ['update'], { timeoutMs: 10 * 60_000, ...(prefix && { env: npmEnv(prefix) }) }); }
      catch (error) {
        const message = error?.code === 'ENOENT' ? `${cli.command} 실행 파일을 PATH에서 찾을 수 없습니다.` : `업데이트를 실행하지 못했습니다: ${error?.message ?? error}`;
        return { ok: false, before, after: before, message, status: await check(true) };
      }
      const output = `${result.stdout}\n${result.stderr}`.replace(/\x1b\[[0-9;]*m/g, '').trim();
      const status = await check(true);
      const ok = result.exitCode === 0;
      if (ok) onUpdated();
      return { ok, before, after: status.current, changed: Boolean(before && status.current && before !== status.current), message: (!ok && permissionMessage(output, { npm: cli.npm, prefix })) || output.slice(-1500), status };
    })().finally(() => { updating = null; });
    return updating;
  }

  return { check, update };
}

export function createClaudeUpdater(options = {}) {
  return createCliUpdater({ agent: 'claude', ...options });
}
