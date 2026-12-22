// The files a run made (docs/SCHEDULER.md "산출물"). A run says which with a line `ADE_ARTIFACT: <path>` anywhere in what it printed (an AI chat: in its
// answer); when the run ends those paths are checked and kept on the run as { path, name, size, kind, mime, base }. The window lists them and previews
// what it can: an image, Markdown, text, an HTML page (alone or `main.html` of a zip, drawn from a bundle with its own styles and images and no network).
// Only a path the run named, and only inside the Command's folder or the home folder (never a dot folder like .ssh), is ever kept or served.
import fs from 'node:fs/promises';
import path from 'node:path';
import { readZip } from './zip.js';

export const ARTIFACT_LIMITS = { count: 30, copyBytes: 8 * 1024 * 1024, copyTotalBytes: 40 * 1024 * 1024, previewBytes: 12 * 1024 * 1024, zipBytes: 60 * 1024 * 1024, textChars: 1_000_000, pageBytes: 20 * 1024 * 1024, assetBytes: 4 * 1024 * 1024 };
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
  md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', log: 'text/plain', json: 'application/json', csv: 'text/csv', css: 'text/css', js: 'text/javascript',
  html: 'text/html', htm: 'text/html', zip: 'application/zip', pdf: 'application/pdf', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf'
};
const extOf = name => path.extname(String(name)).slice(1).toLowerCase();
export const mimeOf = name => MIME[extOf(name)] ?? 'application/octet-stream';
export function kindOf(name) {
  const ext = extOf(name);
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg'].includes(ext)) return 'image';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'zip') return 'zip';
  if (['txt', 'log', 'json', 'csv', 'css', 'js', 'yml', 'yaml', 'xml', 'ts', 'tsx', 'sh', 'py'].includes(ext)) return 'text';
  return 'other';
}

