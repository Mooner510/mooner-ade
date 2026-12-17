import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { artifactMarks, collectArtifacts, copyOf, inlineHtml, previewArtifact, snapshotArtifacts, ARTIFACT_LIMITS } from '../apps/local-server/src/scheduler/artifacts.js';
import { readZip } from '../apps/local-server/src/scheduler/zip.js';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { createSchedRoutes } from '../apps/local-server/src/scheduler/routes.js';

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

test('a node that prints ADE_ARTIFACT adds the files to its run; a path outside the home or work folder does not count', { skip: !posix }, async t => {
  const { root, home, work } = setup(t);
  const store = createSchedulerStore({ root: path.join(root, 'data') });
  const host = { home: () => home, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  writeFileSync(path.join(work, 'a.zip'), makeZip([{ name: 'main.html', data: 'x' }]));
  const flow = await store.upsert({ name: 'make', scope: { type: 'global' }, nodes: [
    { id: 's', type: 'start' },
    { id: 'm', type: 'shell', name: 'make', script: 'echo built\necho "ADE_ARTIFACT: a.zip"\necho "ADE_ARTIFACT: /etc/hosts"', cwd: work },
    { id: 'n', type: 'shell', name: 'again', script: 'echo "ADE_ARTIFACT: a.zip"', cwd: work }
  ], edges: [{ from: 's', to: 'm' }, { from: 'm', to: 'n' }] });
  const started = await executor.start(flow.id);
  const run = await until(async () => { const item = await store.run(flow.id, started.id); return item?.status !== 'running' && item; });
  assert.equal(run.status, 'done', run.error);
  assert.deepEqual(run.artifacts.map(item => [item.name, item.kind]), [['a.zip', 'zip']]); // once, and /etc/hosts is outside what a run may attach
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

// A run that writes the same path again must not take the past run's file away: the file is copied when the run ends and shown from the copy.
test('snapshotArtifacts copies files at the end and copyOf shows the past content after the original is written over', async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'snap-')));
  try {
    const report = path.join(home, 'last_report.md'), folder = path.join(home, 'work');
    mkdirSync(folder);
    writeFileSync(report, '# 10시 보고');
    const list = await collectArtifacts([report, folder], { home, cwd: home });
    const dir = path.join(home, 'data', 'runs', 'wf', 'run1.files');
    const kept = await snapshotArtifacts(list, dir);
    assert.equal(kept.length, 2);
    assert.match(kept[0].copy, /^0-last_report\.md$/);
    assert.equal(kept[1].copy, undefined, 'a folder is not copied');
    const same = await copyOf(kept[0], dir);
    assert.equal(same.live, 'same');
    writeFileSync(report, '# 10시 반 보고, 더 길어졌습니다');
    const changed = await copyOf(kept[0], dir);
    assert.equal(changed.live, 'changed');
    const view = await previewArtifact(changed.artifact);
    assert.equal(view.type, 'markdown');
    assert.equal(view.text, '# 10시 보고', 'the copy keeps what the run made');
    rmSync(report);
    assert.equal((await copyOf(kept[0], dir)).live, 'gone');
    assert.equal(await copyOf(kept[1], dir), null);
    assert.equal(await copyOf({ ...kept[0], copy: '../../x' }, dir), null);
    assert.equal(await copyOf({ ...kept[0], copy: '.hidden' }, dir), null);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('snapshotArtifacts leaves a file over the size limit as it was', async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'snap-')));
  try {
    const big = path.join(home, 'big.txt');
    writeFileSync(big, Buffer.alloc(ARTIFACT_LIMITS.copyBytes + 1, 97));
    const kept = await snapshotArtifacts(await collectArtifacts([big], { home, cwd: home }), path.join(home, 'files'));
    assert.equal(kept[0].copy, undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a run keeps a copy of its file: the next run that writes the same path leaves the first run\'s content intact, and trimming removes the copy', { skip: !posix }, async t => {
  const { root, home, work } = setup(t);
  const store = createSchedulerStore({ root: path.join(root, 'data'), retention: { runs: 2, outputBytes: 1024 * 1024 } });
  const host = { home: () => home, shell: () => ({ id: '/bin/sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20 });
  t.after(() => executor.shutdown());
  const flow = await store.upsert({ name: 'report', scope: { type: 'global' }, nodes: [
    { id: 's', type: 'start' },
    { id: 'm', type: 'shell', name: 'write', script: 'n=$(cat count 2>/dev/null || echo 0); n=$((n+1)); echo $n > count; echo "run $n" > last.md\necho "ADE_ARTIFACT: last.md"', cwd: work }
  ], edges: [{ from: 's', to: 'm' }] });
  const finished = async () => { const started = await executor.start(flow.id); return until(async () => { const item = await store.run(flow.id, started.id); return item?.status !== 'running' && item; }); };
  const first = await finished(), second = await finished();
  assert.equal(first.status, 'done', first.error);
  assert.match(first.artifacts[0].copy, /^0-last\.md$/);
  const kept = await copyOf(first.artifacts[0], store.snapshotDir(flow.id, first.id));
  assert.equal(kept.live, 'changed', 'the second run wrote the same path again');
  assert.equal((await previewArtifact(kept.artifact)).text.trim(), 'run 1');
  assert.equal((await previewArtifact((await copyOf(second.artifacts[0], store.snapshotDir(flow.id, second.id))).artifact)).text.trim(), 'run 2');
  await finished(); // a third run is past the limit of 2: the first one and its copy go
  await until(async () => !(await store.run(flow.id, first.id)));
  await until(async () => !(await copyOf(first.artifacts[0], store.snapshotDir(flow.id, first.id))));
});

test('snapshotArtifacts does not follow a link put where the run\'s file was, and keeps the copy private', { skip: !posix }, async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'snap-'))), outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'snap-out-')));
  try {
    const report = path.join(home, 'report.md'), secret = path.join(outside, 'secret.txt');
    writeFileSync(report, '# report');
    writeFileSync(secret, 'top secret');
    const list = await collectArtifacts([report], { home, cwd: home });
    rmSync(report);
    symlinkSync(secret, report);
    const dir = path.join(home, 'data', 'run.files');
    const kept = await snapshotArtifacts(list, dir);
    assert.equal(kept[0].copy, undefined, 'not copied: the path is not the file the run named any more');
    assert.equal(existsSync(dir) ? readdirSync(dir).length : 0, 0);
    rmSync(report);
    writeFileSync(report, '# report');
    const again = await snapshotArtifacts(await collectArtifacts([report], { home, cwd: home }), dir);
    assert.ok(again[0].copy);
    assert.equal(statSync(path.join(dir, again[0].copy)).mode & 0o077, 0, 'only the owner can read the copy');
  } finally { rmSync(home, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});

