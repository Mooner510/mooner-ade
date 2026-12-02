import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { watchGitFolders } from '../apps/local-server/src/git-watch.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('the git folder watcher reports index and ref changes once, and not object writes, lock files or ADE snapshot refs', { skip: process.platform === 'linux' && Number(process.versions.node.split('.')[0]) < 20 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ade-git-watch-'));
  await mkdir(path.join(dir, 'objects', 'ab'), { recursive: true }); await mkdir(path.join(dir, 'refs', 'ade', 'snap'), { recursive: true }); await mkdir(path.join(dir, 'refs', 'heads'), { recursive: true });
  let count = 0;
  const watch = watchGitFolders([dir, dir], () => { count += 1; }, { delay: 50 });
  t.after(async () => { watch.close(); await rm(dir, { recursive: true, force: true }); });
  assert.equal(watch.watching, true);
  await sleep(400); count = 0; // macOS replays the folders made just before the watch started
  await writeFile(path.join(dir, 'objects', 'ab', 'cdef'), 'x'); await writeFile(path.join(dir, 'index.lock'), 'x'); await writeFile(path.join(dir, 'refs', 'ade', 'snap', 'one'), 'x');
  await sleep(400);
  assert.equal(count, 0, 'objects, locks and snapshot refs are not news');
  await writeFile(path.join(dir, 'index'), 'a'); await writeFile(path.join(dir, 'refs', 'heads', 'main'), 'b');
  const end = Date.now() + 3000;
  while (!count && Date.now() < end) await sleep(50);
  await sleep(200);
  assert.equal(count, 1, 'a burst of changes is one notice');
  watch.close();
  assert.equal(watch.watching, false);
});
