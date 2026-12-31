import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { claudeKeychainServices, claudeSeat, createAccountResolver, envrcAbove, createUsage, envFromPs, parseClaudeCredit, parseClaudeRateHeaders, parseClaudeUnifiedWindows, parseClaudeUsage, withUnusedWindows, claudeTierPlan, parseCodexCredits, parseCodexLogLine, parseCodexUsage, readClaudeLogin, renewClaudeLogin, readCodexLogin, TTL } from '../apps/local-server/src/usage.js';

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('a custom Claude config dir is looked up under its hashed keychain entry first', () => {
  assert.deepEqual(claudeKeychainServices({}), ['Claude Code-credentials']);
  const [own, fallback] = claudeKeychainServices({ CLAUDE_CONFIG_DIR: '/x/.claude-account' });
  assert.match(own, /^Claude Code-credentials-[0-9a-f]{8}$/);
  assert.equal(fallback, 'Claude Code-credentials');
});

test('Claude logins come from the keychain on macOS and the credentials file elsewhere', async () => {
  const secret = JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: 5, subscriptionType: 'max' } });
  assert.deepEqual(await readClaudeLogin({ env: {}, platform: 'darwin', readSecret: async () => secret, readFile: async () => { throw new Error('unused'); } }), { token: 'tok', expiresAt: 5, plan: 'max' });
  const files = [];
  assert.deepEqual(await readClaudeLogin({ env: {}, platform: 'linux', home: '/h', readFile: async file => { files.push(file); return secret; } }), { token: 'tok', expiresAt: 5, plan: 'max' });
  assert.deepEqual(files, [path.join('/h', '.claude', '.credentials.json')]);
  assert.equal(await readClaudeLogin({ env: {}, platform: 'darwin', readSecret: async () => '{bad', readFile: async () => { throw new Error('none'); } }), null);
});

test('Codex logins need ChatGPT tokens, not an API key', async () => {
  assert.deepEqual(await readCodexLogin({ env: {}, home: '/h', readFile: async () => JSON.stringify({ tokens: { access_token: 'a', account_id: 'acc' } }) }), { token: 'a', account: 'acc' });
  assert.equal(await readCodexLogin({ env: {}, home: '/h', readFile: async () => JSON.stringify({ OPENAI_API_KEY: 'sk' }) }), null);
});

test('an account that has not sent a message yet shows 0% windows instead of nothing', () => {
  const unused = { five_hour: null, seven_day: null };
  assert.deepEqual(withUnusedWindows(parseClaudeUsage(unused), unused).map(item => [item.key, item.percent, item.resetsAt]), [['session', 0, null], ['weekly', 0, null]]);
  const half = { five_hour: null, seven_day: { utilization: 12, resets_at: null } };
  assert.deepEqual(withUnusedWindows(parseClaudeUsage(half), half).map(item => [item.key, item.percent]), [['session', 0], ['weekly', 12]]);
  assert.deepEqual(withUnusedWindows([], {}), [], 'a body without the usage keys is not a reading');
  assert.deepEqual(withUnusedWindows([], null), []);
});