// The window's request for a file of a run: the original while it is still what the run made, the run's copy once it was written over, never a copy for an issue's file.
test('sched/artifact shows the original while it is unchanged, the copy once it was written over, and no copy for an issue or a malformed run id', { skip: !posix }, async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'snap-')));
  try {
    const report = path.join(home, 'page.md'), snaps = path.join(home, 'snaps');
    const workflowId = 'aaaaaaaa-1111-2222-3333-444444444444', runId = 'bbbbbbbb-1111-2222-3333-444444444444';
    const snapshotDir = (id, run) => path.join(snaps, `${id}-${run}`);
    writeFileSync(report, 'run one');
    const kept = await snapshotArtifacts(await collectArtifacts([report], { home, cwd: home }), snapshotDir(workflowId, runId));
    const store = { run: async (id, run) => id === workflowId && run === runId ? { artifacts: kept } : null, snapshotDir };
    const route = createSchedRoutes({ store, executor: {}, issues: { issue: async () => ({ artifacts: kept }) } });
    const ask = input => route('sched/artifact', { id: workflowId, runId, index: 0, ...input });
    const same = await ask({});
    assert.equal(same.text, 'run one');
    assert.equal(same.snapshot, undefined, 'the original is shown while it is unchanged');
    writeFileSync(report, 'run two, longer');
    const changed = await ask({});
    assert.equal(changed.text, 'run one', 'the run\'s own content');
    assert.equal(changed.snapshot, 'changed');
    rmSync(report);
    assert.equal((await ask({})).snapshot, 'gone');
    writeFileSync(report, 'run three');
    assert.equal((await route('sched/artifact', { db: 'dddddddd-1111-2222-3333-444444444444', issue: 'iiiiiiii-1111-2222-3333-444444444444', index: 0, id: workflowId, runId })).text, 'run three', 'an issue\'s file never takes a run\'s copy');
    await assert.rejects(route('sched/artifact', { id: workflowId, runId: '../../x', index: 0 }), /찾을 수 없습니다/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
