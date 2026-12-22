import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { claudeCatalogScope, readAliasTargets, readClaudeOrgScope, readModelCatalog, refreshModelCatalog } from '../apps/local-server/src/chat.js';

test('the model catalog is read from the newest file and read again when a file changes', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'ade-catalog-')), dir = path.join(home, '.claude', 'cache', 'model-catalog');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true });
  const write = (name, at, models, targets = {}) => writeFile(path.join(dir, name), JSON.stringify({ fetchedAt: at, catalog: { config: { models, provider_alias_targets: targets } } }));
  await write('a-cc.json', 1, [{ id: 'old-model', name: 'Old 1', section: 'main' }]);
  await write('b-cc.json', 2, [{ id: 'new-model', name: 'New 2', section: 'main' }], { opus: { default: 'new-model' } });
  assert.deepEqual((await readModelCatalog(home)).map(item => item.id), ['new-model']);
  assert.equal((await readAliasTargets(home)).opus.default, 'new-model');
  await write('a-cc.json', 3, [{ id: 'newest-model-x', name: 'Newest 3', section: 'main' }]);
  assert.deepEqual((await readModelCatalog(home)).map(item => item.id), ['newest-model-x']);
});

test('a stale catalog is refreshed by one short CLI start; a fresh or missing one is left alone', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'ade-catalog-')), dir = path.join(home, '.claude', 'cache', 'model-catalog'), file = path.join(dir, 'a-cc.json');
  t.after(() => rm(home, { recursive: true, force: true }));
  const write = (fetchedAt, staleAt, ids) => writeFile(file, JSON.stringify({ fetchedAt, staleAt, catalog: { config: { models: ids.map(id => ({ id, name: id, section: 'main' })) } } }));
  const started = [];
  // A CLI that rewrites the catalog (as the real one does when it starts on a stale file) shortly after it starts, or one that never does.
  const cli = rewrite => (command, args) => { const proc = new EventEmitter(); started.push([command, args]); if (rewrite) setTimeout(() => void write(2000, 9e15, ['claude-mythos-5-2', 'claude-opus-5-5']), 30); return proc; };
  const run = options => refreshModelCatalog({ home, now: () => 5000, pollMs: 10, waitMs: 300, ...options });
  assert.deepEqual(await run({ spawnProcess: cli(true) }), { status: 'missing' }, 'no catalog file: no CLI has run yet, nothing to refresh');
  await mkdir(dir, { recursive: true });
  await write(1000, 9e15, ['claude-opus-5-5']);
  assert.deepEqual(await run({ spawnProcess: cli(true) }), { status: 'fresh' });
  assert.equal(started.length, 0, 'a fresh catalog starts no CLI');
  await write(1000, 4000, ['claude-opus-5-5']);
  assert.deepEqual(await run({ spawnProcess: cli(true) }), { status: 'refreshed' });
  assert.deepEqual(started, [['claude', ['-p', '/cost', '--output-format', 'stream-json', '--verbose', '--no-session-persistence']]], 'the cheap local command: no model call');
  assert.deepEqual((await readModelCatalog(home)).map(item => item.id), ['claude-mythos-5-2', 'claude-opus-5-5']);
  await write(1000, 4000, ['claude-opus-5-5']);
  assert.deepEqual(await run({ spawnProcess: cli(false) }), { status: 'unchanged' }, 'a CLI that leaves the file alone until the wait is up');
  assert.deepEqual(await run({ spawnProcess: () => { throw new Error('no claude'); } }), { status: 'failed' });
});

test('each account reads the catalog of its own organization, never the newest file of another one', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'ade-catalog-')), dir = path.join(home, '.claude', 'cache', 'model-catalog'), other = path.join(home, '.claude-other');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true }); await mkdir(other, { recursive: true });
  const plain = '07b8492a-1ba9-4652-94b9-f5317af9e02e', cvp = '73694f8a-394b-4992-b060-8d60e8452716';
  const write = (org, at, ids) => writeFile(path.join(dir, `${org}-aaaaaaaaaaaa-cc.json`), JSON.stringify({ fetchedAt: at, staleAt: 9e15, catalog: { config: { models: ids.map(id => ({ id, name: id, section: 'main' })) } } }));
  await write(cvp, 1, ['claude-opus-5-5', 'claude-mythos-5-2']);
  await write(plain, 2, ['claude-opus-5-5']); // newer, but another account's
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: plain } }));
  await writeFile(path.join(other, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: cvp } }));
  const ids = async configDir => (await readModelCatalog(home, await readClaudeOrgScope(configDir, home))).map(item => item.id);
  assert.deepEqual(await ids(undefined), ['claude-opus-5-5'], 'the default folder has no Mythos');
  assert.deepEqual(await ids(other), ['claude-opus-5-5', 'claude-mythos-5-2'], 'the account of the other organization does');
  assert.deepEqual((await readModelCatalog(home)).map(item => item.id), [], 'no organization known: no list, never the newest file of some account');
  await writeFile(path.join(other, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: '11111111-2222-3333-4444-555555555555' } }));
  assert.deepEqual(await ids(other), [], 'an organization with no file yet gets no list, not another one');
  assert.deepEqual(await readClaudeOrgScope(path.join(home, 'missing'), home), { configDir: path.join(home, 'missing'), org: null });
});

