import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeMemorySettings } from '../apps/local-server/src/claude-memory.js';
import { chatLaunchFiles } from '../apps/local-server/src/chat-launch-files.js';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'pipe' });
const slug = folder => folder.replace(/[^a-zA-Z0-9]/g, '-');

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ade-memory-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, '.claude'), home = join(root, 'homes', 'a'), folder = async (...parts) => { const dir = join(root, ...parts); await mkdir(dir, { recursive: true }); return dir; };
  await mkdir(join(source, 'projects'), { recursive: true });
  await mkdir(home, { recursive: true });
  await symlink(join(source, 'projects'), join(home, 'projects'), 'junction');
  const of = (cwd, more) => claudeMemorySettings({ home, configDir: source, cwd, platform: 'linux', ...more });
  const memory = dir => ({ autoMemoryDirectory: join(source, 'projects', slug(dir), 'memory') });
  return { root, source, home, folder, of, memory };
}

test('the memory folder is named after the repository, also from a subfolder, a worktree or a link', async t => {
  const { root, folder, of, memory } = await setup(t);
  const repo = await folder('repo'), sub = await folder('repo', 'sub');
  git(repo, 'init', '-q'); git(repo, 'commit', '-q', '--allow-empty', '-m', 'a');
  git(repo, 'worktree', 'add', '-q', join(root, 'wt'));
  const inner = await folder('wt', 'inner');
  await symlink(repo, join(root, 'link'), 'junction');
  for (const cwd of [repo, sub, join(root, 'wt'), inner, join(root, 'link')]) assert.deepEqual(await of(cwd), memory(repo), cwd);
});

test('a bare repository\'s worktree is named after the bare folder, a submodule after itself', async t => {
  const { root, folder, of, memory } = await setup(t);
  const repo = await folder('repo'), top = await folder('super');
  git(repo, 'init', '-q'); git(repo, 'commit', '-q', '--allow-empty', '-m', 'a');
  git(root, 'clone', '-q', '--bare', repo, 'bare.git');
  git(join(root, 'bare.git'), 'worktree', 'add', '-q', '-b', 'b', join(root, 'barewt'));
  git(top, 'init', '-q'); git(top, 'submodule', 'add', '-q', repo, 'inner');
  assert.deepEqual(await of(join(root, 'barewt')), memory(join(root, 'bare.git')));
  assert.deepEqual(await of(join(top, 'inner')), memory(join(top, 'inner')));
});

test('outside git it is the folder itself, with Korean written either way counted alike', async t => {
  const { folder, of, memory } = await setup(t);
  const dir = await folder('한글 폴더.v1'.normalize('NFD'));
  assert.deepEqual(await of(dir), memory(dir.normalize('NFC')));
});

test('nothing is said without a linked account folder, for a folder that is not certain, or over the user\'s own choice', async t => {
  const { root, source, folder, of } = await setup(t);
  const cwd = await folder('plain');
  assert.deepEqual(await of(cwd, { home: undefined }), {}, 'no account folder');
  assert.deepEqual(await of(cwd, { home: source }), {}, 'the real folder itself');
  assert.deepEqual(await of(join(root, 'gone')), {}, 'a missing folder');
  assert.deepEqual(await of(await folder(...Array(6).fill('a-rather-long-folder-name-to-pass-the-limit'))), {}, 'a name the CLI hashes');
  await writeFile(join(source, 'settings.json'), JSON.stringify({ autoMemoryDirectory: '~/notes' }));
  assert.deepEqual(await of(cwd), {}, 'the user named a folder');
});

test('on Windows only a folder the CLI already made is named', async t => {
  const { folder, of, memory } = await setup(t);
  const cwd = await folder('plain'), expected = memory(cwd);
  assert.deepEqual(await of(cwd, { platform: 'win32' }), {});
  await mkdir(expected.autoMemoryDirectory, { recursive: true });
  assert.deepEqual(await of(cwd, { platform: 'win32' }), expected);
});

test('the chat\'s settings file carries it', async t => {
  const { root, source, home, folder, memory } = await setup(t);
  const cwd = await folder('plain'), prepare = chatLaunchFiles(join(root, 'data')), chat = await folder('data', 'chat', 'a');
  await mkdir(memory(cwd).autoMemoryDirectory, { recursive: true });
  const read = async context => JSON.parse(await readFile((await prepare(chat, { chatId: 'a', projectId: 'p', agent: 'claude', cwd, configDir: source, ...context })).settingsFile, 'utf8')).autoMemoryDirectory;
  assert.equal(await read({ accountHome: home }), memory(cwd).autoMemoryDirectory);
  assert.equal(await read({}), undefined);
});
