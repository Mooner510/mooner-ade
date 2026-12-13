import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cursorRefreshClientID, cursorSessionCookie, cursorUserId, loginKeychainMissing, parseCursorGrokUsage, parseCursorUsage, parseCursorUsageFallback, readCursorLogin } from './cursor-usage.js';
import { identityFromProfile } from './usage-accounts.js';
import { fault } from './files.js';

// Plan limits move slowly and both endpoints are rate limited, so a reading is reused for a few minutes.
export const TTL = 3 * 60_000;
const LOGIN_KEEP = 10 * 60_000;
export const FORCE_GAP = 30_000; // a forced read is served from the cache while the last one is younger than this (a chat's limit check polls at this rate)
const BACKOFF = 10 * 60_000;
export const providers = ['claude', 'codex', 'cursor', 'grok'];

// Claude Code keeps its OAuth login in the macOS keychain; a custom CLAUDE_CONFIG_DIR gets its own entry suffixed with a hash of that path.
export function claudeKeychainServices(env = process.env) {
  const base = 'Claude Code-credentials', dir = env.CLAUDE_CONFIG_DIR;
  return dir ? [`${base}-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`, base] : [base];
}

const keychain = service => new Promise(resolve => {
  if (loginKeychainMissing()) return resolve(null);
  execFile('security', ['find-generic-password', '-s', service, '-w'], { timeout: 10_000 }, (error, stdout) => resolve(error ? null : stdout.trim()));
});

// `strict`: a folder ADE made for one account. Its own entry or nothing: the CLI's login must never answer for it.
export async function readClaudeLogin({ env = process.env, platform = process.platform, home = os.homedir(), readSecret = keychain, readFile = fs.readFile, strict = false } = {}) {
  const sources = platform === 'darwin' ? claudeKeychainServices(env).slice(0, strict ? 1 : undefined).map(service => () => readSecret(service)) : [];
  sources.push(() => readFile(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), '.credentials.json'), 'utf8').catch(() => null));
  for (const source of sources) {
    const text = await source();
    if (!text) continue;
    try {
      const login = JSON.parse(text).claudeAiOauth;
      if (login?.accessToken) return { token: login.accessToken, expiresAt: Number(login.expiresAt) || 0, plan: login.subscriptionType || '' };
    } catch { /* a corrupt entry falls through to the next source */ }
  }
  return null;
}

export async function readCodexLogin({ env = process.env, home = os.homedir(), readFile = fs.readFile } = {}) {
  const text = await readFile(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'auth.json'), 'utf8').catch(() => null);
  if (!text) return null;
  try {
    const tokens = JSON.parse(text).tokens;
    return tokens?.access_token ? { token: tokens.access_token, account: tokens.account_id || '' } : null;
  } catch { return null; }
}

const percent = value => Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
// Keep fractional utilization in plan windows so a measured 19.8% stays 19.8% in the ledger.
const windowPercent = value => Math.min(100, Math.max(0, Number(value) || 0));
const windowKey = seconds => seconds <= 6 * 3600 ? 'session' : seconds >= 6 * 86400 ? 'weekly' : 'other';

// { five_hour: { utilization, utilization_precise, resets_at }, seven_day: … } from api.anthropic.com/api/oauth/usage.
// `utilization` is a whole percent; `utilization_precise` (and `percent_precise` in `limits`) carries the tenth that the whole one rounds away.
export function parseClaudeUsage(body) {
  const windows = [];
  const add = (key, label, value, extra) => {
    const raw = value?.utilization_precise ?? value?.utilization;
    if (raw != null && Number.isFinite(Number(raw))) windows.push({ key, label, percent: windowPercent(raw), resetsAt: Date.parse(value.resets_at) || null, ...extra });
  };
  add('session', '5시간', body?.five_hour);
  add('weekly', '주간', body?.seven_day);
  // Per-model weekly windows come in `limits`: { kind: 'weekly_scoped', percent, percent_precise, resets_at, scope: { model: { display_name: 'Fable' } } } (percent is on the same 0-100 scale as utilization).
  // Only accounts that have a Fable window get that entry; a top-level seven_day_fable or bare `fable` object is still accepted (a string, i.e. a model name, is ignored).
  const limits = Array.isArray(body?.limits) ? body.limits : [];
  // The entry names the model by display name or by id; a Fable account that has not used Fable yet has the entry with no percent, which is 0% and not "no Fable window".
  const at = limits.findIndex(item => /weekly/.test(item?.kind ?? '') && /fable/i.test(`${item.scope?.model?.display_name ?? ''} ${item.scope?.model?.id ?? ''}`)), scoped = at >= 0 ? limits[at] : null;
  // `weekly_scoped_shares[{ limit_index, allowance_percent_of_weekly }]`: how much of the weekly limit that model window may use (index into `limits`).
  const share = Number(Array.isArray(body?.weekly_scoped_shares) ? body.weekly_scoped_shares.find(item => item?.limit_index === at)?.allowance_percent_of_weekly : NaN);
  add('fable', 'Fable', scoped ? { utilization: scoped.percent_precise ?? scoped.percent ?? 0, resets_at: scoped.resets_at } : body?.seven_day_fable ?? body?.seven_day_overage_included ?? (body?.fable && typeof body.fable === 'object' ? body.fable : null), scoped && Number.isFinite(share) ? { share } : undefined);
  return windows;
}