// An API key and a subscription token have no sign-in folder of their own: the default folder's sign-in is another account, and must never answer for them.
test('a token or an API key never gets the list of the sign-in it does not belong to', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'ade-catalog-')), dir = path.join(home, '.claude', 'cache', 'model-catalog');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true });
  const login = '73694f8a-394b-4992-b060-8d60e8452716', tokenOrg = '07b8492a-1ba9-4652-94b9-f5317af9e02e', otherTokenOrg = '11111111-2222-3333-4444-555555555555';
  const write = (name, org, at, ids) => writeFile(path.join(dir, name), JSON.stringify({ fetchedAt: at, staleAt: 9e15, ...(org && { organizationUuid: org }), catalog: { config: { models: ids.map(id => ({ id, name: id, section: 'main' })) } } }));
  await write(`${login}-aaaaaaaaaaaa-cc.json`, null, 3, ['claude-opus-5-5', 'claude-mythos-5-2']); // the default sign-in: Mythos, and the newest
  await write('tok-aaaaaaaaaaaa-cc.json', tokenOrg, 2, ['claude-opus-5-5']);
  await write('tok-bbbbbbbbbbbb-cc.json', otherTokenOrg, 1, ['claude-sonnet-5-5']);
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: login } }));
  const ids = async merged => (await readModelCatalog(home, await claudeCatalogScope(merged, home, merged.org))).map(item => item.id);
  assert.deepEqual(await ids({}), ['claude-opus-5-5', 'claude-mythos-5-2'], 'the default sign-in has Mythos');
  assert.deepEqual(await ids({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-x', org: tokenOrg }), ['claude-opus-5-5'], 'a token reads its own organization\'s token file, not the sign-in');
  assert.deepEqual(await ids({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-x', org: otherTokenOrg.toUpperCase() }), ['claude-sonnet-5-5'], 'the organization is compared without case');
  assert.deepEqual(await ids({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-x', org: '99999999-2222-3333-4444-555555555555' }), [], 'a token whose file is not there yet has no list, not the sign-in\'s');
  assert.equal((await ids({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-x' })).length > 0, true, 'a token of an unknown organization still reads only token files');
  assert.deepEqual(await ids({ ANTHROPIC_API_KEY: 'sk-ant-api-x' }), [], 'an API key has no CLI catalog at all (the Models API is its list)');
  assert.deepEqual((await readAliasTargets(home, await claudeCatalogScope({ ANTHROPIC_API_KEY: 'sk-ant-api-x' }, home))), {});
  // A token file never answers for a sign-in, even when it is newer and of the same organization.
  await write('tok-cccccccccccc-cc.json', login, 9, ['claude-opus-5-5']);
  assert.deepEqual(await ids({}), ['claude-opus-5-5', 'claude-mythos-5-2'], 'the sign-in keeps its own list however new a token file is');
});

test('a token with no file yet is refreshed by one CLI start, and an API key never is', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'ade-catalog-')), dir = path.join(home, '.claude', 'cache', 'model-catalog');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(dir, { recursive: true });
  const started = [];
  const cli = (command, args) => { const proc = new EventEmitter(); started.push([command, args]); setTimeout(() => void writeFile(path.join(dir, 'tok-aaaaaaaaaaaa-cc.json'), JSON.stringify({ fetchedAt: 2000, staleAt: 9e15, organizationUuid: '07b8492a-1ba9-4652-94b9-f5317af9e02e', catalog: { config: { models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', section: 'main' }] } } })), 20); return proc; };
  const run = options => refreshModelCatalog({ home, now: () => 5000, pollMs: 10, waitMs: 400, spawnProcess: cli, ...options });
  assert.deepEqual(await run({ env: { ANTHROPIC_API_KEY: 'sk-ant-api-x' } }), { status: 'missing' });
  assert.equal(started.length, 0, 'no CLI start for an API key');
  assert.deepEqual(await run({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-x' }, tokenOrg: '07b8492a-1ba9-4652-94b9-f5317af9e02e' }), { status: 'refreshed' });
  assert.equal(started.length, 1);
});