test('usage bodies become 5-hour and weekly windows', () => {
  assert.deepEqual(parseClaudeUsage({
    five_hour: { utilization: 23.4, resets_at: '2026-10-23T10:00:00Z' },
    seven_day: { utilization: 41, resets_at: null },
    seven_day_opus: { utilization: 50 }, seven_day_sonnet: { utilization: 60 }
  }), [
    { key: 'session', label: '5시간', percent: 23.4, resetsAt: Date.parse('2026-10-23T10:00:00Z') },
    { key: 'weekly', label: '주간', percent: 41, resetsAt: null }
  ]);
  assert.deepEqual(parseClaudeUsage({ seven_day_fable: { utilization: 12, resets_at: null }, fable: 'claude-fable' }), [
    { key: 'fable', label: 'Fable', percent: 12, resetsAt: null }
  ]);
  assert.deepEqual(parseClaudeUsage({ fable: { utilization: 7, resets_at: null } }), [
    { key: 'fable', label: 'Fable', percent: 7, resetsAt: null }
  ]);
  // Shape of the live response (synthetic values): the Fable window is a weekly_scoped entry in `limits`, and the top-level per-model fields are null.
  const limit = (kind, scope, percent) => ({ kind, group: kind === 'session' ? 'session' : 'weekly', percent, severity: 'normal', resets_at: '2026-10-23T10:00:00Z', scope, is_active: false });
  const live = { five_hour: { utilization: 3, resets_at: '2026-10-23T10:00:00Z' }, seven_day: { utilization: 4, resets_at: '2026-10-24T10:00:00Z' }, seven_day_opus: null, seven_day_sonnet: null,
    limits: [limit('session', null, 3), limit('weekly_all', null, 4), limit('weekly_scoped', { model: { id: null, display_name: 'Fable' }, surface: null }, 12.4)] };
  assert.deepEqual(parseClaudeUsage(live).map(item => [item.key, item.percent]), [['session', 3], ['weekly', 4], ['fable', 12.4]]);
  assert.equal(parseClaudeUsage(live)[2].resetsAt, Date.parse('2026-10-23T10:00:00Z'));
  assert.deepEqual(parseClaudeUsage({ ...live, limits: [limit('weekly_scoped', { model: { id: null, display_name: 'Opus' }, surface: null }, 9)] }).map(item => item.key), ['session', 'weekly']);
  assert.deepEqual(parseClaudeUsage({ seven_day_fable: null }), []);
  // A Fable account that has not used Fable: the entry is there without a percent (or names the model by id only) and still shows as 0%.
  assert.deepEqual(parseClaudeUsage({ five_hour: null, seven_day: null, limits: [limit('weekly_scoped', { model: { id: null, display_name: 'Fable' }, surface: null }, null)] }).map(item => [item.key, item.percent]), [['fable', 0]]);
  assert.deepEqual(parseClaudeUsage({ limits: [limit('weekly_scoped', { model: { id: 'claude-fable-5-2', display_name: null }, surface: null }, 5)] }).map(item => [item.key, item.percent]), [['fable', 5]]);
  assert.deepEqual(parseCodexUsage({ rate_limit: { primary_window: { used_percent: 12, limit_window_seconds: 18000, reset_after_seconds: 60 }, secondary_window: { used_percent: 130, limit_window_seconds: 604800, reset_at: 1000 } } }, 0), [
    { key: 'session', label: '5시간', percent: 12, resetsAt: 60_000 },
    { key: 'weekly', label: '주간', percent: 100, resetsAt: 1_000_000 }
  ]);
  const line = JSON.stringify({ timestamp: '2026-10-23T00:00:00Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 5, window_minutes: 300, resets_in_seconds: 10 }, secondary: { used_percent: 50, window_minutes: 10080, resets_at: 2 } } } });
  const at = Date.parse('2026-10-23T00:00:00Z');
  assert.deepEqual(parseCodexLogLine(line), { at, windows: [{ key: 'session', label: '5시간', percent: 5, resetsAt: at + 10_000 }, { key: 'weekly', label: '주간', percent: 50, resetsAt: 2000 }] });
  assert.equal(parseCodexLogLine('{"type":"other"}'), null);
});

test('readings are cached, forced refreshes are spaced, and a 429 keeps the last value and backs off', async () => {
  let clock = 1_000_000, calls = 0, status = 200;
  const usage = createUsage({
    now: () => clock, claudeLogin: async () => ({ token: 't', expiresAt: 0, plan: 'pro' }),
    fetch: async (url, { headers }) => { if (url.endsWith('/profile')) return json({}); calls++; assert.equal(headers.Authorization, 'Bearer t'); return json({ five_hour: { utilization: calls, resets_at: null } }, status); }
  });
  assert.equal((await usage.status('claude')).windows[0].percent, 1);
  await usage.status('claude');
  assert.equal(calls, 1, 'cached within the TTL');
  clock += 10_000; await usage.status('claude', { force: true });
  assert.equal(calls, 1, 'a force right after a reading is ignored');
  clock += 30_000; await usage.status('claude', { force: true });
  assert.equal(calls, 2);
  status = 429; clock += TTL;
  const limited = await usage.status('claude');
  assert.equal(limited.windows[0].percent, 2, 'last good reading survives');
  assert.match(limited.error, /한도/);
  clock += TTL; await usage.status('claude');
  assert.equal(calls, 3, 'backing off after a 429');
  clock += 10 * 60_000; status = 200;
  assert.equal((await usage.status('claude')).error, null);
  assert.equal(calls, 4);
  await assert.rejects(usage.status('gemini'), /알 수 없는/);
});

test('Codex displays Team seat names while retaining the API tier for usage estimates', async () => {
  for (const [planType, label] of [['team', 'Team Standard'], ['self_serve_business_prolite', 'Team Premium'], ['prolite', 'prolite'], ['business', 'business'], [undefined, '']]) {
    const usage = createUsage({
      codexLogin: async () => ({ token: 'test', account: 'acc' }),
      fetch: async () => json({ plan_type: planType })
    });
    const result = await usage.status('codex');
    assert.equal(result.plan, label);
    assert.equal(result.tier, planType ?? '');
    assert.equal(result.identity.plan, label);
  }
});

test('Codex falls back to its session log when the API is unavailable', async () => {
  const usage = createUsage({
    now: () => 0, codexLogin: async () => null,
    codexLog: async () => ({ at: 7, windows: [{ key: 'weekly', label: '주간', percent: 9, resetsAt: null }] })
  });
  const result = await usage.status('codex');
  assert.equal(result.source, 'log');
  assert.equal(result.at, 7);
  assert.equal(result.error, null);
  assert.match(result.note, /로그인/);
});

test('Codex credits preserve zero and unlimited balances without inventing missing amounts', () => {
  const credits = { has_credits: true, unlimited: false, balance: '1234.50' };
  assert.deepEqual(parseCodexCredits({ credits }), { balance: 1234.5, unlimited: false, hasCredits: true });
  assert.equal(parseCodexCredits({ credits: { ...credits, balance: '0' } }).balance, 0);
  assert.equal(parseCodexCredits({ credits: { ...credits, unlimited: true, balance: null } }).unlimited, true);
  for (const balance of [null, '', ' ', 'unknown', Infinity, -1, true, []]) assert.equal(parseCodexCredits({ credits: { ...credits, balance } }).balance, null);
  for (const body of [{}, { credits: null }, { credits: {} }]) assert.equal(parseCodexCredits(body), null);
});

test('Codex credits reach usage/status through both the API and log fallback, even without windows', async () => {
  const credits = { has_credits: true, unlimited: false, balance: '125.5' };
  const expected = { balance: 125.5, unlimited: false, hasCredits: true };
  const log = parseCodexLogLine(JSON.stringify({ timestamp: '2026-11-17T00:00:00Z', payload: { rate_limits: { credits } } }));
  assert.deepEqual(log.windows, []);
  assert.deepEqual(log.codexCredits, expected);
  const api = createUsage({ now: () => 0, codexLogin: async () => ({ token: 'test' }), fetch: async () => json({ credits }) });
  assert.deepEqual((await api.status('codex')).codexCredits, expected);
  const fallback = createUsage({ now: () => 0, codexLogin: async () => null, codexLog: async () => log });
  const result = await fallback.status('codex');
  assert.equal(result.source, 'log');
  assert.deepEqual(result.codexCredits, expected);
  const absent = createUsage({ now: () => 0, codexLogin: async () => ({ token: 'test' }), fetch: async () => json({}) });
  assert.equal((await absent.status('codex')).codexCredits, null);
});

test('ps -E output yields the last value of a variable, spaces included', () => {
  assert.equal(envFromPs('claude --x A=1 CLAUDE_CONFIG_DIR=/Users/a/Application Support/acc HOME=/Users/a', 'CLAUDE_CONFIG_DIR'), '/Users/a/Application Support/acc');
  assert.equal(envFromPs('claude HOME=/x', 'CLAUDE_CONFIG_DIR'), null);
});

test('a blocked or denied .envrc is not active: direnv fails, so the project falls back to the server environment', async () => {
  const resolve = createAccountResolver({ hasEnvrc: async () => true, env: { CLAUDE_CONFIG_DIR: '/acc-a' }, platform: 'darwin', home: '/h', readVariable: async () => '', direnv: async () => '/bin/direnv', exec: async () => null, exists: async () => false });
  assert.deepEqual(await resolve('claude', { root: '/h/p', terminals: new Map() }), { dir: '/acc-a', from: 'server' });
});

test('a project resolves to its .envrc account, then its running agent, then the server environment', async () => {
  const files = new Set([path.join('/acc-b', 'sessions', '42.json')]);
  const make = (overrides = {}) => createAccountResolver({ hasEnvrc: async () => true, env: { CLAUDE_CONFIG_DIR: '/acc-a' }, platform: 'darwin', home: '/h', readVariable: async () => '', direnv: async () => '/bin/direnv', exec: async () => null, exists: async file => files.has(file), ...overrides });
  const project = terminals => ({ root: '/p', terminals: new Map(terminals.map((terminal, index) => [String(index), terminal])) });
  assert.deepEqual(await make()('claude', null), { dir: '/acc-a', from: 'server' });
  assert.deepEqual(await make()('claude', project([])), { dir: '/acc-a', from: 'server' });
  assert.deepEqual(await make({ exec: async () => '/acc-b' })('claude', project([])), { dir: '/acc-b', from: 'direnv' });
  // The .envrc wins over a running agent; without one, macOS hides the environment, so the session PID file names the folder.
  assert.deepEqual(await make({ exec: async () => '/acc-b' })('claude', project([{ agent: 'claude', agentPid: 42 }])), { dir: '/acc-b', from: 'direnv' });
  files.add(path.join('/acc-a', 'sessions', '42.json'));
  assert.deepEqual(await make()('claude', project([{ agent: 'claude', agentPid: 42 }])), { dir: '/acc-a', from: 'process' });
  files.add(path.join('/h', '.claude', 'sessions', '7.json'));
  assert.deepEqual(await make()('claude', project([{ agent: 'codex', agentPid: 42 }, { agent: 'claude', agentPid: 7 }])), { dir: '', from: 'process' });
  // Where the environment is readable it wins outright.
  assert.deepEqual(await make({ platform: 'linux', readVariable: async () => '/acc-c' })('codex', project([{ agent: 'codex', agentPid: 9 }])), { dir: '/acc-c', from: 'process' });
});

test('`direnv allow` is picked up at once (its allow folder changes), a refusal is not asked again meanwhile, and a forced refresh asks direnv again', async () => {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'ade-direnv-home-'));
  try {
    let clock = 0, allowed = false, runs = 0;
    const resolve = createAccountResolver({ hasEnvrc: async () => true, env: { CLAUDE_CONFIG_DIR: '/acc-a' }, platform: 'darwin', home, readVariable: async () => '', direnv: async () => '/bin/direnv', exec: async () => { runs++; return allowed ? '/acc-b' : null; }, exists: async () => false, now: () => clock });
    const project = { root: '/nowhere', terminals: new Map() };
    assert.deepEqual(await resolve('claude', project), { dir: '/acc-a', from: 'server' });
    clock = 30_000;
    assert.equal((await resolve('claude', project)).dir, '/acc-a', 'a refusal is remembered');
    assert.equal(runs, 1);
    allowed = true; await fsp.mkdir(path.join(home, '.local', 'share', 'direnv', 'allow'), { recursive: true }); // what `direnv allow` does
    assert.deepEqual(await resolve('claude', project), { dir: '/acc-b', from: 'direnv' });
    allowed = false; clock = 40_000;
    assert.equal((await resolve('claude', project)).dir, '/acc-b', 'an allowed answer is kept for a minute');
    assert.equal((await resolve('claude', project, { force: true })).dir, '/acc-a');
    assert.equal(runs, 3);
  } finally { await fsp.rm(home, { recursive: true, force: true }); }
});

