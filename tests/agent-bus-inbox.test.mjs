import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInbox, safeName } from '../apps/desktop/builtin-plugins/agent-bus/inbox.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ade-inbox-'));

test('safeName keeps a plain file name and nothing that could leave the folder', () => {
  assert.equal(safeName('notes.md'), 'notes.md');
  for (const name of ['../../etc/passwd', '..\\..\\x', '/abs/path', 'a/b/c.txt', '.hidden', '...', 'with\nnewline', 'a\0b']) {
    const clean = safeName(name);
    assert.ok(clean && !/[\\/\0\n]/.test(clean) && !clean.startsWith('.') && clean !== '..', `${JSON.stringify(name)} -> ${JSON.stringify(clean)}`);
  }
  assert.ok(safeName('x'.repeat(200)).length <= 64);
  assert.match(safeName('', 2), /^file-3/);
  assert.match(safeName('CON'), /^file-1-CON/);
  assert.match(safeName('nul.txt'), /^file-1-nul\.txt/);
});

test('save writes under peer-inbox/<sender>/<time>/ with private modes and never over an existing file', async () => {
  const dir = tmp();
  try {
    const inbox = createInbox({ dir, now: () => Date.UTC(2026, 11, 6, 3, 4, 5) });
    const saved = await inbox.save({ id: 'd:A' }, [{ name: 'notes.md', text: '# hi\n' }, { name: 'Notes.md', text: 'second' }, { name: '../escape.txt', text: 'x' }]);
    assert.equal(saved.length, 3);
    for (const file of saved) {
      assert.ok(file.path.startsWith(inbox.root + path.sep), 'inside the inbox');
      assert.equal(path.dirname(path.dirname(path.dirname(file.path))), inbox.root);
      assert.equal(fs.statSync(file.path).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(file.path)).mode & 0o777, 0o700);
    }
    assert.equal(new Set(saved.map(file => file.name.toLowerCase())).size, 3, 'two names that differ only by case do not overwrite each other');
    assert.equal(fs.readFileSync(saved[0].path, 'utf8'), '# hi\n');
    assert.equal(saved[0].size, 5);
    assert.match(path.basename(path.dirname(saved[0].path)), /^20261206T030405Z-[0-9a-f]{6}$/);
    // The sender folder is a hash of the id, not the id (an id is not a safe file name).
    assert.match(path.basename(path.dirname(path.dirname(saved[0].path))), /^[0-9a-f]{16}$/);
    // A second message in the same second is a folder of its own.
    const again = await inbox.save({ id: 'd:A' }, [{ name: 'notes.md', text: 'again' }]);
    assert.notEqual(path.dirname(again[0].path), path.dirname(saved[0].path));
    assert.equal(fs.readFileSync(saved[0].path, 'utf8'), '# hi\n');
    // Another sender has its own folder.
    const other = await inbox.save({ id: 'h:B' }, [{ name: 'notes.md', text: 'o' }]);
    assert.notEqual(path.dirname(path.dirname(other[0].path)), path.dirname(path.dirname(saved[0].path)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('prune deletes what is older than a week and the empty sender folders, and nothing else', async () => {
  const dir = tmp();
  try {
    let at = Date.UTC(2026, 11, 1, 0, 0, 0);
    const inbox = createInbox({ dir, now: () => at });
    const old = await inbox.save({ id: 'd:old' }, [{ name: 'a.txt', text: 'a' }]);
    at = Date.UTC(2026, 11, 7, 0, 0, 0);
    const fresh = await inbox.save({ id: 'd:fresh' }, [{ name: 'b.txt', text: 'b' }]);
    assert.ok(fs.existsSync(old[0].path), 'six days: kept');
    at = Date.UTC(2026, 11, 9, 0, 0, 1);
    inbox.prune();
    assert.ok(!fs.existsSync(old[0].path), 'more than seven days: deleted');
    assert.ok(!fs.existsSync(path.dirname(path.dirname(old[0].path))), 'its sender folder was empty and is gone');
    assert.ok(fs.existsSync(fresh[0].path));
    // Something that is not one of ours is left alone.
    fs.mkdirSync(path.join(inbox.root, 'keep'), { recursive: true });
    fs.mkdirSync(path.join(inbox.root, 'keep', 'not-a-stamp'));
    fs.writeFileSync(path.join(inbox.root, 'keep', 'not-a-stamp', 'f'), 'x');
    inbox.prune();
    assert.ok(fs.existsSync(path.join(inbox.root, 'keep', 'not-a-stamp', 'f')));
    // No inbox yet is not an error.
    createInbox({ dir: path.join(dir, 'none') }).prune();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
