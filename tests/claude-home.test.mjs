import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensureClaudeHome, removeClaudeHome, readClaudeHomeIdentity, isOwnEntry, claudeHomeFor, derivedClaudeHomes, knownSources, restoreSession } from '../apps/local-server/src/claude-home.js';

const tempDir = prefix => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const removeDir = dir => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
const exists = file => fs.lstat(file).then(() => true, () => false);
const isLink = file => fs.lstat(file).then(stat => stat.isSymbolicLink(), () => false);

async function setup() {
  const root = await tempDir('ade-claude-home-');
  const source = path.join(root, 'shared'), home = path.join(root, 'homes', 'l_1');
  await fs.mkdir(path.join(source, 'skills', 'one'), { recursive: true });
  await fs.mkdir(path.join(source, 'projects', 'p'), { recursive: true });
  await fs.writeFile(path.join(source, 'projects', 'p', 's.jsonl'), 'history\n');
  await fs.writeFile(path.join(source, 'settings.json'), '{"model":"haiku"}');
  await fs.writeFile(path.join(source, 'CLAUDE.md'), 'rules');
  return { root, source, home };
}

test('the account home links everything except the login to the shared folder', async () => {
  const { root, source, home } = await setup();
  try {
    await fs.writeFile(path.join(source, '.credentials.json'), 'must-not-be-shared');
    await fs.writeFile(path.join(source, '.claude.json'), '{}');
    await fs.mkdir(path.join(source, 'backups'));
    for (const name of ['policy-limits.json', 'policy-limits.json.stamp.json', 'remote-settings.json', 'remote-settings.json.synced-at']) await fs.writeFile(path.join(source, name), 'org');
    await fs.mkdir(home, { recursive: true });
    await fs.symlink(path.join(source, 'remote-settings.json'), path.join(home, 'remote-settings.json')); // a link made before these were told apart
    await ensureClaudeHome({ home, source });
    for (const name of ['projects', 'skills', 'settings.json', 'CLAUDE.md', 'sessions', 'plugins']) assert.ok(await isLink(path.join(home, name)), `${name} is a link`);
    for (const name of ['.credentials.json', '.claude.json', 'backups', 'policy-limits.json', 'policy-limits.json.stamp.json', 'remote-settings.json', 'remote-settings.json.synced-at']) assert.equal(await exists(path.join(home, name)), false, `${name} stays the account's own`);
    assert.equal(await fs.readFile(path.join(home, 'projects', 'p', 's.jsonl'), 'utf8'), 'history\n');
    // What the CLI writes through a link lands in the shared folder.
    await fs.writeFile(path.join(home, 'projects', 'p', 'new.jsonl'), 'more');
    assert.equal(await fs.readFile(path.join(source, 'projects', 'p', 'new.jsonl'), 'utf8'), 'more');
    await ensureClaudeHome({ home, source }); // idempotent
    assert.ok(await isLink(path.join(home, 'settings.json')));
  } finally { await removeDir(root); }
});

test('an entry the CLI made as a real file or folder goes back to the shared folder; the newer settings file wins', async () => {
  const { root, source, home } = await setup();
  try {
    await ensureClaudeHome({ home, source });
    // Saving settings replaced the link by a real, newer file; a new real folder appeared; the account's own files are left alone.
    await fs.rm(path.join(home, 'settings.json'));
    await fs.writeFile(path.join(home, 'settings.json'), '{"model":"opus"}');
    const later = new Date(Date.now() + 60_000);
    await fs.utimes(path.join(home, 'settings.json'), later, later);
    await fs.mkdir(path.join(home, 'ide'));
    await fs.writeFile(path.join(home, 'ide', 'x.lock'), 'x');
    await fs.writeFile(path.join(home, '.claude.json'), '{"own":true}');
    await fs.writeFile(path.join(home, '.claude.json.tmp.123'), 'tmp');
    await ensureClaudeHome({ home, source });
    assert.equal(await fs.readFile(path.join(source, 'settings.json'), 'utf8'), '{"model":"opus"}');
    assert.ok(await isLink(path.join(home, 'settings.json')));
    assert.ok(await isLink(path.join(home, 'ide')));
    assert.equal(await fs.readFile(path.join(source, 'ide', 'x.lock'), 'utf8'), 'x');
    assert.equal(await fs.readFile(path.join(home, '.claude.json'), 'utf8'), '{"own":true}');
    assert.equal(await fs.readFile(path.join(home, '.claude.json.tmp.123'), 'utf8'), 'tmp');
    assert.equal(await exists(path.join(source, '.claude.json.tmp.123')), false);
    // An older real file does not overwrite a newer shared one.
    await fs.rm(path.join(home, 'CLAUDE.md'));
    await fs.writeFile(path.join(home, 'CLAUDE.md'), 'stale');
    const earlier = new Date(Date.now() - 3_600_000);
    await fs.utimes(path.join(home, 'CLAUDE.md'), earlier, earlier);
    await ensureClaudeHome({ home, source });
    assert.equal(await fs.readFile(path.join(source, 'CLAUDE.md'), 'utf8'), 'rules');
  } finally { await removeDir(root); }
});

