import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { artifactMarks, collectArtifacts, inlineHtml, previewArtifact } from '../apps/local-server/src/scheduler/artifacts.js';
import { readZip } from '../apps/local-server/src/scheduler/zip.js';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';

// A run's files (docs/SCHEDULER.md "산출물"): which paths a run may attach, how a bundle is read, and what the window is shown.
const posix = process.platform !== 'win32';
const until = async (check, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } return null; };

// A zip made by hand: [{ name, data, stored? }] -> Buffer (deflate unless stored).
function makeZip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data, stored } of files) {
    const raw = Buffer.from(data), packed = stored ? raw : zlib.deflateRawSync(raw), nameBytes = Buffer.from(name);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(stored ? 0 : 8, 8); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(stored ? 0 : 8, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    parts.push(head, nameBytes, packed); central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
function setup(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ade-artifacts-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), work = path.join(root, 'work');
  mkdirSync(home); mkdirSync(work);
  return { root, home, work };
}

test('a run names its files in a line; only paths inside the home or work folder count, never a dot folder or a way out', async t => {
  const { root, home, work } = setup(t);
  assert.deepEqual(artifactMarks('x\nADE_ARTIFACT: ~/out/a.zip\n  - ADE_ARTIFACT=`/tmp/b.png`\nADE_ARTIFACT: ~/out/a.zip\nADE_ARTIFACTS: no'), ['~/out/a.zip', '/tmp/b.png']);
  mkdirSync(path.join(home, 'out')); mkdirSync(path.join(home, '.ssh')); mkdirSync(path.join(root, 'elsewhere'));
  for (const file of [path.join(home, 'out', 'a.zip'), path.join(home, '.ssh', 'id_rsa'), path.join(root, 'elsewhere', 'secret.txt'), path.join(work, 'note.md')]) writeFileSync(file, 'x');
  symlinkSync(path.join(root, 'elsewhere', 'secret.txt'), path.join(home, 'out', 'link.txt'));
  const kept = await collectArtifacts(['~/out/a.zip', '.ssh/id_rsa', path.join(home, '.ssh', 'id_rsa'), path.join(root, 'elsewhere', 'secret.txt'), path.join(home, 'out', 'link.txt'), 'note.md', path.join(home, 'out'), path.join(home, 'nope.png'), '../elsewhere/secret.txt'], { home, cwd: work });
  assert.deepEqual(kept.map(item => [item.name, item.kind]), [['a.zip', 'zip'], ['note.md', 'markdown'], ['out', 'dir']]);
  assert.equal(kept[0].path, path.join(home, 'out', 'a.zip'));
});

test('a zip is read: its files, a stored one and a deflated one, and nothing that climbs out', () => {
  const zip = readZip(makeZip([{ name: 'main.html', data: '<p>hi</p>' }, { name: 'css/a.css', data: 'p{}', stored: true }, { name: '../evil', data: 'x' }, { name: 'dir/', data: '' }]));
  assert.deepEqual(zip.entries.map(item => item.name), ['main.html', 'css/a.css']);
  assert.equal(zip.read('main.html').toString(), '<p>hi</p>'); assert.equal(zip.read('css/a.css').toString(), 'p{}'); assert.equal(zip.read('nope'), null);
  assert.throws(() => readZip(Buffer.from('not a zip at all')), /zip/);
});

test('a page is drawn from its bundle alone: styles and images put in, scripts and outside links dropped, a policy that forbids requests', async () => {
  const files = { 'main.html': '<html><head><link rel="stylesheet" href="css/a.css"><link rel="icon" href="x.ico"><script src="app.js"></script><script>1</script></head><body><img src="img/p.png"><img src="https://evil.example/t.gif"><img src="../up.png"><div style="background:url(img/p.png)"></div></body></html>', 'css/a.css': 'p{background:url("../img/p.png")}', 'img/p.png': PNG, 'app.js': 'x', 'up.png': PNG };
  const html = await inlineHtml(files['main.html'], { from: 'main.html', load: async name => name in files ? Buffer.from(files[name]) : null });
  assert.match(html, /Content-Security-Policy[^>]*default-src 'none'/);
  assert.match(html, /<style>p\{background:url\("data:image\/png;base64,/); // the stylesheet is in, its own image too
  assert.doesNotMatch(html, /<link|app\.js|x\.ico/);
  assert.match(html, /<img src="data:image\/png;base64,/);
  assert.match(html, /<img src="https:\/\/evil\.example\/t\.gif">/); // left as it is: the policy stops it
  assert.match(html, /<img src="\.\.\/up\.png">/); // a link that leaves the bundle is not followed
  assert.match(html, /style="background:url\("data:image\/png/);
});

test('what the window is shown: an image, Markdown, a zip with its page, a page beside its own files, and nothing of a changed path', async t => {
  const { home, work } = setup(t);
  const write = (name, data) => { const file = path.join(work, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, data); return file; };
  write('shot.png', PNG); write('note.md', '# 제목'); write('log.txt', 'line');
  write('bundle.zip', makeZip([{ name: 'popup/main.html', data: '<link rel="stylesheet" href="s.css"><b>popup</b>' }, { name: 'popup/s.css', data: 'b{color:red}' }, { name: 'popup/README.md', data: 'read me' }]));
  write('site/index.html', '<img src="logo.png"><link rel="stylesheet" href="../secret.css">'); write('site/logo.png', PNG); write('secret.css', 'x{}');
  const kept = await collectArtifacts(['shot.png', 'note.md', 'log.txt', 'bundle.zip', 'site/index.html'], { home, cwd: work });
  const of = name => kept.find(item => item.name === name);
  const image = await previewArtifact(of('shot.png')); assert.deepEqual([image.type, image.mime, Buffer.from(image.data, 'base64').equals(PNG)], ['image', 'image/png', true]);
  assert.deepEqual(await previewArtifact(of('note.md')), { type: 'markdown', name: 'note.md', text: '# 제목' });
  assert.equal((await previewArtifact(of('log.txt'))).type, 'text');
  const zip = await previewArtifact(of('bundle.zip'));
  assert.deepEqual([zip.type, zip.total, zip.page], ['zip', 3, 'popup/main.html']);
  const page = await previewArtifact(of('bundle.zip'), { entry: zip.page });
  assert.equal(page.type, 'page'); assert.match(page.html, /<style>b\{color:red\}<\/style><b>popup<\/b>/);
  assert.equal((await previewArtifact(of('bundle.zip'), { entry: 'popup/README.md' })).text, 'read me');
  assert.equal((await previewArtifact(of('bundle.zip'), { entry: 'ghost.txt' })).type, 'none');
  const site = await previewArtifact(of('index.html'));
  assert.match(site.html, /<img src="data:image\/png/); assert.doesNotMatch(site.html, /<link|<style>|x\{\}/); // the file above its folder is not read
  writeFileSync(path.join(work, 'note.md'), 'changed'); rmSync(path.join(work, 'log.txt')); symlinkSync(path.join(work, 'note.md'), path.join(work, 'log.txt'));
  assert.equal((await previewArtifact(of('log.txt'))).type, 'none'); // now a link: not the file that was kept
});

test('a run that prints ADE_ARTIFACT keeps the files; a workflow gathers its steps\' files; the notice names them', { skip: !posix }, async t => {
  const { root, home, work } = setup(t);
  const store = createSchedulerStore({ root: path.join(root, 'data') }), notices = [];
  const host = { home: () => home, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: notice => notices.push(notice) };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  writeFileSync(path.join(work, 'a.zip'), makeZip([{ name: 'main.html', data: 'x' }]));
  const make = await store.upsert({ kind: 'shell', name: 'make', notify: { success: true, failure: true }, shell: { source: 'inline', script: 'echo built\necho "ADE_ARTIFACT: a.zip"\necho "ADE_ARTIFACT: /etc/hosts"', cwd: work }, once: { concurrent: true } });
  const ended = async command => { const started = await executor.start(command.id); return until(async () => { const item = await store.run(command.id, started.id); return item?.status !== 'running' && item; }); };
  const run = await ended(make);
  assert.deepEqual(run.artifacts.map(item => [item.name, item.kind]), [['a.zip', 'zip']]); // /etc/hosts is outside what a run may attach
  await until(() => notices.length); // the notice goes out right after the run reads as ended
  assert.match(notices.at(-1).body, /산출물 a\.zip/);
  const flow = await store.upsert({ kind: 'workflow', name: 'flow', once: { concurrent: true }, workflow: { nodes: [{ id: 's', type: 'start' }, { id: 'm', type: 'command', name: 'make', commandId: make.id }], edges: [{ from: 's', to: 'm' }] } });
  const gathered = await ended(flow);
  assert.deepEqual(gathered.artifacts.map(item => item.name), ['a.zip']);
});

test('a page preview does not read symlinked resources outside its folder', { skip: !posix }, async t => {
  const { root, home, work } = setup(t);
  const outside = path.join(root, 'secret.png');
  writeFileSync(outside, 'private-content');
  writeFileSync(path.join(work, 'index.html'), '<img src="link.png">');
  symlinkSync(outside, path.join(work, 'link.png'));
  const [page] = await collectArtifacts(['index.html'], { home, cwd: work });
  const preview = await previewArtifact(page);
  assert.doesNotMatch(preview.html, new RegExp(Buffer.from('private-content').toString('base64')));
});

test('stored ZIP entries cannot bypass the uncompressed size limit with a forged size', () => {
  const bytes = makeZip([{ name: 'a.txt', data: 'actual-content', stored: true }]);
  const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  bytes.writeUInt32LE(1, central + 24);
  assert.equal(readZip(bytes).read('a.txt'), null);
});
