import fs from 'node:fs/promises';
import path from 'node:path';

// A stored JSON file that cannot be parsed is read as "nothing saved", and the next save writes a fresh file over it: the only copy of
// the user's accounts or totals would be gone. Before that happens the unreadable file is copied beside itself as <name>.bad-<time>.
// Only a parse error counts as damage (a missing file or a permission error is not): returns the copy's name, or null.
export async function keepCorrupt(file, error, now = new Date()) {
  if (!(error instanceof SyntaxError)) return null;
  const copy = `${file}.bad-${now.toISOString().replace(/[:.]/g, '-')}`;
  try { await fs.copyFile(file, copy, fs.constants.COPYFILE_EXCL); return path.basename(copy); }
  catch { return null; }
}
