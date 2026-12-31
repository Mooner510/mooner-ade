// Accounts added with a long-lived token instead of a sign-in (account-token.js, agent-accounts.js addToken).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentAccounts } from '../apps/local-server/src/agent-accounts.js';
import { CLAUDE_TOKEN_MS, identifyToken, readToken, tokenEnd } from '../apps/local-server/src/account-token.js';
import { createAccountLogins } from '../apps/local-server/src/account-login.js';
import { discoverAccounts, resolveSource } from '../apps/local-server/src/account-discovery.js';

const NOW = 1_800_000_000_000, DAY = 86_400_000, ORG = '11111111-2222-4333-8444-555555555555';
const oat = letter => `sk-ant-oat01-${letter.repeat(40)}`;
const jwt = claims => `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2lnbmF0dXJl`;
const answer = (status, { headers = {}, body = {} } = {}) => ({ ok: status < 300, status, headers: { get: name => headers[name] ?? null }, json: async () => body });
async function store(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-token-')); t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  const accounts = createAgentAccounts({ file: path.join(dir, 'agent-accounts.json'), legacyFile: path.join(dir, 'agent-keys.json') });
  await accounts.load();
  return { dir, accounts };
}

test('what was pasted: the token alone, whatever came along with it, and never something else that looks like one', () => {
  assert.equal(readToken('claude', `  export CLAUDE_CODE_OAUTH_TOKEN="${oat('a').slice(0, 30)}\r\n   ${oat('a').slice(30)}"\n`), oat('a'), 'a narrow terminal breaks it into lines');
  assert.equal(readToken('codex', ' at-abcdefghijklmnopqrstuv\n'), 'at-abcdefghijklmnopqrstuv');
  const signed = jwt({ agent_runtime_id: 'r', account_id: 'ws-1' }); assert.equal(readToken('codex', signed), signed);
  for (const [agent, value, said] of [['claude', '', /입력/], ['claude', 'sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa', /API 키/], ['claude', 'sk-ant-ort01-aaaaaaaaaaaaaaaaaaaaaaaa', /갱신/], ['claude', 'hello there', /setup-token/], ['claude', 42, /입력/],
    ['codex', 'sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa', /API 키/], ['codex', oat('a'), /API 키|Codex/], ['codex', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaa', /Access tokens/], ['codex', jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'x' } }), /며칠/], ['grok', 'at-abcdefghijklmnopqrstuv', /이 에이전트/]]) {
    assert.throws(() => readToken(agent, value), error => error.code === 'INVALID_INPUT' && said.test(error.message) && !(String(value).length > 20 && error.message.includes(String(value))), `${agent} ${value}`);
  }
});

test('the end the user gives is a date to come', () => {
  assert.equal(tokenEnd(undefined, NOW), undefined); assert.equal(tokenEnd('', NOW), undefined); assert.equal(tokenEnd(NOW + DAY, NOW), NOW + DAY);
  for (const bad of [NOW, NOW - DAY, NaN, '2027-01-01', NOW + 21 * CLAUDE_TOKEN_MS]) assert.throws(() => tokenEnd(bad, NOW), { code: 'INVALID_INPUT' });
});

test('whose a Claude token is: its profile, else the organization its first answer names, and that of a company says nothing about the person', async () => {
  const login = (org, plan, email = 'me@example.com') => ({ kind: 'claude-login', identity: { accountKey: `claude:u1/${org}`, email, plan, org: 'Mine' } });
  const ask = (options, seen = []) => identifyToken('claude', oat('a'), { fetch: async (url, init) => { seen.push([url, JSON.parse(init.body).max_tokens]); return answer(200, { headers: { 'anthropic-organization-id': ORG } }); }, ...options });
  const known = { accountKey: `claude:u9/${ORG}`, email: 'who@example.com', plan: 'Max' }, asked = [];
  assert.deepEqual(await ask({ profile: async () => known }, asked), { identity: known, checked: true }); assert.deepEqual(asked, [], 'nothing is spent when the profile says it');
  assert.deepEqual((await ask({ profile: async () => { throw new Error('403'); }, logins: () => [login('other-org', 'Max'), login(ORG, 'Max 20x')] }, asked)).identity, { accountKey: `claude:u1/${ORG}`, email: 'me@example.com', plan: 'Max 20x', org: 'Mine' });
  assert.deepEqual(asked.map(call => call[1]), [1], 'one token of the smallest model');
  for (const logins of [[], [login(ORG, 'Team')], [login(ORG, 'Max'), { ...login(ORG, 'Max'), identity: { ...login(ORG, 'Max').identity, accountKey: `claude:u2/${ORG}` } }]]) {
    const { identity } = await ask({ logins: () => logins }); assert.deepEqual([identity.accountKey, identity.email, identity.shared], [`claude:${ORG}`, '', true]);
  }
  await assert.rejects(ask({ fetch: async () => answer(401) }), error => error.code === 'TOKEN_REFUSED' && !error.message.includes(oat('a')));
  assert.deepEqual(await ask({ fetch: async () => { throw new Error('offline'); } }), { identity: null, checked: false });
  assert.equal((await ask({ fetch: async () => answer(429) })).checked, true, 'a used-up plan is a plan'); assert.equal((await ask({ fetch: async () => answer(500) })).checked, false); assert.equal((await ask({ fetch: async () => answer(404) })).checked, true, 'a model that is gone says nothing against the token');
});

test('whose a Codex token is: a signed one says it itself, a personal one is asked about', async () => {
  const never = async () => assert.fail('nothing to ask');
  assert.deepEqual(await identifyToken('codex', jwt({ agent_runtime_id: 'r', account_id: 'ws-1', email: 'me@example.com', plan_type: 'business', exp: (NOW + DAY) / 1000 }), { fetch: never, now: () => NOW }),
    { identity: { accountKey: 'codex:ws-1', email: 'me@example.com', plan: 'business' }, expiresAt: NOW + DAY, checked: true });
  await assert.rejects(identifyToken('codex', jwt({ agent_runtime_id: 'r', account_id: 'ws-1', exp: (NOW - DAY) / 1000 }), { fetch: never, now: () => NOW }), { code: 'TOKEN_REFUSED' });
  const token = 'at-abcdefghijklmnopqrstuv', seen = [];
  const who = await identifyToken('codex', token, { env: { CODEX_AUTHAPI_BASE_URL: 'http://127.0.0.1:1/' }, fetch: async (url, init) => { seen.push([url, init.headers.Authorization]); return answer(200, { body: { email: 'me@example.com', chatgpt_account_id: 'ws-1', chatgpt_plan_type: 'business' } }); } });
  assert.deepEqual(who, { identity: { accountKey: 'codex:ws-1', email: 'me@example.com', plan: 'business' }, checked: true }); assert.deepEqual(seen, [['http://127.0.0.1:1/v1/user-auth-credential/whoami', `Bearer ${token}`]]);
  await assert.rejects(identifyToken('codex', token, { env: {}, fetch: async () => answer(401) }), { code: 'TOKEN_REFUSED' });
  assert.deepEqual(await identifyToken('codex', token, { env: {}, fetch: async () => { throw new Error('offline'); } }), { identity: null, checked: false });
});

test('a token and the login of the same person are two accounts, and a login is never taken for a token', async t => {
  const { dir, accounts } = await store(t), who = { accountKey: `claude:u1/${ORG}`, email: 'me@example.com', plan: 'Max', org: 'Mine' };
  const token = await accounts.addToken('claude', { token: oat('a'), identity: who, expiresAt: NOW + DAY });
  assert.deepEqual([token.kind, token.label, token.expiresAt], ['token', 'me@example.com (토큰)', NOW + DAY]);
  const login = await accounts.addClaudeLogin({ id: 'l_one', home: path.join(dir, 'home'), identity: who });
  assert.deepEqual([login.kind, login.label], ['claude-login', 'me@example.com'], 'not refused as already there, and named as it was before');
  const key = await accounts.addKey('claude', { key: 'sk-ant-api03-keykeykey' }); await accounts.setDefault('claude', key.id);
  assert.equal(accounts.loginId('claude'), 'l_one', 'what asks for the login gets the login');
  assert.equal(accounts.identity('claude', token.id).accountKey, who.accountKey, 'one plan is used up by both');
  const stranger = await accounts.addToken('claude', { token: oat('b') });
  assert.equal(accounts.identity('claude', stranger.id).accountKey, `claude:${stranger.id}`, 'nobody knows whose: never counted as the folder\'s login');
  assert.ok(!JSON.stringify(accounts.status()).includes('sk-ant-oat'), 'the page never gets a token');
});

test('a new token goes on where the old one was: same account, same chats', async t => {
  const { accounts } = await store(t), who = { accountKey: `claude:u1/${ORG}`, email: 'me@example.com', plan: 'Max' };
  const first = await accounts.addToken('claude', { token: oat('a'), identity: who, label: '내 토큰', expiresAt: NOW + DAY }), stamp = accounts.tokenStamp('claude', first.id);
  await assert.rejects(accounts.addToken('claude', { token: oat('a'), identity: who }), { code: 'ACCOUNT_EXISTS' });
  await assert.rejects(accounts.addToken('claude', { token: oat('a'), identity: who, replace: first.id }), error => error.code === 'ACCOUNT_EXISTS' && /지금 쓰고 있는/.test(error.message));
  const next = await accounts.addToken('claude', { token: oat('b'), identity: who, replace: first.id });
  assert.deepEqual([next.id, next.label, next.renewed, next.expiresAt], [first.id, '내 토큰', true, undefined], 'the old one\'s end is not the new one\'s');
  assert.equal(accounts.launch('claude', first.id).env.CLAUDE_CODE_OAUTH_TOKEN, oat('b')); assert.notEqual(accounts.tokenStamp('claude', first.id), stamp, 'a running chat starts its CLI again');
  assert.equal((await accounts.addToken('claude', { token: oat('c'), identity: who, expiresAt: NOW + DAY })).id, first.id, 'added again from the top of the page: still that account');
  await assert.rejects(accounts.addToken('claude', { token: oat('d'), identity: { accountKey: 'claude:u2/other', email: 'you@example.com' }, replace: first.id }), error => error.code === 'ACCOUNT_OTHER' && /you@example\.com/.test(error.message));
  await assert.rejects(accounts.addToken('claude', { token: oat('d'), replace: 't_gone' }), { code: 'NOT_FOUND' });
  assert.equal(accounts.status().agents.claude.accounts.length, 1);
});

test('issuing one: `claude setup-token` in an empty folder that is gone afterwards, and Codex has no such command', async t => {
  const { dir } = await store(t), handlers = { data: [], exit: [] }, taken = [], resolved = [];
  const pty = { onData: fn => handlers.data.push(fn), onExit: fn => handlers.exit.push(fn), write() {}, close() {} };
  const logins = createAccountLogins({ dataRoot: dir, terminal: { async open() { return pty; } }, resolve: (file, args, env) => { resolved.push({ args, dir: env.CLAUDE_CONFIG_DIR }); return { file, args }; }, run: (file, args, options, done) => done(null), onToken: async found => { taken.push(found); return { id: 't_1', label: 'x' }; } });
  await assert.rejects(logins.start('codex', { method: 'token' }), { code: 'INVALID_INPUT' });
  const run = await logins.start('claude', { method: 'token', hint: 'me@example.com', replace: 't_1' }); assert.equal(run.method, 'token'); assert.deepEqual(resolved[0].args, ['setup-token']);
  // As the CLI draws it (jumps instead of new lines and spaces), then once more from the start, cut in the middle of the token; at the end it clears the screen.
  const drawn = `\u001b[2J\u001b[2;2HYour\u001b[1COAuth\u001b[1Ctoken:\u001b[4;1H${oat('a')}\u001b[6;2HStore\u001b[1Cthis\u001b[1Ctoken`, cut = drawn.indexOf('aaaa') + 24;
  for (const part of [drawn, drawn.slice(0, cut)]) handlers.data.forEach(fn => fn(part)); assert.ok(!JSON.stringify(logins.status(run.id)).includes('aaaa'), 'half a token is not shown either');
  for (const part of [drawn.slice(cut), '\u001b[2J\u001b[H\u001b[3;1HStore this token securely.', `\u001b[2;1H${oat('a')}`]) handlers.data.forEach(fn => fn(part)); handlers.exit.forEach(fn => fn({ exitCode: 0 }));
  for (let i = 0; i < 200 && logins.status(run.id).state === 'waiting'; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  const end = logins.status(run.id); assert.equal(end.state, 'done', end.error); assert.deepEqual(taken, [{ token: oat('a'), hint: 'me@example.com', replace: 't_1' }]);
  assert.equal(await fs.stat(resolved[0].dir).then(() => true, () => false), false); assert.ok(end.output.includes('••••') && !JSON.stringify(end).includes('aaaa'), 'nor does the page see it in the output, however often the CLI drew it');
});

test('an approval that failed: after a wrong code the CLI starts over, anything else ends it with the reason', async t => {
  const { dir } = await store(t), sent = [], handlers = { data: [], exit: [] };
  const pty = { onData: fn => handlers.data.push(fn), onExit: fn => handlers.exit.push(fn), write: text => sent.push(text), close() { handlers.exit.splice(0).forEach(fn => fn({ exitCode: 1 })); } };
  const logins = createAccountLogins({ dataRoot: dir, terminal: { async open() { return pty; } }, resolve: (file, args) => ({ file, args }), run: (file, args, options, done) => done(null, ''), onToken() { assert.fail('no token was made'); } });
  const draw = text => handlers.data.forEach(fn => fn(text)), at = n => `\u001b[2J\u001b[2;1Hhttps://claude.ai/oauth/authorize?${n}\u001b[4;2HPaste\u001b[1Ccode\u001b[1Chere\u001b[5;2H>`;
  const failed = reason => `\u001b[2J\u001b[2;2HOAuth\u001b[1Cerror:\u001b[1C${reason}\u001b[4;2HPress\u001b[1CEnter\u001b[1Cto\u001b[1Cretry`;
  const run = await logins.start('claude', { method: 'token' }), see = () => logins.status(run.id);
  draw(at('first')); assert.equal(see().url, 'https://claude.ai/oauth/authorize?first');
  logins.input(run.id, 'wrong#code'); draw(failed('That code was not accepted.')); draw('\u001b[?25l');
  assert.deepEqual(sent, ['wrong#code\r', '\r'], 'Enter once: what the user types next is a code again'); assert.deepEqual([see().state, see().url], ['waiting', null], 'no address until the CLI shows one again'); assert.match(see().error, /다시 시작/);
  draw(at('second')); assert.equal(see().url, 'https://claude.ai/oauth/authorize?second'); assert.match(see().error, /다시 시작/, 'and the page still says why');
  assert.equal(logins.input(run.id, 'right#code').error, null); draw(at('second')); draw(failed('x')); assert.equal(sent.length, 4, 'a second wrong code the same way'); draw(at('third'));
  draw(failed('access_denied'));
  for (let i = 0; i < 200 && see().state === 'waiting'; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(see().state, 'failed'); assert.match(see().error, /승인을 마치지 못했습니다.*access_denied/); assert.equal(sent.length, 4);
});

test('a token in the environment is offered as one, for Codex too', async () => {
  const env = { CODEX_ACCESS_TOKEN: 'at-abcdefghijklmnopqrstuv' }, home = path.join(os.tmpdir(), 'ade-no-such-home'), registered = { identities: new Set(), keys: new Set(), links: new Set() };
  const [found] = await discoverAccounts('codex', { env, home, registered }); assert.deepEqual([found.kind, found.source, found.registered], ['env-token', 'env:CODEX_ACCESS_TOKEN', false]); assert.ok(!JSON.stringify(found).includes('at-abc'));
  assert.deepEqual(await resolveSource('codex', found.source, { env, home }), { kind: 'token', secret: env.CODEX_ACCESS_TOKEN, name: 'CODEX_ACCESS_TOKEN' });
});
