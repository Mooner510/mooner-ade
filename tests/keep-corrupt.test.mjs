import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentAccounts } from '../apps/local-server/src/agent-accounts.js';
import { createApiSpend } from '../apps/local-server/src/api-spend.js';
import { keepCorrupt } from '../apps/local-server/src/keep-corrupt.js';
import { createAccountBook } from '../apps/local-server/src/usage-accounts.js';

// An unreadable store file is read as empty and the next save overwrites it: the copy beside it (<name>.bad-<time>) is the user's only way back.
const withDir = async fn => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-corrupt-'));
  try { await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); }
};
const bads = async (dir, name) => (await fs.readdir(dir)).filter(entry => entry.startsWith(`${name}.bad-`));
const quiet = async fn => { const saved = [console.error, console.warn]; console.error = console.warn = () => {}; try { return await fn(); } finally { [console.error, console.warn] = saved; } };

test('keepCorrupt copies a file that does not parse, and only that', async () => withDir(async dir => {
  const file = path.join(dir, 'a.json');
  await fs.writeFile(file, '{"half":', { mode: 0o600 });
  const kept = await keepCorrupt(file, new SyntaxError('bad'), new Date('2026-12-05T14:30:00.123Z'));
  assert.equal(kept, 'a.json.bad-2026-12-05T14-30-00-123Z');
  assert.equal(await fs.readFile(path.join(dir, kept), 'utf8'), '{"half":');
  assert.equal(await fs.readFile(file, 'utf8'), '{"half":', 'the original stays until the next save replaces it');
  assert.equal(await keepCorrupt(file, Object.assign(new Error('gone'), { code: 'ENOENT' })), null);
  assert.equal(await keepCorrupt(file, Object.assign(new Error('denied'), { code: 'EACCES' })), null);
  assert.equal(await keepCorrupt(path.join(dir, 'missing.json'), new SyntaxError('bad')), null, 'a failed copy is not an error');
}));

test('agent-accounts keeps a damaged agent-accounts.json and tells the status', async () => withDir(async dir => {
  const file = path.join(dir, 'agent-accounts.json');
  await fs.writeFile(file, '{"agents":{"claude":{"accounts":[');
  const accounts = createAgentAccounts({ file, legacyFile: path.join(dir, 'agent-keys.json') });
  await quiet(() => accounts.load());
  const [bad] = await bads(dir, 'agent-accounts.json');
  assert.ok(bad);
  assert.equal(await fs.readFile(path.join(dir, bad), 'utf8'), '{"agents":{"claude":{"accounts":[');
  assert.equal(accounts.status().recovered, bad);
  await accounts.addKey('claude', { key: 'sk-ant-api03-aaaaaaaa1111' });
  assert.equal(await fs.readFile(path.join(dir, bad), 'utf8'), '{"agents":{"claude":{"accounts":[', 'saving afterwards leaves the kept copy alone');
}));

test('a healthy or missing agent-accounts.json leaves no copy and no notice', async () => withDir(async dir => {
  const file = path.join(dir, 'agent-accounts.json');
  const fresh = createAgentAccounts({ file, legacyFile: path.join(dir, 'agent-keys.json') }); await fresh.load();
  await fresh.addKey('claude', { key: 'sk-ant-api03-aaaaaaaa1111' });
  const again = createAgentAccounts({ file, legacyFile: path.join(dir, 'agent-keys.json') }); await again.load();
  assert.deepEqual(await bads(dir, 'agent-accounts.json'), []);
  assert.equal(again.status().recovered, undefined);
}));

test('api-key-spend.json and the usage account book are kept too', async () => withDir(async dir => {
  const spend = path.join(dir, 'api-key-spend.json'), book = path.join(dir, 'usage-accounts.json');
  await fs.writeFile(spend, 'not json'); await fs.writeFile(book, '[[[');
  await quiet(async () => { await createApiSpend({ file: spend }).load(); await createAccountBook({ file: book }).load(); });
  assert.equal((await bads(dir, 'api-key-spend.json')).length, 1);
  assert.equal((await bads(dir, 'usage-accounts.json')).length, 1);
}));
