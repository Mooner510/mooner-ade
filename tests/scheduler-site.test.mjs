import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { collectArtifacts } from '../apps/local-server/src/scheduler/artifacts.js';
import { createSiteServer } from '../apps/local-server/src/scheduler/site.js';

// A kept page on a real server of its own (scheduler/site.js): what it serves, what it never does, and when it ends.
function makeZip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const raw = Buffer.from(data), packed = zlib.deflateRawSync(raw), nameBytes = Buffer.from(name);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    parts.push(head, nameBytes, packed); central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
async function setup(t, files) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ade-site-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'); mkdirSync(home);
  for (const [name, data] of Object.entries(files)) { mkdirSync(path.dirname(path.join(home, name)), { recursive: true }); writeFileSync(path.join(home, name), data); }
  const kept = await collectArtifacts(Object.keys(files).map(name => `~/${name}`), { home, cwd: home });
  const sites = createSiteServer({ idleMs: 60_000 });
  t.after(() => sites.closeAll());
  return { home, kept, sites };
}
const get = (url, headers = {}) => fetch(url, { headers });

test('a bundle is served with its script and styles, from a server that ends when it is closed', async t => {
  const { home, kept, sites } = await setup(t, { 'out/a.zip': makeZip([
    { name: 'UI개발/main.html', data: '<script src="app.js"></script><link rel="stylesheet" href="style.css">' },
    { name: 'UI개발/app.js', data: 'document.title="x"' }, { name: 'UI개발/style.css', data: 'b{}' }, { name: 'UI개발/data.json', data: '{"a":1}' }
  ]) });
  const { token, url } = await sites.open(kept[0]);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/UI%EA%B0%9C%EB%B0%9C\/main\.html$/);
  const page = await get(url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html; charset=utf-8/);
  assert.match(await page.text(), /app\.js/);
  const script = await get(new URL('app.js', url));
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  assert.equal(await script.text(), 'document.title="x"');
  assert.equal((await get(new URL('data.json', url))).status, 200);
  assert.equal((await get(new URL('/app.js', url))).status, 200, 'a site-root link falls back to the page folder');
  assert.equal((await get(new URL('/missing.png', url))).status, 404);
  assert.equal((await get(new URL('/route/deep', url))).status, 200, 'a path with no extension is the page (an app that routes by itself)');
  assert.equal(await sites.open(kept[0]).then(value => value.token), token, 'the same page shares one server');
  assert.equal(sites.count(), 1);
  assert.equal(await sites.close(token), true);
  assert.equal(sites.count(), 0);
  await assert.rejects(get(url));
  assert.equal(await sites.close(token), false);
  assert.ok(home);
});

test('one entry of a zip can be the page, and a request never leaves the bundle', async t => {
  const { kept, sites } = await setup(t, { 'a.zip': makeZip([{ name: 'x/main.html', data: 'one' }, { name: 'x/other.html', data: 'two' }, { name: 'secret.txt', data: 's' }]) });
  const { url } = await sites.open(kept[0], { entry: 'x/other.html' });
  assert.equal(await (await get(url)).text(), 'two');
  assert.equal(await (await get(new URL('/', url))).text(), 'two');
  const raw = new URL(url); raw.pathname = '/%2e%2e/%2e%2e/etc/passwd';
  assert.equal(await (await get(raw)).text(), 'two', 'a way out is not followed; the routing fallback answers');
  await assert.rejects(sites.open(kept[0], { entry: 'nope.html' }), /열 화면/);
});

test('a single html file serves its folder, never a dot folder or a path out of it, and only to this loopback name', async t => {
  const { home, kept, sites } = await setup(t, { 'site/index.html': '<h1>hi</h1>', 'site/app.js': 'ok', 'site/.env': 'KEY', 'site/.git/config': 'x', 'other.txt': 'no' });
  const file = kept.find(item => item.name === 'index.html'), { url } = await sites.open(file);
  assert.equal(await (await get(url)).text(), '<h1>hi</h1>');
  assert.equal((await get(new URL('/app.js', url))).status, 200);
  // A path with no extension answers with the page (the routing fallback), so what must hold is that the file behind the dot or outside is never what comes back.
  for (const hidden of ['/.env', '/.git/config', '/..%2fother.txt', '/%2e%2e/other.txt']) { const answer = await get(new URL(hidden, url)), body = await answer.text(); assert.ok(!['KEY', 'x', 'no'].includes(body), hidden); }
  const rebound = await new Promise(resolve => http.get(url, { headers: { Host: 'evil.example' } }, answer => { answer.resume(); resolve(answer.statusCode); }));
  assert.equal(rebound, 403);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  const range = await get(new URL('/app.js', url), { Range: 'bytes=1-1' });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), 'k');
  assert.ok(home);
});

test('a page nobody asks about any more is closed, and a heartbeat keeps it', async t => {
  let clock = 0;
  const { kept } = await setup(t, { 'p.html': 'x' });
  const sites = createSiteServer({ now: () => clock, idleMs: 1000 });
  t.after(() => sites.closeAll());
  const { token, url } = await sites.open(kept[0]);
  clock = 900; assert.equal(sites.keep(token), true);
  clock = 1800; sites.sweep(); assert.equal(sites.count(), 1, 'kept up by the heartbeat');
  clock = 3000; sites.sweep();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(sites.count(), 0);
  assert.equal(sites.keep(token), false);
  await assert.rejects(get(url));
});

test('what is not a page, a changed file, and too many open pages are refused', async t => {
  const { kept, sites } = await setup(t, { 'a.png': 'png', 'b.html': 'x' });
  await assert.rejects(sites.open(kept.find(item => item.name === 'a.png')), /화면으로 열 수 있는/);
  const small = createSiteServer({ limit: 1 });
  t.after(() => small.closeAll());
  const page = kept.find(item => item.name === 'b.html');
  await small.open(page);
  writeFileSync(page.path, 'x'); // same page again: shared, not a second one
  await small.open(page);
  assert.equal(small.count(), 1);
  await assert.rejects(small.open(page, { entry: 'other' }), /너무 많습니다/);
  rmSync(page.path);
  await assert.rejects(createSiteServer().open(page), /바뀌었거나 없어/);
});