test('each account folder gets its own cached reading', async () => {
  const seen = [];
  const usage = createUsage({
    now: () => 1_000_000, account: async (provider, project) => ({ dir: project?.dir ?? '', from: 'direnv' }),
    claudeLogin: async ({ env }) => { seen.push(env.CLAUDE_CONFIG_DIR); return { token: env.CLAUDE_CONFIG_DIR || 'default', expiresAt: 0, plan: '' }; },
    fetch: async (url, { headers }) => url.endsWith('/profile') ? json({}) : json({ five_hour: { utilization: headers.Authorization.endsWith('/b') ? 80 : 10, resets_at: null } })
  });
  assert.equal((await usage.status('claude', { project: { dir: '/a' } })).windows[0].percent, 10);
  const b = await usage.status('claude', { project: { dir: '/b' } });
  assert.equal(b.windows[0].percent, 80);
  assert.deepEqual(b.account, { dir: '/b', from: 'direnv' });
  await usage.status('claude', { project: { dir: '/a' } });
  assert.deepEqual(seen, ['/a', '/b']);
});

test('session sync gets the folder of the Claude process itself, cached per PID', async () => {
  const files = new Set([path.join('/acc-b', 'sessions', '42.json')]);
  let reads = 0;
  const accounts = createAccountResolver({ hasEnvrc: async () => true, env: {}, platform: 'darwin', home: '/h', readVariable: async () => { reads++; return ''; }, direnv: async () => '/bin/direnv', exec: async () => '/acc-b', exists: async file => files.has(file) });
  assert.equal(await accounts.agentFolder('claude', 42, '/p'), '/acc-b');
  assert.equal(await accounts.agentFolder('claude', 42, '/p'), '/acc-b');
  assert.equal(reads, 1);
  // Not found yet (the CLI has not written its file): fall back to what the project would give it.
  assert.equal(await accounts.agentFolder('claude', 43, '/p'), '/acc-b');
  const plain = createAccountResolver({ env: {}, platform: 'darwin', home: '/h', readVariable: async () => '', direnv: async () => null, exists: async () => false });
  assert.equal(await plain.agentFolder('claude', 1, '/p'), path.join('/h', '.claude'));
});

