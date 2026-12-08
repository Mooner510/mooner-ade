// A small zip reader for previews of a run's artifacts (artifacts.js): the central directory, stored and deflated entries, no encryption, no zip64.
// What it reads comes from a file a Command made, so it is bounded: a count of entries, and a ceiling on what one entry may inflate to (a zip bomb stops there).
import zlib from 'node:zlib';

export const ZIP_LIMITS = { entries: 2000, entryBytes: 20 * 1024 * 1024 };
const EOCD = 0x06054b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50;

// The entries (files only) of a zip held in `buffer`: { name, size }, and read(name) -> Buffer, or null when it is not there or too big.
export function readZip(buffer) {
  let end = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 22 - 0xffff); at--) if (buffer.readUInt32LE(at) === EOCD) { end = at; break; }
  if (end < 0) throw new Error('zip 파일이 아닙니다.');
  const total = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const found = new Map();
  for (let index = 0; index < Math.min(total, ZIP_LIMITS.entries) && at + 46 <= buffer.length && buffer.readUInt32LE(at) === CENTRAL; index++) {
    const flags = buffer.readUInt16LE(at + 8), method = buffer.readUInt16LE(at + 10), csize = buffer.readUInt32LE(at + 20), size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28), extraLength = buffer.readUInt16LE(at + 30), commentLength = buffer.readUInt16LE(at + 32), offset = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength).replaceAll('\\', '/');
    at += 46 + nameLength + extraLength + commentLength;
    // Folders, encrypted entries, zip64 sizes and names that climb out (`../`) or start at the root are left out.
    if (!name || name.endsWith('/') || flags & 1 || csize === 0xffffffff || size === 0xffffffff || name.startsWith('/') || name.split('/').includes('..') || name.includes('\0')) continue;
    found.set(name, { name, size, csize, method, offset });
  }
  const read = name => {
    const entry = found.get(name);
    if (!entry || entry.size > ZIP_LIMITS.entryBytes) return null;
    const head = entry.offset;
    if (head + 30 > buffer.length || buffer.readUInt32LE(head) !== LOCAL) return null;
    const start = head + 30 + buffer.readUInt16LE(head + 26) + buffer.readUInt16LE(head + 28);
    if (start > buffer.length || entry.csize > buffer.length - start) return null;
    const data = buffer.subarray(start, start + entry.csize);
    if (entry.method === 0) return entry.size === entry.csize ? Buffer.from(data) : null;
    if (entry.method !== 8) return null;
    try { const output = zlib.inflateRawSync(data, { maxOutputLength: ZIP_LIMITS.entryBytes }); return output.length === entry.size ? output : null; } catch { return null; }
  };
  return { entries: [...found.values()].map(({ name, size }) => ({ name, size })), has: name => found.has(name), read };
}
