import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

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

// Writes a file the CLI also reads and writes: whole or not at all, and through a link (an account folder's settings.json is one on macOS and Linux, and a
// user may keep theirs in a dotfiles folder), as a rename over the link itself would cut it off from the file it stands for.
export async function replaceFile(file, text) {
  const target = await fs.realpath(file).catch(() => file), temp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const mode = await fs.stat(target).then(stat => stat.mode & 0o777, () => 0o600);
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    await fs.writeFile(temp, text, { mode });
    // Windows refuses the rename for the moment another program has the file open.
    for (let left = 5; ; left--) try { await fs.rename(temp, target); return; } catch (error) { if (!left || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error; await new Promise(resolve => setTimeout(resolve, 40)); }
  } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
}

// Changes a Claude settings.json: `change(settings)` edits the parsed object. Everything else in the file stays; a file that is not JSON is left alone.
let editing = Promise.resolve();
export function editClaudeSettings(dir, change) {
  const run = editing.then(async () => {
    const file = path.join(dir, 'settings.json');
    let settings = {}, before = '';
    try { before = await fs.readFile(file, 'utf8'); settings = JSON.parse(before.replace(/^\uFEFF/, '') || '{}'); } catch (error) { if (error.code !== 'ENOENT') throw new Error('settings.json을 읽지 못해 바꾸지 않았습니다. 파일이 올바른 JSON인지 확인하세요.'); }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('settings.json 형식이 올바르지 않아 바꾸지 않았습니다.');
    const old = JSON.stringify(settings);
    change(settings);
    if (JSON.stringify(settings) !== old) await replaceFile(file, `${JSON.stringify(settings, null, 2)}\n`);
  });
  editing = run.catch(() => {});
  return run;
}