// An account that has not sent a message yet has no open window: the API answers `five_hour` / `seven_day` as null, so parseClaudeUsage returns nothing and the
// status bar hid the account until its first turn. A reading that has those keys (even null) is a real one, and a window with no use is 0%.
const windowOrder = ['session', 'weekly', 'fable'];
export function withUnusedWindows(windows, body) {
  if (!body || typeof body !== 'object' || !('five_hour' in body || 'seven_day' in body)) return windows;
  const missing = [['session', '5시간'], ['weekly', '주간']].filter(([key]) => !windows.some(item => item.key === key)).map(([key, label]) => ({ key, label, percent: 0, resetsAt: null }));
  return missing.length ? [...missing, ...windows].sort((a, b) => windowOrder.indexOf(a.key) - windowOrder.indexOf(b.key)) : windows;
}

// The CLI's `rate_limit_event` carries every window it saw in the turn's response headers as
// `unifiedWindows: { five_hour | seven_day | seven_day_overage_included: { utilization (a 0-1 fraction), resetsAt (epoch seconds), status } }`,
// on every turn and not only past a warning line. A Fable turn adds the Fable window; a Haiku turn does not.
export function parseClaudeUnifiedWindows(unified) {
  const windows = [];
  for (const [key, label, name] of [['session', '5시간', 'five_hour'], ['weekly', '주간', 'seven_day'], ['fable', 'Fable', 'seven_day_overage_included']]) {
    const item = unified?.[name], fraction = item?.utilization == null || item.utilization === '' ? NaN : Number(item.utilization), reset = Number(item?.resetsAt);
    if (Number.isFinite(fraction)) windows.push({ key, label, percent: windowPercent(Math.round(fraction * 1000) / 10), resetsAt: Number.isFinite(reset) && reset > 0 ? reset * 1000 : null });
  }
  return windows;
}

// A setup-token (inference scope only) cannot call /api/oauth/usage (user:profile), but every inference response carries its plan limits:
// anthropic-ratelimit-unified-{5h,7d}-utilization (a fraction, 0.69 = 69%) and -reset (epoch seconds). `get(name)` reads one response header.
// A plan without a 5-hour window sends no 5h headers, so only the windows that came are returned.
// `7d_oi` is the CLI's own name for the Fable weekly window (rateLimitType seven_day_overage_included); only accounts that have one send it.
export function parseClaudeRateHeaders(get) {
  const windows = [];
  for (const [key, label, short] of [['session', '5시간', '5h'], ['weekly', '주간', '7d'], ['fable', 'Fable', '7d_oi']]) {
    const raw = get(`anthropic-ratelimit-unified-${short}-utilization`), fraction = raw == null || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(fraction)) continue;
    const reset = Number(get(`anthropic-ratelimit-unified-${short}-reset`));
    windows.push({ key, label, percent: windowPercent(Math.round(fraction * 1000) / 10), resetsAt: Number.isFinite(reset) && reset > 0 ? reset * 1000 : null });
  }
  return windows;
}

// extra_usage: { is_enabled, monthly_limit, used_credits, utilization } in minor units (cents). A null limit means the org set no cap, so there is no ratio to show.
// Checked against a live Team response (2026-12-06): monthly_limit 70000 and used_credits 4778 with decimal_places 2 are $700 and $47.78.
// organization.seat_tier as Claude Code names it (team_tier_1 and the *_premium tiers are Premium seats; team_standard and the other Team or Enterprise seats are Standard).
export const claudeSeat = tier => typeof tier !== 'string' || !tier ? '' : /premium|_tier_1$/.test(tier) ? 'Premium' : /standard|nonprofit|higher_ed/.test(tier) ? 'Standard' : '';

export function parseClaudeCredit(body) {
  const extra = body?.extra_usage;
  if (!extra?.is_enabled) return null;
  // Amounts are in minor units; `decimal_places` (2 for USD) says how many, so a currency without cents is not divided by 100.
  const places = Number.isInteger(extra.decimal_places) && extra.decimal_places >= 0 && extra.decimal_places <= 4 ? extra.decimal_places : 2;
  const dollars = value => Number.isFinite(Number(value)) && value !== null ? Number(value) / 10 ** places : null;
  const used = dollars(extra.used_credits) ?? 0, limit = dollars(extra.monthly_limit);
  const ratio = Number.isFinite(Number(extra.utilization)) && extra.utilization !== null ? Number(extra.utilization) : limit ? used / limit * 100 : null;
  return { used, limit: limit || null, percent: limit && ratio !== null ? percent(ratio) : null, currency: extra.currency || 'USD' };
}

// The Ultra plan has no 5-hour window, so a 0% reading there would only mislead; the API leaves it out, and this covers it if it does not.
// A setup-token cannot read its profile, so its plan is only a guess from the headers: a weekly window with no 5-hour one is how Ultra answers.
export const claudePlanFromHeaders = windows => windows.some(item => item.key === 'weekly') && !windows.some(item => item.key === 'session') ? 'Ultra (추정)' : '';
// organization.rate_limit_tier as the profile names it ('default_claude_max_5x'); the name of a Max plan when the profile gives no display name.
export const claudeTierPlan = tier => { const match = /claude_max_(\d+)x/.exec(typeof tier === 'string' ? tier : ''); return match ? `Max ${match[1]}x` : ''; };
export const claudeWindowsForPlan = (windows, plan) => /ultra/i.test(plan || '') ? windows.filter(item => item.key !== 'session') : windows;