test('a link to an old shared folder is moved when the chat uses another one', async () => {
  const { root, source, home } = await setup();
  try {
    const other = path.join(root, 'other');
    await fs.mkdir(path.join(other, 'projects'), { recursive: true });
    await ensureClaudeHome({ home, source });
    await ensureClaudeHome({ home, source: other });
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(other, 'projects'));
    assert.equal(await exists(path.join(home, 'skills')), false, 'a link to something the new folder does not have is dropped');
    await assert.rejects(ensureClaudeHome({ home: source, source }), /같습니다/);
  } finally { await removeDir(root); }
});

test('without file links (Windows without Developer Mode) files are copies kept in line, folders stay links', async () => {
  const { root, source, home } = await setup();
  const noFileLinks = async (target, file, type) => { if (type === 'file') throw Object.assign(new Error('privilege'), { code: 'EPERM' }); return fs.symlink(target, file, type); };
  try {
    await ensureClaudeHome({ home, source, symlink: noFileLinks });
    assert.equal(await isLink(path.join(home, 'settings.json')), false);
    assert.equal(await fs.readFile(path.join(home, 'settings.json'), 'utf8'), '{"model":"haiku"}');
    assert.ok(await isLink(path.join(home, 'projects')));
    // Edited in the shared folder later: the copy follows.
    await fs.writeFile(path.join(source, 'settings.json'), '{"model":"sonnet"}');
    const later = new Date(Date.now() + 60_000);
    await fs.utimes(path.join(source, 'settings.json'), later, later);
    await ensureClaudeHome({ home, source, symlink: noFileLinks });
    assert.equal(await fs.readFile(path.join(home, 'settings.json'), 'utf8'), '{"model":"sonnet"}');
    // Edited through the account: it goes back.
    await fs.writeFile(path.join(home, 'settings.json'), '{"model":"opus"}');
    const latest = new Date(Date.now() + 120_000);
    await fs.utimes(path.join(home, 'settings.json'), latest, latest);
    await ensureClaudeHome({ home, source, symlink: noFileLinks });
    assert.equal(await fs.readFile(path.join(source, 'settings.json'), 'utf8'), '{"model":"opus"}');
    // With links available again the copy becomes a link.
    await ensureClaudeHome({ home, source });
    assert.ok(await isLink(path.join(home, 'settings.json')));
    // Any other error is not hidden.
    await fs.rm(path.join(home, 'settings.json'));
    await assert.rejects(ensureClaudeHome({ home, source, symlink: async () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); } }), /disk/);
  } finally { await removeDir(root); }
});