test('the Ultra plan shows no 5-hour window, other plans keep it', async () => {
  const { claudeWindowsForPlan } = await import('../apps/local-server/src/usage.js');
  const windows = [{ key: 'session', percent: 3 }, { key: 'weekly', percent: 10 }];
  assert.deepEqual(claudeWindowsForPlan(windows, 'ultra').map(item => item.key), ['weekly']);
  assert.deepEqual(claudeWindowsForPlan(windows, 'Claude_Ultra').map(item => item.key), ['weekly']);
  assert.deepEqual(claudeWindowsForPlan(windows, 'max').map(item => item.key), ['session', 'weekly']);
  assert.deepEqual(claudeWindowsForPlan(windows, '').map(item => item.key), ['session', 'weekly']);
});

test('Codex session lookup uses its CLI config folder independently of the desktop usage account', async () => {
  const names = [];
  const accounts = createAccountResolver({ env: { CODEX_APP_SUPPORT: '/desktop', CODEX_HOME: '/cli' }, home: '/h',
    readVariable: async (_pid, name) => { names.push(name); return null; }, direnv: async () => null });
  assert.equal(await accounts.agentFolder('codex', 42, '/p', 'CODEX_HOME'), '/cli');
  assert.deepEqual(names, ['CODEX_HOME']);
});

test('the plan comes from the profile, so an Ultra login stored as max shows as Ultra', async () => {
  const body = url => url.endsWith('/profile') ? { organization: { organization_type: 'claude_max', plan_display_name: 'Ultra' } } : { five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 79, resets_at: null } };
  const make = fetch => createUsage({ now: () => 1_000_000, claudeLogin: async () => ({ token: 't', expiresAt: 0, plan: 'max' }), fetch });
  const ultra = await make(async url => json(body(url))).status('claude');
  assert.equal(ultra.plan, 'Ultra');
  assert.deepEqual(ultra.windows.map(item => item.key), ['weekly']);
  const down = await make(async url => url.endsWith('/profile') ? json({}, 500) : json(body(url))).status('claude');
  assert.equal(down.plan, 'max', 'without a profile the stored plan stays');
});

test('Team Standard and Premium seats are told apart, in the plan shown and in the tier the usage share learns under', async () => {
  const reading = seat => createUsage({ now: () => 1_000_000, claudeLogin: async () => ({ token: 't', expiresAt: 0, plan: 'team' }), fetch: async url => json(url.endsWith('/profile') ? { organization: { organization_type: 'claude_team', seat_tier: seat, rate_limit_tier: 'default_claude_max_5x' } } : { five_hour: { utilization: 1, resets_at: null } }) }).status('claude');
  const [premium, standard] = [await reading('team_tier_1'), await reading('team_standard')];
  assert.equal(premium.plan, 'Team Premium'); assert.equal(standard.plan, 'Team Standard');
  assert.notEqual(premium.tier, standard.tier);
  assert.equal(claudeSeat('enterprise_bendep_premium'), 'Premium'); assert.equal(claudeSeat('enterprise_higher_ed'), 'Standard'); assert.equal(claudeSeat(null), '');
  const down = await createUsage({ now: () => 1_000_000, claudeLogin: async () => ({ token: 't', expiresAt: 0, plan: 'team' }), fetch: async url => url.endsWith('/profile') ? json({}, 500) : json({ five_hour: { utilization: 1, resets_at: null } }) }).status('claude');
  assert.equal(down.tier, '', 'no profile: no tier, so nothing is learned under the bare plan name');
});

test('extra-usage credit: capped orgs get a ratio, uncapped ones only the amount, disabled ones nothing', () => {
  assert.deepEqual(parseClaudeCredit({ extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1250, utilization: 25 } }), { used: 12.5, limit: 50, percent: 25, currency: 'USD' });
  assert.equal(parseClaudeCredit({ extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 2500, utilization: null } }).percent, 50);
  assert.deepEqual(parseClaudeCredit({ extra_usage: { is_enabled: true, monthly_limit: null, used_credits: 300, utilization: null } }), { used: 3, limit: null, percent: null, currency: 'USD' });
  assert.equal(parseClaudeCredit({ extra_usage: { is_enabled: false } }), null);
  assert.equal(parseClaudeCredit({}), null);
});

test('Codex workspace spend limit becomes a used/limit reading like Claude extra usage', () => {
  const spend_control = { reached: false, individual_limit: { unit: 'credit', limit: '2500', used: '223.8', remaining: '2276.2', used_percent: 9, reset_at: 1796083200 } };
  const credits = { has_credits: true, unlimited: false, balance: null };
  const expected = { used: 223.8, limit: 2500, percent: 9, resetsAt: 1796083200000 };
  assert.deepEqual(parseCodexCredits({ credits, spend_control }), { balance: null, unlimited: false, hasCredits: true, limit: expected });
  assert.deepEqual(parseCodexCredits({ spend_control }).limit, expected);
  assert.equal(parseCodexCredits({ credits, spend_control: { individual_limit: { limit: '0', used: '0' } } }).limit, undefined);
  assert.deepEqual(parseCodexLogLine(JSON.stringify({ timestamp: '2026-11-17T00:00:00Z', payload: { rate_limits: { credits, individual_limit: spend_control.individual_limit } } })).codexCredits.limit, expected);
});