// { plan_type, rate_limit: { primary_window: { used_percent, limit_window_seconds, reset_at }, secondary_window } } from chatgpt.com/backend-api/wham/usage.
export function parseCodexUsage(body, now = Date.now()) {
  const windows = [];
  for (const value of [body?.rate_limit?.primary_window, body?.rate_limit?.secondary_window]) {
    if (value?.used_percent == null || !Number.isFinite(Number(value.used_percent))) continue;
    const seconds = Number(value.limit_window_seconds) || 0, key = windowKey(seconds);
    const resetsAt = value.reset_at ? Number(value.reset_at) * 1000 : value.reset_after_seconds !== undefined ? now + Number(value.reset_after_seconds) * 1000 : null;
    windows.push({ key, label: key === 'session' ? '5시간' : key === 'weekly' ? '주간' : `${Math.round(seconds / 3600)}시간`, percent: windowPercent(value.used_percent), resetsAt });
  }
  return windows;
}

// `grok usage --json`: the plan's limit for one period, as a percentage. The CLI asks Grok's background service, so this is a process, not an HTTP call.
const GROK_PERIODS = { weekly: ['weekly', '주간'], daily: ['daily', '일간'], monthly: ['monthly', '월간'] };
export function parseGrokUsage(body) {
  const percent = Number(body?.usedPercent);
  if ((body?.status && body.status !== 'ok') || body?.usedPercent == null || !Number.isFinite(percent)) return [];
  const [key, label] = GROK_PERIODS[body.period] ?? ['period', '한도'];
  return [{ key, label, percent: windowPercent(Math.round(percent)), resetsAt: Date.parse(body.resetsAt) || null }];
}
export const readGrokUsage = ({ env = {}, executable = 'grok' } = {}) => new Promise((resolve, reject) => {
  execFile(executable, ['usage', '--json'], { env: { ...process.env, ...env }, timeout: 20_000, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
    if (error) return reject(new UsageError(error.code === 'ENOENT' ? 'grok 명령을 찾지 못했습니다. Grok Build CLI를 설치하세요.' : `Grok 사용량을 읽지 못했습니다. 터미널에서 grok login을 확인하세요. ${String(stderr || error.message).trim().split('\n')[0].slice(0, 160)}`));
    try { resolve(JSON.parse(stdout)); } catch { reject(new UsageError('Grok 사용량 응답을 읽지 못했습니다.')); }
  });
});

const codexPlan = tier => tier === 'team' ? 'Team Standard' : tier === 'self_serve_business_prolite' ? 'Team Premium' : tier;

// The app-server reports sparse updates from the active session. Named model pools are separate from the main Codex quota.
function codexStreamUsage(limits) {
  if (!limits || (limits.limitId && limits.limitId !== 'codex')) return null;
  const window = value => value?.windowDurationMins > 0 && { used_percent: value.usedPercent, limit_window_seconds: value.windowDurationMins * 60, reset_at: value.resetsAt };
  const windows = parseCodexUsage({ rate_limit: { primary_window: window(limits.primary), secondary_window: window(limits.secondary) } });
  const credits = limits.credits, spend = limits.individualLimit;
  const codexCredits = parseCodexCredits({
    credits: credits && { has_credits: credits.hasCredits, unlimited: credits.unlimited, balance: credits.balance },
    individual_limit: spend && { used: spend.used, limit: spend.limit, reset_at: spend.resetsAt }
  });
  const tier = limits.planType || '';
  return { windows, ...(codexCredits && { codexCredits }), ...(tier && { tier, plan: codexPlan(tier) }) };
}

// Codex credits: a workspace spend limit (`spend_control.individual_limit`, used/limit like Claude's extra usage) when the plan has one,
// else a remaining balance (null on Team plans, which only report that credits exist).
export function parseCodexCredits(body) {
  const credits = body?.credits, spend = body?.spend_control?.individual_limit ?? body?.individual_limit;
  const amount = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const used = amount(spend?.used), max = amount(spend?.limit);
  const limit = used !== null && max ? { used, limit: max, percent: percent(spend.used_percent ?? used / max * 100), resetsAt: spend.reset_at ? Number(spend.reset_at) * 1000 : null } : null;
  const valid = credits && typeof credits.has_credits === 'boolean' && typeof credits.unlimited === 'boolean';
  if (!valid && !limit) return null;
  return { balance: valid ? amount(credits.balance) : null, unlimited: valid && credits.unlimited, hasCredits: valid ? credits.has_credits : true, ...(limit && { limit }) };
}