test('the user-scope MCP servers of the source are copied into the account, and nothing else of its .claude.json', async () => {
  const { root, source, home } = await setup();
  try {
    const stateFile = path.join(root, 'state.json');
    await fs.writeFile(stateFile, JSON.stringify({ mcpServers: { docs: { type: 'http', url: 'https://example.test/mcp' } }, userID: 'someone-else', oauthAccount: { emailAddress: 'a@b.c' } }));
    await ensureClaudeHome({ home, source, stateFile });
    assert.equal(await exists(path.join(home, '.claude.json')), false, 'a home that is not signed in yet gets no file');
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ userID: 'mine', oauthAccount: { emailAddress: 'mine@x.y', accountUuid: 'u-1' } }), { mode: 0o600 });
    await ensureClaudeHome({ home, source, stateFile });
    const own = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8'));
    assert.deepEqual(own.mcpServers, { docs: { type: 'http', url: 'https://example.test/mcp' } });
    assert.equal(own.userID, 'mine');
    assert.equal(own.oauthAccount.emailAddress, 'mine@x.y');
    assert.deepEqual(await readClaudeHomeIdentity(home), { accountKey: 'claude:u-1', email: 'mine@x.y', plan: '' });
    assert.equal(await readClaudeHomeIdentity(path.join(root, 'nope')), null);
  } finally { await removeDir(root); }
});

test('the local-scope MCP servers of a folder are copied too; the account keeps the rest of that folder entry', async () => {
  const { root, source, home } = await setup();
  try {
    const stateFile = path.join(root, 'state.json'), server = { type: 'stdio', command: 'tool', args: [] };
    await fs.writeFile(stateFile, JSON.stringify({ projects: { '/work/a': { mcpServers: { local: server }, hasTrustDialogAccepted: true }, '/work/b': { mcpServers: {} } } }));
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ projects: { '/work/a': { hasTrustDialogAccepted: false, allowedTools: ['x'] } } }), { mode: 0o600 });
    await ensureClaudeHome({ home, source, stateFile });
    const own = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8'));
    assert.deepEqual(own.projects, { '/work/a': { hasTrustDialogAccepted: false, allowedTools: ['x'], mcpServers: { local: server } } });
    assert.equal(own.mcpServers, undefined);
    const before = (await fs.stat(path.join(home, '.claude.json'))).mtimeMs;
    await ensureClaudeHome({ home, source, stateFile });
    assert.equal((await fs.stat(path.join(home, '.claude.json'))).mtimeMs, before, 'nothing to change: the file is not rewritten');
  } finally { await removeDir(root); }
});

test('removing an account takes the links away and leaves the shared folder whole', async () => {
  const { root, source, home } = await setup();
  try {
    await ensureClaudeHome({ home, source });
    await fs.writeFile(path.join(home, '.claude.json'), '{}');
    await removeClaudeHome(home);
    assert.equal(await exists(home), false);
    assert.equal(await fs.readFile(path.join(source, 'projects', 'p', 's.jsonl'), 'utf8'), 'history\n');
    assert.equal(await fs.readFile(path.join(source, 'settings.json'), 'utf8'), '{"model":"haiku"}');
    assert.ok(await exists(path.join(source, 'skills', 'one')));
    await removeClaudeHome(home); // already gone
    assert.ok(isOwnEntry('.claude.json.backup.1') && isOwnEntry('.credentials.json') && !isOwnEntry('settings.json'));
  } finally { await removeDir(root); }
});

const SESSION = '8f520766-7f87-4ac6-91e6-59c35bd83929';

test('while a running CLI uses an account folder for one history folder, another history folder gets a folder of its own, and neither is relinked', async () => {
  const { root, source, home } = await setup();
  try {
    const other = path.join(root, 'other');
    await fs.mkdir(path.join(other, 'projects'), { recursive: true });
    const first = await claudeHomeFor({ home, source });
    assert.deepEqual(first, { home, derived: false });
    await ensureClaudeHome({ home: first.home, source });
    const busy = async () => true;
    const second = await claudeHomeFor({ home, source: other, busy });
    assert.equal(second.derived, true);
    assert.notEqual(second.home, home);
    assert.equal(path.dirname(second.home), path.dirname(home));
    await ensureClaudeHome({ home: second.home, source: other });
    // Each keeps its own history folder, however the chats alternate.
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(source, 'projects'));
    assert.equal(await fs.readlink(path.join(second.home, 'projects')), path.join(other, 'projects'));
    assert.deepEqual(await claudeHomeFor({ home, source, busy }), { home, derived: false });
    assert.deepEqual(await claudeHomeFor({ home, source: other, busy }), second);
    assert.deepEqual(await derivedClaudeHomes(home), [second.home]);
    assert.equal(isOwnEntry('.ade-source'), true);
    assert.equal((await fs.readFile(path.join(second.home, '.ade-source'), 'utf8')), path.resolve(other));
  } finally { await removeDir(root); }
});