test('direnv is only started for a folder with an .envrc in it or above it', async t => {
  const fs = await import('node:fs'), os = await import('node:os');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ade-envrc-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const deep = path.join(root, 'a', 'b'); fs.mkdirSync(deep, { recursive: true });
  assert.equal(await envrcAbove(deep), false, 'nothing up to the filesystem root (the OS temp dir has no .envrc)');
  fs.writeFileSync(path.join(root, '.envrc'), 'export CLAUDE_CONFIG_DIR=/x\n');
  assert.equal(await envrcAbove(deep), true, 'an .envrc in a parent counts, direnv reads it from there');
  const runs = [];
  const resolve = createAccountResolver({ env: { CLAUDE_CONFIG_DIR: '/acc-a' }, platform: 'darwin', home: '/h', readVariable: async () => '', direnv: async () => '/bin/direnv', exists: async () => false, exec: async (...args) => { runs.push(args); return '/x'; } });
  const bare = fs.mkdtempSync(path.join(root, 'bare-')); fs.rmSync(path.join(root, '.envrc'));
  assert.deepEqual(await resolve('claude', { root: bare, terminals: new Map() }), { dir: '/acc-a', from: 'server' });
  assert.equal(runs.length, 0, 'no process for a folder without an .envrc');
  fs.writeFileSync(path.join(root, '.envrc'), 'x');
  assert.deepEqual(await resolve('claude', { root: deep, terminals: new Map(), force: true }), { dir: '/x', from: 'direnv' });
  assert.equal(runs.length, 1, 'with one above it direnv is asked');
});

test('the Claude login is read once per account and read again only when the API refuses it', async () => {
  let clock = 1_000_000, reads = 0, refuse = false;
  const usage = createUsage({
    now: () => clock,
    claudeLogin: async () => { reads++; return { token: `t${reads}`, expiresAt: clock + 3_600_000, plan: 'max' }; },
    fetch: async (url, { headers }) => {
      if (refuse && headers.Authorization === 'Bearer t1') return { ok: false, status: 401, json: async () => ({}) };
      return json(url.endsWith('/profile') ? {} : { five_hour: { utilization: 5, resets_at: null } });
    }
  });
  await usage.status('claude', { force: true });
  clock += 31_000; await usage.status('claude', { force: true });
  clock += 31_000; await usage.status('claude', { force: true });
  assert.equal(reads, 1, 'forced reads reuse the login');
  refuse = true; clock += 31_000;
  const status = await usage.status('claude', { force: true });
  assert.equal(status.error, null);
  assert.equal(reads, 2, 'a refused token is read again once');
});

test('inference response headers become 5-hour and weekly windows; a plan without a 5-hour window sends none', () => {
  const headers = { 'anthropic-ratelimit-unified-7d-utilization': '0.69', 'anthropic-ratelimit-unified-7d-reset': '1796306400', 'anthropic-ratelimit-unified-5h-utilization': '0.034', 'anthropic-ratelimit-unified-5h-reset': '1796270000' };
  assert.deepEqual(parseClaudeRateHeaders(name => headers[name] ?? null), [
    { key: 'session', label: '5시간', percent: 3.4, resetsAt: 1796270000_000 },
    { key: 'weekly', label: '주간', percent: 69, resetsAt: 1796306400_000 }
  ]);
  const weeklyOnly = { 'anthropic-ratelimit-unified-7d-utilization': '1.2', 'anthropic-ratelimit-unified-7d-reset': 'soon' };
  assert.deepEqual(parseClaudeRateHeaders(name => weeklyOnly[name] ?? null), [{ key: 'weekly', label: '주간', percent: 100, resetsAt: null }], 'over the limit is capped, a bad reset time is not invented');
  assert.deepEqual(parseClaudeRateHeaders(() => null), []);
  assert.deepEqual(parseClaudeRateHeaders(() => ''), [], 'empty headers are no reading');
  const fable = { ...headers, 'anthropic-ratelimit-unified-7d_oi-utilization': '0.08', 'anthropic-ratelimit-unified-7d_oi-reset': '1796306400' };
  assert.deepEqual(parseClaudeRateHeaders(name => fable[name] ?? null).map(item => [item.key, item.percent]), [['session', 3.4], ['weekly', 69], ['fable', 8]], 'the Fable window rides on 7d_oi');
});

test('a token account on a plan without a 5-hour window gets its Fable window, and a plan name guessed from the headers', async () => {
  const models = [];
  const headers = { 'anthropic-ratelimit-unified-7d-utilization': '0.37', 'anthropic-ratelimit-unified-7d-reset': '1796306400', 'anthropic-ratelimit-unified-7d_oi-utilization': '0.12', 'anthropic-ratelimit-unified-7d_oi-reset': '1796306400' };
  const usage = createUsage({
    now: () => 5_000_000, accountLogin: () => ({ token: 'sk-ant-oat01-secretsecretsecretsecret' }),
    fetch: async (url, init) => { models.push(JSON.parse(init.body).model); return { ok: true, status: 200, headers: { get: name => headers[name] ?? null }, json: async () => ({}) }; }
  });
  const reading = await usage.status('claude', { account: 't_1' });
  assert.deepEqual(reading.windows.map(item => [item.key, item.percent]), [['weekly', 37], ['fable', 12]]);
  assert.equal(reading.plan, 'Ultra (추정)');
  assert.deepEqual(models, ['claude-fable-5-2'], 'one Fable request answers it all');
});