// The paths a text names (`ADE_ARTIFACT: ~/out/a.zip`, `ADE_ARTIFACT=/tmp/x.png`), quotes and backticks dropped, in order and once each.
export function artifactMarks(text) {
  const found = [];
  for (const match of String(text ?? '').matchAll(/^[ \t>*-]*ADE_ARTIFACT[:=][ \t]*(.+?)[ \t]*$/gm)) {
    const value = match[1].replace(/^[`'"]+|[`'"]+$/g, '').trim();
    if (value && !found.includes(value)) found.push(value);
  }
  return found;
}
// The files a chat's answers name (the ADE_ARTIFACT lines outside code blocks), for the window to list under them. `found`: the lines that named one.
export async function chatArtifacts(messages, { home, cwd }) {
  const text = messages.flatMap(message => message.blocks ?? []).filter(block => block?.type === 'text').map(block => String(block.text ?? '')).join('\n');
  const artifacts = [], found = [];
  for (const mark of artifactMarks(text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, '')).slice(0, ARTIFACT_LIMITS.count)) {
    const [file] = await collectArtifacts([mark], { home, cwd });
    if (!file) continue;
    found.push(mark);
    if (!artifacts.some(item => item.path === file.path)) artifacts.push(file);
  }
  return { artifacts, found };
}
const inside = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
// A path below `root` that no folder or file starting with a dot is on the way to (.ssh, .env, .claude).
const plain = (root, target) => path.relative(root, target).split(path.sep).every(part => !part.startsWith('.'));
const realOr = async value => { try { return await fs.realpath(value); } catch { return null; } };

// Which of `raw` paths are kept: { path (real), name, size, kind, mime, base }. A relative path is read from `cwd`.
export async function collectArtifacts(raw, { home, cwd }) {
  const bases = [...new Set((await Promise.all([home, cwd].filter(Boolean).map(realOr))).filter(Boolean))];
  const kept = [];
  for (const value of raw) {
    if (kept.length >= ARTIFACT_LIMITS.count) break;
    if (value.includes('\0')) continue;
    const wanted = value === '~' || value.startsWith('~/') ? path.join(home, value.slice(1)) : path.resolve(cwd || home, value);
    const real = await realOr(wanted);
    const base = real && bases.find(item => inside(item, real) && plain(item, real));
    if (!real || !base || kept.some(item => item.path === real)) continue;
    const stat = await fs.stat(real).catch(() => null);
    if (!stat || (!stat.isFile() && !stat.isDirectory())) continue;
    const dir = stat.isDirectory();
    kept.push({ path: real, name: path.basename(real), size: dir ? 0 : stat.size, kind: dir ? 'dir' : kindOf(real), mime: dir ? 'inode/directory' : mimeOf(real), base });
  }
  return kept;
}
// The files a run made, copied into `dir` when the run ends, so that a later run that writes the same path does not take the past run's file away. Only files
// (no folders: they are a work folder that lives on), each up to copyBytes and all together up to copyTotalBytes. Resolves to the same list, each copied
// one with `copy` (its name in `dir`); one that cannot be copied is kept as it was.
// A file's bytes, refused as soon as they are more than `max` (a file that grows while it is read).
async function readBounded(handle, max) {
  const parts = [];
  let total = 0;
  for (;;) {
    const buffer = Buffer.allocUnsafe(64 * 1024), { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (!bytesRead) return Buffer.concat(parts);
    total += bytesRead;
    if (total > max) return null;
    parts.push(buffer.subarray(0, bytesRead));
  }
}
export async function snapshotArtifacts(list, dir) {
  let left = ARTIFACT_LIMITS.copyTotalBytes;
  const out = [];
  for (const [index, item] of list.entries()) {
    // The path must still be the file the run named (not a link put there since, not outside its folder or behind a dot): the same test the window applies.
    if (item.kind === 'dir' || !await sameFile(item)) { out.push(item); continue; }
    let handle;
    try {
      handle = await fs.open(item.path, 'r');
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > ARTIFACT_LIMITS.copyBytes || stat.size > left) { out.push(item); continue; }
      const data = await readBounded(handle, Math.min(ARTIFACT_LIMITS.copyBytes, left));
      if (!data) { out.push(item); continue; }
      const name = `${index}-${path.basename(item.path).replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '_')}`.slice(0, 120);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(dir, name), data, { mode: 0o600 });
      left -= data.length;
      out.push({ ...item, size: data.length, mtime: Math.round(stat.mtimeMs), copy: name });
    } catch { out.push(item); }
    finally { await handle?.close().catch(() => {}); }
  }
  return out;
}
// The copy of a kept file as a kept file of its own (its real path inside `dir`), or null when there is none; `live`: whether the original still is what the run made.
export async function copyOf(artifact, dir) {
  if (typeof artifact?.copy !== 'string' || !artifact.copy || artifact.copy.includes('/') || artifact.copy.includes('\\') || artifact.copy.startsWith('.')) return null;
  const base = await realOr(dir), real = base && await realOr(path.join(base, artifact.copy));
  if (!real || !inside(base, real)) return null;
  const copy = { ...artifact, path: real, base };
  const now = await fs.stat(artifact.path).catch(() => null);
  return { artifact: copy, live: !now ? 'gone' : now.size === artifact.size && Math.round(now.mtimeMs) === artifact.mtime && await sameFile(artifact) ? 'same' : 'changed' };
}
export const sameFile = async artifact => {
  const real = await realOr(artifact.path);
  return real === artifact.path && inside(artifact.base, real) && plain(artifact.base, real);
};