// Codex also writes its rate limits into every session log, which works offline and for API-key logins once a session has run.
export function parseCodexLogLine(line) {
  let entry;
  try { entry = JSON.parse(line); } catch { return null; }
  const limits = entry?.payload?.rate_limits ?? entry?.rate_limits;
  if (!limits) return null;
  const at = Date.parse(entry.timestamp) || 0, windows = [];
  for (const value of [limits.primary, limits.secondary]) {
    if (value?.used_percent == null || !Number.isFinite(Number(value.used_percent))) continue;
    const key = windowKey((Number(value.window_minutes) || 0) * 60);
    const resetsAt = value.resets_at ? Number(value.resets_at) * 1000 : value.resets_in_seconds !== undefined && at ? at + Number(value.resets_in_seconds) * 1000 : null;
    windows.push({ key, label: key === 'session' ? '5시간' : key === 'weekly' ? '주간' : `${Math.round(value.window_minutes / 60)}시간`, percent: windowPercent(value.used_percent), resetsAt });
  }
  const codexCredits = parseCodexCredits(limits);
  return windows.length || codexCredits ? { at, windows, ...(codexCredits && { codexCredits }) } : null;
}

// Newest rollout under sessions/YYYY/MM/DD, read from its tail.
export async function readCodexLog({ env = process.env, home = os.homedir() } = {}) {
  let dir = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
  for (let depth = 0; depth < 3; depth++) {
    const names = (await fs.readdir(dir).catch(() => [])).filter(name => /^\d+$/.test(name)).sort().reverse();
    if (!names.length) return null;
    dir = path.join(dir, names[0]);
  }
  const files = (await fs.readdir(dir).catch(() => [])).filter(name => name.endsWith('.jsonl'));
  const stats = await Promise.all(files.map(async name => ({ name, mtime: (await fs.stat(path.join(dir, name)).catch(() => ({ mtimeMs: 0 }))).mtimeMs })));
  for (const { name } of stats.sort((a, b) => b.mtime - a.mtime).slice(0, 5)) {
    const handle = await fs.open(path.join(dir, name)).catch(() => null);
    if (!handle) continue;
    try {
      const { size } = await handle.stat(), length = Math.min(size, 512 * 1024), buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').split('\n');
      for (let index = lines.length - 1; index >= 0; index--) if (lines[index].includes('rate_limits')) { const found = parseCodexLogLine(lines[index]); if (found) return found; }
    } finally { await handle.close(); }
  }
  return null;
}

class UsageError extends Error { constructor(message, status) { super(message); this.status = status; } }
async function getJson(fetchImpl, url, headers, init = {}) {
  const response = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(15_000) });
  if (response.status === 401 || response.status === 403) throw new UsageError('로그인이 만료되었습니다. CLI를 한 번 실행해 다시 로그인하세요.', response.status);
  if (response.status === 429) throw new UsageError('사용량 조회 한도에 걸렸습니다. 잠시 뒤 다시 확인합니다.', 429);
  if (!response.ok) throw new UsageError(`사용량 조회 실패 (HTTP ${response.status})`, response.status);
  return response.json();
}

const connectHeaders = token => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1' });
const connectPost = (fetchImpl, url, token, userAgent) => getJson(fetchImpl, url, { ...connectHeaders(token), 'User-Agent': userAgent }, { method: 'POST', body: '{}' });

export const accountVariable = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', cursor: 'CURSOR_APP_SUPPORT', grok: 'GROK_HOME' };

// macOS `ps -E` appends the environment to the arguments, space-joined, so a value runs until the next NAME= token.
export function envFromPs(output, name) {
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- `name` is escaped just above
  const pattern = new RegExp(`(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=(.*?)(?=\\s[A-Za-z_][A-Za-z0-9_]*=|\\s*$)`, 'g');
  let value = null;
  for (const match of output.matchAll(pattern)) value = match[1];
  return value;
}

const run = (file, args, options = {}) => new Promise(resolve => {
  execFile(file, args, { timeout: 8000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...options }, (error, stdout) => resolve(error ? null : stdout));
});

// One variable from a live process: '' when the process runs without it, null when it cannot be read.
export async function processVariable(pid, name, { platform = process.platform, readFile = fs.readFile, exec = run } = {}) {
  if (platform === 'linux') {
    const environ = await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => null);
    if (environ === null) return null;
    const entry = environ.split('\0').find(item => item.startsWith(`${name}=`));
    return entry ? entry.slice(name.length + 1) : '';
  }
  if (platform !== 'darwin') return null;
  const output = await exec('ps', ['-E', '-ww', '-o', 'command=', '-p', String(pid)]);
  return output?.trim() ? envFromPs(output.trim(), name) ?? '' : null;
}