test('a token account without Fable access falls back to the Haiku request for its windows', async () => {
  const models = [];
  const usage = createUsage({
    now: () => 5_000_000, accountLogin: () => ({ token: 'sk-ant-oat01-secretsecretsecretsecret' }),
    fetch: async (url, init) => {
      const model = JSON.parse(init.body).model; models.push(model);
      const headers = { 'anthropic-ratelimit-unified-7d-utilization': '0.5', 'anthropic-ratelimit-unified-5h-utilization': '0.1' };
      return model.includes('fable') ? { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) } : { ok: true, status: 200, headers: { get: name => headers[name] ?? null }, json: async () => ({}) };
    }
  });
  const reading = await usage.status('claude', { account: 't_1' });
  assert.deepEqual(reading.windows.map(item => item.key), ['session', 'weekly']);
  assert.equal(reading.plan, '', 'a plan with a 5-hour window is not guessed');
  assert.deepEqual(models, ['claude-fable-5-2', 'claude-haiku-4-5']);
});

test('a subscription token account reads its limits from response headers, never from the profile endpoints, and its token stays out of the result', async () => {
  const calls = [];
  const secret = 'sk-ant-oat01-secretsecretsecretsecret';
  const headers = { 'anthropic-ratelimit-unified-7d-utilization': '0.69', 'anthropic-ratelimit-unified-7d-reset': '1796306400' };
  const usage = createUsage({
    now: () => 5_000_000, accountLogin: (provider, id) => id === 't_1' ? { token: secret } : null,
    claudeLogin: async () => ({ token: 'cli-token', expiresAt: 0, plan: 'max' }),
    fetch: async (url, init) => {
      calls.push({ url, auth: init.headers.Authorization, method: init.method ?? 'GET' });
      if (url.endsWith('/v1/messages')) return { ok: true, status: 200, headers: { get: name => headers[name] ?? null }, json: async () => ({}) };
      return json(url.endsWith('/profile') ? {} : { five_hour: { utilization: 10, resets_at: null } });
    }
  });
  const token = await usage.status('claude', { account: 't_1' });
  assert.deepEqual(token.windows, [{ key: 'weekly', label: '주간', percent: 69, resetsAt: 1796306400_000 }]);
  assert.deepEqual([token.source, token.plan, token.error, token.account.id], ['headers', 'Ultra (추정)', null, 't_1']);
  assert.ok(!JSON.stringify(token).includes(secret), 'the token is not part of the reading');
  assert.deepEqual(calls.map(call => [call.url, call.method, call.auth]), [['https://api.anthropic.com/v1/messages', 'POST', `Bearer ${secret}`]], 'one request, no oauth/usage or oauth/profile call');
  await usage.status('claude', { account: 't_1' });
  assert.equal(calls.length, 1, 'the next read inside the cache window asks nothing');
  // The CLI login keeps its own path.
  const cli = await usage.status('claude', {});
  assert.equal(cli.windows[0].percent, 10);
  assert.ok(calls.slice(1).every(call => call.url.includes('/api/oauth/')), 'the CLI login still reads the usage endpoint');
});

test('a token account keeps its last reading on a 429, says nothing of the token on a refusal, and reads the headers of an over-the-limit 429', async () => {
  let time = 1_000_000, answer = 'ok';
  const secret = 'sk-ant-oat01-secretsecretsecretsecret';
  const headersOf = percent => name => name === 'anthropic-ratelimit-unified-7d-utilization' ? percent : null;
  const usage = createUsage({
    now: () => time, accountLogin: () => ({ token: secret }),
    fetch: async () => answer === 'ok' ? { ok: true, status: 200, headers: { get: headersOf('0.5') }, json: async () => ({}) }
      : answer === 'over' ? { ok: false, status: 429, headers: { get: headersOf('1') }, json: async () => ({}) }
        : answer === 'limited' ? { ok: false, status: 429, headers: { get: () => null }, json: async () => ({}) }
          : { ok: false, status: 403, headers: { get: () => null }, json: async () => ({ error: { message: `bad ${secret}` } }) }
  });
  assert.equal((await usage.status('claude', { account: 't_1' })).windows[0].percent, 50);
  time += TTL + 1; answer = 'limited';
  const limited = await usage.status('claude', { account: 't_1' });
  assert.equal(limited.windows[0].percent, 50, 'the last good reading stays');
  assert.match(limited.error, /한도/);
  time += TTL + 11 * 60_000; answer = 'refused';
  const refused = await usage.status('claude', { account: 't_1' });
  assert.match(refused.error, /만료되었거나 취소되었습니다/); assert.equal(refused.denied, true, 'nothing can be sent on it');
  assert.ok(!JSON.stringify(refused).includes(secret));
  time += TTL + 1; answer = 'over';
  const over = await usage.status('claude', { account: 't_1' });
  assert.deepEqual([over.windows[0].percent, over.error, over.denied], [100, null, undefined], 'a limited account answers 429 with its headers: that is the reading');
});

test('a Codex access token is read for its own workspace, and only a refused personal one counts as ended', async () => {
  const calls = [], reading = { rate_limit: { primary_window: { used_percent: 12, limit_window_seconds: 18000, reset_at: 1 } } };
  let status = 200, token = 'at-secretsecretsecretsecret', time = 1_000_000;
  const usage = createUsage({ now: () => time, accountLogin: () => ({ token, account: 'ws-1' }), fetch: async (url, init) => { calls.push({ url, headers: init.headers }); return { ok: status === 200, status, headers: { get: () => null }, json: async () => reading }; } });
  const good = await usage.status('codex', { account: 't_1' });
  assert.equal(good.windows[0].percent, 12); assert.deepEqual([calls[0].headers.Authorization, calls[0].headers['ChatGPT-Account-Id']], [`Bearer ${token}`, 'ws-1']);
  time += TTL + 1; status = 401;
  const ended = await usage.status('codex', { account: 't_1' });
  assert.equal(ended.denied, true); assert.match(ended.error, /새 토큰으로/); assert.ok(!JSON.stringify(ended).includes(token));
  usage.forgetAccount('codex', 't_1'); token = 'aaa.bbb.ccc';
  const signed = await usage.status('codex', { account: 't_1' });
  assert.deepEqual([signed.denied, signed.windows], [undefined, []], 'a signed token is no sign-in by itself: the refusal says nothing about it'); assert.match(signed.error, /채팅하면/);
});