// ---- what the window shows ----
const textOf = bytes => bytes.toString('utf8').slice(0, ARTIFACT_LIMITS.textChars);
const dataUri = (bytes, name) => `data:${mimeOf(name)};base64,${bytes.toString('base64')}`;
async function replaceAsync(text, pattern, change) {
  const parts = [], matches = [...text.matchAll(pattern)];
  let last = 0;
  for (const match of matches) { parts.push(text.slice(last, match.index), await change(...match)); last = match.index + match[0].length; }
  return parts.join('') + text.slice(last);
}
// Where a link in a page points inside the bundle (`a/b.css` seen from `x/main.html` is `x/a/b.css`), or null for a link that leaves it.
function resolveRef(from, ref) {
  const clean = String(ref).trim().split(/[?#]/)[0];
  if (!clean || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(clean)) return null;
  let decoded = clean;
  try { decoded = decodeURIComponent(clean); } catch { /* as written */ }
  const joined = path.posix.normalize(decoded.startsWith('/') ? decoded.slice(1) : path.posix.join(path.posix.dirname(from), decoded));
  return joined.startsWith('..') || joined.startsWith('/') ? null : joined;
}
const PAGE_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; media-src data:">`;
// A page as one document that needs nothing from outside: its stylesheets, images and fonts that are in the bundle are put in as data, every script that
// is loaded from a file and every other link is dropped, and a policy forbids any request (the window also draws it in a frame with no scripts).
// `load(path)` -> Buffer | null reads a file of the bundle.
export async function inlineHtml(html, { from, load }) {
  let left = ARTIFACT_LIMITS.pageBytes;
  const take = async (ref, base) => {
    const target = resolveRef(base, ref);
    if (!target) return null;
    const bytes = await load(target);
    if (!bytes || bytes.length > ARTIFACT_LIMITS.assetBytes || bytes.length > left) return null;
    left -= bytes.length;
    return { bytes, target };
  };
  const urls = async (css, base) => replaceAsync(css, /url\(\s*(["']?)([^"')]+)\1\s*\)/gi, async (whole, _q, ref) => { const got = await take(ref, base); return got ? `url("${dataUri(got.bytes, got.target)}")` : whole; });
  let page = html.slice(0, ARTIFACT_LIMITS.pageBytes);
  page = await replaceAsync(page, /<link\b[^>]*>/gi, async tag => {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag)) return '';
    const ref = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag), got = ref && await take(ref[1] ?? ref[2], from);
    return got ? `<style>${await urls(got.bytes.toString('utf8').replace(/@import[^;]*;/gi, ''), got.target)}</style>` : '';
  });
  page = page.replace(/<script\b[^>]*\bsrc\s*=[^>]*>\s*<\/script>/gi, '');
  page = await replaceAsync(page, /(<(?:img|source|video|audio|input)\b[^>]*?\s(?:src|poster)\s*=\s*)(["'])(.*?)\2/gi, async (whole, head, quote, ref) => { const got = await take(ref, from); return got ? `${head}${quote}${dataUri(got.bytes, got.target)}${quote}` : whole; });
  page = await urls(page, from);
  return /<head[^>]*>/i.test(page) ? page.replace(/<head[^>]*>/i, tag => `${tag}${PAGE_CSP}`) : `${PAGE_CSP}${page}`;
}

// The page to open first in a bundle: `main.html`, `index.html`, else the shallowest .html.
export const pageOf = entries => {
  const names = entries.map(item => item.name), pick = want => names.find(name => name.toLowerCase() === want || name.toLowerCase().endsWith(`/${want}`));
  return pick('main.html') ?? pick('index.html') ?? names.filter(name => kindOf(name) === 'html').sort((a, b) => a.split('/').length - b.split('/').length)[0] ?? null;
};

async function view(name, bytes, load) {
  const kind = kindOf(name);
  if (kind === 'image') return bytes.length <= ARTIFACT_LIMITS.previewBytes ? { type: 'image', name, mime: mimeOf(name), data: bytes.toString('base64') } : { type: 'none', name, size: bytes.length, reason: '크기가 커서 미리 볼 수 없습니다.' };
  if (kind === 'markdown') return { type: 'markdown', name, text: textOf(bytes) };
  if (kind === 'html') return { type: 'page', name, html: await inlineHtml(textOf(bytes), { from: name, load }) };
  if (kind === 'text') return { type: 'text', name, text: textOf(bytes) };
  return { type: 'none', name, size: bytes.length };
}
// The files of a kept folder, two levels deep (no dot files, no node_modules), newest first: { entries: [{ name (relative, /), size, at }], total }.
async function listFolder(root) {
  const out = [];
  const walk = async (dir, depth) => {
    for (const item of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (item.name.startsWith('.') || item.name === 'node_modules' || out.length >= 2000) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) { if (depth < 2) await walk(full, depth + 1); continue; }
      if (!item.isFile()) continue;
      const stat = await fs.stat(full).catch(() => null);
      if (stat) out.push({ name: path.relative(root, full).split(path.sep).join('/'), size: stat.size, at: stat.mtimeMs });
    }
  };
  await walk(root, 0);
  out.sort((a, b) => b.at - a.at);
  return { entries: out.slice(0, 500), total: out.length, page: pageOf(out) };
}
// A file inside a kept folder, by its relative name: its real path, or null (outside the folder, behind a dot, not a file).
export async function entryPath(artifact, entry) {
  const clean = String(entry ?? '').replace(/\\/g, '/');
  if (!clean || clean.includes('\0') || clean.split('/').some(part => part === '..' || part.startsWith('.'))) return null;
  const real = await realOr(path.join(artifact.path, ...clean.split('/')));
  if (!real || !inside(artifact.path, real) || !plain(artifact.path, real)) return null;
  const stat = await fs.stat(real).catch(() => null);
  return stat?.isFile() ? real : null;
}
// `artifact`: a kept one; `entry`: a file inside it when it is a zip. Answers what the window draws: { type: 'image' | 'markdown' | 'text' | 'page' | 'zip' | 'dir' | 'none', ... }.
export async function previewArtifact(artifact, { entry } = {}) {
  if (!await sameFile(artifact)) return { type: 'none', name: artifact.name, reason: '파일이 바뀌었거나 없어졌습니다.' };
  if (artifact.kind === 'dir') {
    if (entry === undefined) return { type: 'dir', name: artifact.name, ...(await listFolder(artifact.path)) };
    const target = await entryPath(artifact, entry);
    if (!target) return { type: 'none', name: entry, reason: '읽을 수 없는 파일입니다.' };
    const stat = await fs.stat(target);
    const kind = kindOf(target);
    if (kind === 'zip') return previewArtifact({ path: target, name: path.basename(target), kind: 'zip', base: artifact.base });
    if (stat.size > (kind === 'image' ? ARTIFACT_LIMITS.previewBytes : ARTIFACT_LIMITS.textChars * 4)) return { type: 'none', name: entry, size: stat.size, reason: '크기가 커서 미리 볼 수 없습니다.' };
    const dir = path.dirname(target);
    return view(entry, await fs.readFile(target), async ref => { const full = path.join(dir, ref), real = await realOr(full); if (!real || !inside(artifact.path, real) || !plain(artifact.path, real)) return null; const info = await fs.stat(real).catch(() => null); return info?.isFile() && info.size <= ARTIFACT_LIMITS.assetBytes ? fs.readFile(real).catch(() => null) : null; });
  }
  if (artifact.kind === 'zip') {
    const stat = await fs.stat(artifact.path);
    if (stat.size > ARTIFACT_LIMITS.zipBytes) return { type: 'none', name: artifact.name, size: stat.size, reason: '크기가 커서 미리 볼 수 없습니다.' };
    let zip;
    try { zip = readZip(await fs.readFile(artifact.path)); } catch (error) { return { type: 'none', name: artifact.name, reason: error.message }; }
    if (entry === undefined) return { type: 'zip', name: artifact.name, entries: zip.entries.slice(0, 500), total: zip.entries.length, page: pageOf(zip.entries) };
    const bytes = zip.has(entry) ? zip.read(entry) : null;
    return bytes ? view(entry, bytes, async target => zip.has(target) ? zip.read(target) : null) : { type: 'none', name: entry, reason: '읽을 수 없는 파일입니다.' };
  }
  const stat = await fs.stat(artifact.path), dir = path.dirname(artifact.path);
  if (stat.size > (artifact.kind === 'image' ? ARTIFACT_LIMITS.previewBytes : ARTIFACT_LIMITS.textChars * 4)) return { type: 'none', name: artifact.name, size: stat.size, reason: '크기가 커서 미리 볼 수 없습니다.' };
  // A page drawn from a file may use files beside it (below its folder, none behind a dot).
  const load = async target => {
    const full = path.join(dir, target);
    if (!inside(dir, full) || !plain(dir, full)) return null;
    const real = await realOr(full);
    if (!real || !inside(dir, real) || !plain(dir, real)) return null;
    const info = await fs.stat(real).catch(() => null);
    if (!info?.isFile() || info.size > ARTIFACT_LIMITS.assetBytes) return null;
    return fs.readFile(real).catch(() => null);
  };
  return view(artifact.name, await fs.readFile(artifact.path), load);
}
