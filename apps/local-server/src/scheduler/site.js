// A real web server for one artifact page (docs/SCHEDULER.md "산출물"). The frame with no scripts and no network (artifacts.js inlineHtml) shows a page that
// only needs its own HTML and styles; a page that draws itself with scripts (a bundle with `main.html` and its .js, an app that fetches its own files) stays blank
// there. So the window can ask for a server instead: `open` starts one on 127.0.0.1 with its own port (its own origin, so the page cannot reach the window) that serves
// the kept file's bundle, and gives its address. Nothing else is served: a zip's own entries, or the folder of a single .html file (nothing behind a dot, nothing
// outside it). The server ends with `close`, when the window stops asking (`keep` is the heartbeat) and when the app ends (`closeAll`).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { readZip } from './zip.js';
import { ARTIFACT_LIMITS, mimeOf, pageOf, sameFile } from './artifacts.js';

// How long a page may go without a heartbeat before its server ends (the window sends one every 20 s while the preview is open).
export const SITE_IDLE_MS = 75_000;
export const SITE_LIMIT = 8;
const TEXT = /^(?:text\/|application\/(?:json|javascript)|image\/svg\+xml)/;
const MORE_MIME = { mjs: 'text/javascript', map: 'application/json', wasm: 'application/wasm', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', xml: 'application/xml', txt: 'text/plain', webmanifest: 'application/manifest+json' };
const typeOf = name => {
  const ext = path.extname(name).slice(1).toLowerCase(), mime = MORE_MIME[ext] ?? mimeOf(name);
  return TEXT.test(mime) ? `${mime}; charset=utf-8` : mime;
};
const inside = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const plain = (root, target) => path.relative(root, target).split(path.sep).every(part => !part.startsWith('.'));
const realOr = async value => { try { return await fs.realpath(value); } catch { return null; } };

// Where a request path lands in the bundle: the path as asked, `dir/index.html` for a folder, else the same path below the page's own folder
// (a page written for a site root: `/app.js` beside `main.html` in a folder), else, for a path with no file extension, the page itself (an app that routes by itself).
function candidates(pathname, page) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const clean = path.posix.normalize(`/${decoded.replaceAll('\\', '/')}`).slice(1);
  if (clean.split('/').includes('..')) return null;
  const folder = path.posix.dirname(page), list = [];
  if (!clean) list.push(page);
  else {
    const base = clean.replace(/\/$/, '');
    list.push(base, `${base}/index.html`);
    if (folder !== '.') list.push(`${folder}/${base}`);
    if (!path.posix.extname(base)) list.push(page);
  }
  return list;
}

// What a bundle is: `read(name)` -> Buffer | null. A zip is read once; a folder is read file by file on each request.
async function sourceOf(artifact, entry) {
  if (artifact.kind === 'zip') {
    const stat = await fs.stat(artifact.path);
    if (stat.size > ARTIFACT_LIMITS.zipBytes) throw new Error('크기가 커서 서버로 열 수 없습니다.');
    const zip = readZip(await fs.readFile(artifact.path));
    const page = entry !== undefined ? entry : pageOf(zip.entries);
    if (!page || !zip.has(page)) throw new Error('열 화면을 찾을 수 없습니다.');
    // A zip made on a Mac may name a file in decomposed Korean (NFD) while the page links it composed (NFC), or the other way round.
    const find = name => [name, name.normalize('NFC'), name.normalize('NFD')].find(item => zip.has(item));
    return { page, read: async name => { const found = find(name); return found ? zip.read(found) : null; } };
  }
  // A folder: the page named by `entry` (relative), served with the files around it inside the folder.
  if (artifact.kind === 'dir') {
    const clean = String(entry ?? '');
    if (!clean || clean.split('/').some(part => part === '..' || part.startsWith('.')) || !/\.html?$/i.test(clean)) throw new Error('열 화면을 찾을 수 없습니다.');
    const root = artifact.path;
    return { page: clean, read: async name => { const full = path.join(root, name); if (!inside(root, full) || !plain(root, full)) return null; const real = await realOr(full); if (!real || !inside(root, real) || !plain(root, real)) return null; const info = await fs.stat(real).catch(() => null); return info?.isFile() ? fs.readFile(real).catch(() => null) : null; } };
  }
  if (artifact.kind !== 'html') throw new Error('화면으로 열 수 있는 파일이 아닙니다.');
  const dir = path.dirname(artifact.path), page = path.basename(artifact.path);
  return {
    page,
    read: async name => {
      const full = path.join(dir, name);
      if (!inside(dir, full) || !plain(dir, full)) return null;
      const real = await realOr(full);
      if (!real || !inside(dir, real) || !plain(dir, real)) return null;
      const info = await fs.stat(real).catch(() => null);
      return info?.isFile() ? fs.readFile(real).catch(() => null) : null;
    }
  };
}

