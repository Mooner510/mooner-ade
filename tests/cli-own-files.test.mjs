import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { accountFolders, isOwnMemoryFile, isOwnPlanFile, plansFolders, projectsFolders } from '../apps/local-server/src/cli-own-files.js';

const until = async (predicate, message = 'chat did not settle', attempts = 300) => { for (let i = 0; i < attempts; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(message); };
const fake = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));
const ask = (tool, file, extra = {}) => ({ kind: 'approval', phase: 'request', requestId: 'r', tool, input: { file_path: file }, ...extra });

// A config dir like the chat's own: `plans` and `projects` link to the real folders somewhere else.
async function configDir(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ade-own-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['plans', 'projects/-Users-me-app/memory']) await mkdir(path.join(root, 'store', name), { recursive: true });
  await mkdir(path.join(root, 'home'), { recursive: true });
  for (const name of ['plans', 'projects']) await symlink(path.join(root, 'store', name), path.join(root, 'home', name));
  return { root, home: path.join(root, 'home'), store: path.join(root, 'store') };
}

test('the plan file is a Markdown file directly in plans, reached by the chat path or by the real one, and nothing else is', async t => {
  const { root, home, store } = await configDir(t), plans = plansFolders(home);
  assert.equal(plans.length, 2);
  for (const file of [path.join(home, 'plans', 'a-b-c.md'), path.join(store, 'plans', 'a-b-c.md')]) for (const tool of ['Write', 'Edit', 'MultiEdit']) assert.equal(isOwnPlanFile(ask(tool, file), root, plans), true, `${tool} ${file}`);
  for (const [event, why] of [
    [ask('Write', path.join(home, 'plans', 'a.txt')), 'not Markdown'],
    [ask('Write', path.join(home, 'plans', 'sub', 'a.md')), 'a subfolder'],
    [ask('Write', path.join(home, 'plans', '..', 'settings.md')), 'leaves the folder'],
    [ask('Write', path.join(home, 'notes.md')), 'another folder'],
    [ask('Write', 'plans/a.md'), 'a project folder named plans'],
    [ask('Bash', path.join(home, 'plans', 'a.md')), 'not a file tool'],
    [ask('Write', path.join(home, 'plans', 'a.md'), { phase: 'cancel' }), 'not a request'],
    [{ ...ask('Write', path.join(home, 'plans', 'a.md')), input: {} }, 'no path'],
    [ask('Write', path.join(home, 'projects', '-Users-me-app', 'memory', 'a.md')), 'a memory file is not a plan'],
  ]) assert.equal(isOwnPlanFile(event, root, plans), false, why);
});

test('the memory is a Markdown file in a project\'s memory folder, whichever way the folder is reached', async t => {
  const { root, home, store } = await configDir(t), projects = projectsFolders(home);
  await mkdir(path.join(store, 'projects', '-Users-me-app', 'memory', 'topics'), { recursive: true });
  for (const file of [path.join(home, 'projects', '-Users-me-app', 'memory', 'MEMORY.md'), path.join(store, 'projects', '-Users-me-app', 'memory', 'feedback-x.md'), path.join(home, 'projects', '-Users-me-app', 'memory', 'topics', 'deep.md'), path.join(home, 'projects', '-Users-other', 'memory', 'new.md')]) assert.equal(isOwnMemoryFile(ask('Write', file), root, projects), true, file);
  for (const [event, why] of [
    [ask('Write', path.join(home, 'projects', '-Users-me-app', 'memory', 'a.json')), 'not Markdown'],
    [ask('Write', path.join(home, 'projects', '-Users-me-app', 'notes.md')), 'a project file outside memory'],
    [ask('Write', path.join(home, 'projects', 'memory', 'a.md')), 'memory directly in projects'],
    [ask('Write', path.join(home, 'projects', '-Users-me-app', 'memory', '..', 'a.md')), 'leaves memory'],
    [ask('Write', path.join(root, 'memory', 'a.md')), 'a memory folder elsewhere'],
    [ask('Write', 'memory/a.md'), 'a project folder named memory'],
    [ask('Bash', path.join(home, 'projects', '-Users-me-app', 'memory', 'a.md')), 'not a file tool'],
  ]) assert.equal(isOwnMemoryFile(event, root, projects), false, why);
});