test('usage bodies keep the tenth that the whole percent rounds away, and a Fable window says how much of the weekly limit it may use', () => {
  const limit = (kind, scope, percent, precise) => ({ kind, percent, percent_precise: precise, severity: 'normal', resets_at: '2026-12-11T08:00:00+00:00', scope, is_active: false });
  const live = { five_hour: { utilization: 4, utilization_precise: 3.8, resets_at: '2026-12-06T18:00:00+00:00' }, seven_day: { utilization: 18, utilization_precise: 17.9, resets_at: '2026-12-11T08:00:00+00:00' },
    limits: [limit('session', null, 4, 3.8), limit('weekly_all', null, 18, 17.9), limit('weekly_scoped', { model: { id: null, display_name: 'Fable' }, surface: null }, 0, 0.4)],
    weekly_scoped_shares: [{ limit_index: 2, used_percent_of_weekly: 0, allowance_percent_of_weekly: 50 }] };
  assert.deepEqual(parseClaudeUsage(live).map(item => [item.key, item.percent, item.share]), [['session', 3.8, undefined], ['weekly', 17.9, undefined], ['fable', 0.4, 50]]);
  assert.deepEqual(parseClaudeUsage({ ...live, weekly_scoped_shares: [{ limit_index: 1, allowance_percent_of_weekly: 20 }] }).find(item => item.key === 'fable').share, undefined, 'a share of another limit is not this one\'s');
  assert.equal(parseClaudeUsage({ five_hour: { utilization: 4, utilization_precise: null, resets_at: null } })[0].percent, 4, 'without a precise value the whole one is used');
});

test('credit amounts follow decimal_places', () => {
  const credit = (extra) => parseClaudeCredit({ extra_usage: { is_enabled: true, ...extra } });
  assert.deepEqual(credit({ monthly_limit: 70000, used_credits: 4778, utilization: 6.8257, currency: 'USD', decimal_places: 2 }), { used: 47.78, limit: 700, percent: 7, currency: 'USD' });
  assert.deepEqual(credit({ monthly_limit: 50000, used_credits: 12000, utilization: null, currency: 'KRW', decimal_places: 0 }), { used: 12000, limit: 50000, percent: 24, currency: 'KRW' }, 'a currency without minor units is not divided by 100');
});

test('the stream\'s unifiedWindows become windows, and a Max plan is named from its rate limit tier', () => {
  const unified = { five_hour: { utilization: 0.07, resetsAt: 1796580000, status: 'allowed' }, seven_day: { utilization: 0.18, resetsAt: 1796976000, status: 'allowed' }, seven_day_overage_included: { utilization: 0, resetsAt: 1796976000, status: 'allowed' } };
  assert.deepEqual(parseClaudeUnifiedWindows(unified).map(item => [item.key, item.percent, item.resetsAt]), [['session', 7, 1796580000_000], ['weekly', 18, 1796976000_000], ['fable', 0, 1796976000_000]]);
  assert.deepEqual(parseClaudeUnifiedWindows({ seven_day: { utilization: 0.5 } }).map(item => item.key), ['weekly']);
  assert.deepEqual(parseClaudeUnifiedWindows(null), []);
  assert.equal(claudeTierPlan('default_claude_max_20x'), 'Max 20x');
  assert.equal(claudeTierPlan('default_raven'), '');
});

test('a token account takes the windows its chat reported, which a bare probe cannot read, and skips the probe while they are fresh', async () => {
  let time = 1_000_000, probes = 0;
  const usage = createUsage({
    now: () => time, accountLogin: (provider, id) => id === 't_1' ? { token: 'sk-ant-oat01-secretsecretsecretsecret' } : { missing: true },
    fetch: async () => { probes++; return { ok: false, status: 500, headers: { get: () => null }, json: async () => ({}) }; }
  });
  const first = await usage.status('claude', { account: 't_1' });
  assert.match(first.error, /조회 실패/, 'the probe alone fails');
  time += 10_000;
  usage.observe('claude', 't_1', { seven_day: { utilization: 0.37, resetsAt: 1796976000 }, seven_day_overage_included: { utilization: 0.12, resetsAt: 1796976000 } });
  const read = await usage.status('claude', { account: 't_1' });
  assert.deepEqual([read.windows.map(item => [item.key, item.percent]), read.error, read.source, read.plan], [[['weekly', 37], ['fable', 12]], null, 'stream', 'Ultra (추정)']);
  const before = probes; time += TTL + 1; await usage.status('claude', { account: 't_1' });
  assert.equal(probes, before + 2, 'once the report is old the probe runs again (Fable, then Haiku)');
  // A Haiku turn reports no Fable window: the earlier one stays.
  usage.observe('claude', 't_1', { five_hour: { utilization: 0.02, resetsAt: 1796580000 }, seven_day: { utilization: 0.38, resetsAt: 1796976000 } });
  const later = await usage.status('claude', { account: 't_1' });
  assert.deepEqual(later.windows.map(item => [item.key, item.percent]), [['session', 2], ['weekly', 38], ['fable', 12]]);
  usage.observe('claude', 'cli', { seven_day: { utilization: 0.5 } });
  assert.equal((await usage.status('claude', { account: 't_2' })).windows.length, 0, 'another account is untouched');
  assert.equal((await usage.status('claude')).windows[0].percent, 50);
});