export function findDirenv({ env = process.env, exists = file => fs.access(file).then(() => true, () => false) } = {}) {
  const dirs = [...(env.PATH || '').split(path.delimiter).filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.nix-profile', 'bin')];
  return dirs.reduce((found, dir) => found.then(hit => hit || exists(path.join(dir, 'direnv')).then(ok => ok ? path.join(dir, 'direnv') : null)), Promise.resolve(null));
}

// A project's account is its agent CLI's config folder: what the project's .envrc sets through direnv (only when it is allowed:
// a blocked or denied .envrc makes direnv fail, so it counts as not active), else the one a running agent in its terminals actually uses, else the server's own environment, which terminals inherit.
// Whether the folder or one above it holds an .envrc (direnv looks upward).
export async function envrcAbove(root) {
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (await fs.access(path.join(dir, '.envrc')).then(() => true, () => false)) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

export function createAccountResolver({ hasEnvrc = envrcAbove, env = process.env, platform = process.platform, home = os.homedir(), readVariable = processVariable, direnv = findDirenv, exec = run, exists = file => fs.access(file).then(() => true, () => false), now = Date.now } = {}) {
  const loaded = new Map(), seen = new Set();
  let direnvPath;
  // The answer is remembered for a minute, but not across an edit of the .envrc (its mtime is in the key) or a `direnv allow`/`deny` (those add
  // or remove a file in direnv's allow/deny folders, whose mtimes are in the key too), and never for a forced refresh. A "no" is kept as long
  // as a "yes": with a blocked .envrc it used to start `direnv exec` again every few seconds.
  const direnvData = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const mtime = file => fs.stat(file).then(stat => stat.mtimeMs, () => 0);
  const fromDirenv = async (root, name, force = false) => {
    if (platform === 'win32') return null;
    const key = `${root}\0${name}\0${await mtime(path.join(root, '.envrc'))}\0${await mtime(path.join(direnvData, 'direnv', 'allow'))}\0${await mtime(path.join(direnvData, 'direnv', 'deny'))}`, hit = loaded.get(key);
    if (!force && hit && now() - hit.at < 60_000) return hit.value;
    // No .envrc in the folder or above it (direnv looks upward): there is nothing to evaluate, so no process is started for it (this runs for every project
    // shown, at every usage refresh, and `direnv exec` starts a shell and bash).
    if (!await hasEnvrc(root)) { loaded.set(key, { at: now(), value: null }); return null; }
    direnvPath ??= direnv();
    const file = await direnvPath;
    // A blocked, denied or missing .envrc makes direnv fail (null), which leaves the decision to the next source.
    const value = file ? await exec(file, ['exec', root, '/bin/sh', '-c', `printf %s "\${${name}-}"`], { cwd: root, env: { ...env, DIRENV_LOG_FORMAT: '' } }) : null;
    loaded.set(key, { at: now(), value });
    if (loaded.size > 64) loaded.delete(loaded.keys().next().value);
    return value;
  };
  // macOS hides other processes' environments, but Claude Code leaves <config>/sessions/<pid>.json while it runs.
  const claudeDirOf = async (pid, candidates) => {
    for (const dir of new Set([...candidates, ...seen])) if (await exists(path.join(dir || path.join(home, '.claude'), 'sessions', `${pid}.json`))) return dir;
    return null;
  };
  // The folder one running agent uses: '' for the default, null when it cannot be told.
  const byPid = new Map();
  const pidKey = (provider, name, pid) => `${provider}:${name}:${pid}`;
  const agentDir = async (provider, pid, configured, name = accountVariable[provider]) => {
    const server = env[name] || '', key = pidKey(provider, name, pid);
    // A process keeps its environment for life; a reused PID only lands back here if it runs the same CLI.
    if (byPid.has(key)) return byPid.get(key);
    let dir = await readVariable(pid, name, { platform });
    // An empty read is trusted only where environments are visible; on macOS it may just mean hidden.
    if ((dir === null || (dir === '' && platform === 'darwin')) && provider === 'claude') dir = await claudeDirOf(pid, [configured ?? '', server, '']);
    if (dir) seen.add(dir);
    if (dir !== null) { byPid.set(key, dir); if (byPid.size > 256) byPid.delete(byPid.keys().next().value); }
    return dir;
  };
  const resolve = async (provider, project, { force = false } = {}) => {
    const name = accountVariable[provider], server = env[name] || '';
    if (!project) return { dir: server, from: 'server' };
    const configured = await fromDirenv(project.root, name, force);
    // A folder an allowed .envrc names is the account the project is meant to use, even if an agent was started without it.
    if (configured) return { dir: configured, from: 'direnv' };
    for (const terminal of project.terminals?.values?.() ?? []) {
      if (terminal.exited || terminal.agent !== provider || !terminal.agentPid) continue;
      const dir = await agentDir(provider, terminal.agentPid, configured);
      if (dir !== null) return { dir, from: 'process' };
    }
    if (configured !== null) return { dir: configured, from: 'direnv' };
    return { dir: server, from: 'server' };
  };
  return Object.assign(resolve, {
    // For per-process files such as Claude's sessions/<pid>.json: the agent's own folder, else what the project would give it.
    async agentFolder(provider, pid, root, name = accountVariable[provider]) {
      let dir = byPid.get(pidKey(provider, name, pid));
      if (dir === undefined) {
        const configured = await fromDirenv(root, name);
        dir = await agentDir(provider, pid, configured, name) ?? configured ?? (env[name] || '');
      }
      return dir || path.join(home, provider === 'claude' ? '.claude' : provider === 'cursor' ? '.cursor' : provider === 'grok' ? '.grok' : '.codex');
    }
  });
}

async function refreshCursorToken(fetchImpl, refreshToken, userAgent) {
  const response = await fetchImpl('https://api2.cursor.sh/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': userAgent },
    body: JSON.stringify({ grant_type: 'refresh_token', client_id: cursorRefreshClientID, refresh_token: refreshToken }),
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new UsageError('Cursor 로그인이 만료되었습니다. cursor-agent login을 다시 실행하세요.', response.status);
  const body = await response.json();
  if (body?.shouldLogout) throw new UsageError('Cursor 로그인이 만료되었습니다. cursor-agent login을 다시 실행하세요.', 401);
  if (!body?.access_token) throw new UsageError('Cursor 토큰 갱신 응답이 올바르지 않습니다.', response.status);
  return body.access_token;
}

export function createUsage({ version = '0.0.0', fetch: fetchImpl = globalThis.fetch, claudeLogin = readClaudeLogin, codexLogin = readCodexLogin, codexLog = readCodexLog, cursorLogin = readCursorLogin, grokUsage = readGrokUsage, account = async () => ({ dir: '', from: 'server' }), accountLogin = () => null, now = Date.now } = {}) {
  const userAgent = `MoonerADE/${version}`;
  // Reading the login is a `security` process or two per account; a forced read at every turn edge made that one every 30 seconds while
  // agents worked. It is kept for up to LOGIN_KEEP (never past its expiry), a missing one for a minute, and dropped when the API refuses it
  // (the CLI refreshed the token meanwhile): then it is read again once.
  const claudeLogins = new Map();
  const cachedClaudeLogin = async (env, fresh = false) => {
    const key = env?.CLAUDE_CONFIG_DIR || '', hit = claudeLogins.get(key);
    if (!fresh && hit && now() < hit.until) return hit.login;
    const login = await claudeLogin({ env, strict: env?.ADE_ACCOUNT_HOME === '1' });
    claudeLogins.set(key, { login, until: now() + (login ? Math.min(LOGIN_KEEP, login.expiresAt ? login.expiresAt - now() - 5 * 60_000 : LOGIN_KEEP) : 60_000) });
    if (claudeLogins.size > 32) claudeLogins.delete(claudeLogins.keys().next().value);
    return login;
  };
  // The limits of a setup-token account, read from the headers of a one-token request since its token has no profile access.
  // Fable is asked first: the Fable weekly window may only ride on a Fable response. An account without Fable access answers without any
  // limit header (or an error), and then the cheap Haiku request gives the 5-hour and weekly windows as before.
  // A turn already over the limit answers 429 with the same headers, which is the reading the user wants then. The token only ever goes in the
  // Authorization header: nothing of it reaches an error message or the result.
  const tokenProbe = (token, model) => fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'User-Agent': userAgent },
    body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
    signal: AbortSignal.timeout(15_000)
  });
  async function claudeTokenLimits(token) {
    let response = await tokenProbe(token, 'claude-fable-5-2').catch(() => null), windows = response ? parseClaudeRateHeaders(name => response.headers?.get?.(name) ?? null) : [];
    if (!windows.length) {
      response = await tokenProbe(token, 'claude-haiku-4-5');
      windows = parseClaudeRateHeaders(name => response.headers?.get?.(name) ?? null);
    }
    if (windows.length) return { windows, credit: null, plan: claudePlanFromHeaders(windows), tier: '', source: 'headers', at: now() };
    if (response.status === 401 || response.status === 403) throw new UsageError('이 구독 계정의 토큰이 유효하지 않습니다. 계정을 지우고 다시 추가하세요.', response.status);
    if (response.status === 429) throw new UsageError('사용량 조회 한도에 걸렸습니다. 잠시 뒤 다시 확인합니다.', 429);
    if (!response.ok) throw new UsageError(`사용량 조회 실패 (HTTP ${response.status})`, response.status);
    throw new UsageError('이 계정의 응답에 사용량 정보가 없습니다.');
  }
  const sources = {
    // `override`: a chat account's own subscription token (setup-token), read instead of the folder's login.
    async claude(env, override, fresh = false) {
      if (override) return claudeTokenLimits(override.token);
      const login = await cachedClaudeLogin(env, fresh);
      if (!login) throw new UsageError('Claude Code 로그인 정보를 찾지 못했습니다. claude를 실행해 로그인하세요.');
      if (login.expiresAt && login.expiresAt < now()) throw new UsageError(env?.ADE_ACCOUNT_HOME ? '이 계정의 로그인 토큰이 만료되었습니다. 이 계정으로 채팅을 한 번 보내면 갱신됩니다.' : 'Claude Code 로그인 토큰이 만료되었습니다. claude를 한 번 실행하면 갱신됩니다.');
      const headers = { Authorization: `Bearer ${login.token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': userAgent };
      const [body, profile] = await Promise.all([getJson(fetchImpl, 'https://api.anthropic.com/api/oauth/usage', headers).catch(error => {
        if (!fresh && (error.status === 401 || error.status === 403)) return null;
        throw error;
      }), getJson(fetchImpl, 'https://api.anthropic.com/api/oauth/profile', headers).catch(() => null)]);
      if (body === null) return sources.claude(env, override, true);
      // The stored subscriptionType is the org type from sign-in (Ultra is a claude_max org); the profile names the plan.
      const org = profile?.organization, seat = claudeSeat(org?.seat_tier);
      const plan = org?.plan_display_name || (seat && login.plan ? `${login.plan[0].toUpperCase()}${login.plan.slice(1)} ${seat}` : (!seat && claudeTierPlan(org?.rate_limit_tier)) || login.plan);
      // What a plan's limits are, for the learned usage share: subscriptionType is 'team' or 'max' for every seat and size (Team Standard/Premium, Max 5x/20x).
      // Empty when the profile did not answer, so a reading without it never teaches the plan-wide key.
      const tier = org ? [plan, org.seat_tier, org.rate_limit_tier].filter(Boolean).join('|') : '';
      return { windows: claudeWindowsForPlan(withUnusedWindows(parseClaudeUsage(body), body), plan), credit: parseClaudeCredit(body), plan, tier, source: 'api', at: now(), identity: identityFromProfile('claude', profile, env?.CLAUDE_CONFIG_DIR || '') };
    },
    async codex(env) {
      const login = await codexLogin({ env });
      try {
        if (!login) throw new UsageError('Codex ChatGPT 로그인 정보를 찾지 못했습니다.');
        const body = await getJson(fetchImpl, 'https://chatgpt.com/backend-api/wham/usage', { Authorization: `Bearer ${login.token}`, ...(login.account ? { 'ChatGPT-Account-Id': login.account } : {}), 'User-Agent': userAgent });
        const tier = body?.plan_type || '';
        const plan = codexPlan(tier);
        return { windows: parseCodexUsage(body, now()), codexCredits: parseCodexCredits(body), plan, tier, source: 'api', at: now(), identity: identityFromProfile('codex', { accountId: login.account, plan }, env?.CODEX_HOME || '') };
      } catch (error) {
        const log = await codexLog({ env }).catch(() => null);
        if (!log) throw error;
        return { windows: log.windows, codexCredits: log.codexCredits ?? null, plan: '', source: 'log', at: log.at, note: error.message, identity: identityFromProfile('codex', { plan: '' }, env?.CODEX_HOME || '') };
      }
    },
    async cursor(env) {
      const login = await cursorLogin({ env: env?.CURSOR_APP_SUPPORT ? { CURSOR_APP_SUPPORT: env.CURSOR_APP_SUPPORT } : {} });
      if (!login) throw new UsageError('Cursor 로그인 정보를 찾지 못했습니다. 터미널에서 cursor-agent login을 실행하세요. Cursor 앱만 로그인한 경우 CURSOR_IDE_AUTH=1이면 앱 토큰을 쓰지만 Keychain 확인 창이 뜰 수 있습니다.');
      if (login.expiresAt && login.expiresAt < now()) throw new UsageError('Cursor 로그인 토큰이 만료되었습니다. cursor-agent login을 다시 실행하세요.');
      const urls = {
        usage: 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
        plan: 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo',
        grok: 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetSandUsageStatus',
        summary: 'https://cursor.com/api/usage-summary',
        requests: 'https://cursor.com/api/usage'
      };
      const fetchCursor = async token => {
        const usageBody = await connectPost(fetchImpl, urls.usage, token, userAgent).catch(async error => {
          if (error.status !== 401 && error.status !== 403) throw error;
          const renewed = await refreshCursorToken(fetchImpl, login.refreshToken || token, userAgent);
          return connectPost(fetchImpl, urls.usage, renewed, userAgent);
        });
        const [planBody, grokBody] = await Promise.all([
          connectPost(fetchImpl, urls.plan, token, userAgent).catch(() => null),
          connectPost(fetchImpl, urls.grok, token, userAgent).catch(() => null)
        ]);
        let plan = planBody?.planInfo?.planName || '';
        let { windows, needsFallback } = parseCursorUsage(usageBody, { planName: plan });
        if (needsFallback) {
          const session = cursorSessionCookie(token);
          const summary = session ? await getJson(fetchImpl, urls.summary, { Cookie: session, 'User-Agent': userAgent }).catch(() => null) : null;
          const userId = cursorUserId(token);
          const requestUrl = userId ? `${urls.requests}?user=${encodeURIComponent(userId)}` : null;
          const requestUsage = session && requestUrl ? await getJson(fetchImpl, requestUrl, { Cookie: session, 'User-Agent': userAgent }).catch(() => null) : null;
          const fallback = parseCursorUsageFallback({ summary, requestUsage, planName: plan });
          if (fallback.windows.length) { windows = fallback.windows; plan ||= fallback.plan; }
        }
        const pools = usageBody?.planUsage ?? {};
        const grok = grokBody ? parseCursorGrokUsage(grokBody, { autoPercent: pools.autoPercentUsed, totalPercent: pools.totalPercentUsed }) : null;
        if (grok) windows.push(grok);
        return { windows, plan, source: 'api', at: now(), identity: identityFromProfile('cursor', { userId: cursorUserId(token) || '', plan }, env?.CURSOR_APP_SUPPORT || '') };
      };
      return fetchCursor(login.token);
    },
    async grok(env) {
      const body = await grokUsage({ env: env?.GROK_HOME ? { GROK_HOME: env.GROK_HOME } : {} });
      if (body?.status && body.status !== 'ok') throw new UsageError('Grok 사용량을 읽지 못했습니다. 터미널에서 grok login을 확인하세요.');
      const plan = typeof body?.plan === 'string' ? body.plan : '';
      return { windows: parseGrokUsage(body), plan, source: 'cli', at: now(), identity: identityFromProfile('grok', { plan }, env?.GROK_HOME || '') };
    }
  };
  const cache = new Map();
  // Match the chat's actual login folder to the folder selected by usage/status, including an explicit default directory.
  const usageKey = (provider, accountId, dir) => accountId && accountId !== 'cli'
    ? `${provider}\0account:${accountId}`
    : `${provider}\0${provider === 'cursor' ? dir : path.resolve(dir || path.join(os.homedir(), `.${provider}`))}`;
  const mergeWindows = (before, next) => [
    ...before.filter(item => !next.some(window => window.key === item.key)),
    ...next.map(item => ({ ...before.find(window => window.key === item.key && window.resetsAt === item.resetsAt), ...item }))
  ];
  const observed = new Map();
  return {
    observe(provider, accountId, report, dir = '') {
      const next = provider === 'claude' ? { windows: parseClaudeUnifiedWindows(report) } : provider === 'codex' ? codexStreamUsage(report) : null;
      if (!next?.windows.length && !next?.codexCredits) return false;
      const key = usageKey(provider, accountId, dir), before = observed.get(key);
      // A Haiku turn omits Fable and Codex updates may omit windows or credit fields.
      const windows = mergeWindows(before?.windows ?? [], next.windows);
      const codexCredits = next.codexCredits && { ...before?.codexCredits, ...next.codexCredits };
      observed.delete(key);
      observed.set(key, { ...before, ...next, ...(codexCredits && { codexCredits }), at: now(), windows });
      if (observed.size > 32) observed.delete(observed.keys().next().value);
      return true;
    },
    // Keeps the last good reading on failure so a flaky network or a 429 does not blank the indicator.
    // Each account folder has its own reading, so projects on different logins never share one. readAt: when the reading in `value` was asked for.
    // `accountId`: a chat's own account (agent-accounts.js). `accountLogin(provider, id)` says how to read it: null for the CLI login (the project's
    // folder, as before), { key: true } for an API key (no plan), { token } for a Claude subscription token, { home } for a Codex ChatGPT account or a Claude subscription signed in to its own folder.
    // `dir`: the CLI login folder of one chat. Headers are stored under that folder; without it the project's resolved folder is used, which can be a different login.
    async status(provider, { force = false, project, account: accountId, dir: pinned } = {}) {
      if (!providers.includes(provider)) throw fault('INVALID_INPUT', '알 수 없는 사용량 공급자입니다.');
      const own = accountId && accountId !== 'cli' ? accountLogin(provider, accountId) : null;
      if (own?.key || own?.missing) return { provider, windows: [], plan: '', source: null, at: 0, error: own.missing ? '이 계정을 찾지 못했습니다.' : null, checked: now(), readAt: 0, account: { id: accountId, dir: '', from: own.key ? 'key' : 'missing' } };
      const chatDir = !own && typeof pinned === 'string' && pinned ? { dir: pinned, from: 'chat' } : null;
      const { dir, from } = own ? { dir: own.home ?? '', from: 'account' } : chatDir ?? await account(provider, project, { force });
      const key = usageKey(provider, own && accountId, dir), entry = cache.get(key) ?? { checked: -Infinity, readAt: 0, retryAt: 0, value: null, error: null, pending: null };
      cache.set(key, entry);
      const selected = { ...(own && { id: accountId }), dir, from };
      const streamReading = () => {
        const seen = observed.get(key);
        if (!seen || (now() - seen.at >= TTL && seen.at < entry.readAt)) return null;
        const base = entry.value ?? {};
        const windows = mergeWindows(base.windows ?? [], seen.windows).sort((a, b) => windowOrder.indexOf(a.key) - windowOrder.indexOf(b.key));
        const plan = provider === 'claude' && own?.token ? claudePlanFromHeaders(windows) : base.plan || seen.plan || '';
        return {
          provider, ...base, ...(seen.tier && !base.tier && { tier: seen.tier }),
          ...(seen.codexCredits && { codexCredits: { ...base.codexCredits, ...seen.codexCredits } }),
          windows: provider === 'claude' && !own?.token ? claudeWindowsForPlan(windows, plan) : windows,
          plan, source: 'stream', at: seen.at, error: null, checked: Math.max(entry.checked, seen.at), readAt: seen.at, account: selected
        };
      };
      // A fresh stream report can answer even while a slower fallback request is already running.
      const live = streamReading(), liveNow = live && now() - live.at < TTL;
      const age = now() - entry.checked;
      // Signed-in accounts still need API metadata such as plan and spend caps. Refresh it in the background while the stream is current.
      const stale = liveNow ? !own?.token && age >= TTL : age >= (force ? FORCE_GAP : TTL);
      if (stale && now() >= entry.retryAt && !entry.pending) {
        const started = now();
        const env = own?.home ? { [accountVariable[provider]]: own.home, ...(provider === 'claude' && { ADE_ACCOUNT_HOME: '1' }) } : dir && !own ? { [accountVariable[provider]]: dir } : {};
        const override = own?.token ? { token: own.token, expiresAt: 0, plan: '' } : undefined;
        entry.pending = sources[provider](env, override).then(value => { entry.value = value; entry.error = null; entry.readAt = value.source === 'log' ? value.at : started; }, error => {
          entry.error = error.message;
          if (error.status === 429) entry.retryAt = now() + BACKOFF;
        }).finally(() => { entry.checked = now(); entry.pending = null; });
      }
      if (liveNow) return live;
      if (entry.pending) await entry.pending;
      const base = entry.value ?? { windows: [], plan: '', source: null, at: 0 };
      return streamReading() ?? { provider, ...base, error: entry.error, checked: entry.checked, readAt: entry.readAt, account: selected };
    }
  };
}
