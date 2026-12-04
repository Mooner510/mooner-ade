import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentAccounts } from '../apps/local-server/src/agent-accounts.js';
import { readClaudeHomeIdentity } from '../apps/local-server/src/claude-home.js';
import { claudeProfile } from '../apps/local-server/src/account-discovery.js';
import { claudeAccountKey, createAccountBook, identityFromProfile, personKeyOf } from '../apps/local-server/src/usage-accounts.js';
import { usageAccountView } from '../apps/web/src/usage-account.ts';

const tempDir = prefix => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const removeDir = dir => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
const signIn = (org, id = 'org-1', name = 'Personal') => ({ accountKey: claudeAccountKey('u-1', id), email: 'me@corp.com', plan: 'Max 20x', org: name || org });

test('a Claude login is named by person and organization; the person alone is still the key when no organization is known', () => {
  assert.equal(claudeAccountKey('u-1', 'o-1'), 'claude:u-1/o-1');
  assert.equal(claudeAccountKey('u-1', ''), 'claude:u-1');
  assert.equal(claudeAccountKey('', 'o-1'), '');
  assert.equal(personKeyOf('claude:u-1/o-1'), 'claude:u-1');
  assert.equal(personKeyOf('claude:u-1'), '');
});

test('the sign-in folder, the profile API and the usage reading all tell the organization', async () => {
  const dir = await tempDir('ade-org-home-');
  try {
    await fs.writeFile(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-1', emailAddress: 'me@corp.com', planDisplayName: 'Team', organizationUuid: 'o-2', organizationName: 'Acme' } }));
    assert.deepEqual(await readClaudeHomeIdentity(dir), { accountKey: 'claude:u-1/o-2', email: 'me@corp.com', plan: 'Team', org: 'Acme' });
    await fs.writeFile(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-1', emailAddress: 'me@corp.com' } }));
    assert.deepEqual(await readClaudeHomeIdentity(dir), { accountKey: 'claude:u-1', email: 'me@corp.com', plan: '' }, 'an old file with no organization keeps the person key');
  } finally { await removeDir(dir); }
  const body = { account: { uuid: 'u-1', email_address: 'me@corp.com' }, organization: { uuid: 'o-2', name: 'Acme', plan_display_name: 'Team' } };
  const profile = await claudeProfile('t', { fetch: async () => ({ ok: true, json: async () => body }) });
  assert.deepEqual(profile, { accountKey: 'claude:u-1/o-2', org: 'Acme', email: 'me@corp.com', plan: 'Team' });
  const identity = identityFromProfile('claude', body);
  assert.equal(identity.accountKey, 'claude:u-1/o-2');
  assert.equal(identity.legacyKey, 'claude:u-1');
  assert.equal(identity.org, 'Acme');
  assert.equal(identityFromProfile('claude', { account: { uuid: 'u-1' } }).accountKey, 'claude:u-1', 'without an organization nothing changes');
});

test('the same e-mail in two organizations registers twice; the same organization twice is still refused', async () => {
  const dir = await tempDir('ade-org-accounts-');
  try {
    const accounts = createAgentAccounts({ file: path.join(dir, 'agent-accounts.json') });
    await accounts.load();
    const personal = await accounts.addClaudeLogin({ id: 'l_aaaaaaaaaaaa', home: path.join(dir, 'a'), identity: signIn('', 'o-personal', 'me@corp.com 개인') });
    const company = await accounts.addClaudeLogin({ id: 'l_bbbbbbbbbbbb', home: path.join(dir, 'b'), identity: signIn('', 'o-acme', 'Acme') });
    assert.equal(personal.label, 'me@corp.com');
    assert.equal(company.label, 'me@corp.com (Acme)', 'the second account of an e-mail is told apart by its organization');
    await assert.rejects(accounts.addClaudeLogin({ id: 'l_cccccccccccc', home: path.join(dir, 'c'), identity: signIn('', 'o-acme', 'Acme') }), error => error.code === 'ACCOUNT_EXISTS' && error.message.includes('Acme'));
    // Each one is a login of its own for the usage ledger, and names the person alone as the older key it replaces.
    assert.equal(accounts.identity('claude', personal.id).accountKey, 'claude:u-1/o-personal');
    assert.equal(accounts.identity('claude', company.id).accountKey, 'claude:u-1/o-acme');
    assert.equal(accounts.identity('claude', company.id).legacyKey, 'claude:u-1');
    assert.equal(accounts.identity('claude', company.id).org, 'Acme');
    // The organization is kept across a restart and shown to the screen.
    const again = createAgentAccounts({ file: path.join(dir, 'agent-accounts.json') });
    await again.load();
    assert.deepEqual(again.status().agents.claude.accounts.map(account => account.identity?.org), [undefined, 'me@corp.com 개인', 'Acme']);
  } finally { await removeDir(dir); }
});

test('a login saved before organizations were told apart gets its organization from a refresh and is then compared with the new key', async () => {
  const dir = await tempDir('ade-org-legacy-');
  try {
    const file = path.join(dir, 'agent-accounts.json');
    const accounts = createAgentAccounts({ file });
    await accounts.load();
    const old = await accounts.addClaudeLogin({ id: 'l_aaaaaaaaaaaa', home: path.join(dir, 'a'), identity: { accountKey: 'claude:u-1', email: 'me@corp.com', plan: 'Max' } });
    assert.equal(old.label, 'me@corp.com');
    const updated = await accounts.update('claude', old.id, { identity: { accountKey: 'claude:u-1/o-1', email: 'me@corp.com', plan: 'Max', org: 'Personal' } });
    assert.equal(updated.identity.accountKey, 'claude:u-1/o-1');
    assert.equal(updated.identity.org, 'Personal');
    await assert.rejects(accounts.addClaudeLogin({ id: 'l_bbbbbbbbbbbb', home: path.join(dir, 'b'), identity: { accountKey: 'claude:u-1/o-1', email: 'me@corp.com', plan: 'Max', org: 'Personal' } }), { code: 'ACCOUNT_EXISTS' });
  } finally { await removeDir(dir); }
});

test('the usage book moves a person\'s older history to the one organization it was, and leaves it with the person once there are two', async () => {
  const dir = await tempDir('ade-org-book-');
  try {
    const book = createAccountBook({ file: path.join(dir, 'aliases.json') });
    await book.load();
    const org = id => ({ accountKey: `claude:u-1/${id}`, legacyKey: 'claude:u-1', provider: 'claude', auth: 'login', stable: true, label: id });
    // A folder that was already tied to the person alone follows to the organization.
    book.aliasSingle('unknown:claude:dir', 'claude:u-1');
    assert.equal(book.aliasSingle('unknown:claude:dir', 'claude:u-1/o-1'), true);
    assert.equal(book.resolve('unknown:claude:dir'), 'claude:u-1/o-1');
    // The person's older records follow it too while only one organization is known.
    assert.equal(book.aliasSingle(org('o-1').legacyKey, org('o-1').accountKey), true);
    assert.equal(book.resolve('claude:u-1'), 'claude:u-1/o-1');
    // A second organization of the same person: that older history cannot be told apart any more, so it stays under the person.
    assert.equal(book.aliasSingle(org('o-2').legacyKey, org('o-2').accountKey), false);
    assert.equal(book.resolve('claude:u-1'), 'claude:u-1');
    await book.flush();
  } finally { await removeDir(dir); }
});

test('the usage detail gets the organization of the chat\'s account', () => {
  assert.equal(usageAccountView({ kind: 'claude-login', label: '회사', hint: 'me@corp.com', org: 'Acme' }).org, 'Acme');
  assert.ok(!('org' in usageAccountView({ kind: 'claude-login', label: '회사', hint: 'me@corp.com' })));
});