// `now` and `idleMs` are for tests. `listen` binds the loopback server (a test may pass a port).
export function createSiteServer({ now = Date.now, idleMs = SITE_IDLE_MS, limit = SITE_LIMIT, host = '127.0.0.1' } = {}) {
  const sites = new Map();
  let sweeper = null;
  const sweep = () => { for (const site of [...sites.values()]) if (now() - site.seen > idleMs) void stop(site.token); };
  const arm = () => { if (!sweeper) { sweeper = setInterval(sweep, Math.max(1000, Math.min(idleMs / 3, 15_000))); sweeper.unref?.(); } };
  const disarm = () => { if (!sites.size && sweeper) { clearInterval(sweeper); sweeper = null; } };

  async function stop(token) {
    const site = sites.get(token);
    if (!site) return false;
    sites.delete(token); disarm();
    await new Promise(resolve => { site.server.close(resolve); site.server.closeAllConnections?.(); });
    return true;
  }

  async function open(artifact, { entry } = {}) {
    if (!await sameFile(artifact)) throw new Error('파일이 바뀌었거나 없어졌습니다.');
    // The same page opened twice (a second tab, a reload of the window) shares one server instead of starting another.
    for (const site of sites.values()) if (site.artifact === artifact.path && site.entry === (entry ?? null)) { site.seen = now(); return { token: site.token, url: site.url }; }
    if (sites.size >= limit) throw new Error('열려 있는 화면이 너무 많습니다. 다른 화면을 닫고 다시 여세요.');
    const source = await sourceOf(artifact, entry);
    const token = crypto.randomBytes(12).toString('hex'), site = { token, artifact: artifact.path, entry: entry ?? null, seen: now(), url: '', server: null };
    site.server = http.createServer(async (request, response) => {
      const finish = (status, body, headers = {}) => { response.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }); response.end(body); };
      try {
        // A name other than this loopback address is a page of another site asking through a rebound name; nothing is answered.
        const asked = String(request.headers.host ?? '').replace(/:\d+$/, '');
        if (asked !== host && asked !== 'localhost') return finish(403, 'forbidden');
        if (request.method !== 'GET' && request.method !== 'HEAD') return finish(405, 'method not allowed', { Allow: 'GET, HEAD' });
        const list = candidates(new URL(request.url, 'http://x').pathname, source.page);
        if (!list) return finish(400, 'bad request');
        let name = null, bytes = null;
        for (const item of list) { bytes = await source.read(item); if (bytes) { name = item; break; } }
        if (!bytes) return finish(404, 'not found');
        site.seen = now();
        const type = typeOf(name), headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes' };
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range ?? ''));
        if (range && (range[1] || range[2])) {
          const start = range[1] ? Number(range[1]) : Math.max(0, bytes.length - Number(range[2])), last = range[1] && range[2] ? Number(range[2]) : bytes.length - 1, end = Math.min(last, bytes.length - 1);
          if (start > end) return finish(416, '', { 'Content-Range': `bytes */${bytes.length}` });
          return finish(206, request.method === 'HEAD' ? undefined : bytes.subarray(start, end + 1), { ...headers, 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Content-Length': end - start + 1 });
        }
        finish(200, request.method === 'HEAD' ? undefined : bytes, { ...headers, 'Content-Length': bytes.length });
      } catch { if (!response.headersSent) finish(500, 'error'); else response.destroy(); }
    });
    await new Promise((resolve, reject) => { site.server.once('error', reject); site.server.listen(0, host, resolve); });
    site.server.unref();
    site.url = `http://${host}:${site.server.address().port}/${source.page.split('/').map(encodeURIComponent).join('/')}`;
    sites.set(token, site); arm();
    return { token, url: site.url };
  }

  return {
    open,
    // A heartbeat: the window still shows the page.
    keep(token) { const site = sites.get(token); if (!site) return false; site.seen = now(); return true; },
    close: stop,
    async closeAll() { await Promise.all([...sites.keys()].map(stop)); },
    count: () => sites.size,
    sweep
  };
}