async function open(t, id, root, permissionMode) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-own-files-chat-'));
  const session = await openChatSession({ directory, id, cwd: directory, executable: process.execPath, executableArgs: [fake], env: { CLAUDE_CONFIG_DIR: path.join(root, 'home') }, defaults: { permissionMode } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  return session;
}
const said = session => session.replay().events.filter(event => event.kind === 'message').flatMap(event => event.blocks).map(block => block.text ?? '').join('\n');

test('a chat answers the plan file in Plan mode and the memory in any mode, and still asks for every other write', { timeout: 30_000 }, async t => {
  const { root, home } = await configDir(t);
  const planFile = path.join(home, 'plans', 'mighty-eagle.md'), memoryFile = path.join(home, 'projects', '-Users-me-app', 'memory', 'MEMORY.md');

  const plan = await open(t, 'own-plan', root, 'plan');
  await plan.send(`planfile:${planFile}`);
  await until(() => said(plan).includes('=allow'), 'the plan file was not answered');
  assert.equal(plan.state().pending, 0);
  assert.equal(plan.replay().events.some(event => event.kind === 'approval' && event.phase === 'request'), false, 'no card');
  await until(() => plan.state().status === 'idle');
  await plan.send(`planfile:${memoryFile}`);
  await until(() => said(plan).split('=allow').length === 3, 'the memory file was not answered in Plan mode');
  assert.equal(plan.state().pending, 0);
  await until(() => plan.state().status === 'idle');
  await plan.send(`planfile:${path.join(root, 'elsewhere.md')}`);
  await until(() => plan.state().pending === 1, 'another file must still ask');

  const normal = await open(t, 'own-default', root, 'default');
  await normal.send(`planfile:${memoryFile}`);
  await until(() => said(normal).includes('=allow'), 'the memory file asked outside Plan mode');
  assert.equal(normal.state().pending, 0);
  await until(() => normal.state().status === 'idle');
  await normal.send(`planfile:${planFile}`);
  await until(() => normal.state().pending === 1, 'the plan file outside Plan mode asks');
});

test('a chat on a subscription account answers the memory file in the account\'s own folder even when its saved config dir is another one', { timeout: 30_000 }, async t => {
  const { root, home } = await configDir(t);
  const other = path.join(root, 'other-config');
  await mkdir(other, { recursive: true });
  const memoryFile = path.join(home, 'projects', '-Users-me-app', 'memory', 'MEMORY.md'), planFile = path.join(home, 'plans', 'mighty-eagle.md');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-own-files-account-'));
  const accounts = { get: () => ({}), legacyId: () => 'l_test', authOf: () => 'login', keyId: () => null, identity: () => null, prepare: async () => ({ claudeHome: home }) };
  const session = await openChatSession({ directory, id: 'own-account', cwd: directory, executable: process.execPath, executableArgs: [fake], env: { CLAUDE_CONFIG_DIR: other }, accounts, defaults: { permissionMode: 'plan' } });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send(`planfile:${memoryFile}`);
  await until(() => said(session).includes('=allow'), 'the memory file of the account folder asked');
  assert.equal(session.state().pending, 0);
  await until(() => session.state().status === 'idle');
  await session.send(`planfile:${planFile}`);
  await until(() => said(session).split('=allow').length === 3, 'the plan file of the account folder asked');
  assert.equal(session.state().pending, 0);
});

test('an account\'s own folders are its folder and the sibling folders made for it, and no other account\'s', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ade-own-files-siblings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['l_aaaaaaaaaaaa', 'l_aaaaaaaaaaaa--1a2b3c4d', 'l_aaaaaaaaaaaa--5e6f7a8b', 'l_aaaaaaaaaaaab', 'l_bbbbbbbbbbbb']) await mkdir(path.join(root, name));
  const home = path.join(root, 'l_aaaaaaaaaaaa');
  assert.deepEqual(accountFolders(home).sort(), [home, `${home}--1a2b3c4d`, `${home}--5e6f7a8b`].sort(), 'a longer account id or another account is not a sibling');
  assert.deepEqual(accountFolders(null), []);
  assert.deepEqual(accountFolders(path.join(root, 'gone')), [path.join(root, 'gone')], 'a folder not made yet is still its own');
});

test('a chat that took over a running CLI (no readyAccount) answers the memory file of its account\'s folder, found through the accounts', { timeout: 30_000 }, async t => {
  const { root, home } = await configDir(t);
  const other = path.join(root, 'other-config');
  await mkdir(other, { recursive: true });
  const memoryFile = path.join(home, 'projects', '-Users-me-app', 'memory', 'MEMORY.md'), stranger = path.join(root, 'nobody', 'projects', 'x', 'memory', 'MEMORY.md');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-own-files-takeover-'));
  // `prepare` names no folder (as when the chat never ran it); the account still has one.
  const accounts = { get: () => ({}), legacyId: () => 'l_test', authOf: () => 'login', keyId: () => null, identity: () => null, prepare: async () => ({}), homeOf: () => home };
  const session = await openChatSession({ directory, id: 'own-takeover', cwd: directory, executable: process.execPath, executableArgs: [fake], env: { CLAUDE_CONFIG_DIR: other }, accounts });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  await session.send(`planfile:${memoryFile}`);
  await until(() => said(session).includes('=allow'), 'the memory file of the account folder asked');
  assert.equal(session.state().pending, 0);
  await until(() => session.state().status === 'idle');
  await mkdir(path.dirname(stranger), { recursive: true });
  await session.send(`planfile:${stranger}`);
  await until(() => session.state().pending === 1, 'a folder that is nobody\'s own is still asked about');
});
