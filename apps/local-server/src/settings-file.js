import { promises as fs } from 'node:fs';

// A Claude settings.json layer, parsed once per version of the file (size and mtime). The layers are read when transcript lines arrive and when a chat
// opens; a stat is all that costs while the file stays the same. null: missing or not JSON. Callers only read the value.
const kept = new Map(), KEPT = 64;
export async function readSettingsFile(file) {
  const info = await fs.stat(file).catch(() => null);
  if (!info?.isFile()) { kept.delete(file); return null; }
  const hit = kept.get(file);
  if (hit && hit.size === info.size && hit.mtimeMs === info.mtimeMs) return hit.value;
  let value = null;
  try { value = JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* broken file */ }
  kept.delete(file); kept.set(file, { size: info.size, mtimeMs: info.mtimeMs, value });
  if (kept.size > KEPT) kept.delete(kept.keys().next().value);
  return value;
}