test('Claude CLI headers replace the API reading immediately, even during a pending refresh', async () => {
  let time = 1_000_000, finish;
  const usage = createUsage({
    now: () => time, account: async (provider, project) => ({ dir: project?.dir ?? '', from: 'server' }),
    claudeLogin: async () => ({ token: 't', plan: 'pro' }),
    fetch: url => url.endsWith('/profile') ? json({}) : new Promise(resolve => { finish = resolve; })
  });
  const pending = usage.status('claude');
  await new Promise(resolve => setImmediate(resolve));
  time++;
  usage.observe('claude', 'cli', { five_hour: { utilization: 0.24 } }, path.join(os.homedir(), '.claude'));
  assert.equal((await usage.status('claude')).windows[0].percent, 24);
  finish(json({ five_hour: { utilization: 20 } }));
  assert.equal((await pending).windows[0].percent, 24);
  usage.observe('claude', 'cli', { five_hour: { utilization: 0.25 } }, '/other/claude');
  assert.equal((await usage.status('claude')).windows[0].percent, 24);
  const pinned = await usage.status('claude', { dir: '/other/claude' });
  assert.equal(pinned.windows[0].percent, 25);
  assert.deepEqual(pinned.account, { dir: '/other/claude', from: 'chat' });
  assert.equal((await usage.status('claude', { dir: '' })).windows[0].percent, 24, 'an empty folder does not pin');
});

test('Codex stream updates keep the main account quota, sparse windows and API spend cap', async () => {
  let time = 1_000_000;
  const usage = createUsage({
    now: () => time, accountLogin: () => ({ home: '/codex-account' }), codexLogin: async () => ({ token: 't' }),
    fetch: async () => json({ plan_type: 'team', rate_limit: { secondary_window: { used_percent: 17, limit_window_seconds: 604800 } }, spend_control: { individual_limit: { used: 5, limit: 50 } } })
  });
  const opts = { account: 'codex1' };
  await usage.status('codex', opts);
  time++;
  const primary = { usedPercent: 31.5, windowDurationMins: 300, resetsAt: 7000 };
  assert.equal(usage.observe('codex', 'codex1', { limitId: 'other-model', primary }), false);
  usage.observe('codex', 'codex1', { limitId: 'codex', primary, credits: { hasCredits: true, unlimited: false, balance: null } });
  time++;
  usage.observe('codex', 'codex1', { secondary: { usedPercent: 19, windowDurationMins: 10080, resetsAt: 8000 } });
  const reading = await usage.status('codex', opts);
  assert.deepEqual(reading.windows.map(item => [item.key, item.percent, item.resetsAt]), [['session', 31.5, 7000000], ['weekly', 19, 8000000]]);
  assert.equal(reading.source, 'stream');
  assert.equal(reading.plan, 'Team Standard');
  assert.equal(reading.codexCredits.limit.percent, 10);
  assert.equal((await usage.status('codex', { account: 'codex2' })).source, 'api');
});

test('an expired Claude login is renewed by Claude Code itself before it is reported, and not over and over', async () => {
  let time = 100 * 3600_000, login = { token: 'old', expiresAt: time - 1, plan: 'max', renewable: true }, works = true; const renewed = [], asked = [];
  const make = more => createUsage({ now: () => time, accountLogin: () => ({ home: '/homes/l_one' }), claudeLogin: async () => login,
    renewLogin: async env => { renewed.push(env.CLAUDE_CONFIG_DIR); if (works) login = { ...login, token: 'new', expiresAt: time + 8 * 3600_000 }; },
    fetch: async (url, init) => { asked.push(init.headers.Authorization); return json(url.endsWith('/profile') ? {} : { seven_day: { utilization: 42, resets_at: null } }); }, ...more });
  const usage = make(), reading = await usage.status('claude', { account: 'l_one' });
  assert.equal(reading.error, null); assert.ok(reading.windows.some(item => item.percent === 42)); assert.deepEqual(renewed, ['/homes/l_one'], 'in the folder of that login'); assert.deepEqual([...new Set(asked)], ['Bearer new']);
  time += 60_000; await usage.status('claude', { account: 'l_one', force: true }); assert.equal(renewed.length, 1, 'a login that is still good is left alone');
  time += 9 * 3600_000; await usage.status('claude', { account: 'l_one' }); assert.equal(renewed.length, 2, 'and renewed again when it has run out');

  works = false; renewed.length = 0; login = { ...login, expiresAt: time - 1 }; const stuck = make();
  assert.match((await stuck.status('claude', { account: 'l_one' })).error, /만료되었습니다/);
  time += 4 * 60_000; await stuck.status('claude', { account: 'l_one' }); assert.equal(renewed.length, 1, 'one that could not be renewed is not tried at every reading');
  time += 30 * 60_000; await stuck.status('claude', { account: 'l_one' }); assert.equal(renewed.length, 2);

  renewed.length = 0; login = { token: 'old', expiresAt: time - 1, plan: 'max' };
  assert.match((await make().status('claude', { account: 'l_one' })).error, /만료되었습니다/); assert.deepEqual(renewed, [], 'a login without a renewal token has nothing to renew with');
  assert.match((await make({ renewLogin: undefined }).status('claude', { account: 'l_one' })).error, /만료되었습니다/);
});

test('the renewal runs `claude auth status` in the folder of the login, with no key or token of the environment', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ade-renew-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const hook = path.join(dir, 'hook.cjs').replaceAll('\\', '/'), out = path.join(dir, 'out.json');
  await writeFile(hook, `const names = ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'KEPT']; require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ args: process.argv.slice(1).map(item => require('path').basename(item)), env: names.map(name => process.env[name] ?? null) })); process.exit(Number(process.env.HOOK_EXIT || 0));`);
  const run = more => renewClaudeLogin({ executable: process.execPath, base: { ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', CLAUDE_CODE_OAUTH_TOKEN: 'o', CLAUDE_CONFIG_DIR: '/other', KEPT: 'yes', NODE_OPTIONS: `--require "${hook}"`, ...more }, env: { CLAUDE_CONFIG_DIR: dir } });
  assert.equal(await run(), true); assert.deepEqual(JSON.parse(await readFile(out, 'utf8')), { args: ['auth', 'status', '--json'], env: [dir, null, null, null, 'yes'] });
  assert.equal(await run({ HOOK_EXIT: '1' }), false, 'a failure is an answer, not an error');
});