test('an account folder no running CLI uses moves to the other history folder, so the account changes freely', async () => {
  const { root, source, home } = await setup();
  try {
    const other = path.join(root, 'other');
    await fs.mkdir(path.join(other, 'projects'), { recursive: true });
    await ensureClaudeHome({ home: (await claudeHomeFor({ home, source })).home, source });
    const asked = [];
    const moved = await claudeHomeFor({ home, source: other, busy: async call => { asked.push(call); return false; } });
    assert.deepEqual(moved, { home, derived: false, moved: true });
    assert.deepEqual(asked, [{ home, source: path.resolve(other) }]);
    await ensureClaudeHome({ home, source: other });
    assert.equal(await fs.readlink(path.join(home, 'projects')), path.join(other, 'projects'));
    assert.deepEqual(await derivedClaudeHomes(home), []);
    // The way back works the same, and the folders it was linked to stay known for finding a session.
    assert.deepEqual(await claudeHomeFor({ home, source }), { home, derived: false, moved: true });
    assert.equal(isOwnEntry('.ade-sources'), true);
    assert.deepEqual((await knownSources(path.dirname(home))).sort(), [path.resolve(source), path.resolve(other)].sort());
  } finally { await removeDir(root); }
});

test('a folder made before the mark keeps the history folder its links point to now', async () => {
  const { root, source, home } = await setup();
  try {
    await ensureClaudeHome({ home, source });
    await fs.rm(path.join(home, '.ade-source'), { force: true });
    assert.deepEqual(await claudeHomeFor({ home, source }), { home, derived: false });
    const other = path.join(root, 'other');
    assert.equal((await claudeHomeFor({ home, source: other, busy: async () => true })).derived, true);
  } finally { await removeDir(root); }
});

test('a session that lives in another history folder is copied in, never moved or overwritten', async () => {
  const { root, source } = await setup();
  try {
    const other = path.join(root, 'other'), dir = path.join(other, 'projects', '-Users-me-app');
    await fs.mkdir(path.join(dir, SESSION), { recursive: true });
    await fs.writeFile(path.join(dir, `${SESSION}.jsonl`), 'talk\n');
    await fs.writeFile(path.join(dir, SESSION, 'note.txt'), 'extra');
    const made = await restoreSession({ source, sessionId: SESSION, others: [source, other] });
    assert.equal(made, path.join(source, 'projects', '-Users-me-app', `${SESSION}.jsonl`));
    assert.equal(await fs.readFile(made, 'utf8'), 'talk\n');
    assert.equal(await fs.readFile(path.join(source, 'projects', '-Users-me-app', SESSION, 'note.txt'), 'utf8'), 'extra');
    assert.equal(await exists(path.join(dir, `${SESSION}.jsonl`)), true);
    assert.equal(await restoreSession({ source, sessionId: SESSION, others: [other] }), null, 'already there: nothing to do');
    assert.equal(await restoreSession({ source, sessionId: '../x', others: [other] }), null);
    assert.equal(await restoreSession({ source, sessionId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', others: [other] }), null, 'nowhere: nothing to do');
  } finally { await removeDir(root); }
});

test('the history folders ADE knows of are read from the folder marks', async () => {
  const { root } = await setup();
  try {
    const homes = path.join(root, 'homes');
    for (const [name, mark] of [['l_a', '/x/one'], ['l_a--1234abcd', '/x/two'], ['l_b', '']]) { await fs.mkdir(path.join(homes, name), { recursive: true }); if (mark) await fs.writeFile(path.join(homes, name, '.ade-source'), mark); }
    assert.deepEqual((await knownSources(homes, ['/y/default'])).sort(), [path.resolve('/x/one'), path.resolve('/x/two'), path.resolve('/y/default')].sort());
  } finally { await removeDir(root); }
});
